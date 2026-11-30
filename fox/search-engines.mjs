import { resolveAddressInput } from "./url-policy.mjs";

// Search engines Squelch offers; "%s" is where the words go.
export const SEARCH_ENGINES = Object.freeze([
  { id: "duckduckgo", name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s" },
  { id: "google", name: "Google", url: "https://www.google.com/search?q=%s" },
  { id: "bing", name: "Bing", url: "https://www.bing.com/search?q=%s" },
  { id: "brave", name: "Brave Search", url: "https://search.brave.com/search?q=%s" },
  { id: "startpage", name: "Startpage", url: "https://www.startpage.com/sp/search?query=%s" },
  { id: "ecosia", name: "Ecosia", url: "https://www.ecosia.org/search?q=%s" },
  { id: "kagi", name: "Kagi", url: "https://kagi.com/search?q=%s" }
]);

// Type a keyword, a space, and your words: "yt red fox" searches YouTube.
export const DEFAULT_KEYWORDS = Object.freeze([
  { keyword: "yt", name: "YouTube", url: "https://www.youtube.com/results?search_query=%s" },
  { keyword: "w", name: "Wikipedia", url: "https://en.wikipedia.org/wiki/Special:Search?search=%s" },
  { keyword: "r", name: "Reddit", url: "https://www.reddit.com/search/?q=%s" },
  { keyword: "gh", name: "GitHub", url: "https://github.com/search?q=%s&type=repositories" },
  { keyword: "m", name: "Google Maps", url: "https://www.google.com/maps/search/%s" },
  { keyword: "a", name: "Amazon", url: "https://www.amazon.com/s?k=%s" },
  { keyword: "g", name: "Google", url: "https://www.google.com/search?q=%s" },
  { keyword: "d", name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s" }
]);

const KEYWORD = /^[\p{L}\p{N}._-]{1,20}$/u;

function validTemplate(url) {
  if (typeof url !== "string" || !url.includes("%s") || url.length > 500) return false;
  try {
    const parsed = new URL(url.replace("%s", "test"));
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function cleanKeywords(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const keyword = String(item?.keyword ?? "").trim().toLowerCase().replace(/^@/u, "");
    const name = String(item?.name ?? "").trim().slice(0, 40);
    if (!KEYWORD.test(keyword) || seen.has(keyword) || !name || !validTemplate(item?.url)) continue;
    seen.add(keyword);
    out.push({ keyword, name, url: item.url.trim() });
  }
  return out.slice(0, 100);
}

export function searchPrefs(settings) {
  const saved = settings?.search ?? {};
  const engine = SEARCH_ENGINES.find(item => item.id === saved.engine) ?? SEARCH_ENGINES[0];
  const keywords = Array.isArray(saved.keywords) ? cleanKeywords(saved.keywords) : [...DEFAULT_KEYWORDS];
  return { engine, keywords };
}

export const fillTemplate = (template, query) => template.replace("%s", encodeURIComponent(query));

// A keyword search typed into the address bar ("yt fox", or "@yt fox" like Chrome), if any.
export function keywordSearch(input, keywords) {
  const match = /^@?(\S+)\s+(\S[\s\S]*)$/u.exec(String(input ?? "").trim());
  if (!match) return null;
  const entry = keywords.find(item => item.keyword === match[1].toLowerCase());
  return entry ? { ...entry, query: match[2].trim().slice(0, 2000) } : null;
}

// Address-bar text to a URL: keyword searches, addresses, or a search with the chosen engine.
export function resolveInput(input, prefs) {
  const keyword = keywordSearch(input, prefs.keywords);
  if (keyword) return new URL(fillTemplate(keyword.url, keyword.query));
  return resolveAddressInput(input, prefs.engine.url);
}

// True for result pages of the engines and keywords, which history suggestions leave out.
export function isSearchPage(url, prefs) {
  const templates = [...SEARCH_ENGINES.map(item => item.url), ...prefs.keywords.map(item => item.url)];
  return templates.some(template => {
    const prefix = template.slice(0, template.indexOf("%s"));
    return prefix.length > 12 && String(url).startsWith(prefix);
  });
}
