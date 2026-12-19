# Automatic UI translation catalogs

This repository extracts eligible Simplified-Chinese UI copy during the Vite build and stores it in flat JSON catalogs. The runtime uses the shared i18next instance and exact keys of the form `auto.<source text>`; periods and colons in source text are not path/namespace separators. Missing or blank translations fall back to the source text. The catalogs are not a substitute for human translation review.

## Install JavaScript dependencies

Use the repository's Bun toolchain and lockfile:

```sh
bun install --frozen-lockfile
```

The build plugin directly depends on `@babel/parser`, `@babel/traverse`, and `magic-string`; these are declared in `devDependencies` and `bun.lock`. Vite is also a direct development dependency.

## Synchronize catalogs

From `web/`:

```sh
bun run i18n:sync -- --provider none --allow-incomplete
```

`--provider none` is useful for extraction/catalog synchronization without invoking a translator; `--allow-incomplete` produces skeleton catalogs and is **not** a translation-completeness check. By default, `bun run i18n:sync` runs in incremental mode (`I18N_PROVIDER=auto`, preserving existing curated translations and only translating new/missing entries). The build's `prebuild` hook runs incremental synchronization so newly added UI strings are picked up without overwriting human-reviewed entries. For release validation, run the strict check separately:

```sh
bun run i18n:check
```

### Failure policy

`i18n:check` exits with a non-zero status and blocks release validation when any required locale has:

- missing or malformed JSON catalog files;
- missing keys (`missingKeys`) or empty/whitespace-only values (`emptyKeys`);
- `zh-CN` values that do not match the extracted source text (`zhMismatchKeys`);
- untranslated Simplified-Chinese copy in non-`zh-CN`/`ja-JP` locales (`fakeCopyKeys`);
- mismatched or translated interpolation placeholders such as `{{var}}`, `{var}`, or `%s`/`%d` (`placeholderMismatchKeys`).

Do not bypass `i18n:check` to claim catalogs are complete.

### Curated glossary & preservation

`scripts/i18n-auto/glossary.json` holds human-curated 5-locale translations (L1 source of truth). During `i18n:sync`, glossary entries and existing valid non-empty translations in `src/i18n/messages/generated/` are preserved and never overwritten by machine translation, and placeholders are validated before accepting any new MT output. Review machine-generated additions before accepting them; machine output is not human-reviewed by default.

## Offline CTranslate2 setup

The `auto` provider tries the local CTranslate2 (CT2) translator first, then a local Ollama service for any remaining entries. CT2 performs CPU inference and does not send source strings to a remote service. Python is not installed by Bun; install a compatible local Python distribution, create an isolated environment, and install the two Python runtime packages used by the wrapper:

```sh
python3 -m venv /path/to/ct2-venv
/path/to/ct2-venv/bin/python -m pip install ctranslate2 sentencepiece
```

The model root must contain these five Argos/CT2 model-pair directories:

```text
argos-models/
  zh_en/
  en_fr/
  en_de/
  en_ja/
  en_ko/
```

Each pair must include a `model.bin` and `sentencepiece.model` somewhere below its directory. The repository does not download or install these model assets; provide compatible local Argos/CT2 model files yourself. The Argos archive/model layout must be compatible with the wrapper. If a pair is absent or incomplete, that locale cannot be translated by CT2.

Configure paths explicitly for a portable setup; do not rely on a worker-machine path. Set `I18N_CT2_PYTHON` and `I18N_CT2_MODELS_DIR`, or pass `--ct2-python` and `--ct2-models-dir`. The script also checks project-local `.i18n-ct2/venv/bin/python` and `.i18n-ct2/argos-models` defaults. On Windows use `.i18n-ct2/venv/Scripts/python.exe` or set `I18N_CT2_PYTHON` to that path. The incremental cache defaults to `ct2-cache.json` next to the chosen model directory; override it with `I18N_CT2_CACHE_PATH` or `--ct2-cache`. Cache files contain translated source strings; keep them local and out of version control.

Example:

