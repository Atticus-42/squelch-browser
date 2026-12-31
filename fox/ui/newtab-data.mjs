// What the start page knows, read from its address (see main.mjs newTabPageUrl). DOM-free. Everything is
// checked again here: a film's title and address come from web pages.
import { withFilmCovers } from "./film-cover.mjs";
export const TEMPLATES = Object.freeze([["desk", "Desk"], ["tonight", "Tonight"], ["bed", "Before bed"], ["quiet", "Quiet"]]);
const BEDTIME = 23 * 60 + 30;

const isWeb = url => { try { return /^https?:$/u.test(new URL(url).protocol); } catch { return false; } };
const webItems = (list, limit) => (Array.isArray(list) ? list : []).filter(item => isWeb(item?.url)).slice(0, limit)
  .map(item => ({ ...item, title: typeof item.title === "string" ? item.title : "" }));

// Null when the address carries nothing: the page has been here before (Back, Reload) and must ask.
export function readStart(hash) {
  let data;
  try { data = JSON.parse(decodeURIComponent(String(hash).replace(/^#/u, ""))); } catch { return null; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const viewing = ["hidden", "off"].includes(data.viewing) ? data.viewing : "shown";
  const start = data.start ?? {};
  return {
    private: data.private === true,
    viewing,
    films: viewing === "shown" ? withFilmCovers(webItems(data.watching, Infinity)).slice(0, 6) : [],
    recent: webItems(data.recent, 100),
    favourites: webItems(data.favourites, 12),
    search: typeof data.search === "string" && /^https:\/\/[^\s]+%s/u.test(data.search) ? data.search : null,
    template: TEMPLATES.some(([id]) => id === start.template) ? start.template : "desk",
    bedtime: Number.isInteger(start.bedtime) && start.bedtime >= 0 && start.bedtime < 1440 ? start.bedtime : BEDTIME,
    clock: start.clock !== false,
    logo: start.logo !== false
  };
}

export const hostOf = url => new URL(url).hostname.replace(/^www\./u, "");
export const shortUrl = url => url.replace(/^https?:\/\/(www\.)?/u, "").replace(/\/$/u, "");

export function matchRecent(recent, text, limit = 6) {
  const words = text.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return [];
  return recent.filter(item => words.every(word => `${shortUrl(item.url)} ${item.title}`.toLowerCase().includes(word))).slice(0, limit);
}

// One entry per site, most used first, leaving out what is already a favourite.
export function sitesOf(recent, favourites, limit = 12) {
  const seen = new Set(favourites.map(item => item.url).filter(url => new URL(url).pathname === "/").map(hostOf));
  const sites = [];
  for (const { url } of recent) {
    const host = hostOf(url);
    if (seen.has(host)) continue;
    seen.add(host);
    sites.push({ url: `${new URL(url).origin}/`, title: host });
    if (sites.length === limit) break;
  }
  return sites;
}
