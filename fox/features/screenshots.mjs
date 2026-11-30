// Screenshots: freeze the page, pick an area or the full page, then copy or save it.
import { safeFileName, uniqueSavePath } from "../downloads.mjs";
import { ClipboardItem, app, clipboard, dialog, ipcMain, nativeImage } from "electron";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";

import { ctx } from "../app-context.mjs";

/* Screenshots */
const MAX_SHOT_HEIGHT = 16_000;

const MAX_SHOT_BYTES = 120 * 1024 * 1024;

export async function startScreenshot() {
  const view = ctx.tabManager.getActiveView();
  const url = view?.webContents.getURL() ?? "";
  if (!view || !url || (url.startsWith("file:") && url.includes("/fox/ui/newtab"))) {
    ctx.toast("Open a page to take a screenshot");
    return false;
  }
  const image = await view.webContents.capturePage();
  if (image.isEmpty()) {
    ctx.toast("This page can't be captured");
    return false;
  }
  ctx.fox.uiView.webContents.focus();
  ctx.fox.uiView.webContents.send("fox:screenshot:start", { image: image.toDataURL(), bounds: view.getBounds() });
  return true;
}

// The whole scrolling page, captured through Chromium's DevTools protocol like Chrome's "Capture full size screenshot".
async function captureFullPage() {
  const contents = ctx.tabManager.getActiveView()?.webContents;
  if (!contents) throw new Error("Open a page first.");
  const debug = contents.debugger;
  const alreadyAttached = debug.isAttached();
  if (!alreadyAttached) {
    try {
      debug.attach("1.3");
    } catch {
      throw new Error("Close Developer Tools for this page, then try again.");
    }
  }
  try {
    const metrics = await debug.sendCommand("Page.getLayoutMetrics");
    const size = metrics.cssContentSize ?? metrics.contentSize;
    const width = Math.ceil(size.width);
    const height = Math.ceil(Math.min(size.height, MAX_SHOT_HEIGHT));
    const { data } = await debug.sendCommand("Page.captureScreenshot", {
      format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 }
    });
    return { image: `data:image/png;base64,${data}`, cropped: size.height > MAX_SHOT_HEIGHT };
  } finally {
    if (!alreadyAttached) {
      try { debug.detach(); } catch { /* already gone */ }
    }
  }
}

function imageFromDataUrl(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,") || dataUrl.length > MAX_SHOT_BYTES) {
    throw new Error("That isn't a screenshot.");
  }
  const image = nativeImage.createFromDataURL(dataUrl);
  if (image.isEmpty()) throw new Error("The screenshot is empty.");
  return image;
}

async function saveScreenshot(dataUrl, saveAs) {
  const image = imageFromDataUrl(dataUrl);
  const at = new Date();
  const pad = value => String(value).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} at ${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`;
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === ctx.tabManager.getState().activeTabId);
  const site = (() => { try { return new URL(tab?.url).hostname.replace(/^www\./u, ""); } catch { return ""; } })();
  const name = safeFileName(`Squelch screenshot ${site ? `${site} ` : ""}${stamp}.png`);
  let target = uniqueSavePath(app.getPath("downloads"), name, existsSync);
  if (saveAs) {
    const picked = await dialog.showSaveDialog(ctx.fox.window, { title: "Save screenshot", defaultPath: target, filters: [{ name: "PNG image", extensions: ["png"] }] });
    if (picked.canceled || !picked.filePath) return { cancelled: true };
    target = picked.filePath;
  }
  await writeFile(target, image.toPNG());
  return { name: basename(target), path: target };
}

export function registerScreenshots() {
  const shotAction = (channel, run) => ipcMain.handle(channel, async (event, input) => {
    if (!ctx.fromUi(event)) return { ok: false, error: "Not permitted." };
    try {
      return { ok: true, ...((await run(input)) ?? {}) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  shotAction("fox:screenshot:full", () => captureFullPage());
  shotAction("fox:screenshot:copy", async dataUrl => {
    const png = imageFromDataUrl(dataUrl).toPNG();
    await clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]);
  });
  shotAction("fox:screenshot:save", ({ dataUrl, saveAs } = {}) => saveScreenshot(dataUrl, saveAs === true));
}
