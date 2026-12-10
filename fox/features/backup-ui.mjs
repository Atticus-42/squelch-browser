// Backup and restore: one password-protected file with settings, bookmarks, and optionally
// passwords, history, and open tabs.
import { BACKUP_PARTS, createBackup, inspectBackup, pickSettings, readBackup, summarizeBackup } from "../backup.mjs";
import { mergeBookmarks } from "../bookmarks.mjs";
import { refreshLoginIndex } from "./passwords.mjs";
import { app, dialog } from "electron";
import { randomUUID } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { ctx } from "../app-context.mjs";

/* Backup and restore */
const pendingRestores = new Map();

async function makeBackup({ parts, password }) {
  const wanted = new Set(["settings", ...(Array.isArray(parts) ? parts : [])].filter(part => BACKUP_PARTS.includes(part)));
  const settings = await ctx.settingsStore.load();
  const content = {
    settings: pickSettings(settings),
    ...(wanted.has("passwords") ? { passwords: (await ctx.credentialStore.exportAll()).map(({ origin, username, password: secret, totp }) => ({ origin, username, password: secret, ...(totp ? { totp } : {}) })) } : {}),
    ...(wanted.has("history") ? { history: ctx.historyStore.exportEntries() } : {}),
    ...(wanted.has("tabs") ? { tabs: ctx.tabManager.getState().tabs.filter(tab => tab.url).map(({ url, title, pinned }) => ({ url, title, pinned })) } : {})
  };
  const file = await createBackup({ parts: content, password });
  const day = new Date().toISOString().slice(0, 10);
  const picked = await dialog.showSaveDialog(ctx.settingsWindow, {
    title: "Save Squelch backup", defaultPath: join(app.getPath("documents"), `Squelch backup ${day}.foxbackup`), filters: [{ name: "Squelch backup", extensions: ["foxbackup"] }]
  });
  if (picked.canceled || !picked.filePath) return { cancelled: true };
  await writeFile(picked.filePath, file, { mode: 0o600 });
  return { name: basename(picked.filePath), summary: summarizeBackup(content) };
}

async function openBackupFile() {
  const picked = await dialog.showOpenDialog(ctx.settingsWindow, {
    title: "Restore from a Squelch backup", properties: ["openFile"], filters: [{ name: "Squelch backup", extensions: ["foxbackup"] }]
  });
  const file = picked.filePaths?.[0];
  if (picked.canceled || !file) return { cancelled: true };
  if ((await stat(file)).size > 200 * 1024 * 1024) throw new Error("That file is too large to be a Squelch backup.");
  const buffer = await readFile(file);
  const { createdAt } = inspectBackup(buffer);
  const token = randomUUID();
  pendingRestores.clear();
  pendingRestores.set(token, { buffer, parts: null });
  return { token, name: basename(file), createdAt };
}

async function unlockBackup({ token, password }) {
  const pending = pendingRestores.get(token);
  if (!pending) throw new Error("Choose the backup file again.");
  const { parts } = await readBackup(pending.buffer, password);
  pending.parts = parts;
  return { summary: summarizeBackup(parts) };
}

// Restores what was chosen. Bookmarks, passwords, and history are merged with what's already here;
// settings are replaced; tabs open alongside the current ones.
async function applyBackup({ token, parts }) {
  const pending = pendingRestores.get(token);
  if (!pending?.parts) throw new Error("Unlock the backup first.");
  const wanted = new Set(Array.isArray(parts) ? parts : []);
  const backup = pending.parts;
  const result = {};
  if (wanted.has("settings") && backup.settings) {
    const restored = pickSettings(backup.settings);
    const { sitePermissions, bookmarks, workspaces, ...rest } = restored;
    // Plain values replace the current ones; bookmarks and workspaces are merged into the latest
    // saved lists inside the settings write queue, so nothing saved meanwhile is lost.
    await ctx.settingsStore.patch(rest);
    let merged;
    await ctx.settingsStore.update("bookmarks", saved =>
      (merged = mergeBookmarks(saved ?? [], Array.isArray(bookmarks) ? bookmarks : [], { folder: "Restored bookmarks" })).bookmarks);
    await ctx.settingsStore.update("workspaces", saved => {
      const list = [...ctx.workspacesOf({ workspaces: saved })];
      for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
        if (/^[a-z0-9-]{1,40}$/u.test(workspace?.id ?? "") && !list.some(item => item.id === workspace.id)) list.push({ id: workspace.id, name: String(workspace.name ?? "").slice(0, 40) });
      }
      return list;
    });
    // Site permissions live in the permission manager, which saves them itself.
    ctx.permissionManager.merge(sitePermissions);
    // The session and zoom preferences follow from the settings subscription in main.mjs.
    result.bookmarks = merged.added;
  }
  if (wanted.has("passwords") && Array.isArray(backup.passwords)) {
    let saved = 0;
    for (const item of backup.passwords) {
      try {
        await ctx.credentialStore.save(item);
        saved++;
      } catch { /* skip entries this version can't store */ }
    }
    await refreshLoginIndex();
    result.passwords = saved;
  }
  if (wanted.has("history") && Array.isArray(backup.history)) {
    result.history = ctx.historyStore.importEntries(backup.history);
    ctx.historyStore.flush();
    ctx.newTabUrl = await ctx.newTabPageUrl();
  }
  if (wanted.has("tabs") && Array.isArray(backup.tabs)) {
    const tabs = backup.tabs.filter(tab => typeof tab?.url === "string").slice(0, 100);
    for (const tab of tabs) ctx.tabManager.createTab(tab.url, { background: true, lazy: true, title: String(tab.title ?? ""), pinned: tab.pinned === true });
    result.tabs = tabs.length;
  }
  pendingRestores.delete(token);
  await ctx.refreshBlockerSettings();
  await ctx.publishBrowserState();
  return result;
}

export function registerBackup() {
  ctx.loginSetting("fox:settings:backup", input => makeBackup({ parts: input.parts, password: String(input.password ?? "") }));
  ctx.loginSetting("fox:settings:restore-open", () => openBackupFile());
  ctx.loginSetting("fox:settings:restore-unlock", input => unlockBackup({ token: String(input.token ?? ""), password: String(input.password ?? "") }));
  ctx.loginSetting("fox:settings:restore-apply", input => applyBackup({ token: String(input.token ?? ""), parts: input.parts }));
}
