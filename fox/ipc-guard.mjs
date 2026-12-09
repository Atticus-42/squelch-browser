// Who may send an IPC message. Every ipcMain handler must check its sender (fox/test/ipc-senders.test.mjs
// enforces it), because a compromised or hostile page can send any channel name its process knows.

import { pageAddress } from "./url-policy.mjs";

// The message came from the top frame of exactly this page of Squelch's (a file URL), not from a
// page whose address merely contains or starts with it (e.g. a downloaded ".../ui/qr.html").
export function isFromPage(event, pageUrl) {
  const frame = event?.senderFrame;
  if (!frame || !pageUrl) return false;
  const mainFrame = event.sender?.mainFrame;
  if (mainFrame && frame !== mainFrame) return false;
  return pageAddress(frame.url) === pageAddress(pageUrl);
}

// The message came from this exact webContents (the browser UI, the settings window, ...).
export function senderIs(event, contents) {
  return Boolean(contents) && event?.sender === contents;
}
