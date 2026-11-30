// Address-bar helpers: web search suggestions, inline completion, and when to ask at all.

export const SUGGEST_ENDPOINT = "https://duckduckgo.com/ac/";
export const MAX_SEARCH_SUGGESTIONS = 4;

const hostOnly = url => {
  try { return new URL(url).hostname.replace(/^www\./u, "").toLowerCase(); } catch { return ""; }
};

// Text that is being typed as an address (or a path, port, or IP) rather than as words to search.
export function looksLikeUrl(text) {
  const value = String(text ?? "").trim();
  if (!value) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(value) || /^(about|chrome|fox|file|view-source|data|javascript|mailto):/iu.test(value)) return true;
  if (/\s/u.test(value)) return false;
  if (/^(www\.|localhost\b)/iu.test(value)) return true;
  if (/^\d{1,3}(\.\d{1,3}){1,3}(:\d+)?(\/|$)/u.test(value) || /^\[[0-9a-f:]+\]/iu.test(value)) return true;
  if (/[/:?#]/u.test(value) && /\./u.test(value)) return true;
  return /^[^.\s]+(\.[^.\s]+)*\.[a-z]{2,}(:\d+)?([/?#]|$)/iu.test(value);
}

// Whether a typed query may be sent to the suggestion service at all.
export function shouldFetchSuggestions({ query, enabled, isPrivate }) {
  const text = String(query ?? "").trim();
  if (!enabled || isPrivate || text.length < 2 || text.length > 100) return false;
  if (looksLikeUrl(text) || text.startsWith("@") || text.startsWith("*")) return false;
  return true;
}

// The service answers ["query", ["phrase", ...]] (type=list); returns up to `limit` fresh phrases.
export function parseSuggestions(body, query = "", limit = MAX_SEARCH_SUGGESTIONS) {
  const phrases = Array.isArray(body) ? body[1] : null;
  if (!Array.isArray(phrases)) return [];
  const typed = String(query).trim().toLowerCase();
  const seen = new Set([typed]);
  const out = [];
  for (const item of phrases) {
    const phrase = (typeof item === "string" ? item : item?.phrase);
    if (typeof phrase !== "string") continue;
    const clean = phrase.replace(/\s+/gu, " ").trim().slice(0, 150);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

// Fetches phrases with no cookies, a short timeout and a small cache. `fetchImpl` is net.fetch in Squelch.
export function createSuggestionService({ fetchImpl, endpoint = SUGGEST_ENDPOINT, timeoutMs = 1500, cacheSize = 50, ttlMs = 300_000, now = Date.now } = {}) {
  const cache = new Map();
  return async function suggest(query) {
    const text = String(query ?? "").trim().slice(0, 100);
    const key = text.toLowerCase();
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.phrases;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = `${endpoint}${endpoint.includes("?") ? "&" : "?"}q=${encodeURIComponent(text)}&type=list`;
      const response = await fetchImpl(url, { credentials: "omit", signal: controller.signal, headers: { Accept: "application/json" } });
      if (!response.ok) return [];
      const phrases = parseSuggestions(await response.json(), text);
      cache.set(key, { at: now(), phrases });
      if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
      return phrases;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };
}

// Inline completion: what to add after the typed letters so the box reads like a visited site.
// Uses the first history suggestion whose host starts with what was typed.
export function inlineCompletion(typed, items) {
  const text = String(typed ?? "");
  const lower = text.toLowerCase();
  if (!lower || lower !== lower.trim() || /[\s/:?#@]/u.test(lower)) return null;
  for (const item of items ?? []) {
    if (!item || item.kind === "search") continue;
    const host = hostOnly(item.url);
    if (host && host.startsWith(lower) && host.length > lower.length) return { host, completion: host.slice(lower.length), url: item.url };
  }
  return null;
}
