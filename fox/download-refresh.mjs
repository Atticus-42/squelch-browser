// "Refresh download address": when a link has expired, the download keeps what it already has and
// takes the fresh address from the next matching download the person starts.

// How long Squelch waits for the fresh download after "Refresh address" is chosen.
export const REFRESH_WINDOW_MS = 5 * 60 * 1000;

// A link has expired when the server refuses it (403) or says it is gone (410). A 404 counts only
// once the download had started, because then the file was there a moment ago.
export function isExpiredLink({ httpStatus = null, received = 0 } = {}) {
  const status = Number(httpStatus);
  if (status === 403 || status === 410) return true;
  return status === 404 && Number(received) > 0;
}

// Reads the status out of a message such as "Server answered 403" (older saved downloads).
export function statusFromMessage(message) {
  const match = /Server answered (\d{3})/u.exec(String(message ?? ""));
  return match ? Number(match[1]) : null;
}

// File names compare without case or a " (2)" copy number.
export function comparableName(name) {
  return String(name ?? "").trim().toLowerCase().replace(/ \(\d+\)(?=\.[^./\\]*$|$)/u, "");
}

/**
 * Does a download that has just started stand in for the one waiting for a fresh address?
 * `waiting`: { names: [file names the item is known by], total, until } (until: ms timestamp).
 * `incoming`: { fileName, total } of the new download. Same name, or the same known size.
 */
export function matchesRefresh(waiting, incoming, now = Date.now()) {
  if (!waiting || !incoming || !(waiting.until > now)) return false;
  const name = comparableName(incoming.fileName);
  if (name && (waiting.names ?? []).some(known => comparableName(known) === name)) return true;
  return Number(waiting.total) > 0 && Number(incoming.total) > 0 && Number(waiting.total) === Number(incoming.total);
}
