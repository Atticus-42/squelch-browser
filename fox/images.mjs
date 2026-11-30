// Saving images in the format you want ("Save image as Type", the extension people add because
// sites serve WebP and AVIF). Squelch converts in a hidden page with Chromium's own decoders.

export const IMAGE_FORMATS = Object.freeze({
  jpg: { type: "image/jpeg", extension: "jpg" },
  png: { type: "image/png", extension: "png" },
  webp: { type: "image/webp", extension: "webp" },
  gif: { type: "image/gif", extension: "gif" },
  avif: { type: "image/avif", extension: "avif" },
  bmp: { type: "image/bmp", extension: "bmp" },
  svg: { type: "image/svg+xml", extension: "svg" },
  ico: { type: "image/x-icon", extension: "ico" }
});
export const MAX_IMAGE_BYTES = 80 * 1024 * 1024;

// What the bytes really are (servers often send the wrong Content-Type).
export function sniffImage(bytes, contentType = "") {
  const b = Buffer.from(bytes ?? []);
  const text = b.subarray(0, 256).toString("latin1");
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) return "gif";
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "webp";
  if (text.slice(4, 8) === "ftyp" && /avi[fs]/u.test(text.slice(8, 32))) return "avif";
  if (text.startsWith("BM")) return "bmp";
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return "ico";
  if (/<svg[\s>]/iu.test(text) || /^\s*<\?xml[^>]*>\s*<svg/iu.test(text)) return "svg";
  const declared = String(contentType).split(";")[0].trim().toLowerCase();
  return Object.entries(IMAGE_FORMATS).find(([, format]) => format.type === declared)?.[0] ?? null;
}

// The format to save in: "auto" follows the always-JPG setting, but animated GIFs stay GIFs.
export function targetFormat(requested, source, { alwaysJpeg = true } = {}) {
  if (requested === "jpg" || requested === "png") return requested;
  if (requested === "original" || !alwaysJpeg) return source ?? "original";
  return source === "gif" ? "gif" : "jpg";
}

// "https://cdn.example/photos/Beach%20Day.webp?w=800" + jpg -> "Beach Day.jpg"
export function imageFileName(url, extension) {
  let base = "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") base = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).at(-1) ?? "");
  } catch {
    base = "";
  }
  base = base.replace(/\.[a-z0-9]{2,5}$/iu, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, "_").trim().slice(0, 120) || "image";
  return `${base}.${extension}`;
}

export function dataUrlBytes(url) {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/su.exec(String(url ?? ""));
  if (!match) return null;
  const body = match[2] ? Buffer.from(match[3], "base64") : Buffer.from(decodeURIComponent(match[3]), "utf8");
  return { bytes: body, type: match[1] || "application/octet-stream" };
}
