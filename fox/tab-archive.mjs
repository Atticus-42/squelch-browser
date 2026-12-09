import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const ARCHIVE_HOURS = Object.freeze([0, 12, 24, 72, 168]);
export const archiveHours = value => ARCHIVE_HOURS.includes(value) ? value : 24;
const DAY = 86_400_000;
const webUrl = value => {
  try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) ? url.href : null; } catch { return null; }
};

export function pickTabsToArchive({ tabs = [], activeTabId, split, isPrivate = false, hours = 24, now = Date.now() }) {
  const interval = archiveHours(hours);
  if (isPrivate || !interval) return [];
  return tabs.filter(tab => tab.id !== activeTabId && tab.id !== split?.left && tab.id !== split?.right
    && tab.workspaceId !== "private" && !tab.pinned && !tab.audible && !tab.pictureInPicture
    && !tab.panel && !tab.unfinishedDownload && !tab.unsavedInput && !tab.loading && tab.safetyKnown === true
    && webUrl(tab.url) && Number.isFinite(tab.lastUsedAt) && tab.lastUsedAt >= 0
    && now - tab.lastUsedAt >= interval * 3_600_000).map(tab => tab.id);
}

export function createArchiveStore({ filePath, now = Date.now }) {
  let items = [];
  const text = (value, length) => typeof value === "string" ? value.slice(0, length) : "";
  function clean(values) {
    const cutoff = now() - 30 * DAY;
    const seen = new Set();
    return (Array.isArray(values) ? values : []).flatMap(item => {
      const url = webUrl(item?.url);
      if (!url || !Number.isFinite(item.archivedAt) || item.archivedAt <= cutoff || item.workspaceId === "private") return [];
      const id = text(item.id, 80) || randomUUID();
      if (seen.has(id)) return [];
      seen.add(id);
      const favicon = text(item.favicon, 32_768);
      return [{ id, url, title: text(item.title, 160), favicon: /^(https?:\/\/|data:image\/)/iu.test(favicon) ? favicon : "",
        workspaceId: /^[a-z0-9-]{1,40}$/u.test(item.workspaceId ?? "") ? item.workspaceId : "default",
        groupName: text(item.groupName, 40), archivedAt: item.archivedAt }];
    }).sort((a, b) => b.archivedAt - a.archivedAt).slice(0, 500);
  }
  function save(next) {
    mkdirSync(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    renameSync(temporary, filePath);
    items = next;
  }
  // A missing, damaged or unwritable archive starts empty: this runs during startup and must not throw.
  try { items = clean(JSON.parse(readFileSync(filePath, "utf8"))); save(items); } catch { /* start empty */ }
  return {
    list() {
      const next = clean(items);
      if (next.length !== items.length) save(next);
      return next.map(item => ({ ...item }));
    },
    add(values) {
      const added = clean(values.map(value => ({ ...value, id: randomUUID() })));
      save(clean([...added, ...items]));
      return added.filter(item => items.some(saved => saved.id === item.id));
    },
    remove(ids) { const remove = new Set(ids); save(clean(items.filter(item => !remove.has(item.id)))); },
    clear() { save([]); }
  };
}
