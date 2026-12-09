import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DEBUG_PORT, MAX_FROM_HOST, checkHostManifest, createMessageReader, debuggerCommandAllowed, debuggerTabId,
  developerSettings, encodeMessage, portFailureMessage, hostCommand, originAllowed, parseRegDefault, registryLookups, setupSnippets,
  validHostName, validPort
} from "../coding-tools.mjs";

const ID = "abcdefghijklmnopabcdefghijklmnop";

test("developer settings are off by default and keep a valid port", () => {
  assert.deepEqual(developerSettings({}), { codingTools: false, port: DEFAULT_DEBUG_PORT, extensionBridges: false });
  assert.deepEqual(developerSettings({ developer: { codingTools: true, port: 40111, extensionBridges: true } }), { codingTools: true, port: 40111, extensionBridges: true });
  assert.equal(developerSettings({ developer: { codingTools: "yes", port: 80 } }).codingTools, false);
  assert.equal(developerSettings({ developer: { port: 80 } }).port, DEFAULT_DEBUG_PORT);
  assert.equal(validPort("9333"), true);
  for (const bad of [1023, 65536, 9222.5, "x", null]) assert.equal(validPort(bad), false, String(bad));
});

test("setup snippets carry the live 127.0.0.1 address and each tool's own flag", () => {
  const snippets = setupSnippets(9333);
  const byId = Object.fromEntries(snippets.map(item => [item.id, item.text]));
  assert.deepEqual(Object.keys(byId), ["claude-devtools", "claude-playwright", "codex", "json"]);
  assert.equal(byId["claude-devtools"], "claude mcp add chrome-devtools -- cmd /c npx -y chrome-devtools-mcp@latest --browser-url=http://127.0.0.1:9333");
  assert.equal(byId["claude-playwright"], "claude mcp add playwright -- cmd /c npx -y @playwright/mcp@latest --cdp-endpoint http://127.0.0.1:9333");
  assert.match(byId.codex, /^\[mcp_servers\.chrome-devtools\]\ncommand = "cmd"\nargs = \["\/c", "npx", "-y", "chrome-devtools-mcp@latest", "--browser-url=http:\/\/127\.0\.0\.1:9333"\]\nstartup_timeout_sec = 30$/u);
  assert.deepEqual(JSON.parse(byId.json), { mcpServers: { "chrome-devtools": { command: "npx", args: ["-y", "chrome-devtools-mcp@latest", "--browser-url=http://127.0.0.1:9333"] } } });
  assert.ok(setupSnippets("nonsense")[0].text.endsWith(`127.0.0.1:${DEFAULT_DEBUG_PORT}`));
  for (const { text } of snippets) assert.doesNotMatch(text, /0\.0\.0\.0|localhost/u);
});

test("native host names follow Chrome's rule", () => {
  for (const good of ["com.anthropic.claude_browser", "a", "x_1.y2"]) assert.equal(validHostName(good), true, good);
  for (const bad of ["Com.Upper", ".lead", "trail.", "a..b", "with-dash", "a/b", "", null]) assert.equal(validHostName(bad), false, String(bad));
});

test("registry lookups go per-user first, then machine-wide, Chrome then Chromium then Edge", () => {
  const lookups = registryLookups("com.example.host");
  assert.deepEqual(lookups.slice(0, 3), [
    ["HKCU", "Software\\Google\\Chrome\\NativeMessagingHosts\\com.example.host", null],
    ["HKCU", "Software\\Chromium\\NativeMessagingHosts\\com.example.host", null],
    ["HKCU", "Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.example.host", null]
  ]);
  assert.deepEqual(lookups[3], ["HKLM", "Software\\Google\\Chrome\\NativeMessagingHosts\\com.example.host", 32]);
  assert.deepEqual(lookups[4], ["HKLM", "Software\\Google\\Chrome\\NativeMessagingHosts\\com.example.host", 64]);
  assert.equal(lookups.length, 9);
  assert.deepEqual(registryLookups("bad\\name"), []);
});

