// Archived copies of pages from the Internet Archive's Wayback Machine.

const ARCHIVE_HOSTS = /(^|\.)archive\.(org|today|ph|is)$/u;

// The Wayback Machine's "latest copy" address for a web page, or null for anything that isn't an
// ordinary http(s) page (and for archive pages themselves).
export function waybackUrl(input) {
  let url;
  try { url = new URL(String(input)); } catch { return null; }
  if (!/^https?:$/u.test(url.protocol) || !url.hostname || ARCHIVE_HOSTS.test(url.hostname)) return null;
  url.hash = "";
  return `https://web.archive.org/web/2/${url.href}`;
}

// A page the server says is gone is worth an archive lookup.
export const isMissingStatus = code => code === 404 || code === 410;

// Load failures where the site itself may be gone (not "you are offline" or a certificate warning).
export const ARCHIVE_ERROR_KINDS = Object.freeze(["dns", "refused", "timeout", "dropped", "generic"]);
