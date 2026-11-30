// Icons for the sites in the taskbar menu. Windows only shows icons from files on disk, so each
// site's own icon is fetched from the site itself (the icon its open tab uses, or /favicon.ico),
// never from a third-party icon service, and saved as a small .ico in Squelch's profile. A site
// whose icon can't be fetched gets the globe icon. Saved icons are reused for a week.
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { icoFromBitmaps } from "./ico.mjs";

export const ICON_SIZES = [16, 24, 32, 48];
const MAX_BYTES = 512 * 1024;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

export const hostKey = url => {
  try {
    const { protocol, hostname } = new URL(url);
    return /^https?:$/u.test(protocol) ? hostname.toLowerCase().replace(/[^a-z0-9.-]/gu, "_") : null;
  } catch {
    return null;
  }
};

export function createSiteIcons({ dir, fetchImage, decode, now = Date.now, timeoutMs = 4000 }) {
  const failed = new Map(); // host -> when it last failed (not retried for an hour)
  const pending = new Map();

  async function load(host, candidates) {
    for (const url of candidates) {
      try {
        const bytes = await Promise.race([fetchImage(url), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs))]);
        if (!bytes || !bytes.length || bytes.length > MAX_BYTES) continue;
        const images = decode(bytes, ICON_SIZES);
        if (!images?.length) continue;
        mkdirSync(dir, { recursive: true });
        const path = join(dir, `${host}.ico`);
        writeFileSync(path, icoFromBitmaps(images));
        return path;
      } catch { /* try the next address */ }
    }
    failed.set(host, now());
    return null;
  }

  // The saved icon for a site, fetching it first when needed; null when there is none.
  async function iconFor(url, faviconUrl = "") {
    const host = hostKey(url);
    if (!host) return null;
    const path = join(dir, `${host}.ico`);
    try {
      if (existsSync(path) && now() - statSync(path).mtimeMs < KEEP_MS) return path;
    } catch { /* fetch it again */ }
    if (now() - (failed.get(host) ?? -Infinity) < 60 * 60 * 1000) return existsSync(path) ? path : null;
    if (pending.has(host)) return pending.get(host);
    const origin = new URL(url).origin;
    const candidates = [...new Set([faviconUrl, `${origin}/favicon.ico`].filter(item => /^https?:\/\//iu.test(item ?? "")))];
    const job = load(host, candidates).finally(() => pending.delete(host));
    pending.set(host, job);
    return job;
  }

  return { iconFor };
}
