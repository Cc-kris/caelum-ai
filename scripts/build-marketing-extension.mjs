import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const extDir = path.join(repoRoot, "extensions", "caelum-marketing-assistant");
const outZip = path.join(
  repoRoot,
  "backend",
  "internal",
  "handler",
  "assets",
  "caelum-marketing-assistant.zip"
);

const BRAND_FORBIDDEN_RE = /meiye|美业/i;
const TEXT_EXTENSIONS = new Set([
  ".json",
  ".js",
  ".mjs",
  ".cjs",
  ".html",
  ".css",
  ".md",
  ".txt",
  ".svg",
  ".xml",
  ".yaml",
  ".yml",
]);
const IGNORED_NAMES = new Set([".DS_Store", "Thumbs.db", ".gitkeep"]);

// Fixed DOS timestamp: 2026-01-01 00:00:00 (ensures reproducible ZIP output across machines)
const FIXED_DOS_TIME = 0;
const FIXED_DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function collectFiles(rootDir, currentDir = rootDir, results = []) {
  const entries = readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_NAMES.has(entry.name)) continue;
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(rootDir, absPath, results);
    } else if (entry.isFile()) {
      const relPath = path.relative(rootDir, absPath).split(path.sep).join("/");
      results.push({ absPath, relPath });
    }
  }
  return results;
}

function scanBrandingViolations(files) {
  const violations = [];
  for (const file of files) {
    if (BRAND_FORBIDDEN_RE.test(file.relPath)) {
      violations.push({ file: file.relPath, line: 0, match: "filename" });
    }
    const ext = path.extname(file.relPath).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const text = readFileSync(file.absPath, "utf8");
    const lines = text.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const match = lines[idx].match(BRAND_FORBIDDEN_RE);
      if (match) {
        violations.push({ file: file.relPath, line: idx + 1, match: match[0] });
      }
    }
  }
  return violations;
}

function validateManifest(filesSet) {
  if (!filesSet.has("manifest.json")) {
    throw new Error("Missing manifest.json in extensions/caelum-marketing-assistant/");
  }
  const manifestPath = path.join(extDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.manifest_version !== 3) {
    throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
  }
  const requiredPaths = [
    manifest.action?.default_popup,
    manifest.side_panel?.default_path,
    manifest.background?.service_worker,
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
  ].filter(Boolean);
  for (const ref of requiredPaths) {
    const normalized = String(ref).split(path.sep).join("/");
    if (!filesSet.has(normalized)) {
      throw new Error(`manifest.json references missing file: ${normalized}`);
    }
  }
  return manifest;
}

function buildDeterministicZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  let totalRawBytes = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.relPath, "utf8");
    const rawData = readFileSync(file.absPath);
    const compressed = deflateRawSync(rawData, { level: 9 });
    const useDeflate = compressed.length < rawData.length;
    const payload = useDeflate ? compressed : rawData;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(rawData);

    totalRawBytes += rawData.length;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(0x0314, 4); // Unix + ZIP 2.0
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12);
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attrs
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attrs (-rw-r--r--)
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir disk
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return {
    zipBuffer: Buffer.concat([...localParts, centralDirBuf, eocd]),
    totalRawBytes,
  };
}

function main() {
  if (!statSync(extDir).isDirectory()) {
    throw new Error(`Extension directory not found: ${extDir}`);
  }

  const files = collectFiles(extDir).sort((a, b) =>
    a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0
  );
  if (files.length === 0) {
    throw new Error("No files found in extension directory");
  }

  const violations = scanBrandingViolations(files);
  if (violations.length > 0) {
    console.error(`[build-marketing-extension] FAILED brand scan (${violations.length} violation(s)):`);
    for (const v of violations) {
      const loc = v.line > 0 ? `${v.file}:${v.line}` : v.file;
      console.error(`  - ${loc} matched "${v.match}"`);
    }
    process.exit(1);
  }

  const filesSet = new Set(files.map((f) => f.relPath));
  const manifest = validateManifest(filesSet);

  const { zipBuffer, totalRawBytes } = buildDeterministicZip(files);
  mkdirSync(path.dirname(outZip), { recursive: true });
  writeFileSync(outZip, zipBuffer);

  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");
  const relOut = path.relative(repoRoot, outZip).split(path.sep).join("/");
  console.log(
    `[build-marketing-extension] OK name="${manifest.name}" version=${manifest.version} files=${files.length} rawBytes=${totalRawBytes} zipBytes=${zipBuffer.length} violations=0 output=${relOut}`
  );
  console.log(`sha256=${sha256}`);
}

main();
