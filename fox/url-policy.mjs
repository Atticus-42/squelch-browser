export const SEARCH_URL = "https://duckduckgo.com/?q=";

export function normalizeNavigationUrl(input) {
  if (typeof input !== "string" || !input.trim()) return null;
  const value = input.trim();
  const candidate = /^[a-z][a-z0-9+.-]*:/iu.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(candidate);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || !url.hostname) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function looksLikeAddress(value) {
  if (/\s/u.test(value)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(value)) return true;
  const host = value.split(/[/?#]/u)[0].replace(/:\d+$/u, "");
  return host === "localhost" || host.includes(".") || /^\[[0-9a-f:]+\]$/iu.test(host);
}

// Turns address-bar text into a URL: addresses open directly, anything else searches the web
// with `searchTemplate` ("%s" marks where the words go).
export function resolveAddressInput(input, searchTemplate = `${SEARCH_URL}%s`) {
  if (typeof input !== "string" || !input.trim()) return null;
  const value = input.trim().slice(0, 2048);
  if (looksLikeAddress(value)) {
    // "host:port" would otherwise parse as a URL scheme.
    const url = normalizeNavigationUrl(/^[^/:]+:\d+(?:[/?#]|$)/u.test(value) ? `https://${value}` : value);
    if (url) return url;
    if (/^[a-z][a-z0-9+.-]*:/iu.test(value)) return null;
  }
  return new URL(searchTemplate.replace("%s", encodeURIComponent(value)));
}
