// Password manager: offers to save or update after sign-in, fills on request, suggests strong
// passwords on sign-up forms, and backs Settings > Passwords (import/export, reveal, copy).
import { siteOf } from "../content-blocker.mjs";
import { buildCredentialFillScript, buildNewPasswordFillScript, buildOtpFillScript } from "../credential-fill.mjs";
import { credentialsFromCsv, credentialsToCsv, generatePassword, loginDecision } from "../passwords.mjs";
import { Menu, app, clipboard, dialog, ipcMain } from "electron";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ctx } from "../app-context.mjs";

// Password manager state, keyed by the page's webContents id (or tab id for what the toolbar shows).
export const loginPages = new Map();

export const loginAttempts = new Map();

export const loginUsernames = new Map();

export const generatedPasswords = new Map();

export const loginOffers = new Map();

export const passwordSuggestions = new Map();

let loginIndex = { byOrigin: new Map(), bySite: new Map() };

/* Password manager */
export const originOfUrl = url => { try { return new URL(url).origin; } catch { return ""; } };

export const siteOfOrigin = origin => { try { return siteOf(new URL(origin).hostname); } catch { return ""; } };

export async function refreshLoginIndex() {
  const byOrigin = new Map();
  const bySite = new Map();
  for (const item of await ctx.credentialStore.list()) {
    byOrigin.set(item.origin, [...(byOrigin.get(item.origin) ?? []), item]);
    const site = siteOfOrigin(item.origin);
    bySite.set(site, [...(bySite.get(site) ?? []), item]);
  }
  loginIndex = { byOrigin, bySite };
}

// Logins saved for this exact address, plus ones from other parts of the same site (login.example.com
// vs example.com), which are only offered by name, never filled automatically.
export function loginsFor(url) {
  const origin = originOfUrl(url);
  if (!/^https?:/u.test(origin)) return { origin, exact: [], related: [] };
  const exact = loginIndex.byOrigin.get(origin) ?? [];
  const related = (loginIndex.bySite.get(siteOfOrigin(origin)) ?? []).filter(item => item.origin !== origin);
  return { origin, exact, related };
}

function tabIdForContentsId(contentsId) {
  return ctx.tabManager.getTabViews().find(item => item.view.webContents.id === contentsId)?.id ?? null;
}

// Copies a password and clears it from the clipboard after 45 seconds unless something else was copied.
function copySecret(text) {
  clipboard.writeText(text);
  // Electron's clipboard is asynchronous (readText returns a promise).
  setTimeout(async () => { if (await clipboard.readText().catch(() => "") === text) clipboard.clear(); }, 45_000);
}

export async function offerLoginSave(contentsId) {
  const attempt = loginAttempts.get(contentsId);
  loginAttempts.delete(contentsId);
  const tabId = tabIdForContentsId(contentsId);
  if (!attempt || !tabId || Date.now() - attempt.at > 120_000) return;
  const settings = await ctx.settingsStore.load();
  if (!ctx.uiPrefs(settings).offerPasswords || (settings.neverSaveLogins ?? []).includes(attempt.origin)) return;
  let existing;
  try {
    existing = (await ctx.credentialStore.exportAll()).filter(item => item.origin === attempt.origin);
  } catch {
    return;
  }
  const decision = loginDecision(existing, attempt);
  if (decision.action === "none") return;
  const generated = generatedPasswords.get(contentsId);
  if (decision.action === "save" && generated?.origin === attempt.origin && generated.password === attempt.password) {
    // A password Squelch generated is saved straight away, so a finished sign-up can't lose it.
    await ctx.credentialStore.save({ origin: attempt.origin, username: attempt.username, password: attempt.password }).catch(() => {});
    generatedPasswords.delete(contentsId);
    await refreshLoginIndex();
    ctx.toast(`Password saved for ${new URL(attempt.origin).hostname}`);
    await ctx.publishBrowserState();
    return;
  }
  loginOffers.set(tabId, {
    origin: attempt.origin, username: decision.username ?? attempt.username, password: attempt.password,
    action: decision.action, id: decision.id ?? null, at: Date.now()
  });
  await ctx.publishBrowserState();
}

