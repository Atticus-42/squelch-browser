import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const foxDir = fileURLToPath(new URL("../", import.meta.url));

// Channels any page may send on purpose (page tools, site preloads), with the reason. Everything else
// must look at who sent the message before acting on it.
const OPEN_TO_PAGES = new Map([
  ["fox:page-tools:config", "every page's tools ask for their settings before the page runs; the answer is the page's own site settings"]
]);

// The source Squelch ships, without private-only regions (they are reviewed separately).
function shippedSource(path) {
  const lines = readFileSync(path, "utf8").split(/\r?\n/u);
  const kept = [];
  let inPrivate = false;
  for (const line of lines) {
    if (/@private-start/u.test(line)) inPrivate = true;
    // Private lines become blank so reported line numbers still match the file.
    kept.push(inPrivate ? "" : line);
    if (/@private-end/u.test(line)) inPrivate = false;
  }
  return kept.join("\n");
}

// Each ipcMain.handle / ipcMain.on registration with the code that follows it (up to the next registration).
export function registrations(source) {
  const pattern = /ipcMain\.(?:handle|handleOnce|on|once)\(\s*([^,]+),/gu;
  const found = [...source.matchAll(pattern)];
  return found.map((match, index) => {
    const end = Math.min(found[index + 1]?.index ?? source.length, match.index + 900);
    return { channel: match[1].trim(), body: source.slice(match.index, end), line: source.slice(0, match.index).split("\n").length };
  });
}

// A handler checks its sender when it compares event.sender / event.senderFrame, or calls one of the
// sender helpers with the event: fromUi, fromSettings, fromDownloads (any from*), isFromPage, senderIs,
// loginSource (a tab's own top frame), heldPage (Focus's exact held page), trusted (the Shield report window).
export function checksSender(body) {
  const header = /ipcMain\.\w+\(\s*[^,]+,\s*(?:async\s*)?\(?\s*(\w+)/u.exec(body);
  const name = header?.[1];
  if (!name || !/^(?:event|e|ipcEvent)$/u.test(name)) return false;
  return new RegExp(`\\b${name}\\.sender(?:Frame)?\\b|\\b(?:from[A-Z]\\w*|isFromPage|senderIs|loginSource|heldPage|trusted)(?:\\?\\.)?\\(\\s*${name}\\b`, "u").test(body);
}

function sourceFiles() {
  const features = readdirSync(join(foxDir, "features")).filter(name => name.endsWith(".mjs")).map(name => join(foxDir, "features", name));
  return [join(foxDir, "main.mjs"), ...features];
}

test("the scanner tells a guarded handler from an open one", () => {
  assert.equal(checksSender('ipcMain.handle("a", () => browserState());'), false);
  assert.equal(checksSender('ipcMain.handle("a", (_event, id) => tabs.close(id));'), false);
  assert.equal(checksSender('ipcMain.handle("a", async event => { const x = 1; return x; });'), false);
  assert.equal(checksSender('ipcMain.handle("a", event => (fromUi(event) ? browserState() : null));'), true);
  assert.equal(checksSender('ipcMain.handle("a", async (event, id) => { if (event.sender !== win) return; });'), true);
  assert.equal(checksSender('ipcMain.on("a", (event, x) => { if (!isFromPage(event, PAGE)) return; });'), true);
});

test("every IPC handler in the main process checks who sent the message", () => {
  const open = [];
  for (const file of sourceFiles()) {
    for (const item of registrations(shippedSource(file))) {
      const channel = item.channel.replace(/^["'`]|["'`]$/gu, "");
      if (OPEN_TO_PAGES.has(channel)) continue;
      if (!checksSender(item.body)) open.push(`${file.slice(foxDir.length)}:${item.line} ${item.channel}`);
    }
  }
  assert.deepEqual(open, [], `Handlers without a sender check:\n${open.join("\n")}`);
});

test("internal pages are recognised by their exact address, not a substring", () => {
  for (const file of sourceFiles()) {
    const source = shippedSource(file);
    assert.doesNotMatch(source, /senderFrame\??\.url\??\.includes\(/u, `${file}: compare the sender's page address exactly (isFromPage)`);
    assert.doesNotMatch(source, /senderFrame\??\.url\??\.startsWith\(\s*[A-Z_]+_PAGE\(\)\s*\)/u, `${file}: compare the sender's page address exactly (isFromPage)`);
  }
});

test("isFromPage matches the exact page, ignoring its token, and only its top frame", async () => {
  const { isFromPage, senderIs } = await import("../ipc-guard.mjs");
  const page = "file:///C:/Squelch/fox/ui/qr.html";
  const mainFrame = { url: `${page}#token` };
  const event = frame => ({ sender: { mainFrame }, senderFrame: frame });
  assert.equal(isFromPage(event(mainFrame), page), true);
  assert.equal(isFromPage(event({ url: "file:///C:/Users/me/Downloads/ui/qr.html#token" }), page), false);
  assert.equal(isFromPage(event({ url: `${page}x` }), page), false);
  assert.equal(isFromPage({ sender: { mainFrame: { url: "x" } }, senderFrame: { url: page } }, page), false, "a subframe showing the page is not the page");
  assert.equal(isFromPage({ sender: {}, senderFrame: null }, page), false);
  const contents = {};
  assert.equal(senderIs({ sender: contents }, contents), true);
  assert.equal(senderIs({ sender: contents }, null), false);
});

test("only the browser UI can move a tab into its window", () => {
  const source = shippedSource(join(foxDir, "main.mjs"));
  const [handler] = registrations(source).filter(item => item.channel === '"fox:receive-tab"');
  assert.match(handler.body.split("registerTabGroups")[0], /fromUi\(event\)/u, "a page in a tab must not be able to send this");
});
