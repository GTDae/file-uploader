// The rules an upload must pass, and helpers for showing files.
import path from "node:path";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

// An allow list. Anything not on it is refused. Notably absent: .html, .svg
// and .js, which a browser would run if it were ever shown a stored copy.
export const ALLOWED_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp",
  ".pdf", ".txt", ".md", ".csv", ".json",
  ".zip", ".docx", ".xlsx", ".pptx",
]);

// A browser sends the name however the user's machine had it. Keep the last
// path segment only, drop control characters, and cap the length.
export function cleanFileName(original) {
  // multer reads the name as latin1. Turn it back into UTF-8.
  const utf8 = Buffer.from(String(original ?? ""), "latin1").toString("utf8");
  const base = utf8.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!base || base === "." || base === "..") return "";
  if (base.length <= 200) return base;
  const extension = path.extname(base).slice(0, 20);
  return base.slice(0, 200 - extension.length) + extension;
}

export function isAllowedFile(name) {
  return ALLOWED_EXTENSIONS.has(path.extname(name).toLowerCase());
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// What goes in the Content-Disposition header of a download. The plain
// filename has anything awkward replaced. filename* carries the real name.
export function attachmentHeader(name) {
  const plain = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
