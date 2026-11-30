import { siteOf } from "./content-blocker.mjs";

// Second-level labels that only make sense under a country suffix (co.uk, com.au).
const SUFFIX_LABELS = new Set(["co", "com", "net", "org", "gov", "edu", "ac", "or", "ne", "go", "mil", "gv", "nic", "ltd", "plc"]);

export const MINUTE = 60_000;
export const FOCUS_DURATIONS = Object.freeze([25, 50, 90]);
export const DEFAULT_FOCUS_SITES = Object.freeze([
  "youtube.com", "reddit.com", "x.com", "twitter.com", "facebook.com",
  "instagram.com", "tiktok.com", "netflix.com", "twitch.tv"
]);

export function focusSite(value) {
  try {
    const url = new URL(String(value).includes("://") ? value : `https://${value}`);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    const host = url.hostname.toLowerCase().replace(/\.$/u, "");
    if (host === "localhost" || /^[\d.]+$/u.test(host) || host.includes(":")) return host;
    const site = siteOf(host);
    const labels = site.split(".");
    // A bare suffix such as "com" or "co.uk" is not a site.
    if (labels.length < 2 || labels.some(label => !label) || (labels.length === 2 && labels[1].length === 2 && SUFFIX_LABELS.has(labels[0]))) return "";
    return site;
  } catch { return ""; }
}

export function focusPreferences(value) {
  return {
    sites: Array.isArray(value?.sites)
      ? [...new Set(value.sites.slice(0, 200).filter(site => typeof site === "string").map(focusSite).filter(Boolean))]
      : [...DEFAULT_FOCUS_SITES],
    quietNotifications: value?.quietNotifications === true
  };
}

function weekStart(at) {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  return date.getTime();
}
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

// The clock is supplied by the caller; no timer or disk access is needed to exercise the rules.
export function createFocusTimer({ saved = {}, now = Date.now, persist = () => {}, onComplete = () => {} } = {}) {
  let session = null;
  let sessionsCompleted = count(saved?.sessionsCompleted);
  let week = saved?.week?.start === weekStart(now())
    ? { start: saved.week.start, minutes: count(saved.week.minutes) } : { start: weekStart(now()), minutes: 0 };
  const input = saved?.session;
  if (input && (input.kind === "break" ? input.minutes === 5 : FOCUS_DURATIONS.includes(input.minutes)) &&
      Number.isSafeInteger(input.startedAt) && input.startedAt > 0 && input.endAt === input.startedAt + input.minutes * MINUTE) {
    session = {
      startedAt: input.startedAt, endAt: input.endAt, minutes: input.minutes,
      kind: input.kind === "break" ? "break" : "focus", held: count(input.held),
      allowances: Object.fromEntries(Object.entries(input.allowances ?? {}).filter(([site, until]) =>
        site === focusSite(site) && Number.isSafeInteger(until) && until >= input.startedAt && until <= input.endAt))
    };
  }
  const snapshot = () => structuredClone({ session, sessionsCompleted, week });
  const save = () => persist(snapshot());
  const active = () => session && now() < session.endAt;
  const resetWeek = () => {
    if (week.start !== weekStart(now())) week = { start: weekStart(now()), minutes: 0 };
  };

  return {
    tick() {
      resetWeek();
      if (!session || now() < session.endAt) return false;
      const completed = session;
      session = null;
      if (completed.kind === "focus") {
        sessionsCompleted++;
        week.minutes += Math.floor(Math.max(0, completed.endAt - Math.max(completed.startedAt, week.start)) / MINUTE);
      }
      save();
      onComplete({ minutes: completed.minutes, held: completed.held, kind: completed.kind });
      return true;
    },
    start(minutes, kind = "focus") {
      this.tick();
      if (session || (kind === "break" ? minutes !== 5 : !FOCUS_DURATIONS.includes(minutes))) return false;
      const startedAt = now();
      session = { startedAt, endAt: startedAt + minutes * MINUTE, minutes, kind: kind === "break" ? "break" : "focus", held: 0, allowances: {} };
      save();
      return true;
    },
    end() {
      this.tick();
      session = null;
      save();
    },
    blockedSite(url, sites) {
      const site = focusSite(url);
      return active() && session.kind === "focus" && sites.includes(site) && !(session.allowances[site] > now()) ? site : "";
    },
    hold(url, sites) {
      const site = this.blockedSite(url, sites);
      if (site) { session.held++; save(); }
      return site;
    },
    allow(site) {
      if (!active() || session.kind !== "focus" || !site || site !== focusSite(site) || Object.hasOwn(session.allowances, site)) return false;
      session.allowances[site] = Math.min(session.endAt, now() + 5 * MINUTE);
      save();
      return true;
    },
    view() {
      resetWeek();
      return {
        running: Boolean(active()), kind: active() ? session.kind : null,
        endAt: session?.endAt ?? 0, minutes: session?.minutes ?? 25,
        minutesLeft: active() ? Math.ceil((session.endAt - now()) / MINUTE) : 0,
        progress: active() ? Math.max(0, Math.min(1, 1 - (session.endAt - now()) / (session.minutes * MINUTE))) : 0,
        held: session?.held ?? 0, sessionsCompleted, minutesThisWeek: week.minutes
      };
    },
    canAllow: site => Boolean(active() && session.kind === "focus" && !Object.hasOwn(session.allowances, site)),
    snapshot
  };
}
