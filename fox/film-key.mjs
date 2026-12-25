// The one key a film is known by: its page's address without the hash (the query stays: episodes often
// live there). The saved places, the open tabs and the command bar all use it, so an open film is
// recognised as the saved one. No Node or DOM here: the browser's own page loads this too.
const isYouTube = host => /(^|\.)youtube\.com$|^youtu\.be$/u.test(host);

// The page address a position is filed under, or null when this page is not remembered.
export function progressKey(input) {
  let url;
  try { url = new URL(String(input)); } catch { return null; }
  if (!/^https?:$/u.test(url.protocol) || isYouTube(url.hostname)) return null;
  url.hash = "";
  return url.href;
}