async function fillLogin(tabId, credentialId) {
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
  const view = ctx.tabManager.getTabViews().find(item => item.id === tabId)?.view;
  const origin = originOfUrl(tab?.url);
  if (!view || !origin) return false;
  const credential = await ctx.credentialStore.getById(credentialId).catch(() => null);
  if (!credential || (credential.origin !== origin && siteOfOrigin(credential.origin) !== siteOfOrigin(origin))) return false;
  if (view.webContents.getURL() !== tab.url) return false;
  const result = await view.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: buildCredentialFillScript(credential) }]).catch(() => null);
  if (!result?.filled) ctx.toast("No password field to fill on this page");
  return Boolean(result?.filled);
}

// Puts the login's current two-factor code into the page's one-time-code field, or copies it when there is none.
async function fillOtp(tabId, credentialId, { copyOnly = false } = {}) {
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
  const view = ctx.tabManager.getTabViews().find(item => item.id === tabId)?.view;
  if (!view || !originOfUrl(tab?.url)) return false;
  const logins = loginsFor(tab.url);
  const known = [...logins.exact, ...logins.related].find(item => item.id === credentialId);
  if (!known?.hasTotp) return false;
  const otp = await ctx.credentialStore.totpFor(credentialId).catch(() => null);
  if (!otp) return false;
  if (!copyOnly && view.webContents.getURL() === tab.url) {
    const result = await view.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: buildOtpFillScript(otp.code) }]).catch(() => null);
    if (result?.filled) return true;
  }
  copySecret(otp.code);
  ctx.toast(copyOnly ? "Two-factor code copied" : "No code field found; the two-factor code was copied instead");
  return false;
}

async function suggestPassword(tabId) {
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
  const origin = originOfUrl(tab?.url);
  if (!/^https?:/u.test(origin)) return;
  passwordSuggestions.set(tabId, { origin, password: generatePassword() });
  await ctx.publishBrowserState();
}

async function useSuggestedPassword(tabId) {
  const suggestion = passwordSuggestions.get(tabId);
  passwordSuggestions.delete(tabId);
  const view = ctx.tabManager.getTabViews().find(item => item.id === tabId)?.view;
  if (!suggestion || !view || originOfUrl(view.webContents.getURL()) !== suggestion.origin) return ctx.publishBrowserState();
  const result = await view.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: buildNewPasswordFillScript(suggestion.password) }]).catch(() => null);
  if (result?.filled) {
    generatedPasswords.set(view.webContents.id, suggestion);
    ctx.toast("Strong password filled — Squelch saves it when you finish");
  } else {
    copySecret(suggestion.password);
    ctx.toast("No new-password field found; the password was copied instead");
  }
  await ctx.publishBrowserState();
}

async function answerLoginOffer(tabId, choice, username) {
  const offer = loginOffers.get(tabId);
  loginOffers.delete(tabId);
  if (!offer) return ctx.publishBrowserState();
  if (choice === "never") {
    const settings = await ctx.settingsStore.load();
    await ctx.settingsStore.save({ ...settings, neverSaveLogins: [...new Set([...(settings.neverSaveLogins ?? []), offer.origin])].slice(-500) });
  } else if (choice === "save") {
    const name = typeof username === "string" ? username.trim().slice(0, 256) : offer.username;
    try {
      if (offer.action === "update" && offer.id) await ctx.credentialStore.update(offer.id, { password: offer.password });
      else await ctx.credentialStore.save({ origin: offer.origin, username: name, password: offer.password });
      ctx.toast(offer.action === "update" ? "Password updated" : "Password saved");
    } catch (error) {
      ctx.toast(error.message);
    }
    await refreshLoginIndex();
  }
  await ctx.publishBrowserState();
}