test("reg query output gives the default value, localized or expanded", () => {
  const output = "\r\nHKEY_CURRENT_USER\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.x\r\n    (Default)    REG_SZ    C:\\Program Files\\X\\host manifest.json\r\n\r\n";
  assert.equal(parseRegDefault(output), "C:\\Program Files\\X\\host manifest.json");
  assert.equal(parseRegDefault("HKEY_CURRENT_USER\\X\r\n    (Standard)    REG_SZ    D:\\m.json\r\n"), "D:\\m.json");
assert.equal(parseRegDefault("HKEY_CURRENT_USER\\X\r\n    (Default)    REG_EXPAND_SZ    %LOCALAPPDATA%\\m.json\r\n", { LOCALAPPDATA: "C:\\Profiles\\u\\AppData\\Local" }), "C:\\Profiles\\u\\AppData\\Local\\m.json");
  assert.equal(parseRegDefault("HKEY_CURRENT_USER\\X\r\n    (Default)    REG_SZ    \r\n"), null);
  assert.equal(parseRegDefault("HKEY_CURRENT_USER\\X\r\n    Other    REG_SZ    nope\r\n"), null);
  assert.equal(parseRegDefault(""), null);
});

test("allowed_origins must list the extension's exact origin", () => {
  const manifest = { allowed_origins: [`chrome-extension://${ID}/`] };
  assert.equal(originAllowed(manifest, ID), true);
  assert.equal(originAllowed({ allowed_origins: [`chrome-extension://${ID}`] }, ID), false);
  assert.equal(originAllowed({ allowed_origins: ["chrome-extension://*/"] }, ID), false);
  assert.equal(originAllowed({ allowed_origins: [`chrome-extension://${ID}/`] }, "ponmlkjihgfedcbaponmlkjihgfedcba"), false);
  assert.equal(originAllowed({}, ID), false);
});

test("host manifests are checked like Chrome's, with paths relative to the manifest", () => {
  const base = { name: "com.x.host", description: "x", type: "stdio", path: "host.exe", allowed_origins: [`chrome-extension://${ID}/`] };
  const checked = checkHostManifest(base, { name: "com.x.host", extensionId: ID, manifestPath: "C:\\Hosts\\com.x.host.json" });
  assert.equal(checked.ok, true);
  assert.match(checked.path, /^C:[\\/]Hosts[\\/]host\.exe$/u);
  assert.equal(checkHostManifest({ ...base, path: "D:\\abs\\h.exe" }, { name: "com.x.host", extensionId: ID, manifestPath: "C:\\m.json" }).path, "D:\\abs\\h.exe");
  assert.equal(checkHostManifest({ ...base, name: "com.other" }, { name: "com.x.host", extensionId: ID, manifestPath: "C:\\m.json" }).ok, false);
  assert.equal(checkHostManifest({ ...base, type: "pipe" }, { name: "com.x.host", extensionId: ID, manifestPath: "C:\\m.json" }).ok, false);
  assert.match(checkHostManifest({ ...base, allowed_origins: [] }, { name: "com.x.host", extensionId: ID, manifestPath: "C:\\m.json" }).error, /forbidden/u);
});

test("hosts start with the caller's origin; batch files go through cmd.exe", () => {
  assert.deepEqual(hostCommand("C:\\h\\host.exe", ID), { command: "C:\\h\\host.exe", args: [`chrome-extension://${ID}/`, "--parent-window=0"], verbatim: false });
  const batch = hostCommand("C:\\my hosts\\run.bat", ID, { comspec: "C:\\Windows\\system32\\cmd.exe" });
  assert.equal(batch.command, "C:\\Windows\\system32\\cmd.exe");
  assert.deepEqual(batch.args, ["/d", "/s", "/c", `""C:\\my hosts\\run.bat" chrome-extension://${ID}/ --parent-window=0"`]);
  assert.equal(batch.verbatim, true);
});

test("framing: 4-byte little-endian byte length, then UTF-8 JSON", () => {
  const frame = encodeMessage({ text: "héllo ✓" });
  const body = Buffer.from(JSON.stringify({ text: "héllo ✓" }), "utf8");
  assert.equal(frame.readUInt32LE(0), body.length);
  assert.notEqual(body.length, JSON.stringify({ text: "héllo ✓" }).length, "counts bytes, not characters");
  assert.deepEqual(frame.subarray(4), body);
  assert.throws(() => encodeMessage(undefined), TypeError);
});

