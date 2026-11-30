// "Let coding tools control Squelch" and the experimental extension APIs that browser-agent
// extensions need (native messaging, chrome.debugger). Pure helpers, so they can be unit tested;
// the Electron side is features/coding-tools-ui.mjs and remote-debugging.mjs.
import { dirname, isAbsolute, resolve } from "node:path";

export const DEFAULT_DEBUG_PORT = 9877;
// Chrome's limits: a host may send at most 1 MB per message; Chrome sends a host at most 64 MiB.
export const MAX_FROM_HOST = 1024 * 1024;
export const MAX_TO_HOST = 64 * 1024 * 1024;

export function validPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

// settings.json -> { codingTools, port, extensionBridges }. Everything is off unless switched on.
export function developerSettings(saved) {
  const developer = saved && typeof saved.developer === "object" && saved.developer ? saved.developer : {};
  return {
    codingTools: developer.codingTools === true,
    port: validPort(developer.port) ? Number(developer.port) : DEFAULT_DEBUG_PORT,
    extensionBridges: developer.extensionBridges === true
  };
}

// What Settings says when the port never came up. On Windows, Hyper-V, WSL and Docker reserve
// whole ranges of ports, which fails just like a port another program is using.
export const portFailureMessage = port => `Port ${port} didn't come up, so coding tools can't connect. Another program may be using it, or Windows may have reserved it (Hyper-V, WSL and Docker do this). Pick another port, such as ${port === DEFAULT_DEBUG_PORT ? 9878 : DEFAULT_DEBUG_PORT}, and restart Squelch.`;

export const debugUrl = port => `http://127.0.0.1:${port}`;

const toml = value => JSON.stringify(value);

// Copy-paste setup for coding tools. Flag names checked against each project's README
// (chrome-devtools-mcp: --browser-url; @playwright/mcp: --cdp-endpoint; Codex: [mcp_servers.<name>]).
// Native Windows needs "cmd /c" in front of npx for Claude Code and Codex.
export function setupSnippets(port) {
  const url = debugUrl(validPort(port) ? Number(port) : DEFAULT_DEBUG_PORT);
  const devtoolsArgs = ["-y", "chrome-devtools-mcp@latest", `--browser-url=${url}`];
  const playwrightArgs = ["-y", "@playwright/mcp@latest", "--cdp-endpoint", url];
  const json = (name, args) => JSON.stringify({ mcpServers: { [name]: { command: "npx", args } } }, null, 2);
  return [
    {
      id: "claude-devtools",
      title: "Claude Code — Chrome DevTools MCP",
      text: `claude mcp add chrome-devtools -- cmd /c npx ${devtoolsArgs.join(" ")}`
    },
    {
      id: "claude-playwright",
      title: "Claude Code — Playwright MCP (alternative)",
      text: `claude mcp add playwright -- cmd /c npx ${playwrightArgs.join(" ")}`
    },
    {
      id: "codex",
      title: "Codex CLI — add to ~/.codex/config.toml",
      text: [
        "[mcp_servers.chrome-devtools]",
        `command = "cmd"`,
        `args = [${["/c", "npx", ...devtoolsArgs].map(toml).join(", ")}]`,
        "startup_timeout_sec = 30"
      ].join("\n")
    },
    {
      id: "json",
      title: "Antigravity and other MCP clients — mcpServers JSON",
      text: json("chrome-devtools", devtoolsArgs)
    }
  ];
}

/* Native messaging hosts, found the way Chrome does on Windows. */

// Chrome's rule for host names: lowercase letters, digits, underscores and dots, no leading,
// trailing or double dots.
export function validHostName(name) {
  return typeof name === "string" && name.length <= 255 && /^[a-z0-9_]+(\.[a-z0-9_]+)*$/u.test(name);
}

// The registry keys to try, in order: per-user first, then machine-wide (32-bit then 64-bit view),
// Chrome's keys first, then Chromium's and Edge's. Each value: [hive, key, view].
const BROWSER_KEYS = ["Google\\Chrome", "Chromium", "Microsoft\\Edge"];
export function registryLookups(name) {
  if (!validHostName(name)) return [];
  const keys = BROWSER_KEYS.map(browser => `Software\\${browser}\\NativeMessagingHosts\\${name}`);
  return [
    ...keys.map(key => ["HKCU", key, null]),
    ...keys.flatMap(key => [["HKLM", key, 32], ["HKLM", key, 64]])
  ];
}

