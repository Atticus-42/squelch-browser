// Tab group menus, naming, and saved groups on the bookmarks bar (the model is in tabs.mjs).
import { GROUP_COLORS } from "../tabs.mjs";
import { Menu, ipcMain } from "electron";
import { randomUUID } from "node:crypto";

import { ctx } from "../app-context.mjs";

/* Tab groups */
const GROUP_COLOR_NAMES = Object.freeze({
  grey: "Grey", blue: "Blue", red: "Red", yellow: "Yellow", green: "Green", pink: "Pink", purple: "Purple", cyan: "Cyan", orange: "Orange"
});

const MAX_SAVED_GROUPS = 30;

function groupLabel(group) {
  const count = ctx.tabManager.getState().tabs.filter(tab => tab.groupId === group.id).length;
  const name = group.name || `${GROUP_COLOR_NAMES[group.color]} group`;
  return `${name} (${count} tab${count === 1 ? "" : "s"})`.replaceAll("&", "&&");
}

export function promptGroupName(groupId) {
  const group = ctx.tabManager.getGroup(groupId);
  if (group && ctx.fox && !ctx.fox.uiView.webContents.isDestroyed()) {
    ctx.fox.uiView.webContents.focus();
    ctx.fox.uiView.webContents.send("fox:group-prompt", { groupId, name: group.name });
  }
}

async function saveAndCloseGroup(groupId) {
  const group = ctx.tabManager.getGroup(groupId);
  if (!group) return false;
  const members = ctx.tabManager.getState().tabs.filter(tab => tab.groupId === groupId && tab.url);
  const settings = await ctx.settingsStore.load();
  const saved = {
    id: randomUUID(), name: group.name, color: group.color, savedAt: Date.now(),
    tabs: members.slice(0, 100).map(tab => ({ url: tab.url, title: String(tab.title ?? "").slice(0, 160) }))
  };
  if (saved.tabs.length) await ctx.settingsStore.save({ ...settings, savedGroups: [saved, ...(settings.savedGroups ?? [])].slice(0, MAX_SAVED_GROUPS) });
  const { tabs } = ctx.tabManager.getState();
  if (tabs.length === tabs.filter(tab => tab.groupId === groupId).length) ctx.tabManager.createTab();
  ctx.tabManager.closeGroup(groupId);
  ctx.toast(`Saved “${group.name || GROUP_COLOR_NAMES[group.color]}” on the bookmarks bar`);
  await ctx.publishBrowserState();
  return true;
}

async function openSavedGroup(savedId) {
  const settings = await ctx.settingsStore.load();
  const saved = (settings.savedGroups ?? []).find(item => item.id === savedId);
  if (!saved) return false;
  const ids = saved.tabs.map(tab => ctx.tabManager.createTab(tab.url, { background: true, lazy: true, title: tab.title }));
  const groupId = ctx.tabManager.groupTabs(ids, { name: saved.name, color: saved.color });
  if (ids[0]) ctx.tabManager.activateTab(ids[0]);
  await ctx.settingsStore.save({ ...settings, savedGroups: (settings.savedGroups ?? []).filter(item => item.id !== savedId) });
  await ctx.publishBrowserState();
  return Boolean(groupId);
}

async function deleteSavedGroup(savedId) {
  const settings = await ctx.settingsStore.load();
  await ctx.settingsStore.save({ ...settings, savedGroups: (settings.savedGroups ?? []).filter(item => item.id !== savedId) });
  await ctx.publishBrowserState();
}

function showGroupMenu(groupId) {
  const group = ctx.tabManager.getGroup(groupId);
  if (!group) return false;
  const members = ctx.tabManager.getState().tabs.filter(tab => tab.groupId === groupId);
  Menu.buildFromTemplate([
    { label: "Rename group…", click: () => promptGroupName(groupId) },
    { label: "Color", submenu: GROUP_COLORS.map(color => ({
      label: GROUP_COLOR_NAMES[color], type: "radio", checked: group.color === color, click: () => ctx.tabManager.updateGroup(groupId, { color })
    })) },
    { label: group.collapsed ? "Expand group" : "Collapse group", click: () => ctx.tabManager.updateGroup(groupId, { collapsed: !group.collapsed }) },
    { type: "separator" },
    { label: "New tab in group", click: () => { ctx.tabManager.createTab(undefined, { openerId: members.at(-1)?.id }); } },
    { label: "Ungroup", click: () => ctx.tabManager.ungroupTabs(members.map(tab => tab.id)) },
    { type: "separator" },
    { label: "Save and close group", enabled: members.some(tab => tab.url), click: () => { void saveAndCloseGroup(groupId); } },
    { label: "Close group", click: () => {
      const { tabs } = ctx.tabManager.getState();
      if (tabs.length === members.length) ctx.tabManager.createTab();
      ctx.tabManager.closeGroup(groupId);
    } }
  ]).popup({ window: ctx.fox.window });
  return true;
}

function showSavedGroupMenu(savedId) {
  Menu.buildFromTemplate([
    { label: "Open group", click: () => { void openSavedGroup(savedId); } },
    { label: "Delete saved group", click: () => { void deleteSavedGroup(savedId); } }
  ]).popup({ window: ctx.fox.window });
  return true;
}

export function groupTabMenuItems(tab) {
  if (tab.pinned) return [];
  const others = ctx.tabManager.getState().groups.filter(group => group.id !== tab.groupId && group.workspaceId === tab.workspaceId);
  return [
    { label: "Add tab to new group", click: () => { const groupId = ctx.tabManager.groupTabs([tab.id]); if (groupId) promptGroupName(groupId); } },
    ...(others.length ? [{ label: "Add tab to group", submenu: others.map(group => ({ label: groupLabel(group), click: () => ctx.tabManager.groupTabs([tab.id], { groupId: group.id }) })) }] : []),
    ...(tab.groupId ? [{ label: "Remove from group", click: () => ctx.tabManager.ungroupTabs([tab.id]) }] : [])
  ];
}

export function registerTabGroups() {
  ipcMain.handle("fox:group-menu", (event, groupId) => ctx.fromUi(event) && typeof groupId === "string" && showGroupMenu(groupId));
  ipcMain.handle("fox:update-group", (event, { groupId, changes } = {}) => ctx.fromUi(event) && typeof groupId === "string" && ctx.tabManager.updateGroup(groupId, {
    ...(typeof changes?.name === "string" ? { name: changes.name } : {}),
    ...(typeof changes?.color === "string" ? { color: changes.color } : {}),
    ...(typeof changes?.collapsed === "boolean" ? { collapsed: changes.collapsed } : {})
  }));
  ipcMain.handle("fox:move-group", (event, { groupId, index } = {}) => ctx.fromUi(event) && typeof groupId === "string" && ctx.tabManager.moveGroup(groupId, index));
  ipcMain.handle("fox:add-to-group", (event, { tabId, groupId } = {}) => ctx.fromUi(event) && typeof groupId === "string" && Boolean(ctx.tabManager.groupTabs([tabId], { groupId })));
  ipcMain.handle("fox:saved-group-open", (event, id) => ctx.fromUi(event) && typeof id === "string" && openSavedGroup(id));
  ipcMain.handle("fox:saved-group-menu", (event, id) => ctx.fromUi(event) && typeof id === "string" && showSavedGroupMenu(id));
}
