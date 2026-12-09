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

// A page address without its #fragment or ?query (Squelch's own pages carry tokens there), lower-cased.
export function pageAddress(url) {
  if (typeof url !== "string") return "";
  const cut = url.search(/[?#]/u);
  return (cut < 0 ? url : url.slice(0, cut)).toLowerCase();
}

const originOf = url => { try { return new URL(url).origin; } catch { return "null"; } };
// Browser-internal and data schemes a web page may never put in a tab's address bar.
const NEVER_FROM_PAGES = /^(?:data|javascript|chrome|chrome-extension|chrome-untrusted|devtools|view-source|file|blob|about|fox):/iu;

// May a page (or its opener) move its tab's top frame from `from` to `to`? Squelch's own loads
// (loadURL) never ask. Web addresses and about:blank are fine; the address bar shows nothing for a
// blank page. data:, browser pages and files are refused, so another site's content can't be shown
// under an address the person trusts; a blob: only belongs to the page that made it. A local file the
// person opened may link to the files beside it. Other schemes (mailto:, apps) go to the OS as before.
export function pageNavigationAllowed({ from = "", to, initiatorOrigin = "" } = {}) {
  if (typeof to !== "string" || !to) return false;
  if (normalizeNavigationUrl(to)) return true;
  if (/^https?:/iu.test(to)) return false;
  if (/^about:(?:blank|srcdoc)(?:[?#]|$)/iu.test(to)) return true;
  if (/^blob:/iu.test(to)) {
    const target = originOf(to);
    if (target === "null") return false;
    if (originOf(from) === target) return true;
    return (!from || /^about:blank/iu.test(from)) && initiatorOrigin === target;
  }
  if (/^file:/iu.test(to)) return /^file:/iu.test(from);
  return !NEVER_FROM_PAGES.test(to);
}
