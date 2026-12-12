// The release check of the public edition. Squelch asks GitHub once a day whether a newer release
// exists. In "notify" mode it tells the person once ("Squelch 0.2.0 is available" with Download and
// Later); in "auto" mode an installed Squelch then downloads and verifies the update itself (see
// release-update.mjs), and anywhere else "auto" behaves like "notify". The check is one
// unauthenticated GET of the "latest release" document: no cookies, no account, no ID of any kind
// (GitHub sees an IP address, as any website would).
// Everything here takes its network, clock and storage as arguments so it can be tested offline.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const RELEASE_MODES = Object.freeze(["auto", "notify", "off"]);
// Like other browsers: updates install themselves unless the person chooses otherwise.
export const DEFAULT_RELEASE_MODE = "auto";
export const RELEASES_API = "https://api.github.com/repos/Atticus-42/squelch-browser/releases/latest";
export const RELEASES_PAGE = "https://github.com/Atticus-42/squelch-browser/releases";
// A scheduled check runs at most this often, however often Squelch is started.
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const REQUEST_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 1_000_000;

export const releaseModeOf = settings => (RELEASE_MODES.includes(settings?.updates?.mode) ? settings.updates.mode : DEFAULT_RELEASE_MODE);

// Semantic versions: 1.2.3, optionally with a "v" and a pre-release such as -beta.2.
const SEMVER = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/u;

export function parseVersion(text) {
  const match = SEMVER.exec(String(text ?? "").trim());
  if (!match) return null;
  return { core: match.slice(1, 4).map(Number), pre: match[4] ? match[4].split(".") : [] };
}

const isNumeric = part => /^\d+$/u.test(part);

// Semver precedence: the three numbers first; a pre-release is older than its release; pre-release
// parts compare one by one (numbers as numbers, and a number is older than a word). null: not a version.
export function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  if (!x || !y) return null;
  for (let index = 0; index < 3; index++) if (x.core[index] !== y.core[index]) return Math.sign(x.core[index] - y.core[index]);
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let index = 0; index < Math.min(x.pre.length, y.pre.length); index++) {
    const [left, right] = [x.pre[index], y.pre[index]];
    if (left === right) continue;
    if (isNumeric(left) && isNumeric(right)) return Math.sign(Number(left) - Number(right));
    if (isNumeric(left) !== isNumeric(right)) return isNumeric(left) ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return Math.sign(x.pre.length - y.pre.length);
}

// A version that can't be read is never "newer": a strange answer must not nag anyone.
export const isNewerVersion = (candidate, current) => compareVersions(candidate, current) === 1;

// The release document's useful part, or null when it isn't an installable release.
export function releaseFromApi(json) {
  if (!json || typeof json !== "object" || json.draft === true || json.prerelease === true) return null;
  const tag = typeof json.tag_name === "string" ? json.tag_name.trim() : "";
  const parsed = parseVersion(tag);
  if (!parsed) return null;
  const version = tag.replace(/^v/u, "");
  // The page to open is always on the project's own releases page, whatever the document says.
  const url = typeof json.html_url === "string" && json.html_url.startsWith(`${RELEASES_PAGE}/`) ? json.html_url : `${RELEASES_PAGE}/tag/${encodeURIComponent(tag)}`;
  return { version, url };
}

