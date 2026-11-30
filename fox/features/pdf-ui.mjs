// PDFs open in Squelch's PDF editor: Mozilla's pdf.js viewer (vendor/pdfjs) with highlighting,
// drawing, text boxes, comments, images, signatures and form filling. Squelch fetches the file with the
// tab's own session (so sign-ins still apply) and hands the bytes to the viewer; the viewer's Save
// button saves a copy with your edits through Squelch's download manager.
import { MAX_PDF_BYTES, isPdfResponse, pdfFileName, pdfUrlFromViewer, viewerUrl } from "../pdf.mjs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ctx } from "../app-context.mjs";

const CHUNK = 3_000_000;
export const PDF_VIEWER = () => pathToFileURL(join(ctx.here, "vendor", "pdfjs", "web", "viewer.html")).href;
const watched = new WeakSet();
const names = new Map(); // pdf url -> file name from Content-Disposition
const opening = new Set(); // "contents id|url" of loads being turned into the editor

// For the load-error handler: this failed load is a PDF turning into the editor.
export const isOpeningPdf = (contents, url) => opening.has(`${contents.id}|${url}`);

export const isPdfViewer = address => typeof address === "string" && address.startsWith(PDF_VIEWER());

// webRequest.onHeadersReceived: a page load that turned out to be a PDF opens in the editor instead.
export function interceptPdf(details, pdfEditorOn) {

  if (!pdfEditorOn || details.resourceType !== "mainFrame") return false;
  const contents = details.webContents;
  const tabId = contents && ctx.tabManager?.getTabIdForWebContents(contents);
  if (!tabId || !isPdfResponse(details)) return false;
  const disposition = Object.entries(details.responseHeaders ?? {}).find(([key]) => key.toLowerCase() === "content-disposition")?.[1];
  names.set(details.url, pdfFileName(details.url, Array.isArray(disposition) ? disposition[0] : disposition ?? ""));
  // The cancelled load isn't an error page; the editor opens in its place.
  const key = `${contents.id}|${details.url}`;
  opening.add(key);
  setTimeout(() => opening.delete(key), 5000);
  setImmediate(() => openInEditor(contents, tabId, details.url));
  return true;
}

function openInEditor(contents, tabId, url) {
  if (contents.isDestroyed()) return;
  watchPdfTab(contents);
  ctx.tabManager.showUrl?.(tabId, url);
  if (!ctx.isPrivateTab?.(tabId)) ctx.historyStore?.record(url, names.get(url)?.replace(/\.pdf$/iu, "") ?? "");
  void contents.loadURL(viewerUrl(PDF_VIEWER(), url));
}

async function deliver(contents) {
  const url = pdfUrlFromViewer(PDF_VIEWER(), contents.getURL());
  if (!url) return;
  const tabId = ctx.tabManager.getTabIdForWebContents(contents);
  if (tabId) ctx.tabManager.showUrl?.(tabId, url);
  try {
    const response = await contents.session.fetch(url, { credentials: "include", headers: { Accept: "application/pdf,*/*" } });
    if (!response.ok) throw new Error(`The site answered ${response.status}.`);
    if (Number(response.headers.get("content-length")) > MAX_PDF_BYTES) throw new Error("This PDF is too large to open in Squelch's editor.");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_PDF_BYTES) throw new Error("This PDF is too large to open in Squelch's editor.");
    if (contents.isDestroyed() || pdfUrlFromViewer(PDF_VIEWER(), contents.getURL()) !== url) return;
    const base64 = bytes.toString("base64");
    await contents.executeJavaScript("window.__foxPdfChunks = []; 0");
    for (let index = 0; index < base64.length; index += CHUNK) {
      await contents.executeJavaScript(`window.__foxPdfChunks.push(${JSON.stringify(base64.slice(index, index + CHUNK))}); 0`);
    }
    const name = names.get(url) ?? pdfFileName(url, response.headers.get("content-disposition") ?? "");
    await contents.executeJavaScript(`window.foxOpenPdf(${JSON.stringify(name)})`);
  } catch (error) {
    if (!contents.isDestroyed()) ctx.toast?.(`Couldn't open the PDF: ${String(error?.message ?? error).slice(0, 160)}`);
  }
}

// Every time the viewer loads in this tab (first open, reload, back/forward) it gets its document.
export function watchPdfTab(contents) {
  if (watched.has(contents)) return;
  watched.add(contents);
  contents.on("did-finish-load", () => {
    if (isPdfViewer(contents.getURL())) void deliver(contents);
  });
}