function showLoginMenu(tabId, position = {}) {
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
  if (!tab) return false;
  const { exact, related } = loginsFor(tab.url);
  const label = text => String(text).replaceAll("&", "&&").slice(0, 80);
  const hostOf = origin => { try { return new URL(origin).host; } catch { return origin; } };
  const template = exact.map(item => ({ label: label(item.username || "(no username)"), click: () => void fillLogin(tabId, item.id) }));
  if (related.length) {
    if (template.length) template.push({ type: "separator" });
    template.push({ label: "Saved on other parts of this site", enabled: false },
      ...related.slice(0, 20).map(item => ({ label: label(`${item.username || "(no username)"} — ${hostOf(item.origin)}`), click: () => void fillLogin(tabId, item.id) })));
  }
  // Two-factor codes: filled first when the page is asking for one, and always available to copy.
  const withCodes = [...exact, ...related].filter(item => item.hasTotp).slice(0, 10);
  const view = ctx.tabManager.getTabViews().find(item => item.id === tabId)?.view;
  const asksForCode = Boolean(view && loginPages.get(view.webContents.id)?.otp);
  if (withCodes.length) {
    const codeItems = withCodes.map(item => asksForCode
      ? { label: label(`Fill 2FA code — ${item.username || "(no username)"}`), click: () => void fillOtp(tabId, item.id) }
      : { label: label(`Copy 2FA code — ${item.username || "(no username)"}`), click: () => void fillOtp(tabId, item.id, { copyOnly: true }) });
    template.unshift(...codeItems, { type: "separator" });
  }
  if (!exact.length && !related.length) template.push({ label: "No saved passwords for this site", enabled: false });
  template.push({ type: "separator" },
    { label: "Suggest a strong password", click: () => void suggestPassword(tabId) },
    { label: "Manage passwords…", click: () => ctx.openSettingsWindow("logins") });
  Menu.buildFromTemplate(template).popup({
    window: ctx.fox.window, ...(Number.isFinite(position.x) && Number.isFinite(position.y) ? { x: Math.round(position.x), y: Math.round(position.y) } : {})
  });
  return true;
}

export async function fillLoginShortcut() {
  const { activeTabId, tabs } = ctx.tabManager.getState();
  const tab = tabs.find(item => item.id === activeTabId);
  if (!tab) return;
  const { exact, related } = loginsFor(tab.url);
  const view = ctx.tabManager.getTabViews().find(item => item.id === activeTabId)?.view;
  const withCodes = [...exact, ...related].filter(item => item.hasTotp);
  // A page asking for a one-time code, with exactly one saved code: fill it straight away.
  if (view && loginPages.get(view.webContents.id)?.otp && withCodes.length === 1) await fillOtp(activeTabId, withCodes[0].id);
  else if (exact.length === 1 && !related.length) await fillLogin(activeTabId, exact[0].id);
  else ctx.fox.uiView.webContents.send("fox:command", "login-menu");
}

async function importPasswords() {
  const picked = await dialog.showOpenDialog(ctx.settingsWindow, {
    title: "Import passwords", properties: ["openFile"], filters: [{ name: "Password export", extensions: ["csv"] }]
  });
  const file = picked.filePaths?.[0];
  if (picked.canceled || !file) return { cancelled: true };
  if ((await stat(file)).size > 20 * 1024 * 1024) throw new Error("That file is too large to be a password export.");
  const { credentials, skipped, badTotp } = credentialsFromCsv(await readFile(file, "utf8"));
  const before = new Map((await ctx.credentialStore.exportAll()).map(item => [`${item.origin}\n${item.username}`, { password: item.password, totp: item.totp ?? "" }]));
  let added = 0;
  let updated = 0;
  let same = 0;
  let codes = 0;
  for (const item of credentials) {
    const key = `${item.origin}\n${item.username.trim()}`;
    const seen = before.get(key);
    // A file with no two-factor secret leaves the stored one alone.
    if (seen && seen.password === item.password && (!item.totp || seen.totp === item.totp)) { same++; continue; }
    await ctx.credentialStore.save(item);
    if (item.totp) codes++;
    if (seen) updated++;
    else added++;
    before.set(key, { password: item.password, totp: item.totp ?? seen?.totp ?? "" });
  }
  await refreshLoginIndex();
  await ctx.publishBrowserState();
  return { added, updated, same, skipped, codes, badTotp: badTotp ?? 0 };
}

