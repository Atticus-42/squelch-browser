// Before bed: which films end by a bedtime. DOM-free, and in real dates, so an evening that runs past
// midnight and the two nights a year when the clocks change both come out right.
import { filmTimes } from "./film-info.mjs";

const MINUTE = 60_000;
const LATE_MS = 5 * 60 * MINUTE; // up to this long after bedtime it is still the same night

export const clockLabel = minutes => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export const moveBedtime = (minutes, by) => (((minutes + by) % 1440) + 1440) % 1440;

// The bedtime that matters now: the coming one, or the one just missed when it is only hours ago.
export function bedtimeDate(minutes, now) {
  const on = days => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, Math.floor(minutes / 60), minutes % 60);
  const missed = [on(0), on(-1)].find(date => date <= now && now - date < LATE_MS);
  return missed ?? [on(0), on(1)].find(date => date > now);
}

// "2 h 38 min", rounded down: never promise more time than there is.
export function spanLabel(ms) {
  const minutes = Math.floor(Math.abs(ms) / MINUTE), hours = Math.floor(minutes / 60);
  if (!minutes) return "less than a minute";
  return hours ? `${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}` : `${minutes} min`;
}

// rows: shortest first, with where each strip ends on the axis (0 to 1). Films whose time left isn't
// known have no place on a clock, so they are left out and only counted.
export function bedPlan(films, minutes, now) {
  const bed = bedtimeDate(minutes, now);
  const until = bed - now;
  const known = films.map(film => ({ film, ...filmTimes({ position: film.position, duration: film.duration, now }) }))
    .filter(row => row.left > 0 && row.finish);
  const longest = Math.max(0, ...known.map(row => row.left * 1000));
  // Room after whichever comes last, so neither the line nor its label touches the edge.
  const range = Math.max(until, longest, 30 * MINUTE) * 1.08;
  const rows = known.sort((a, b) => a.left - b.left)
    .map(row => ({ ...row, inTime: row.finish <= bed, end: row.left * 1000 / range }));
  return {
    bed, until, range, rows,
    late: until <= 0,
    line: Math.max(0, until) / range,
    inTime: rows.filter(row => row.inTime).length,
    unknown: films.length - known.length
  };
}

// Whole hours along the axis, not too close to "now" or the bedtime label.
export function hourMarks({ range, line }, now) {
  const step = Math.max(1, Math.ceil(range / (5 * 60 * MINUTE)));
  const marks = [];
  const at = new Date(now);
  at.setMinutes(0, 0, 0);
  for (let count = 0; count < 48; count++) {
    at.setHours(at.getHours() + step);
    const place = (at - now) / range;
    if (place > .97) break;
    if (place > .1 && Math.abs(place - line) > .1) marks.push({ place, label: clockLabel(at.getHours() * 60) });
  }
  return marks;
}