```sh
export I18N_PROVIDER=ct2
export I18N_CT2_PYTHON="$HOME/.local/share/caelum/ct2-venv/bin/python"
export I18N_CT2_MODELS_DIR="$HOME/.local/share/caelum/argos-models"
export I18N_CT2_CACHE_PATH="$HOME/.cache/caelum/i18n-ct2-cache.json"
export I18N_CT2_BEAM_SIZE=2
bun run i18n:sync -- --provider ct2
```

The supported CT2 locales are Chinese→English, then English→French, German, Japanese, and Korean. The configured models must exist locally for those pairs. The cache is incremental; rerunning after source changes processes only missing translations and reuses prior cache values.

## Optional local Ollama fallback

Ollama is optional and only contacted when the selected provider enables it (`auto` or `ollama`). The synchronizer refuses non-loopback Ollama endpoints so project text is not sent to a remote host. It uses the first locally installed model unless `I18N_OLLAMA_MODEL` or `--model` selects one.

```sh
export I18N_PROVIDER=ollama
export I18N_OLLAMA_URL=http://127.0.0.1:11434
export I18N_OLLAMA_MODEL=your-installed-model
bun run i18n:sync -- --provider ollama
```

`I18N_OLLAMA_BATCH_SIZE` (or `--batch-size`) controls batch size. An empty local model inventory does not generate translations; the synchronizer reports the problem and preserves incomplete entries.

## Add a supported locale

Adding a UI locale requires updating the full catalog/runtime path, not only the selector:

1. Add its code and display labels in `src/i18n/locales.ts` (`SUPPORTED_LOCALES`, which defines `AppLocale`).
2. Add/import the core catalog in `src/i18n/messages/<locale>.ts` and include it in `CORE_CATALOGS` in `src/i18n/index.ts`.
3. Add the generated `src/i18n/messages/generated/<locale>.json` catalog and register its import in `src/i18n/generated-auto/runtime.ts`.
4. Update locale lists and validation expectations in `scripts/i18n-auto/sync-messages.ts` and `scripts/i18n-auto/check-messages.ts` (the synchronizer currently has a separate target-locale list).
5. If machine translation is required, add the corresponding source/target model pair mapping in `scripts/i18n-auto/ct2-translate.py` and verify the model layout. The current pipeline supports zh-CN→en-US and en-US→fr-FR/de-DE/ja-JP/ko-KR; other directions are not implied.
6. Add catalog coverage tests and run `bun run i18n:sync`, `bun run i18n:check`, typecheck, tests, and a production build.

## Maintain the extractor whitelist

The whitelist and default excluded paths live in `scripts/i18n-auto/extract.ts`, in `DEFAULT_WHITELIST`. Update this object rather than adding a second extraction rule. For example, to protect an exact UI phrase or permit an additional attribute:

```ts
manualSkipTexts: ["固定したくない原文"],
translatableAttrs: [..., "aria-description", "data-help"],
exclude: [..., "src/vendor/**"],
```

`manualIncludeTexts` is the complementary exact-text override. Keep attribute additions limited to user-visible UI labels; `dataFields` and `nonUiCallees` protect program/data semantics and should not be broadened casually. Exclude patterns are project-relative glob-like paths (for example `src/i18n/**` or `**/*.test.tsx`). Add positive and negative extractor tests for every whitelist change, then inspect the extracted key diff and confirm build-time transform uses the same rules.

The default translatable attributes are `aria-label`, `aria-description`, `placeholder`, `title`, `alt`, `label`, `description`, `tooltip`, and `hint`. The extractor protects program/data values and non-Chinese text. Review key-set diffs when its behavior changes.

Before accepting machine-generated output, check each locale for meaning, product terminology, placeholders/URLs, numeric values, CJK/native-script coverage, and control or model artifacts (for example `▁`, `<unk>`, or leaked markup). Keep suspect entries blank/source-language-fallback until reviewed; do not treat a successful generation command as translation approval. Run the project's UI regression and browser checks for visible strings after catalogs change.

## Build and checks

```sh
bun run i18n:check
bun run typecheck
bun run lint
bun test
bun run build
```

`bun run build` executes `prebuild` first, so inspect its sync output and then verify the strict catalog check independently. A successful build only proves the code bundles; it does not establish translation quality or completeness.
