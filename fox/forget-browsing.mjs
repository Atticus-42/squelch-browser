// Forgetting where you've been: history, the places saved in videos (Continue watching), and closed tabs
// and windows. One function for every way to clear them (Settings, and the History page's clear, "Forget
// site" and remove), so no list keeps a title the others have dropped.
import { isOnSite } from "./history-store.mjs";
import { progressKey } from "./watch-progress.mjs";

// scope is one of { from } (everything since that time; -Infinity for all of it), { host } (a site and its
// subdomains) or { urls } (single pages). Returns how much left history: visits for a time, else pages.
export function forgetBrowsing({ historyStore, watchProgress, recentlyClosed, tabManagers = [] }, { from, host, urls }) {
  const forgetClosed = match => { for (const manager of tabManagers) manager.forgetClosedTabs(match); };
  let removed = 0;
  if (from === -Infinity) {
    removed = historyStore.size();
    historyStore.clear();
    watchProgress?.clear();
    recentlyClosed?.clear();
    forgetClosed(() => true);
  } else if (Number.isFinite(from)) {
    removed = historyStore.removeRange(from);
    watchProgress?.removeWhere(entry => entry.updatedAt >= from);
    recentlyClosed?.removeSince(from);
    forgetClosed(entry => entry.closedAt >= from);
  } else if (host) {
    const onSite = url => isOnSite(url, host);
    removed = historyStore.forgetSite(host);
    watchProgress?.removeWhere(entry => onSite(entry.url));
    recentlyClosed?.removePages(onSite);
    forgetClosed(entry => onSite(entry.url));
  } else if (Array.isArray(urls)) {
    const pages = new Set(urls);
    // A place in a video is filed without the address's #part.
    const films = new Set(urls.map(progressKey).filter(Boolean));
    removed = historyStore.removeUrls(urls);
    watchProgress?.removeWhere(entry => films.has(entry.url));
    recentlyClosed?.removePages(url => pages.has(url));
    forgetClosed(entry => pages.has(entry.url));
  }
  // Written now, not after the usual delay: what was cleared should not stay on disk.
  historyStore.flush();
  watchProgress?.flush();
  return removed;
}