// The default value from `reg query <key> /ve` output, or null. The value's name is localized
// ("(Default)", "(Standard)"...), so any name in parentheses counts. REG_EXPAND_SZ values get
// %VARIABLES% expanded from env.
export function parseRegDefault(output, env = {}) {
  for (const line of String(output ?? "").split("\n")) {
    const match = /^\s+(?:\([^)]*\)|<NO NAME>)\s+REG_(EXPAND_)?SZ\s+(.*?)\s*$/u.exec(line);
    if (!match) continue;
    const value = match[1] ? match[2].replace(/%([^%]+)%/gu, (all, name) => env[name] ?? env[name.toUpperCase()] ?? all) : match[2];
    return value || null;
  }
  return null;
}

export const extensionOrigin = id => `chrome-extension://${id}/`;

export function originAllowed(manifest, extensionId) {
  return Array.isArray(manifest?.allowed_origins) && /^[a-p]{32}$/u.test(String(extensionId ?? "")) &&
    manifest.allowed_origins.includes(extensionOrigin(extensionId));
}

// Checks a host manifest for an extension. Returns { ok, path } or { ok: false, error }.
export function checkHostManifest(manifest, { name, extensionId, manifestPath }) {
  if (!manifest || typeof manifest !== "object") return { ok: false, error: "The host's manifest isn't valid JSON." };
  if (manifest.name !== name) return { ok: false, error: "The host's manifest has a different name." };
  if (manifest.type !== "stdio") return { ok: false, error: "The host's manifest must have \"type\": \"stdio\"." };
  if (typeof manifest.path !== "string" || !manifest.path) return { ok: false, error: "The host's manifest has no path." };
  if (!originAllowed(manifest, extensionId)) return { ok: false, error: "Access to the native messaging host is forbidden." };
  // On Windows the path may be relative to the manifest's folder.
  const path = isAbsolute(manifest.path) ? manifest.path : resolve(dirname(manifestPath), manifest.path);
  return { ok: true, path };
}

// How to start a host: Chrome passes the caller's origin and, on Windows, --parent-window.
// Batch files need cmd.exe (Chrome starts every host through it).
export function hostCommand(path, extensionId, { comspec = "cmd.exe" } = {}) {
  const args = [extensionOrigin(extensionId), "--parent-window=0"];
  if (/\.(bat|cmd)$/iu.test(path)) {
    return { command: comspec, args: ["/d", "/s", "/c", `""${path}" ${args.join(" ")}"`], verbatim: true };
  }
  return { command: path, args, verbatim: false };
}

/* The stdio framing: a 4-byte little-endian length, then that many bytes of UTF-8 JSON. */

