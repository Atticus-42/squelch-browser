// Chromium security updates. Squelch's web engine is the Chromium inside Electron, so staying safe means
// moving to each new Electron patch release (Chromium security fixes land there within days).
// Electron supports the newest three major versions; older ones get no fixes at all.

export const SUPPORTED_MAJORS = 3;

// May Squelch ask the npm registry / GitHub for new Electron versions right now? Never without a build
// (public edition, or running from source); on a schedule only while updates are not "off"; a person
// pressing "Check now" is a request of their own, so that works whatever the mode.
export const engineCheckAllowed = ({ hasBuild, mode, manual = false }) => Boolean(hasBuild) && (manual || mode !== "off");
const NPM_URL = "https://registry.npmjs.org/electron";
const CASTLABS_URL = "https://api.github.com/repos/castlabs/electron-releases/releases?per_page=40";

const parse = version => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:\+wvcus)?$/u.exec(String(version ?? ""));
  return match ? match.slice(1, 4).map(Number) : null;
};
export const compareVersions = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) return 0;
  for (let index = 0; index < 3; index++) if (x[index] !== y[index]) return x[index] - y[index];
  return 0;
};

// Stable versions (no alpha/beta), plain "44.4.5" strings.
export function stableVersions(list) {
  return [...new Set((list ?? []).map(version => String(version).replace(/^v/u, "").replace(/\+wvcus$/u, "")).filter(version => parse(version)))]
    .sort(compareVersions);
}

// What to do about the Electron in use: the newest patch of the same major (security fixes), and
// whether the major itself is past support.
export function electronAdvice(current, available) {
  const versions = stableVersions(available);
  const [major] = parse(current) ?? [0];
  const newestMajor = Math.max(0, ...versions.map(version => parse(version)[0]));
  const samePatch = versions.filter(version => parse(version)[0] === major).at(-1) ?? null;
  const newest = versions.at(-1) ?? null;
  return {
    current,
    patch: samePatch && compareVersions(samePatch, current) > 0 ? samePatch : null,
    newestMajor,
    newest,
    supported: newestMajor - major < SUPPORTED_MAJORS
  };
}

export async function availableElectronVersions({ drm = false, fetchImpl = fetch } = {}) {
  if (drm) {
    const releases = await (await fetchImpl(CASTLABS_URL, { headers: { Accept: "application/vnd.github+json" } })).json();
    return (Array.isArray(releases) ? releases : []).filter(release => !release.prerelease && /\+wvcus$/u.test(release.tag_name)).map(release => release.tag_name);
  }
  const data = await (await fetchImpl(NPM_URL, { headers: { Accept: "application/vnd.npm.install-v1+json" } })).json();
  return Object.keys(data?.versions ?? {});
}
