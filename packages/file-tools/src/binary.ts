import fs from "node:fs/promises";

const BINARY_CHECK_BYTES = 8192;
const NULL_BYTE = 0x00;

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".ico",
  ".webp",
  ".avif",
  ".tiff",
  ".tif",
  ".mp3",
  ".mp4",
  ".wav",
  ".ogg",
  ".flac",
  ".aac",
  ".m4a",
  ".webm",
  ".avi",
  ".mov",
  ".mkv",
  ".zip",
  ".gz",
  ".tar",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".zst",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".o",
  ".a",
  ".lib",
  ".pyc",
  ".pyo",
  ".class",
  ".wasm",
  ".sqlite",
  ".db",
  ".sqlite3",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".eot",
]);

export function hasBinaryExtension(filePath: string): boolean {
  const dotIdx = filePath.lastIndexOf(".");
  if (dotIdx === -1) return false;
  const ext = filePath.slice(dotIdx).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

export async function isBinaryFile(filePath: string): Promise<boolean> {
  if (hasBinaryExtension(filePath)) return true;

  const handle = await fs.open(filePath, "r");
  try {
    const buf = Buffer.alloc(BINARY_CHECK_BYTES);
    const { bytesRead } = await handle.read(buf, 0, BINARY_CHECK_BYTES, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === NULL_BYTE) return true;
    }
    return false;
  } finally {
    await handle.close();
  }
}
