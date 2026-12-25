// Conservative, DOM-free display rules. Always keep the untouched title for accessible UI.
const finite = value => typeof value === "number" && Number.isFinite(value);
const digits = text => text.replace(/[٠-٩۰-۹０-９]/gu, ch => String(ch.charCodeAt(0) - (ch <= "٩" ? 0x660 : ch <= "۹" ? 0x6f0 : 0xff10)));
const nameKey = text => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const enough = text => [...text.replace(/[\s\p{P}]/gu, "")].length >= 2;

function withoutSite(title, url) {
  let host;
  try {
    const parsed = new URL(url);
    if (!/^https?:$/u.test(parsed.protocol)) return title;
    host = parsed.hostname.replace(/^www\./u, "");
  } catch { return title; }
  const names = [host, host.split(".")[0]].map(nameKey).filter(name => name.length >= 3);
  const matches = part => {
    if (names.includes(nameKey(part))) return true;
    // URL hostnames use punycode; compare non-Latin site names through the same parser.
    if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(part)) return false;
    try {
      const candidate = new URL(`https://${part}`).hostname;
      return candidate === host || candidate === host.split(".")[0];
    } catch { return false; }
  };
  // Only remove an entire edge segment, never a word from the film's own title.
  const parts = title.split(/\s+[-–—]\s+|\s*\|\s*/u);
  if (parts.length > 1 && matches(parts.at(-1))) {
    return title.slice(0, title.lastIndexOf(parts.at(-1))).replace(/\s*(?:[-–—|])\s*$/u, "").trim();
  }
  if (parts.length > 1 && matches(parts[0])) {
    return title.slice(parts[0].length).replace(/^\s*(?:[-–—|])\s*/u, "").trim();
  }
  return title;
}

export function filmTitle({ title = "", url = "" } = {}) {
  const original = typeof title === "string" ? title : "";
  let clean = original.trim().replace(/^\(\d+\)\s+/u, "");
  clean = withoutSite(clean, url);
  clean = clean.replace(/^\[(?:480|720|1080|2160)p\]\s*/iu, "")
    .replace(/\s*\[(?:480|720|1080|2160)p\]$/iu, "");
  // "Watch ... Full Movie HD - AnyName": a complete wrapper shows that what follows it is the site's name,
  // also when that doesn't match the address.
  clean = clean.replace(/^(watch\s+.+?\s+full\s+(?:movie|film|episode)(?:\s+(?:hd|free|online))*)(?:\s+[-–—]\s+|\s*\|\s*)[^-–—|]+$/iu, "$1");
  // A bare "Watch", "HD", year or dash may be part of a real title.
  clean = clean.replace(/^watch\s+(.+?)\s+(?:full\s+(?:movie|film|episode)(?:\s+(?:hd|free|online))*|online\s+free)(?:\s+(?:480|720|1080|2160)p)?$/iu, "$1")
    .replace(/^watch\s+online\s+free\s+/iu, "")
    .replace(/(?:\s+[-–—|])?\s+(?:watch\s+online\s+free|full\s+(?:movie|film|episode)(?:\s+(?:hd|free|online))*)$/iu, "").trim();

  let year = null, season = null, episode = null;
  const yearMatch = digits(clean).match(/(?:^|\s)\(((?:19|20)\d{2})\)$/u);
  if (yearMatch) {
    year = Number(yearMatch[1]);
    const rest = clean.slice(0, yearMatch.index).trim();
    if (enough(rest)) clean = rest;
  }
  const episodeMatch = digits(clean).match(/\bS(\d{1,2})E(\d{1,3})\b|\bSeason\s+(\d{1,2})\s*[,:-]?\s*Episode\s+(\d{1,3})\b|\bEpisode\s+(\d{1,3})\b|第\s*(\d{1,3})\s*[話回集]|الحلقة\s*(\d{1,3})/iu);
  if (episodeMatch) {
    season = episodeMatch[1] !== undefined ? Number(episodeMatch[1]) : episodeMatch[3] !== undefined ? Number(episodeMatch[3]) : null;
    episode = Number(episodeMatch[2] ?? episodeMatch[4] ?? episodeMatch[5] ?? episodeMatch[6] ?? episodeMatch[7]);
    if (episodeMatch.index + episodeMatch[0].length === clean.length) {
      const rest = clean.slice(0, episodeMatch.index).replace(/\s*[-–—:|]\s*$/u, "").trim();
      if (enough(rest)) clean = rest;
    }
  }
  if (!enough(clean) || /^(?:watch|full\s+(?:movie|film|episode)(?:\s+hd)?|online\s+free)$/iu.test(clean)) clean = original;
  return { title: clean, original, year, season, episode };
}

// Seconds in, exact fractional share and seconds left out. Unknown progress has all nulls.
// now accepts a Date or epoch milliseconds; an unrepresentable finish alone is null.
export function filmTimes({ position, duration, now = new Date() } = {}) {
  if (!finite(duration) || duration <= 0 || !finite(position) || position < 0 || position > duration) {
    return { share: null, left: null, finish: null };
  }
  const left = duration - position;
  const stamp = now instanceof Date ? now.getTime() : now;
  const finish = new Date(finite(stamp) ? stamp + left * 1000 : NaN);
  return { share: position / duration, left, finish: finite(finish.getTime()) ? finish : null };
}

export function formatClock(seconds) {
  if (!finite(seconds) || seconds < 0) return "";
  const total = Math.floor(seconds), hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60, rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

export function formatLeft(seconds) {
  if (!finite(seconds) || seconds < 0) return "";
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  if (!minutes) return "less than a minute left";
  return hours ? `${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""} left` : `${minutes} min left`;
}

const validDate = date => date instanceof Date && finite(date.getTime());
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function formatFinish(date, now = new Date()) {
  if (!validDate(date) || !validDate(now)) return "";
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (sameDay(date, now)) return `at ${clock}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (sameDay(date, tomorrow)) return `tomorrow at ${clock}`;
  return `on ${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} at ${clock}`;
}

export function boltShare(share) {
  return typeof share === "number" && !Number.isNaN(share) ? Math.max(.15, Math.min(.85, share)) : .15;
}