async function exportPasswords() {
  const credentials = await ctx.credentialStore.exportAll();
  if (!credentials.length) throw new Error("There are no saved passwords to export.");
  const confirm = await dialog.showMessageBox(ctx.settingsWindow, {
    type: "warning", title: "Export passwords", noLink: true, cancelId: 0, defaultId: 0,
    message: `Export ${credentials.length} password${credentials.length === 1 ? "" : "s"} to a file?`,
    detail: "The file isn't encrypted: anyone who can open it can read every password. Delete it once you've imported it elsewhere.",
    buttons: ["Cancel", "Export"]
  });
  if (confirm.response !== 1) return { cancelled: true };
  const day = new Date().toISOString().slice(0, 10);
  const picked = await dialog.showSaveDialog(ctx.settingsWindow, {
    title: "Export passwords", defaultPath: join(app.getPath("documents"), `squelch-passwords-${day}.csv`), filters: [{ name: "CSV", extensions: ["csv"] }]
  });
  if (picked.canceled || !picked.filePath) return { cancelled: true };
  await writeFile(picked.filePath, credentialsToCsv(credentials), { encoding: "utf8", mode: 0o600 });
  return { count: credentials.length };
}

export function registerPasswords() {
  ipcMain.on("fox:logins:form", (event, state) => {
    const source = ctx.loginSource(event);
    if (!source) return;
    const next = { login: state?.login === true, signup: state?.signup === true, otp: state?.otp === true };
    const before = loginPages.get(source.id);
    loginPages.set(source.id, next);
    if (before?.login !== next.login || before?.signup !== next.signup || before?.otp !== next.otp) void ctx.publishBrowserState();
  });
  ipcMain.on("fox:logins:username", (event, username) => {
    const source = ctx.loginSource(event);
    if (source && typeof username === "string") loginUsernames.set(source.id, { origin: source.origin, username: username.slice(0, 256), at: Date.now() });
  });
  ipcMain.on("fox:logins:attempt", (event, found) => {
    const source = ctx.loginSource(event);
    if (!source || typeof found?.password !== "string" || !found.password || found.password.length > 4096) return;
    let username = typeof found.username === "string" ? found.username.trim().slice(0, 256) : "";
    const earlier = loginUsernames.get(source.id);
    if (!username && earlier?.origin === source.origin && Date.now() - earlier.at < 5 * 60_000) username = earlier.username;
    loginAttempts.set(source.id, { origin: source.origin, username, password: found.password, at: Date.now() });
  });
  ipcMain.on("fox:logins:gone", event => {
    const source = ctx.loginSource(event);
    if (source) void offerLoginSave(source.id);
  });
  ipcMain.on("fox:logins:new-field", event => {
    const source = ctx.loginSource(event);
    if (!source || passwordSuggestions.has(source.tabId)) return;
    void ctx.settingsStore.load().then(settings => {
      if (ctx.uiPrefs(settings).offerPasswords) void suggestPassword(source.tabId);
    });
  });
  ipcMain.handle("fox:logins:answer", (event, { tabId, choice, username } = {}) =>
    ctx.fromUi(event) && typeof tabId === "string" && ["save", "never", "dismiss"].includes(choice) ? answerLoginOffer(tabId, choice, username).then(() => true) : false);
  ipcMain.handle("fox:logins:use-password", (event, tabId) => (ctx.fromUi(event) && typeof tabId === "string" ? useSuggestedPassword(tabId).then(() => true) : false));
  ipcMain.handle("fox:logins:dismiss-password", (event, tabId) => {
    if (!ctx.fromUi(event) || typeof tabId !== "string") return false;
    passwordSuggestions.delete(tabId);
    void ctx.publishBrowserState();
    return true;
  });
  ipcMain.handle("fox:logins:menu", (event, { x, y } = {}) => ctx.fromUi(event) && showLoginMenu(ctx.tabManager.getState().activeTabId, { x, y }));
  ipcMain.handle("fox:settings:fill-login-active-tab", async event => {
    if (event.sender !== ctx.settingsWindow?.webContents) return { ok: false, error: "Not permitted." };
    const tabId = ctx.tabManager.getState().activeTabId;
    const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
    if (!tabId || !tab) return { ok: false, error: "Open a site first." };
    let origin;
    try { origin = new URL(tab?.url).origin; } catch { return { ok: false, error: "Open a site first." }; }
    const options = await ctx.credentialStore.listForOrigin(origin);
    if (!options.length) return { ok: false, error: `No saved logins for ${origin}.` };
    const choice = await dialog.showMessageBox(ctx.fox.window, {
      type: "question", title: "Fill saved login", message: `Choose a login for ${origin}. Squelch will fill the fields but will not submit the form.`,
      buttons: [...options.map(item => item.username), "Cancel"], cancelId: options.length, noLink: true
    });
    if (choice.response >= options.length || ctx.tabManager.getState().activeTabId !== tabId ||
        ctx.tabManager.getState().tabs.find(item => item.id === tabId)?.url !== tab.url) return { ok: false };
    const credential = await ctx.credentialStore.get(options[choice.response].id, origin);
    if (!credential) return { ok: false, error: "Saved login was not found." };
    const view = ctx.tabManager.getTabViews().find(item => item.id === tabId)?.view;
    if (!view || view.webContents.getURL() !== tab.url) return { ok: false };
    const result = await view.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: buildCredentialFillScript(credential) }]);
    return result?.filled ? { ok: true, usernameFilled: result.usernameFilled } : { ok: false, error: "No visible password field was found." };
  });
  ipcMain.handle("fox:settings:save-credential", async (event, entry) => {
    if (event.sender !== ctx.settingsWindow?.webContents) return { ok: false, error: "Not permitted." };
    try {
      await ctx.credentialStore.save(entry ?? {});
      await refreshLoginIndex();
      await ctx.publishBrowserState();
      return { ok: true };
    } catch (error) { return { ok: false, error: error.message }; }
  });
  ipcMain.handle("fox:settings:remove-credential", async (event, id) => {
    if (event.sender !== ctx.settingsWindow?.webContents) return { ok: false, error: "Not permitted." };
    const ok = await ctx.credentialStore.remove(id);
    await refreshLoginIndex();
    await ctx.publishBrowserState();
    return { ok };
  });
  ctx.loginSetting("fox:settings:reveal-credential", async ({ id }) => {
    const credential = await ctx.credentialStore.getById(String(id));
    if (!credential) throw new Error("That login no longer exists.");
    return { password: credential.password };
  });
  ctx.loginSetting("fox:settings:copy-credential", async ({ id, field }) => {
    const credential = await ctx.credentialStore.getById(String(id));
    if (!credential) throw new Error("That login no longer exists.");
    if (field === "username") clipboard.writeText(credential.username);
    else copySecret(credential.password);
  });
  // The current two-factor code, never the secret; null when the login has none.
  ctx.loginSetting("fox:settings:totp-code", async ({ id }) => ({ otp: await ctx.credentialStore.totpFor(String(id)) }));
  ctx.loginSetting("fox:settings:copy-totp", async ({ id }) => {
    const otp = await ctx.credentialStore.totpFor(String(id));
    if (!otp) throw new Error("That login has no two-factor code.");
    copySecret(otp.code);
  });
  ctx.loginSetting("fox:settings:update-credential", async ({ id, username, password, totp }) => {
    await ctx.credentialStore.update(String(id), {
      ...(typeof username === "string" ? { username } : {}),
      ...(typeof password === "string" && password ? { password } : {}),
      ...(typeof totp === "string" ? { totp } : {})
    });
    await refreshLoginIndex();
    await ctx.publishBrowserState();
  });
  ctx.loginSetting("fox:settings:import-passwords", () => importPasswords());
  ctx.loginSetting("fox:settings:export-passwords", () => exportPasswords());
  ctx.loginSetting("fox:settings:generate-password", ({ length, symbols }) => ({ password: generatePassword({ length, symbols: symbols !== false }) }));
  ctx.loginSetting("fox:settings:copy-password", ({ password }) => {
    if (typeof password !== "string" || !password || password.length > 4096) throw new Error("Nothing to copy.");
    copySecret(password);
  });
  ctx.loginSetting("fox:settings:forget-never-save", async ({ origin }) => {
    const settings = await ctx.settingsStore.load();
    await ctx.settingsStore.save({ ...settings, neverSaveLogins: (settings.neverSaveLogins ?? []).filter(item => item !== origin) });
    await ctx.publishBrowserState();
  });
}
