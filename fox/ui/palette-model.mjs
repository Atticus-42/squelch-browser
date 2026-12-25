// Pure rules for the command bar: what it opens on, how commands rank and how the focus rows
// collapse. Kept free of the DOM so they can be tested on their own (see test/palette-model.test.mjs).

// Shown (in this order) until the person has used enough commands to have recents of their own.
export const DEFAULT_RECENT_COMMANDS = Object.freeze(["new-tab", "reopen-tab", "bookmark", "find", "settings"]);
export const RECENT_SHOWN = 5;
// Remembered a little deeper than shown, so a command that drops out can come back.
export const RECENT_KEPT = 12;
export const FOCUS_COMMAND = "focus-session";
export const FOCUS_MINUTES = Object.freeze([25, 50, 90]);
// Commands that only repeat a standard key. They stay searchable but leave the empty-query list.
export const KEY_DUPLICATES = Object.freeze(["zoom-in", "zoom-out", "reload", "back", "forward"]);

export function matchesQuery(query, ...fields) {
  if (!query) return true;
  const haystack = fields.join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/u).every(word => haystack.includes(word));
}

// Storage is untrusted: keep short strings only, no repeats, and no more than RECENT_KEPT.
export function cleanRecents(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(item => typeof item === "string" && item && item.length <= 60))].slice(0, RECENT_KEPT);
}

export function rememberCommand(recents, name) {
  if (typeof name !== "string" || !name) return cleanRecents(recents);
  return cleanRecents([name, ...cleanRecents(recents).filter(item => item !== name)]);
}

// The commands the empty bar opens on: recent ones that still exist, topped up from the defaults.
export function recentCommandNames(recents, available, count = RECENT_SHOWN) {
  const have = new Set(available);
  const picked = [];
  for (const name of [...cleanRecents(recents), ...DEFAULT_RECENT_COMMANDS]) {
    if (have.has(name) && !picked.includes(name)) picked.push(name);
    if (picked.length === count) break;
  }
  return picked;
}

// Empty query: recents first, then everything else except pure duplicates of standard keys.
export function emptyQueryOrder(available, recents) {
  const lead = recentCommandNames(recents, available);
  const hidden = new Set(KEY_DUPLICATES);
  return [...lead, ...available.filter(name => !lead.includes(name) && !hidden.has(name))];
}

function startsAWord(text, word) {
  return text.split(/[^a-z0-9]+/u).some(part => part.startsWith(word));
}

// With a query: the commands that match, best first. A label that starts with the query beats one
// where a word does, which beats one that merely contains it; ties keep recent commands ahead.
export function rankCommands(commands, query, recents = []) {
  const words = String(query ?? "").trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const kept = cleanRecents(recents);
  const rank = name => { const at = kept.indexOf(name); return at < 0 ? Infinity : at; };
  const score = label => {
    if (!words.length) return 0;
    const text = label.toLowerCase();
    if (text.startsWith(words.join(" "))) return 0;
    return words.every(word => startsAWord(text, word)) ? 1 : 2;
  };
  return commands
    .map((command, order) => ({ command, order, score: score(command.label) }))
    .filter(({ command }) => matchesQuery(words.join(" "), command.label, ...(command.keywords ?? [])))
    .sort((a, b) => a.score - b.score || rank(a.command.name) - rank(b.command.name) || a.order - b.order)
    .map(({ command }) => command);
}

// Most rows of each kind while something is typed. Commands come after these lists, so without a limit
// enough matching bookmarks would push a command off the bar altogether.
export const GROUP_LIMITS = Object.freeze({ tabs: 10, bookmarks: 10, archived: 5, split: 8 });
const LEADING_COMMANDS = 3;

// How many of the ranked commands go above tabs and bookmarks: those the query names from the start.
export function leadingCommandCount(ranked, query) {
  const text = String(query ?? "").trim().toLowerCase().split(/\s+/u).join(" ");
  if (text.length < 2) return 0;
  const named = ranked.filter(command => command.label.toLowerCase().startsWith(text)).length;
  return Math.min(named, LEADING_COMMANDS);
}

// Moves the focus length left or right inside the one "Focus session" row.
// Returns null at either end, so the arrow key can fall back to moving the text cursor.
export function stepFocusChoice(index, direction) {
  const next = index + (direction < 0 ? -1 : 1);
  return next < 0 || next >= FOCUS_MINUTES.length ? null : next;
}

export function focusChoiceIndex(minutes) {
  const at = FOCUS_MINUTES.indexOf(Number(minutes));
  return at < 0 ? 0 : at;
}
