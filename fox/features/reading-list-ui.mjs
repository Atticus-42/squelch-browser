// Reading list: "Add to reading list" on pages, links and tabs (and the command bar), and a
// "Reading list" submenu in the Squelch menu — unread pages first; opening one marks it read.
import { addToReadingList, clearRead, cleanReadingList, markRead, removeFromReadingList, unread } from "../reading-list.mjs";

import { ctx } from "../app-context.mjs";

async function update(change) {
  const settings = await ctx.settingsStore.load();
  const next = change(cleanReadingList(settings.readingList));
  await ctx.settingsStore.save({ ...settings, readingList: next.list ?? next });
  return next;
}

export async function addPage(url, title) {
  const result = await update(list => addToReadingList(list, { url, title }));
  ctx.toast?.(result.added ? "Added to your reading list" : "Already in your reading list");
  return result.added;
}

async function openItem(item) {
  await update(list => markRead(list, item.id, true));
  ctx.tabManager.createTab(item.url);
}

const label = text => String(text).slice(0, 70).replaceAll("&", "&&");

// The "Reading list" submenu for the Squelch menu.
export async function readingListMenu() {
  const list = cleanReadingList((await ctx.settingsStore.load()).readingList);
  const fresh = unread(list);
  const read = list.filter(item => item.read);
  const { activeTabId, tabs } = ctx.tabManager.getState();
  const current = tabs.find(tab => tab.id === activeTabId);
  return {
    label: fresh.length ? `Reading list (${fresh.length})` : "Reading list",
    submenu: [
      { label: "Add this page", enabled: /^https?:/u.test(current?.url ?? ""), click: () => { void addPage(current.url, current.title); } },
      { type: "separator" },
      ...(fresh.length ? fresh.slice(0, 30).map(item => ({ label: label(item.title), click: () => { void openItem(item); } })) : [{ label: "Nothing to read yet", enabled: false }]),
      ...(read.length ? [
        { type: "separator" },
        { label: `Read (${read.length})`, submenu: [
          ...read.slice(0, 30).map(item => ({ label: label(item.title), submenu: [
            { label: "Open", click: () => { ctx.tabManager.createTab(item.url); } },
            { label: "Mark as unread", click: () => { void update(list => markRead(list, item.id, false)); } },
            { label: "Remove", click: () => { void update(list => removeFromReadingList(list, item.id)); } }
          ] })),
          { type: "separator" },
          { label: "Clear read pages", click: () => { void update(list => clearRead(list)); } }
        ] }
      ] : [])
    ]
  };
}
