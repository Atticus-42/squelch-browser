// "Save image" and "Save image as JPG/PNG" from the right-click menu; with "Always save images as
// JPG" on (the default), WebP/AVIF/PNG photos arrive as .jpg. See ../images.mjs.
import { IMAGE_FORMATS, MAX_IMAGE_BYTES, dataUrlBytes, imageFileName, sniffImage, targetFormat } from "../images.mjs";
import { BrowserWindow } from "electron";

import { ctx } from "../app-context.mjs";
import { createIdleCloser } from "../idle-timer.mjs";

let converter = null;
let converting = 0;
// The hidden window is only needed in bursts, so it goes away after 15 s without a conversion.
const idle = createIdleCloser({ ms: 15_000, close: () => {
  if (converting > 0) { idle.touch(); return; }
  if (converter && !converter.isDestroyed()) converter.destroy();
  converter = null;
} });

// A hidden page that decodes any image Chromium can show and re-encodes it through a canvas.
async function converterPage() {
  if (converter && !converter.isDestroyed()) return converter.webContents;
  converter = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { sandbox: true, contextIsolation: true, javascript: true, offscreen: true } });
  await converter.webContents.loadURL("data:text/html,<meta charset=utf-8><title>Squelch image converter</title>");
  return converter.webContents;
}

export async function convertImage(bytes, sourceFormat, target) {
  converting++;
  try { return await convertWith(await converterPage(), bytes, sourceFormat, target); } finally { converting--; idle.touch(); }
}

async function convertWith(page, bytes, sourceFormat, target) {
  const sourceType = IMAGE_FORMATS[sourceFormat]?.type ?? "image/png";
  const targetType = IMAGE_FORMATS[target].type;
  const script = `(async () => {
    const image = new Image();
    image.src = ${JSON.stringify(`data:${sourceType};base64,${Buffer.from(bytes).toString("base64")}`)};
    await image.decode();
    const width = image.naturalWidth || 1024, height = image.naturalHeight || 1024;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    // JPG has no transparency: transparent parts become white, as in Paint and "Save image as Type".
    if (${JSON.stringify(targetType)} === "image/jpeg") { context.fillStyle = "#fff"; context.fillRect(0, 0, width, height); }
    context.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL(${JSON.stringify(targetType)}, 0.92);
  })()`;
  const dataUrl = await page.executeJavaScript(script);
  const decoded = dataUrlBytes(dataUrl);
  if (!decoded?.bytes.length) throw new Error("The image couldn't be converted.");
  return decoded.bytes;
}

async function imageBytes(contents, url) {
  const inline = dataUrlBytes(url);
  if (inline) return inline;
  const response = await contents.session.fetch(url, { credentials: "include", headers: { Referer: contents.getURL(), Accept: "image/avif,image/webp,image/*,*/*;q=0.8" } });
  if (!response.ok) throw new Error(`The site answered ${response.status}.`);
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) throw new Error("That image is too large.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("That image is too large.");
  return { bytes, type: response.headers.get("content-type") ?? "" };
}

// format: "auto" (follows the setting), "jpg", "png" or "original".
export async function saveImage(contents, url, format = "auto") {
  if (typeof url !== "string" || !/^(https?:|data:image\/)/u.test(url)) {
    // blob: and other page-only images: let Chromium save them as they are.
    contents.downloadURL(url);
    return;
  }
  try {
    const { bytes, type } = await imageBytes(contents, url);
    const source = sniffImage(bytes, type);
    if (!source) throw new Error("That isn't an image Squelch can save.");
    const settings = await ctx.settingsStore.load();
    const target = targetFormat(format, source, { alwaysJpeg: ctx.uiPrefs(settings).alwaysJpeg });
    const finalFormat = target === "original" ? source : target;
    const output = finalFormat === source ? bytes : await convertImage(bytes, source, finalFormat);
    const tabId = ctx.tabManager.getTabIdForWebContents(contents);
    const saved = await ctx.downloadManager.saveBytes({
      url: url.startsWith("data:") ? contents.getURL() : url,
      fileName: imageFileName(url.startsWith("data:") ? "" : url, IMAGE_FORMATS[finalFormat].extension),
      bytes: output,
      isPrivate: Boolean(ctx.isPrivateTab?.(tabId))
    });
    ctx.toast?.(`Saved ${saved.fileName}`);
  } catch (error) {
    ctx.toast?.(`Couldn't save the image: ${String(error?.message ?? error).slice(0, 140)}`);
  }
}
