#!/usr/bin/env python3
"""
Offline CTranslate2 + SentencePiece batch translator using local Argos Translate models.
- Zero network calls; 100% local CPU inference.
- Supports incremental JSON cache so repeated runs only translate new/missing strings.
- Protects interpolation placeholders ({{var}}, {var}, %s/%d, URLs, etc.) and preserves newlines.

Protocol (JSON via --input/--output or stdin/stdout):
  Input:
    {
      "items": [{"text": "中文文案", "locales": ["en-US", "fr-FR", "de-DE", "ja-JP", "ko-KR"]}],
      "beamSize": 1,
      "batchSize": 64,
      "modelsDir": "/path/to/argos-models",
      "cachePath": "/path/to/ct2-cache.json"
    }
  Output:
    {
      "ok": true,
      "translations": {"中文文案": {"en-US": "...", ...}},
      "stats": {...}
    }
"""
import argparse
import json
import os
import re
import sys
import time
from typing import Dict, List, Optional, Tuple

import ctranslate2
import sentencepiece as spm

TARGET_LOCALES = ["en-US", "fr-FR", "de-DE", "ja-JP", "ko-KR"]
LOCALE_TO_PAIR = {
    "en-US": "zh_en",
    "fr-FR": "en_fr",
    "de-DE": "en_de",
    "ja-JP": "en_ja",
    "ko-KR": "en_ko",
}

# Placeholders to protect before MT and restore afterwards.
# Order matters: match longer/more specific patterns first.
PLACEHOLDER_RE = re.compile(
    r"(\{\{[^{}]+\}\}|\{[a-zA-Z0-9_.-]+\}|https?://[^\s]+|%(?:\d+\$)?[sdif]|@[a-zA-Z0-9_-]+)"
)
STRICT_PLACEHOLDER_RE = re.compile(r"\{\{[^}]+\}\}|\{[a-zA-Z_][a-zA-Z0-9_.-]*\}|%(?:\d+\$)?[sdif]")
PCT_PH_RE = re.compile(r"%(?:\d+\$)?[sdif]")
CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

HALLUCINATION_EXACT = {
    "_Other Organiser",
    "_Autres organisateurs",
    "_Andere Organisatoren",
    "_その他の組織",
    "_その他オーガナイザー",
    "_기타",
    "_other 주최자",
    "Can not open message",
    "Impossible d'ouvrir le message",
    "Kann keine Nachricht öffnen",
    "メッセージを開くことができません。",
    "メッセージを開くことができません",
    "메시지를 열 수 없습니다.",
    "메시지를 열 수 없습니다",
    "Could not close temporary folder: %s",
    "Impossible de fermer le dossier temporaire : %s",
    "Es konnte kein temporärer Ordner geschlossen werden: %s",
    "一時的なフォルダを閉じることができません: %s",
    "임시 폴더를 닫을 수 없습니다: %s",
    "이름 *",
    "제품정보",
    "제품 정보",
    "관련 기사",
    "관련 상품",
    "- 연혁",
    "자주 묻는 질문",
    "팟캐스트",
    "뚱 베어",
    "회사연혁",
    "회사 소개",
    "....",
    "지원하다",
    "페이스 북",
}

HALLUCINATION_SUBSTRINGS = (
    "Could not close temporary folder",
    "Can not close temporary folder",
    "Can not open message",
    "_Other Organiser",
)


def _has_matching_placeholders(source_zh: str, candidate: str) -> bool:
    src_phs = sorted(STRICT_PLACEHOLDER_RE.findall(source_zh))
    if not src_phs:
        return True
    cand_phs = sorted(STRICT_PLACEHOLDER_RE.findall(candidate))
    return src_phs == cand_phs


