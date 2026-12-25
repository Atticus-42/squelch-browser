// The start page's own choices (which template, when bedtime is, what Quiet shows) and the data the page
// is given. Kept apart from main.mjs so it can be tested without a window. The page itself is ui/newtab.*.
export const START_TEMPLATES = Object.freeze(["tonight", "bed", "desk", "quiet"]);
export const DEFAULT_BEDTIME = 23 * 60 + 30; // minutes after midnight
export const FAVOURITES_SHOWN = 12;

export function startPageOf(settings) {
  const saved = settings?.startPage ?? {};
  return {
    template: START_TEMPLATES.includes(saved.template) ? saved.template : "tonight",
    bedtime: validStartPage("bedtime", saved.bedtime) ? saved.bedtime : DEFAULT_BEDTIME,
    clock: typeof saved.clock === "boolean" ? saved.clock : true,
    logo: typeof saved.logo === "boolean" ? saved.logo : true,
    // Only asked in an edition that brings a new tab page of its own: true picks this start page instead.
    squelch: saved.squelch === true
  };
}

export function validStartPage(name, value) {
  if (name === "template") return START_TEMPLATES.includes(value);
  if (name === "bedtime") return Number.isInteger(value) && value >= 0 && value < 24 * 60;
  if (["clock", "logo", "squelch"].includes(name)) return typeof value === "boolean";
  return false;
}

// What Settings saves for its one list: a template, or "own" for the new tab page the edition brings.
export function withStartChoice(startPage, choice) {
  const current = startPageOf({ startPage });
  if (choice === "own") return { ...current, squelch: false };
  return validStartPage("template", choice) ? { ...current, template: choice, squelch: true } : null;
}

// With viewing details hidden, a page address or title could still name a film, so each site is reduced
// to its front page and its host name, once each. The order (most used first) stays.
export function siteRoots(entries) {
  const roots = new Map();
  for (const entry of entries ?? []) {
    let url;
    try { url = new URL(entry.url); } catch { continue; }
    if (!/^https?:$/u.test(url.protocol) || roots.has(url.origin)) continue;
    roots.set(url.origin, { url: `${url.origin}/`, title: url.hostname.replace(/^www\./u, "") });
  }
  return [...roots.values()];
}

// Bookmarks for Desk: the ones on the bookmarks bar first, then those inside folders.
export function favouritesOf(bookmarks, limit = FAVOURITES_SHOWN) {
  const web = (bookmarks ?? []).filter(item => /^https?:/iu.test(item?.url ?? ""));
  return [...web.filter(item => !item.folder), ...web.filter(item => item.folder)]
    .slice(0, limit).map(({ url, title }) => ({ url, title: String(title ?? "").slice(0, 160) }));
}

// Resume and Start over are chosen on the start page, but the film's own page has to do the seeking. The
// choice waits here until that page's player asks where the film was left, and is used once.
export function createOpenChoices({ now = Date.now, keepMs = 5 * 60 * 1000 } = {}) {
  const waiting = new Map();
  return {
    set(key, action) {
      if (!key || !["resume", "over"].includes(action)) return false;
      for (const [other, choice] of waiting) if (now() - choice.at > keepMs) waiting.delete(other);
      waiting.set(key, { action, at: now() });
      return true;
    },
    // `fits`: whether the player that asks has the film saved; another video on the page leaves the choice.
    take(key, fits = true) {
      if (!fits) return null;
      const choice = waiting.get(key);
      waiting.delete(key);
      return choice && now() - choice.at <= keepMs ? choice.action : null;
    }
  };
}
