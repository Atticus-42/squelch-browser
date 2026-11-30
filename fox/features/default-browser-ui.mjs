// Settings > Default browser: shows whether Windows uses Squelch for web links, and the button that
// refreshes Squelch's registration and opens Windows' Default apps page. Nothing here runs on its own
// at startup, and nothing prompts or badges: the line in Settings is the only indicator.
import { app, ipcMain, shell } from "electron";
import { ctx } from "../app-context.mjs";
import { defaultBrowserStatus, makeDefault } from "../default-browser.mjs";

export function registerDefaultBrowser() {
  const fromSettings = event => event.sender === ctx.settingsWindow?.webContents;
  ipcMain.handle("fox:settings:default-browser:get", async event => {
    if (!fromSettings(event)) return null;
    if (process.platform !== "win32") return { supported: false };
    return { supported: true, ...await defaultBrowserStatus() };
  });
  ipcMain.handle("fox:settings:default-browser:make", async event => {
    if (!fromSettings(event) || process.platform !== "win32") return { ok: false, error: "Not permitted." };
    return makeDefault({ exe: process.execPath, isPackaged: app.isPackaged, openExternal: uri => shell.openExternal(uri) });
  });
}
