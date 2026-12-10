// What a site may do without asking, what needs the user's yes, and everything else is refused.
const ALWAYS_ALLOW = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock", "mediaKeySystem"]);
const ASK = {
  geolocation: "location",
  notifications: "notifications",
  midi: "midi",
  midiSysex: "midi",
  "clipboard-read": "clipboard-read",
  "idle-detection": "idle-detection",
  "window-management": "window-management",
  "storage-access": "storage-access",
  "top-level-storage-access": "storage-access",
  keyboardLock: "keyboard-lock"
};

export const PERMISSION_LABELS = Object.freeze({
  camera: "use your camera",
  microphone: "use your microphone",
  location: "know your location",
  notifications: "show notifications",
  midi: "use MIDI devices",
  "clipboard-read": "see text and images you copy",
  "idle-detection": "know when you are using this device",
  "window-management": "manage windows on your displays",
  "storage-access": "use its cookies on other sites",
  "keyboard-lock": "capture your keyboard shortcuts"
});

function webOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

function mediaKeys(details) {
  const types = Array.isArray(details?.mediaTypes) && details.mediaTypes.length ? details.mediaTypes : ["video", "audio"];
  return [...new Set(types.map(type => (type === "video" ? "camera" : type === "audio" ? "microphone" : null)).filter(Boolean))];
}

export function classifyRequest(permission, details = {}) {
  if (ALWAYS_ALLOW.has(permission)) return { action: "allow", keys: [] };
  if (permission === "media") {
    const keys = mediaKeys(details);
    return keys.length ? { action: "ask", keys } : { action: "deny", keys: [] };
  }
  return ASK[permission] ? { action: "ask", keys: [ASK[permission]] } : { action: "deny", keys: [] };
}

// Keeps per-site decisions and a queue of prompts. `decisions` is { origin: { key: "allow" | "block" } }.
export function createPermissionManager({ decisions = {}, saveDecisions = () => {}, onChange = () => {}, quietNotifications = () => false }) {
  let saved = structuredClone(decisions);
  const pending = [];
  // Tab -> requesting origin -> granted keys. Expiry follows the top-level origin.
  const visits = new Map();
  const tabOrigins = new Map();
  let nextId = 1;

  const stored = (origin, key) => saved[origin]?.[key];
  const publish = () => onChange(pending.map(({ id, origin, keys, contentsId }) => ({ id, origin, keys, contentsId })));

  function remember(origin, keys, value) {
    saved = { ...saved, [origin]: { ...saved[origin] } };
    for (const key of keys) saved[origin][key] = value;
    saveDecisions(structuredClone(saved));
  }

  function cancelPendingFor(contentsId) {
    const cancelled = pending.filter(item => item.contentsId === contentsId);
    if (!cancelled.length) return;
    for (const item of cancelled) {
      pending.splice(pending.indexOf(item), 1);
      for (const resolve of item.waiters) resolve(false);
    }
    publish();
  }

  return {
    // Resolves from stored decisions or this tab's visit grants before asking.
    // gesture: false when the caller knows no real click came just before (undefined: can't tell).
    request({ contentsId, url, permission, details, gesture }) {
      if (permission === "notifications" && quietNotifications()) return Promise.resolve(false);
      const { action, keys } = classifyRequest(permission, details);
      const origin = webOrigin(details?.requestingUrl ?? url);
      if (action === "allow") return Promise.resolve(true);
      if (action === "deny" || !origin) return Promise.resolve(false);
      if (!tabOrigins.has(contentsId)) tabOrigins.set(contentsId, webOrigin(url));
      if (keys.some(key => stored(origin, key) === "block")) return Promise.resolve(false);
      if (keys.every(key => stored(origin, key) === "allow" || visits.get(contentsId)?.get(origin)?.has(key))) return Promise.resolve(true);
      // Like Firefox: a site may only ask to show notifications from a click. Spam sites ask the moment they
      // load; that request is refused without a prompt and nothing is remembered, so a later click can ask.
      if (permission === "notifications" && gesture === false) return Promise.resolve(false);
      const existing = pending.find(item => item.contentsId === contentsId && item.origin === origin &&
        item.keys.length === keys.length && item.keys.every(key => keys.includes(key)));
      if (existing) return new Promise(resolve => existing.waiters.push(resolve));
      return new Promise(resolve => {
        pending.push({ id: String(nextId++), contentsId, origin, keys, waiters: [resolve] });
        publish();
      });
    },
    answer(id, allow, rememberChoice = true) {
      const index = pending.findIndex(item => item.id === id);
      if (index < 0) return false;
      const [item] = pending.splice(index, 1);
      if (item.keys.includes("notifications") && quietNotifications()) { allow = false; rememberChoice = false; }
      if (rememberChoice) remember(item.origin, item.keys, allow ? "allow" : "block");
      else if (allow) {
        if (!visits.has(item.contentsId)) visits.set(item.contentsId, new Map());
        const origins = visits.get(item.contentsId);
        if (!origins.has(item.origin)) origins.set(item.origin, new Set());
        for (const key of item.keys) origins.get(item.origin).add(key);
      }
      for (const resolve of item.waiters) resolve(Boolean(allow));
      publish();
      return true;
    },
    // Synchronous permission checks (navigator.permissions and similar) see only stored grants.
    check(origin, permission, details = {}) {
      if (permission === "notifications" && quietNotifications()) return false;
      if (ALWAYS_ALLOW.has(permission)) return true;
      const clean = webOrigin(origin);
      if (!clean) return false;
      const keys = permission === "media"
        ? (details.mediaType === "video" ? ["camera"] : details.mediaType === "audio" ? ["microphone"] : [])
        : ASK[permission] ? [ASK[permission]] : [];
      return keys.length > 0 && keys.every(key => stored(clean, key) === "allow");
    },
    // Closing a tab drops its grants even when it has no unanswered requests.
    cancelFor(contentsId) {
      visits.delete(contentsId);
      tabOrigins.delete(contentsId);
      cancelPendingFor(contentsId);
    },
    // Reloads and same-origin navigation keep grants, but never keep old prompts.
    navigateFor(contentsId, url) {
      const origin = webOrigin(url);
      if (!origin || tabOrigins.get(contentsId) !== origin) visits.delete(contentsId);
      tabOrigins.set(contentsId, origin);
      cancelPendingFor(contentsId);
    },
    quietChanged() {
      if (!quietNotifications()) return;
      for (const item of [...pending]) {
        if (item.keys.includes("notifications")) this.answer(item.id, false, false);
      }
    },
    forget(origin, key) {
      if (!saved[origin]?.[key]) return false;
      saved = { ...saved, [origin]: { ...saved[origin] } };
      delete saved[origin][key];
      if (!Object.keys(saved[origin]).length) delete saved[origin];
      saveDecisions(structuredClone(saved));
      return true;
    },
    // Adds decisions from a backup; a decision already made on this PC wins.
    merge(decisions) {
      for (const [origin, keys] of Object.entries(decisions ?? {})) {
        if (!/^https?:\/\/[^/]+$/u.test(origin) || !keys || typeof keys !== "object") continue;
        for (const [key, value] of Object.entries(keys)) {
          if ((value === "allow" || value === "block") && !saved[origin]?.[key]) {
            saved = { ...saved, [origin]: { ...saved[origin], [key]: value } };
          }
        }
      }
      saveDecisions(structuredClone(saved));
    },
    decisions: () => structuredClone(saved),
    pending: () => pending.map(({ id, origin, keys, contentsId }) => ({ id, origin, keys, contentsId }))
  };
}