test("the reader joins split chunks and splits joined ones", () => {
  const got = [];
  const read = createMessageReader({ onMessage: message => got.push(message) });
  const two = Buffer.concat([encodeMessage({ a: 1 }), encodeMessage({ b: "ü" })]);
  read(two.subarray(0, 2));
  read(two.subarray(2, 9));
  assert.deepEqual(got, []);
  read(two.subarray(9));
  assert.deepEqual(got, [{ a: 1 }, { b: "ü" }]);
});

test("the reader stops at messages over 1 MB or that aren't JSON", () => {
  const errors = [];
  const got = [];
  const read = createMessageReader({ onMessage: message => got.push(message), onError: error => errors.push(error.message) });
  const header = Buffer.alloc(4);
  header.writeUInt32LE(MAX_FROM_HOST + 1, 0);
  read(header);
  read(encodeMessage({ late: true }));
  assert.deepEqual(got, []);
  assert.match(errors[0], /over 1 MB/u);
  const bad = [];
  const readBad = createMessageReader({ onMessage() {}, onError: error => bad.push(error.message) });
  const junk = Buffer.from("{nope");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(junk.length, 0);
  readBad(Buffer.concat([length, junk]));
  assert.match(bad[0], /isn't JSON/u);
  const exact = [];
  createMessageReader({ onMessage: message => exact.push(message) })(encodeMessage("x".repeat(MAX_FROM_HOST - 2)));
  assert.equal(exact[0].length, MAX_FROM_HOST - 2, "exactly 1 MB is allowed");
});

test("chrome.debugger targets and commands", () => {
  assert.equal(debuggerTabId({ tabId: 5 }), 5);
  for (const bad of [{ tabId: -1 }, { targetId: "x" }, null, { tabId: "5" }]) assert.equal(debuggerTabId(bad), null);
  assert.equal(debuggerCommandAllowed("Runtime.evaluate"), true);
  assert.equal(debuggerCommandAllowed("Page.navigate", { url: "https://example.com/" }), true);
  for (const bad of ["Browser.close", "Target.createTarget", "Storage.clearDataForOrigin", "SystemInfo.getInfo", "Runtime", "", 3]) assert.equal(debuggerCommandAllowed(bad), false, String(bad));
});

test("the default port avoids the blocks Windows reserves, and a failed port explains why", () => {
  assert.equal(DEFAULT_DEBUG_PORT, 9877);
  const message = portFailureMessage(9222);
  assert.match(message, /Port 9222 didn't come up/u);
  assert.match(message, /Windows may have reserved it \(Hyper-V, WSL and Docker/u);
  assert.match(message, /Pick another port, such as 9877/u);
  assert.match(portFailureMessage(9877), /such as 9878/u);
});

test("debugger commands reject file uploads and methods outside the supported list", () => {
  for (const method of ["DOM.setFileInputFiles", "Page.setDownloadBehavior", "Network.loadNetworkResource", "MadeUp.doSomething"]) {
    assert.equal(debuggerCommandAllowed(method, { files: ["C:/private.txt"] }), false, method);
  }
  assert.equal(debuggerCommandAllowed("Input.dispatchDragEvent", { type: "drop", data: { files: ["C:/private.txt"], items: [], dragOperationsMask: 1 } }), false);
  assert.equal(debuggerCommandAllowed("Input.dispatchDragEvent", { type: "drop", data: { files: [], items: [], dragOperationsMask: 1 } }), true);
  for (const method of ["DOM.getDocument", "DOM.querySelector", "Runtime.evaluate", "Runtime.callFunctionOn", "Page.captureScreenshot", "Input.dispatchMouseEvent", "Network.getResponseBody", "Accessibility.getFullAXTree"]) {
    assert.equal(debuggerCommandAllowed(method, {}), true, method);
  }
});

test("debugger navigation accepts web pages and rejects local and internal URLs", () => {
  for (const url of ["file:///C:/private.txt", "chrome://settings/", "devtools://devtools/", "squelch://newtab", "javascript:alert(1)", "about:settings", "broken", "\nfile:///C:/private.txt"]) {
    assert.equal(debuggerCommandAllowed("Page.navigate", { url }), false, url);
  }
  for (const url of ["https://example.com/", "http://localhost:3000/", "about:blank", "data:text/html,hello"]) {
    assert.equal(debuggerCommandAllowed("Page.navigate", { url }), true, url);
  }
});