export function encodeMessage(message) {
  const json = JSON.stringify(message);
  if (json === undefined) throw new TypeError("Messages must be JSON.");
  const body = Buffer.from(json, "utf8");
  if (body.length > MAX_TO_HOST) throw new RangeError("Message too large for the native host.");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

// Feed it stdout chunks; it calls onMessage once per complete message. A message over the limit
// or one that isn't JSON calls onError and stops reading.
export function createMessageReader({ onMessage, onError, max = MAX_FROM_HOST }) {
  let buffered = Buffer.alloc(0);
  let failed = false;
  return chunk => {
    if (failed) return;
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : Buffer.from(chunk);
    while (buffered.length >= 4) {
      const length = buffered.readUInt32LE(0);
      if (length > max) {
        failed = true;
        onError?.(new RangeError("The native host sent a message over 1 MB."));
        return;
      }
      if (buffered.length < 4 + length) return;
      const body = buffered.subarray(4, 4 + length);
      buffered = buffered.subarray(4 + length);
      let message;
      try {
        message = JSON.parse(body.toString("utf8"));
      } catch {
        failed = true;
        onError?.(new SyntaxError("The native host sent a message that isn't JSON."));
        return;
      }
      onMessage(message);
    }
  };
}

/* chrome.debugger */

// Keep the bridge limited to inspecting and controlling the attached page. New CDP
// methods need review before extensions can use them, especially local file APIs.
const DEBUGGER_METHODS = new Set([
  "Accessibility.enable", "Accessibility.disable", "Accessibility.getFullAXTree", "Accessibility.getPartialAXTree", "Accessibility.queryAXTree",
  "DOM.enable", "DOM.disable", "DOM.getDocument", "DOM.getFlattenedDocument", "DOM.describeNode", "DOM.requestChildNodes",
  "DOM.querySelector", "DOM.querySelectorAll", "DOM.getAttributes", "DOM.getOuterHTML", "DOM.resolveNode", "DOM.requestNode",
  "DOM.getBoxModel", "DOM.getContentQuads", "DOM.getNodeForLocation", "DOM.focus", "DOM.scrollIntoViewIfNeeded",
  "DOM.setAttributeValue", "DOM.setAttributesAsText", "DOM.removeAttribute", "DOM.setNodeValue", "DOM.setOuterHTML", "DOM.removeNode",
  "DOM.performSearch", "DOM.getSearchResults", "DOM.discardSearchResults", "DOM.pushNodesByBackendIdsToFrontend",
  "DOMSnapshot.captureSnapshot", "DOMSnapshot.getSnapshot",
  "CSS.enable", "CSS.disable", "CSS.getComputedStyleForNode", "CSS.getMatchedStylesForNode", "CSS.getInlineStylesForNode",
  "CSS.getStyleSheetText", "CSS.setStyleSheetText", "CSS.setStyleTexts", "CSS.forcePseudoState",
  "Runtime.enable", "Runtime.disable", "Runtime.evaluate", "Runtime.callFunctionOn", "Runtime.awaitPromise",
  "Runtime.getProperties", "Runtime.releaseObject", "Runtime.releaseObjectGroup", "Runtime.discardConsoleEntries",
  "Runtime.addBinding", "Runtime.removeBinding", "Runtime.globalLexicalScopeNames",
  "Page.enable", "Page.disable", "Page.navigate", "Page.getNavigationHistory", "Page.navigateToHistoryEntry", "Page.reload",
  "Page.stopLoading", "Page.getFrameTree", "Page.getLayoutMetrics", "Page.captureScreenshot", "Page.captureSnapshot",
  "Page.handleJavaScriptDialog", "Page.bringToFront", "Page.setLifecycleEventsEnabled",
  "Input.dispatchKeyEvent", "Input.insertText", "Input.dispatchMouseEvent", "Input.dispatchTouchEvent", "Input.dispatchDragEvent",
  "Input.emulateTouchFromMouseEvent", "Input.synthesizeScrollGesture", "Input.synthesizeTapGesture", "Input.synthesizePinchGesture",
  "Network.enable", "Network.disable", "Network.getResponseBody", "Network.getRequestPostData", "Network.setCacheDisabled",
  "Network.emulateNetworkConditions", "Network.setExtraHTTPHeaders", "Network.setUserAgentOverride",
  "Emulation.setDeviceMetricsOverride", "Emulation.clearDeviceMetricsOverride", "Emulation.setTouchEmulationEnabled",
  "Emulation.setEmulatedMedia", "Emulation.setTimezoneOverride", "Emulation.setLocaleOverride",
  "Log.enable", "Log.disable", "Log.clear", "Performance.enable", "Performance.disable", "Performance.getMetrics"
]);

// about: aliases such as about:settings can resolve to privileged chrome: pages.
export function debuggerUrlAllowed(url) {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return ["http:", "https:", "data:"].includes(parsed.protocol) ||
      (parsed.protocol === "about:" && ["blank", "srcdoc"].includes(parsed.pathname));
  } catch {
    return false;
  }
}

export function debuggerCommandAllowed(method, params = {}) {
  if (!DEBUGGER_METHODS.has(method)) return false;
  if (!params || typeof params !== "object" || Array.isArray(params)) return false;
  if (method === "Page.navigate" && !debuggerUrlAllowed(params.url)) return false;
  if (method === "Page.navigateToHistoryEntry" && !Number.isInteger(params.entryId)) return false;
  if (method === "Input.dispatchDragEvent" && params.data?.files !== undefined &&
      (!Array.isArray(params.data.files) || params.data.files.length > 0)) return false;
  return true;
}

export function debuggerTabId(target) {
  const id = target && typeof target === "object" ? target.tabId : undefined;
  return Number.isInteger(id) && id >= 0 ? id : null;
}