def is_suspect_output(locale: str, source_zh: str, candidate: Optional[str]) -> bool:
    if not isinstance(candidate, str):
        return True
    trimmed = candidate.strip()
    if not trimmed:
        return True
    if "\u2581" in trimmed or "<unk>" in trimmed or "ZXQPH" in trimmed:
        return True
    if CTRL_RE.search(trimmed):
        return True
    if trimmed.startswith("_") and not source_zh.strip().startswith("_"):
        return True
    if trimmed in HALLUCINATION_EXACT:
        return True
    if any(sub in trimmed for sub in HALLUCINATION_SUBSTRINGS):
        return True
    if locale == "ko-KR" and ("제품정보" in trimmed or "뚱 베어" in trimmed or trimmed.startswith("모델:")):
        return True
    if not PCT_PH_RE.search(source_zh) and PCT_PH_RE.search(trimmed):
        return True
    if not _has_matching_placeholders(source_zh, trimmed):
        return True
    if locale != "ja-JP" and CJK_RE.search(trimmed):
        return True
    return False


def _strip_prefix_en(text: str, pattern: str) -> str:
    return re.sub(pattern, "", text, count=1, flags=re.IGNORECASE).strip()


def _strip_colon_prefix(text: str) -> str:
    m = re.match(r"^[^:：]{1,28}[:：]\s*(.+)$", text.strip(), flags=re.DOTALL)
    return m.group(1).strip() if m else text.strip()


