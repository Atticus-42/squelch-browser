// The list of installed Chrome extensions (from the Chrome Web Store) and what Squelch can tell you
// about them before you add one: what it may access, and Chrome features Electron doesn't have.
import { readFile, rename, writeFile } from "node:fs/promises";

const ID = /^[a-p]{32}$/u;
export const MAX_EXTENSIONS = 50;

// Chrome extension APIs that Electron doesn't provide. Extensions built mainly on them won't work.
const UNSUPPORTED = Object.freeze({
  declarativeNetRequest: "ad and content blocking rules (Squelch has its own blocker)",
  declarativeNetRequestWithHostAccess: "ad and content blocking rules (Squelch has its own blocker)",
  declarativeNetRequestFeedback: "ad and content blocking rules",
  nativeMessaging: "talking to desktop apps",
  proxy: "proxy settings",
  debugger: "the page debugger",
  sidePanel: "the side panel",
  tabGroups: "tab groups",
  identity: "signing in with Google",
  offscreen: "offscreen documents",
  tts: "text to speech",
  ttsEngine: "text to speech",
  pageCapture: "saving pages",
  desktopCapture: "screen capture",
  history: "your browsing history",
  bookmarks: "your bookmarks",
  downloads: "downloads",
  topSites: "top sites",
  sessions: "recently closed tabs"
});
// Blockers that can't work without declarativeNetRequest.
const BLOCKING_ONLY = new Set(["declarativeNetRequest", "declarativeNetRequestWithHostAccess"]);

const permissionsOf = manifest => (Array.isArray(manifest?.permissions) ? manifest.permissions : []).filter(item => typeof item === "string");

const hostsOf = manifest => [
  ...(Array.isArray(manifest?.host_permissions) ? manifest.host_permissions : []),
  ...permissionsOf(manifest).filter(item => item.includes("://") || item === "<all_urls>"),
  ...(Array.isArray(manifest?.content_scripts) ? manifest.content_scripts.flatMap(script => script?.matches ?? []) : [])
].filter(item => typeof item === "string");

// Plain-language warnings, like Chrome's "It can:" list when you add an extension.
export function permissionWarnings(manifest) {
  const permissions = new Set(permissionsOf(manifest));
  const hosts = hostsOf(manifest);
  const warnings = [];
  const everywhere = hosts.some(host => host === "<all_urls>" || /^(\*|https?):\/\/\*\//u.test(host));
  if (everywhere) warnings.push("Read and change all your data on all websites");
  else if (hosts.length) {
    const sites = [...new Set(hosts.map(host => host.replace(/^[a-z*]+:\/\//u, "").replace(/\/.*$/u, "")).filter(Boolean))];
    warnings.push(`Read and change your data on ${sites.slice(0, 3).join(", ")}${sites.length > 3 ? ` and ${sites.length - 3} more sites` : ""}`);
  }
  if (permissions.has("clipboardRead")) warnings.push("Read what you copy and paste");
  if (permissions.has("clipboardWrite")) warnings.push("Change what you copy and paste");
  if (permissions.has("cookies") && !everywhere) warnings.push("Read and change cookies");
  if (permissions.has("notifications")) warnings.push("Show notifications");
  if (permissions.has("webRequest") || permissions.has("webRequestBlocking")) warnings.push("See and change your network traffic");
  if (permissions.has("privacy")) warnings.push("Change privacy-related settings");
  if (permissions.has("management")) warnings.push("Manage your other extensions");
  return warnings;
}

export function compatibility(manifest) {
  const permissions = permissionsOf(manifest);
  const missing = [...new Set(permissions.filter(item => Object.hasOwn(UNSUPPORTED, item)).map(item => UNSUPPORTED[item]))];
  const blocker = permissions.some(item => BLOCKING_ONLY.has(item)) && !permissions.includes("webRequest") && !permissions.includes("scripting") && !Array.isArray(manifest?.content_scripts);
  return { missing, works: !blocker };
}

// Extension names can be "__MSG_extName__": look them up in the default locale's messages.
export function localizedName(manifest, messages = {}) {
  const pick = value => {
    const key = /^__MSG_(\w+)__$/u.exec(String(value ?? ""))?.[1];
    if (!key) return String(value ?? "");
    const entry = Object.entries(messages).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1];
    return String(entry?.message ?? value);
  };
  return (pick(manifest?.name) || "Extension").slice(0, 80);
}

export function cleanRecord(item) {
  if (!item || !ID.test(item.id ?? "")) return null;
  return {
    id: item.id,
    name: String(item.name ?? "Extension").slice(0, 80),
    version: String(item.version ?? "").slice(0, 40),
    enabled: item.enabled !== false,
    pinned: Boolean(item.pinned),
    installedAt: Number.isFinite(item.installedAt) ? item.installedAt : 0,
    updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0
  };
}

export function createExtensionRegistry({ filePath, now = Date.now }) {
  let list = [];

  async function load() {
    try {
      const saved = JSON.parse(await readFile(filePath, "utf8"));
      list = (Array.isArray(saved) ? saved : []).map(cleanRecord).filter(Boolean).slice(0, MAX_EXTENSIONS);
    } catch {
      list = [];
    }
    return all();
  }

  async function persist() {
    const temporary = `${filePath}.tmp`;
    await writeFile(temporary, JSON.stringify(list, null, 1));
    await rename(temporary, filePath);
  }

  const all = () => list.map(item => ({ ...item }));
  const get = id => list.find(item => item.id === id) ?? null;

  async function add({ id, name, version }) {
    const existing = get(id);
    if (existing) Object.assign(existing, { name, version, updatedAt: now() });
    else {
      if (list.length >= MAX_EXTENSIONS) throw new Error(`Squelch keeps at most ${MAX_EXTENSIONS} extensions.`);
      list.push(cleanRecord({ id, name, version, enabled: true, pinned: true, installedAt: now(), updatedAt: now() }));
    }
    await persist();
    return { ...get(id) };
  }

  async function update(id, changes) {
    const item = get(id);
    if (!item) return null;
    if (typeof changes.enabled === "boolean") item.enabled = changes.enabled;
    if (typeof changes.pinned === "boolean") item.pinned = changes.pinned;
    if (typeof changes.version === "string") {
      item.version = changes.version.slice(0, 40);
      item.updatedAt = now();
    }
    if (typeof changes.name === "string") item.name = changes.name.slice(0, 80);
    await persist();
    return { ...item };
  }

  async function remove(id) {
    const before = list.length;
    list = list.filter(item => item.id !== id);
    if (list.length !== before) await persist();
    return list.length !== before;
  }

  return { load, all, get, add, update, remove };
}

// The Chrome Web Store update check answers with <updatecheck status="ok" version="1.2.3" .../>
// or status="noupdate"; returns the newer version, if any.
export function newerVersion(xml) {
  const check = /<updatecheck\b[^>]*>/u.exec(String(xml ?? ""))?.[0] ?? "";
  if (!/status="ok"/u.test(check)) return null;
  return /\bversion="([\d.]+)"/u.exec(check)?.[1] ?? null;
}

export function updateCheckUrl(id, version, chromeVersion) {
  const x = encodeURIComponent(`id=${id}&v=${version || "0.0.0"}&uc`);
  return `https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=${chromeVersion}&acceptformat=crx3&x=${x}`;
}
