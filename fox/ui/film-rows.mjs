// Which unfinished films the command bar lists, and what each row says. Free of the DOM
// (see test/film-rows.test.mjs).
import { progressKey } from "../film-key.mjs";
import { withFilmCovers } from "./film-cover.mjs";
import { filmTimes, filmTitle, formatClock, formatLeft } from "./film-info.mjs";
import { matchesQuery } from "./palette-model.mjs";

export const FILM_LIMIT = 5;

const LENGTH = /^(?:(?:under|below|within|up\s+to|less\s+than|max|<=?|≤)\s*)?(?:(\d{1,2}(?:[.,]\d)?)\s*(?:hours?|hrs?|h))?\s*(?:(\d{1,3})\s*(?:minutes?|mins?|m))?(?:\s+left)?$/iu;

// "30 min", "30m", "1 h", "1 h 30 min", "under 45 min": how many minutes the person has. Else null.
export function timeLimit(query) {
  const found = LENGTH.exec(String(query ?? "").trim());
  if (!found || (found[1] === undefined && found[2] === undefined)) return null;
  return Math.round(Number((found[1] ?? "0").replace(",", ".")) * 60) + Number(found[2] ?? 0) || null;
}

export function filmHeading(query) {
  const limit = timeLimit(query);
  return limit ? `Films with ${formatLeft(limit * 60).replace(/ left$/u, "")} or less left` : "Unfinished films";
}

// One set of covers for the whole list, made once for each list the bar is given (not once for each key typed).
const listCovers = new WeakMap();
function coversOf(films) {
  if (!listCovers.has(films)) listCovers.set(films, withFilmCovers(films.map(film => film ?? {})).map(film => film.cover));
  return listCovers.get(films);
}

// The rows for a query, newest first. `tabs` are this window's tabs; `elsewhere` on a film means another
// window has it open. The film on screen is left out, as its tab is. `keys` holds the listed films, so
// the caller can leave out the tabs and bookmarks that would show them a second time.
export function filmRows({ films = [], tabs = [], activeTabId = null, query = "" } = {}) {
  const open = new Set();
  let current = null;
  for (const tab of tabs) {
    const key = tab.url ? progressKey(tab.url) : null;
    if (key && tab.id === activeTabId) current = key;
    else if (key) open.add(key);
  }
  const limit = timeLimit(query);
  const picked = [];
  for (const [index, film] of films.entries()) {
    const key = progressKey(film?.url);
    const { left, share } = filmTimes(film ?? {});
    if (!key || key === current || left === null) continue;
    const { title, original, season, episode } = filmTitle(film);
    // Whole minutes, as the row shows them: a film that says "30 min left" fits in 30 minutes.
    if (limit === null ? !matchesQuery(query, title, original, film.url) : Math.floor(left / 60) > limit) continue;
    picked.push({
      key, share, title: title || new URL(key).hostname, original: original || key, cover: coversOf(films)[index],
      episode: Number.isSafeInteger(episode) ? `${Number.isSafeInteger(season) ? `S${season} ` : ""}E${episode}` : "",
      left: formatLeft(left), action: open.has(key) || film.elsewhere ? "Switch to tab" : `Resume at ${formatClock(film.position)}`
    });
    if (picked.length === FILM_LIMIT) break;
  }
  return { rows: picked, keys: new Set(picked.map(row => row.key)) };
}