def find_model_pair(models_dir: str, slug: str) -> Tuple[str, str, bool]:
    """Return (ct2_model_dir, sentencepiece_model_path, add_source_eos) for a slug like zh_en."""
    pair_root = os.path.join(models_dir, slug)
    if not os.path.isdir(pair_root):
        raise FileNotFoundError(f"Missing Argos model directory for {slug}: {pair_root}")

    model_dir: Optional[str] = None
    sp_path: Optional[str] = None
    for root, _dirs, files in os.walk(pair_root):
        if "model.bin" in files and model_dir is None:
            model_dir = root
        if "sentencepiece.model" in files and sp_path is None:
            sp_path = os.path.join(root, "sentencepiece.model")

    if not model_dir or not sp_path:
        raise FileNotFoundError(
            f"Incomplete Argos model for {slug} under {pair_root} (model_dir={model_dir}, sp={sp_path})"
        )

    add_eos = False
    cfg_path = os.path.join(model_dir, "config.json")
    if os.path.isfile(cfg_path):
        try:
            with open(cfg_path, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            add_eos = bool(cfg.get("add_source_eos", False))
        except Exception:
            add_eos = False
    return model_dir, sp_path, add_eos


def protect_placeholders(text: str) -> Tuple[str, List[Tuple[str, str]]]:
    """Replace placeholders with opaque ASCII tokens that survive SentencePiece + NMT."""
    mapping: List[Tuple[str, str]] = []

    def _repl(m: re.Match) -> str:
        idx = len(mapping)
        token = f"ZXQPH{idx}Q"
        val = m.group(0)
        # Localize Chinese domain placeholder inside URLs without translating URL structure
        if val.startswith(("http://", "https://")) and "你的域名" in val:
            val = val.replace("你的域名", "your-domain")
        mapping.append((token, val))
        return f" {token} "

    protected = PLACEHOLDER_RE.sub(_repl, text)
    return protected, mapping


def restore_placeholders(text: str, mapping: List[Tuple[str, str]]) -> str:
    out = text
    for token, orig in mapping:
        # Handle optional spaces or case drift introduced by NMT
        out = re.sub(rf"\s*{re.escape(token)}\s*", f" {orig} ", out, flags=re.IGNORECASE)
    # Clean up extra spaces around punctuation or boundaries
    out = re.sub(r" {2,}", " ", out).strip()
    return out


def clean_output(text: str, locale: str) -> str:
    out = text.replace("\u2581", " ").replace("<unk>", "").replace("<s>", "").replace("</s>", "")
    out = re.sub(r"[ \t]{2,}", " ", out).strip()
    # For Japanese/Korean, collapse spaces around CJK/kana/hangul if spurious
    if locale == "ja-JP":
        out = re.sub(r"(?<=[\u3040-\u30ff\u4e00-\u9fff]) (?=[\u3040-\u30ff\u4e00-\u9fff])", "", out)
    return out


def translate_lines_batch(
    translator: ctranslate2.Translator,
    sp: spm.SentencePieceProcessor,
    texts: List[str],
    beam_size: int,
    batch_size: int,
    add_eos: bool,
) -> List[str]:
    """Translate a list of strings preserving internal newlines."""
    if not texts:
        return []

    # Flatten multi-line strings into individual non-empty lines so NMT doesn't swallow newlines
    flat_lines: List[str] = []
    spans: List[List[Tuple[int, str]]] = []  # per text: list of (flat_idx or -1, raw_if_empty)
    for t in texts:
        if "\n" in t:
            parts = t.split("\n")
            entry: List[Tuple[int, str]] = []
            for part in parts:
                if part.strip():
                    entry.append((len(flat_lines), ""))
                    flat_lines.append(part)
                else:
                    entry.append((-1, part))
            spans.append(entry)
        else:
            spans.append([(len(flat_lines), "")])
            flat_lines.append(t)

    tokenized: List[List[str]] = []
    for line in flat_lines:
        pieces = sp.encode(line, out_type=str)
        if add_eos:
            pieces.append("</s>")
        tokenized.append(pieces)

    results = translator.translate_batch(
        tokenized,
        beam_size=beam_size,
        max_batch_size=batch_size,
        batch_type="examples",
        max_decoding_length=256,
        no_repeat_ngram_size=4,
    )

    decoded_flat: List[str] = []
    for res in results:
        hyp = res.hypotheses[0] if res.hypotheses else []
        hyp = [tok for tok in hyp if tok not in ("<s>", "</s>", "<pad>")]
        decoded = "".join(hyp).replace("\u2581", " ").strip()
        decoded_flat.append(decoded)

    outputs: List[str] = []
    for entry in spans:
        if len(entry) == 1 and entry[0][0] >= 0:
            outputs.append(decoded_flat[entry[0][0]])
        else:
            rebuilt = [decoded_flat[idx] if idx >= 0 else raw for idx, raw in entry]
            outputs.append("\n".join(rebuilt))
    return outputs


def load_cache(cache_path: Optional[str]) -> Dict[str, Dict[str, str]]:
    if not cache_path or not os.path.isfile(cache_path):
        return {}
    try:
        with open(cache_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_cache(cache_path: Optional[str], cache: Dict[str, Dict[str, str]]) -> None:
    if not cache_path:
        return
    os.makedirs(os.path.dirname(os.path.abspath(cache_path)), exist_ok=True)
    tmp = cache_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, indent=2, sort_keys=True)
    os.replace(tmp, cache_path)


def run_translation(payload: dict) -> dict:
    t_start = time.time()
    items = payload.get("items", [])
    beam_size = int(payload.get("beamSize", 1))
    batch_size = int(payload.get("batchSize", 64))
    models_dir = payload.get("modelsDir") or os.environ.get("I18N_CT2_MODELS_DIR", "")
    cache_path = payload.get("cachePath") or os.environ.get("I18N_CT2_CACHE_PATH", "")
    threads = int(payload.get("threads", max(1, min(8, os.cpu_count() or 4))))

    if not models_dir or not os.path.isdir(models_dir):
        raise FileNotFoundError(f"CT2 models directory not found: {models_dir!r}")

    cache = load_cache(cache_path)
    out_translations: Dict[str, Dict[str, str]] = {}

    # Deduplicate requested texts and track needed locales per text
    needed_by_text: Dict[str, set] = {}
    for item in items:
        text = item["text"]
        locs = item.get("locales") or TARGET_LOCALES
        if text not in needed_by_text:
            needed_by_text[text] = set()
        for loc in locs:
            if loc in TARGET_LOCALES:
                needed_by_text[text].add(loc)

    # Populate from cache first
    cache_hits = 0
    need_en: List[str] = []
    for text, locs in needed_by_text.items():
        cached_row = cache.get(text, {})
        if not isinstance(cached_row, dict):
            cached_row = {}
        out_row: Dict[str, str] = {}
        for loc in locs:
            val = cached_row.get(loc)
            if isinstance(val, str) and val.strip() and not is_suspect_output(loc, text, val):
                out_row[loc] = val
                cache_hits += 1
        out_translations[text] = out_row
        # We need English if en-US is missing OR any pivot locale is missing and en-US isn't cached
        missing_locs = [l for l in locs if l not in out_row]
        if missing_locs:
            en_val = out_row.get("en-US") or cached_row.get("en-US")
            if not (isinstance(en_val, str) and en_val.strip() and not is_suspect_output("en-US", text, en_val)):
                need_en.append(text)

    stats = {
        "totalUniqueTexts": len(needed_by_text),
        "cacheHits": cache_hits,
        "translatedCounts": {},
        "timingsSec": {},
    }

    # Pre-protect placeholders for all texts that need any translation
    protected_map: Dict[str, Tuple[str, List[Tuple[str, str]]]] = {}
    for text in needed_by_text:
        protected_map[text] = protect_placeholders(text)

    # Step 1: zh -> en
    if need_en:
        t0 = time.time()
        m_dir, sp_path, add_eos = find_model_pair(models_dir, "zh_en")
        sp = spm.SentencePieceProcessor(model_file=sp_path)
        tr = ctranslate2.Translator(
            m_dir, device="cpu", compute_type="int8", intra_threads=threads, inter_threads=1
        )
        src_inputs: List[str] = []
        added_zh_period: List[bool] = []
        for t in need_en:
            prot = protected_map[t][0]
            if prot and not prot.endswith(("。", "！", "？", ".", "!", "?", "：", ":")):
                src_inputs.append(prot + "。")
                added_zh_period.append(True)
            else:
                src_inputs.append(prot)
                added_zh_period.append(False)
        raw_en = translate_lines_batch(tr, sp, src_inputs, beam_size=beam_size, batch_size=batch_size, add_eos=add_eos)
        en_results: Dict[str, str] = {}
        suspect_en: List[str] = []
        for orig_zh, en_out, stripped_p in zip(need_en, raw_en, added_zh_period):
            restored = clean_output(restore_placeholders(en_out, protected_map[orig_zh][1]), "en-US")
            if stripped_p and restored.endswith(".") and not restored.endswith("..."):
                restored = restored[:-1].strip()
            if is_suspect_output("en-US", orig_zh, restored):
                suspect_en.append(orig_zh)
            en_results[orig_zh] = restored

        # Retry suspect zh->en outputs (Argos GNOME hallucinations, missing placeholders, CJK leakage)
        zh_retry_strategies = [
            ("toggle_period", lambda p: p.rstrip("。") if p.endswith("。") else p, None),
            ("op_prefix", lambda p: "操作：" + p, r"^(?:Operation|Action|Operate|Process|Step|Task)\s*[:：]\s*"),
            ("tip_prefix", lambda p: "提示：" + p, r"^(?:Tip|Hint|Note|Prompt|Clip|Notice|Info|Message)\s*[:：]\s*"),
            ("content_prefix", lambda p: "内容：" + p, r"^(?:Content|Text|Body|Item|Details?)\s*[:：]\s*"),
        ]
        for _strat_name, fmt_fn, strip_pat in zh_retry_strategies:
            if not suspect_en:
                break
            retry_inputs = [fmt_fn(protected_map[z][0]) for z in suspect_en]
            retry_raw = translate_lines_batch(tr, sp, retry_inputs, beam_size=max(beam_size, 2), batch_size=batch_size, add_eos=add_eos)
            still_suspect: List[str] = []
            for orig_zh, en_out in zip(suspect_en, retry_raw):
                cand = clean_output(restore_placeholders(en_out, protected_map[orig_zh][1]), "en-US")
                if strip_pat:
                    cand = _strip_prefix_en(cand, strip_pat)
                if not orig_zh.endswith(("。", ".")) and cand.endswith(".") and not cand.endswith("..."):
                    cand = cand[:-1].strip()
                if not is_suspect_output("en-US", orig_zh, cand):
                    en_results[orig_zh] = cand
                else:
                    still_suspect.append(orig_zh)
            suspect_en = still_suspect

        for orig_zh in need_en:
            restored = en_results.get(orig_zh, "")
            if not restored:
                restored = orig_zh
            if not is_suspect_output("en-US", orig_zh, restored):
                cache.setdefault(orig_zh, {})["en-US"] = restored
            if "en-US" in needed_by_text[orig_zh]:
                out_translations[orig_zh]["en-US"] = restored
        del tr
        stats["translatedCounts"]["en-US"] = len(need_en)
        stats["timingsSec"]["zh_en"] = round(time.time() - t0, 2)
        save_cache(cache_path, cache)

    # Step 2: en -> fr, de, ja, ko
    for loc in ["fr-FR", "de-DE", "ja-JP", "ko-KR"]:
        slug = LOCALE_TO_PAIR[loc]
        need_loc = [
            text for text, locs in needed_by_text.items()
            if loc in locs and loc not in out_translations[text]
        ]
        if not need_loc:
            continue
        t0 = time.time()
        m_dir, sp_path, add_eos = find_model_pair(models_dir, slug)
        sp = spm.SentencePieceProcessor(model_file=sp_path)
        tr = ctranslate2.Translator(
            m_dir, device="cpu", compute_type="int8", intra_threads=threads, inter_threads=1
        )
        en_inputs: List[str] = []
        en_ph_maps: List[List[Tuple[str, str]]] = []
        added_en_period: List[bool] = []
        for orig_zh in need_loc:
            en_text = out_translations[orig_zh].get("en-US") or cache.get(orig_zh, {}).get("en-US") or orig_zh
            prot_en, ph_map = protect_placeholders(en_text)
            if loc in ("ko-KR", "ja-JP") and prot_en and len(prot_en.split()) <= 5 and not prot_en.endswith((".", "!", "?", ":")):
                words = [w if w.startswith("ZXQPH") or w.isupper() else w.lower() for w in prot_en.split()]
                en_inputs.append(" ".join(words) + ".")
                added_en_period.append(True)
            else:
                en_inputs.append(prot_en)
                added_en_period.append(False)
            en_ph_maps.append(ph_map)
        raw_tgt = translate_lines_batch(tr, sp, en_inputs, beam_size=beam_size, batch_size=batch_size, add_eos=add_eos)
        tgt_results: Dict[str, str] = {}
        en_meta: Dict[str, Tuple[str, str, List[Tuple[str, str]], bool]] = {}
        suspect_tgt: List[str] = []
        for orig_zh, tgt_out, ph_map, stripped_p in zip(need_loc, raw_tgt, en_ph_maps, added_en_period):
            en_text = out_translations[orig_zh].get("en-US") or cache.get(orig_zh, {}).get("en-US") or orig_zh
            prot_en, _ = protect_placeholders(en_text)
            en_meta[orig_zh] = (en_text, prot_en, ph_map, stripped_p)
            restored = clean_output(restore_placeholders(tgt_out, ph_map), loc)
            if stripped_p and not orig_zh.endswith(("。", ".")):
                if restored.endswith(".") and not restored.endswith("..."):
                    restored = restored[:-1].strip()
                elif restored.endswith("。"):
                    restored = restored[:-1].strip()
            if is_suspect_output(loc, orig_zh, restored):
                suspect_tgt.append(orig_zh)
            tgt_results[orig_zh] = restored

        # Retry suspect en->target outputs (e.g., ko-KR '지원하다'/'제품정보' hallucinations)
        tgt_retry_strategies = [
            ("raw_case", lambda prot_en, stripped_p: prot_en if stripped_p else (prot_en + "." if not prot_en.endswith((".", "!", "?", ":")) else prot_en), False),
            ("status_prefix", lambda prot_en, _sp: "Status: " + prot_en, True),
            ("item_prefix", lambda prot_en, _sp: "Item: " + prot_en, True),
        ]
        for _strat_name, fmt_fn, strip_colon in tgt_retry_strategies:
            if not suspect_tgt:
                break
            retry_inputs = [fmt_fn(en_meta[z][1], en_meta[z][3]) for z in suspect_tgt]
            retry_raw = translate_lines_batch(tr, sp, retry_inputs, beam_size=max(beam_size, 2), batch_size=batch_size, add_eos=add_eos)
            still_suspect: List[str] = []
            for orig_zh, tgt_out in zip(suspect_tgt, retry_raw):
                en_text, _prot_en, ph_map, _sp = en_meta[orig_zh]
                cand = clean_output(restore_placeholders(tgt_out, ph_map), loc)
                if strip_colon:
                    cand = _strip_colon_prefix(cand)
                if not orig_zh.endswith(("。", ".")):
                    if cand.endswith(".") and not cand.endswith("..."):
                        cand = cand[:-1].strip()
                    elif cand.endswith("。"):
                        cand = cand[:-1].strip()
                if not is_suspect_output(loc, orig_zh, cand):
                    tgt_results[orig_zh] = cand
                else:
                    still_suspect.append(orig_zh)
            suspect_tgt = still_suspect

        for orig_zh in need_loc:
            restored = tgt_results.get(orig_zh, "")
            en_fallback = en_meta[orig_zh][0]
            if is_suspect_output(loc, orig_zh, restored) and not is_suspect_output(loc, orig_zh, en_fallback):
                restored = en_fallback
            if not is_suspect_output(loc, orig_zh, restored):
                cache.setdefault(orig_zh, {})[loc] = restored
            out_translations[orig_zh][loc] = restored
        del tr
        stats["translatedCounts"][loc] = len(need_loc)
        stats["timingsSec"][slug] = round(time.time() - t0, 2)
        save_cache(cache_path, cache)

    stats["totalSec"] = round(time.time() - t_start, 2)
    return {"ok": True, "translations": out_translations, "stats": stats}


def main() -> int:
    ap = argparse.ArgumentParser(description="Offline CT2 + Argos batch translator")
    ap.add_argument("--input", default="", help="Input JSON path (default: stdin)")
    ap.add_argument("--output", default="", help="Output JSON path (default: stdout)")
    ap.add_argument("--models-dir", default="", help="Override Argos models dir")
    ap.add_argument("--cache", default="", help="Override incremental cache JSON path")
    ap.add_argument("--beam-size", type=int, default=0, help="Override beam size")
    ap.add_argument("--batch-size", type=int, default=0, help="Override batch size")
    args = ap.parse_args()

    if args.input:
        with open(args.input, "r", encoding="utf-8") as f:
            payload = json.load(f)
    else:
        payload = json.load(sys.stdin)

    if args.models_dir:
        payload["modelsDir"] = args.models_dir
    if args.cache:
        payload["cachePath"] = args.cache
    if args.beam_size > 0:
        payload["beamSize"] = args.beam_size
    if args.batch_size > 0:
        payload["batchSize"] = args.batch_size

    result = run_translation(payload)
    text_out = json.dumps(result, ensure_ascii=False)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as f:
            f.write(text_out)
    else:
        sys.stdout.write(text_out + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
