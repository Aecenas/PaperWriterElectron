const DEFAULT_LIMITS = Object.freeze({
  maxInputBytes: 64 * 1024 * 1024,
  maxTextBytes: 32 * 1024 * 1024,
  maxAssetBytes: 32 * 1024 * 1024,
  maxTotalAssetBytes: 128 * 1024 * 1024,
  maxAssetEntries: 512,
  maxDocxExpandedBytes: 256 * 1024 * 1024,
  maxDocxEntries: 4096,
  maxDocxCompressionRatio: 100,
  maxDocxRenderedHtmlBytes: 48 * 1024 * 1024,
  maxDocxRenderedNodes: 256,
  maxDocxRenderedPngBytes: 2 * 1024 * 1024,
  maxDocxRenderedTotalPngBytes: 16 * 1024 * 1024,
  maxDocxRenderedDimension: 2400,
  maxDocxRenderedPixels: 4_000_000,
});
const MAX_CODE_SOURCE_CHARS = DEFAULT_LIMITS.maxTextBytes;

const SAFE_IMAGE_MIMES = new Set([
  "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp",
]);

function warning(code, message, detail = "") {
  return { code, message, ...(detail ? { detail: String(detail).slice(0, 500) } : {}) };
}

function sniffImageMime(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && /^(?:GIF87a|GIF89a)$/.test(bytes.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (bytes.length >= 2 && bytes.subarray(0, 2).toString("ascii") === "BM") return "image/bmp";
  return "";
}

function extensionForMime(mime) {
  return ({
    "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp",
    "image/bmp": ".bmp",
  })[String(mime || "").toLowerCase()] || ".bin";
}

function decodeImageDataUrl(value, maximumBytes = DEFAULT_LIMITS.maxAssetBytes) {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/\s]*={0,2})$/i.exec(String(value || ""));
  if (!match || !SAFE_IMAGE_MIMES.has(match[1].toLowerCase())) return null;
  const encoded = match[2].replace(/\s/g, "");
  if (Math.floor(encoded.length * 3 / 4) > maximumBytes || encoded.length % 4 === 1) throw new Error("图片超过安全大小上限");
  const buffer = Buffer.from(encoded, "base64");
  const mime = sniffImageMime(buffer);
  if (!mime || mime !== match[1].toLowerCase() || buffer.length > maximumBytes) return null;
  return { buffer, mime };
}

function boundedSemanticText(value, maximum = 10000) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, maximum);
}

module.exports = {
  DEFAULT_LIMITS, MAX_CODE_SOURCE_CHARS, warning, sniffImageMime, extensionForMime,
  decodeImageDataUrl, boundedSemanticText,
};