// Resolves to { release } (null when the project has no release yet) or throws an Error with a short message.
export async function fetchLatestRelease({ fetchImpl, timeoutMs = REQUEST_TIMEOUT_MS, apiUrl = RELEASES_API }) {
  let response;
  try {
    response = await fetchImpl(apiUrl, {
      headers: { Accept: "application/vnd.github+json" },
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    throw new Error(error?.name === "TimeoutError" || error?.name === "AbortError" ? "GitHub didn't answer in time." : "Couldn't reach GitHub.");
  }
  // GitHub answers 404 while a project has no published release.
  if (response.status === 404) return { release: null };
  if (response.status === 403 || response.status === 429) throw new Error("GitHub is limiting requests right now.");
  if (!response.ok) throw new Error(`GitHub answered with status ${response.status}.`);
  let json;
  try {
    const text = await response.text();
    if (text.length > MAX_BODY_CHARS) throw new Error("too large");
    json = JSON.parse(text);
  } catch {
    throw new Error("GitHub's answer couldn't be read.");
  }
  const release = releaseFromApi(json);
  if (!release) {
    // Drafts and pre-releases are skipped on purpose; anything else unreadable is an error.
    if (json?.draft === true || json?.prerelease === true) return { release: null };
    throw new Error("GitHub's answer didn't contain a release version.");
  }
  return { release };
}

// A tiny JSON file in the profile; a missing or damaged file just means "never checked".
export function createJsonFileStore(file) {
  return {
    async read() {
      try {
        const value = JSON.parse(await readFile(file, "utf8"));
        return value && typeof value === "object" ? value : null;
      } catch {
        return null;
      }
    },
    async write(value) {
      await mkdir(dirname(file), { recursive: true });
      const temporary = `${file}.tmp`;
      await writeFile(temporary, JSON.stringify(value));
      await rename(temporary, file);
    }
  };
}

const validStored = saved => {
  const latest = saved?.latest && parseVersion(saved.latest.version) && typeof saved.latest.url === "string" && saved.latest.url.startsWith(`${RELEASES_PAGE}/`)
    ? { version: String(saved.latest.version), url: saved.latest.url } : null;
  return {
    checkedAt: Number.isFinite(saved?.checkedAt) ? saved.checkedAt : null,
    latest,
    notified: typeof saved?.notified === "string" && parseVersion(saved.notified) ? saved.notified : ""
  };
};

/* Keeps the check state: when it last ran, the newest release it saw, and which version the person
   was already told about, so each version produces one notice. A scheduled check (checkIfDue) respects
   the mode and the daily limit; a manual check (check) is what "Check for updates" runs, any time. */
export function createReleaseChecker({ currentVersion, fetchImpl, getMode, store, now = Date.now, onChange = () => {}, onAvailable = () => false, intervalMs = CHECK_INTERVAL_MS, apiUrl = RELEASES_API }) {
  let state = { status: "idle", checkedAt: null, latest: null, error: "", notified: "" };
  let busy = null;

  const newer = () => Boolean(state.latest && isNewerVersion(state.latest.version, currentVersion));
  const snapshot = () => {
    const mode = getMode();
    const status = state.status === "idle" && mode === "off" ? "off" : state.status;
    return {
      status,
      mode,
      available: true,
      ready: false,
      notes: [],
      current: null,
      currentVersion,
      latest: newer() ? state.latest : null,
      checkedAt: state.checkedAt,
      error: state.error
    };
  };
  const set = changes => {
    state = { ...state, ...changes };
    onChange(snapshot());
  };
  const persist = () => store.write({ checkedAt: state.checkedAt, latest: state.latest, notified: state.notified }).catch(() => {});

  async function load() {
    const saved = validStored(await store.read());
    state = { ...state, ...saved, status: saved.checkedAt === null ? "idle" : "current" };
    if (newer()) state.status = "available";
    else state.latest = null;
    return snapshot();
  }

  // Tell the person about the newest version once; if there was no window to tell, try again later.
  function announce(manual) {
    if (!newer() || state.notified === state.latest.version) return;
    if (manual || onAvailable(state.latest)) state.notified = state.latest.version;
  }

  function check({ manual = false } = {}) {
    if (busy) return busy;
    busy = (async () => {
      set({ status: "checking", error: "" });
      // Failed attempts count too: even a flaky connection is asked at most once a day.
      const attemptedAt = now();
      try {
        const { release } = await fetchLatestRelease({ fetchImpl, apiUrl });
        state = { ...state, checkedAt: attemptedAt, latest: release };
        state.status = newer() ? "available" : "current";
        announce(manual);
      } catch (error) {
        state = { ...state, checkedAt: attemptedAt, status: "error", error: String(error?.message ?? error).slice(0, 200) };
      }
      await persist();
      onChange(snapshot());
      return snapshot();
    })().finally(() => { busy = null; });
    return busy;
  }

  const due = () => {
    const time = now();
    return state.checkedAt === null || state.checkedAt > time || time - state.checkedAt >= intervalMs;
  };

  // A notice that couldn't be shown earlier (no window yet, or an automatic update was being tried
  // first) can be shown now, without asking GitHub anything.
  async function announcePending() {
    if (getMode() === "off" || busy) return snapshot();
    const before = state.notified;
    announce(false);
    if (state.notified !== before) await persist();
    return snapshot();
  }

  async function checkIfDue() {
    if (getMode() === "off" || busy) return snapshot();
    return due() ? check() : announcePending();
  }

  return { load, check, checkIfDue, announcePending, snapshot, isBusy: () => Boolean(busy), releaseUrl: () => (newer() ? state.latest.url : RELEASES_PAGE) };
}
