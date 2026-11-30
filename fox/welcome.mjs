import { validAppearance } from "./appearance.mjs";
import { SEARCH_ENGINES } from "./search-engines.mjs";

// Check before startup creates any profile files. Even an empty existing file counts.
export function shouldShowWelcome({ settings = false, bookmarks = false, history = false, session = false, shown = false } = {}) {
  return !settings && !bookmarks && !history && !session && !shown;
}

export const PRIVACY_PRESETS = Object.freeze({
  balanced: Object.freeze({ contentBlocking: true, cleanLinks: true, cookieBanners: true, cookieReject: true, httpsOnly: true, gpc: true, fingerprintProtection: false }),
  strict: Object.freeze({ contentBlocking: true, cleanLinks: true, cookieBanners: true, cookieReject: true, httpsOnly: true, gpc: true, fingerprintProtection: true })
});

// Only welcome choices can cross this boundary; unrelated preferences stay intact.
export function welcomePatch(settings, input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !["theme", "accent", "privacy", "engine"].includes(key))) {
    throw new Error("Choose one of the available options.");
  }
  const next = { ...settings };
  for (const name of ["theme", "accent"]) {
    if (!Object.hasOwn(input, name)) continue;
    if (!validAppearance(name, input[name])) throw new Error("Choose an available appearance.");
    next.appearance = { ...next.appearance, [name]: input[name] };
  }
  if (Object.hasOwn(input, "privacy")) {
    if (!Object.hasOwn(PRIVACY_PRESETS, input.privacy)) throw new Error("Choose a privacy level.");
    next.ui = { ...settings.ui, ...PRIVACY_PRESETS[input.privacy] };
  }
  if (Object.hasOwn(input, "engine")) {
    if (!SEARCH_ENGINES.some(engine => engine.id === input.engine)) throw new Error("Choose an available search engine.");
    next.search = { ...settings.search, engine: input.engine };
  }
  return next;
}
