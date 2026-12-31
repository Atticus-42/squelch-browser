
const status = document.querySelector("#settings-status");

const SHORTCUT_LABELS = [
  ["Command bar", "Ctrl+K / Ctrl+Shift+A"], ["New tab", "Ctrl+T"], ["Close tab", "Ctrl+W / Ctrl+F4"],
  ["Reopen closed tab", "Ctrl+Shift+T"], ["Next / previous tab", "Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PgDn / Ctrl+PgUp"], ["Move tab right / left", "Ctrl+Shift+PgDn / Ctrl+Shift+PgUp"],
  ["Go to tab 1–8 / last tab", "Ctrl+1…8 / Ctrl+9"], ["Focus address bar", "Ctrl+L / Alt+D / F6"],
  ["Back / forward", "Alt+← / Alt+→"], ["Reload", "Ctrl+R / F5"], ["Hard reload", "Ctrl+Shift+R / Ctrl+F5 / Shift+F5"], ["Stop loading", "Esc"], ["Silence all tabs (pause and mute what is playing)", "Esc Esc"], ["Home page", "Alt+Home"], ["Bookmark page", "Ctrl+D"],
  ["Copy page link", "Ctrl+Shift+C"], ["Toggle bookmarks bar", "Ctrl+Shift+B"], ["Bookmarks manager", "Ctrl+Shift+O"], ["History", "Ctrl+H"], ["Clear browsing data", "Ctrl+Shift+Del"], ["Translate page", "Ctrl+Shift+Y"],
  ["Toggle vertical tabs", "Ctrl+Shift+,"], ["Settings", "Ctrl+,"],
  ["Find in page", "Ctrl+F"], ["Next / previous match", "Ctrl+G, F3 / Ctrl+Shift+G, Shift+F3"], ["Developer tools", "F12 / Ctrl+Shift+I / Ctrl+Shift+J"], ["View page source", "Ctrl+U"], ["Print", "Ctrl+P"], ["Save page", "Ctrl+S"], ["Full screen", "F11"], ["Open as site address", "Ctrl+Enter"], ["Zoom in / out / reset", "Ctrl+= / Ctrl+- / Ctrl+0"], ["Downloads", "Ctrl+J"],
  ["Focus sessions", "Ctrl+Shift+F"],
  ["Film mode: the video fills the window (Esc leaves)", "F (on a video page)"],
  ["Reader view", "F9"], ["Switch workspace", "Ctrl+Alt+1…9"]
];
document.querySelector("#shortcut-list").replaceChildren(...SHORTCUT_LABELS.map(([label, keys]) => {
  const row = document.createElement("li");
  const name = document.createElement("span");
  name.textContent = label;
  const kbd = document.createElement("kbd");
  kbd.textContent = keys;
  row.append(name, kbd);
  return row;
}));

const settingsSearch = document.querySelector("#settings-search");

const verticalTabsPref = document.querySelector("#pref-vertical-tabs");
document.querySelector("#import-browser")?.addEventListener("click", () => void window.foxSettings.openImport?.());
const bookmarksBarMode = document.querySelector("#bookmarks-bar-mode");
verticalTabsPref.addEventListener("change", () => window.foxSettings.setUiPref?.("verticalTabs", verticalTabsPref.checked));
bookmarksBarMode.addEventListener("change", () => void window.foxSettings.setAppearance?.("bookmarksBar", bookmarksBarMode.value));
for (const [selector, name] of [["#theme-choice", "theme"], ["#density-choice", "density"]]) {
  document.querySelector(selector).addEventListener("click", event => {
    const value = event.target.closest("button")?.dataset.value;
    if (value) void window.foxSettings.setAppearance?.(name, value);
  });
}

/* Start page */
const startPageChoice = document.querySelector("#start-page");
startPageChoice.addEventListener("change", () => void window.foxSettings.setStartPage?.(startPageChoice.value));
function renderStartPage(startPage) {
  document.querySelector("#start-page-row").hidden = !startPage;
  if (!startPage) return;
  if (startPage.ownPage && !startPageChoice.querySelector('[value="own"]')) startPageChoice.append(new Option(startPage.ownPage, "own"));
  if (document.activeElement !== startPageChoice) startPageChoice.value = startPage.ownPage && !startPage.squelch ? "own" : startPage.template;
}

/* Appearance */
function renderAppearance(appearance) {
  if (!appearance) return;
  for (const [selector, value] of [["#theme-choice", appearance.theme], ["#density-choice", appearance.density]]) {
    for (const button of document.querySelectorAll(`${selector} button`)) button.setAttribute("aria-pressed", String(button.dataset.value === value));
  }
  const swatches = document.querySelector("#accent-choice");
  if (swatches.children.length !== appearance.accents.length) {
    swatches.replaceChildren(...appearance.accents.map(accent => {
      const button = Object.assign(document.createElement("button"), { type: "button", title: accent.name });
      button.style.setProperty("--swatch", accent.color);
      button.dataset.value = accent.id;
      button.setAttribute("aria-label", accent.name);
      button.addEventListener("click", () => void window.foxSettings.setAppearance?.("accent", accent.id));
      return button;
    }));
  }
  for (const button of swatches.children) button.setAttribute("aria-pressed", String(button.dataset.value === appearance.accent));
  if (document.activeElement !== bookmarksBarMode) bookmarksBarMode.value = appearance.bookmarksBar;
}

/* Default browser: a status line and a button; no prompts. Windows only (the row is removed elsewhere). */
{
  const section = document.querySelector("#default-browser");
  if (window.foxSettings.platform !== "win32") section.remove();
  else {
    const line = section.querySelector("#default-browser-status");
    const note = section.querySelector("#default-browser-note");
    const button = section.querySelector("#make-default");
    const refresh = async () => {
      const result = await window.foxSettings.defaultBrowser?.().catch(() => null);
      if (!result?.supported) return;
      line.textContent = result.isDefault ? "Squelch is your default browser" : "Squelch isn't your default browser";
    };
    button.addEventListener("click", async () => {
      button.disabled = true;
      const result = await window.foxSettings.makeDefaultBrowser?.().catch(() => null);
      button.disabled = false;
      note.hidden = !(result?.note || result?.error);
      note.textContent = result?.note ?? result?.error ?? "";
      void refresh();
    });
    window.addEventListener("focus", () => void refresh());
    void refresh();
  }
}

/* Groups and sidebar: one group shows at a time, with its sections listed under it in the sidebar.
   A search looks through every group at once. */
const nav = document.querySelector("#settings-nav");
const scroller = document.querySelector("#settings-scroll");
const settingsTitle = document.querySelector("#settings-title");
let sectionCount = 0;
const groups = [...document.querySelectorAll(".settings-group")].map(element => {
  const label = element.querySelector(".group-name");
  const group = { element, label, name: label.textContent, row: document.createElement("li"), list: document.createElement("ul") };
  group.link = Object.assign(document.createElement("a"), { href: `#${element.id}`, className: "group-link", textContent: group.name });
  group.link.addEventListener("click", event => {
    event.preventDefault();
    showGroup(group);
    scroller.scrollTop = 0;
  });
  group.sections = [...element.querySelectorAll("section")].map(section => {
    if (!section.id) section.id = `section-${sectionCount}`;
    sectionCount++;
    const heading = section.querySelector("h2");
    heading.tabIndex = -1;
    const link = Object.assign(document.createElement("a"), { href: `#${section.id}`, textContent: heading.textContent });
    link.addEventListener("click", event => {
      event.preventDefault();
      goToSection(section, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
    });
    const row = document.createElement("li");
    row.append(link);
    group.list.append(row);
    return { section, heading, link, row };
  });
  group.row.append(group.link, group.list);
  return group;
});
const navList = document.createElement("ul");
navList.append(...groups.map(group => group.row));
nav.append(navList);
let activeGroup = groups[0];
// The section last opened from the sidebar. A short group can't scroll it to the top, so it stays the
// current one until the person scrolls by themselves.
let openedSection = null;

function filterSettings() {
  const query = settingsSearch.value.trim().toLowerCase();
  const words = query.split(/\s+/u).filter(Boolean);
  let visible = 0;
  for (const group of groups) {
    let found = 0;
    for (const { section, row } of group.sections) {
      // data-search holds the names a section's settings used to be listed under.
      const text = `${section.textContent} ${section.dataset.search ?? ""}`.toLowerCase();
      const show = group.name.toLowerCase() === query || words.every(word => text.includes(word));
      section.hidden = row.hidden = !show;
      if (show) found++;
    }
    group.element.hidden = words.length ? !found : group !== activeGroup;
    group.label.hidden = !words.length;
    group.row.hidden = words.length > 0 && !found;
    group.list.hidden = group.element.hidden;
    if (!words.length && group === activeGroup) group.link.setAttribute("aria-current", "page");
    else group.link.removeAttribute("aria-current");
    visible += found;
  }
  settingsTitle.textContent = words.length ? "Search results" : activeGroup.name;
  document.querySelector("#no-matches").hidden = visible > 0;
  markCurrentSection();
}
settingsSearch.addEventListener("input", () => {
  openedSection = null;
  filterSettings();
});

function showGroup(group) {
  activeGroup = group;
  openedSection = null;
  settingsSearch.value = "";
  filterSettings();
}

// Focus follows, so the next Tab lands on the section's first control instead of the next sidebar link.
function goToSection(section, behavior = "auto") {
  openedSection = section;
  section.querySelector("h2").focus({ preventScroll: true });
  section.scrollIntoView({ block: "start", behavior });
  markCurrentSection();
}

function markCurrentSection() {
  const top = scroller.getBoundingClientRect().top + 40;
  const all = groups.flatMap(group => group.sections);
  const visible = groups.filter(group => !group.element.hidden).flatMap(group => group.sections).filter(({ section }) => !section.hidden);
  const current = visible.find(({ section }) => section === openedSection)
    ?? visible.findLast(({ section }) => section.getBoundingClientRect().top <= top) ?? visible[0];
  for (const item of all) {
    if (item === current) item.link.setAttribute("aria-current", "true");
    else item.link.removeAttribute("aria-current");
  }
}
scroller.addEventListener("scroll", markCurrentSection, { passive: true });
for (const type of ["wheel", "pointerdown", "keydown"]) scroller.addEventListener(type, () => { openedSection = null; }, { passive: true });
filterSettings();
const TOOL_PREFS = [
  ["#pref-clean-links", "cleanLinks"], ["#pref-cookie-banners", "cookieBanners"], ["#pref-cookie-reject", "cookieReject"],
  ["#pref-sponsorblock", "sponsorBlock"], ["#pref-youtube-shorts", "youtubeHideShorts"],
  ["#pref-force-dark", "forceDark"], ["#pref-offer-passwords", "offerPasswords"], ["#pref-https-only", "httpsOnly"], ["#pref-gpc", "gpc"],
  ["#pref-rounded-frame", "roundedFrame"], ["#pref-sidebar-collapsed", "sidebarCollapsed"], ["#pref-pdf-editor", "pdfEditor"], ["#pref-always-jpeg", "alwaysJpeg"],
  ["#pref-peek", "peek"], ["#pref-fingerprint", "fingerprintProtection"], ["#pref-backspace-back", "backspaceBack"], ["#pref-video-speed", "videoSpeed"],
  ["#pref-scroll-top", "scrollToTop"], ["#pref-video-button", "videoButton"], ["#pref-auto-pip", "autoPip"], ["#pref-tab-previews", "tabPreviews"], ["#pref-jump-frequent", "jumpListFrequent"], ["#pref-jump-closed", "jumpListClosed"], ["#pref-reddit-old", "redditOldRedirect"], ["#pref-reddit-promoted", "redditHidePromoted"],
  ["#pref-overlay-blocker", "overlayBlocker"], ["#pref-popup-blocker", "popupBlocker"], ["#pref-check-spelling", "checkSpelling"], ["#pref-search-suggestions", "searchSuggestions"], ["#pref-reddit-never-ending", "redditNeverEnding"], ["#pref-reddit-keyboard", "redditKeyboard"],
  ["#pref-reddit-expandos", "redditExpandos"], ["#pref-reddit-user-tags", "redditUserTags"], ["#pref-reddit-comment-nav", "redditCommentNav"],
  ["#pref-film-mode", "filmMode"],
  ["#pref-wayback", "waybackOffer"], ["#pref-image-search", "imageSearch"], ["#pref-page-qr", "pageQr"], ["#pref-json-viewer", "jsonViewer"], ["#pref-auto-refresh", "autoRefreshMenu"],
  ["#pref-yt-dislikes", "youtubeDislikes"], ["#pref-yt-volume", "youtubeVolume"], ["#pref-yt-cinema", "youtubeCinema"], ["#pref-yt-loop", "youtubeLoop"], ["#pref-yt-expand", "youtubeExpand"],
  ["#pref-yt-channel-speed", "youtubeChannelSpeed"], ["#pref-yt-end-cards", "youtubeHideEndCards"], ["#pref-yt-screenshot", "youtubeScreenshot"]
];
// Resume where you stopped, and the new tab's Continue watching row.
TOOL_PREFS.push(["#pref-resume-videos", "resumeVideos"], ["#pref-continue-watching", "continueWatching"], ["#pref-hide-viewing", "hideViewing"]);
for (const [selector, name] of TOOL_PREFS) {
  document.querySelector(selector).addEventListener("change", async event => {
    await window.foxSettings.setUiPref?.(name, event.target.checked);
    await render();
  });
}
document.querySelector("#default-zoom").addEventListener("change", event => window.foxSettings.setDefaultZoom?.(Number(event.target.value)));
document.querySelector("#youtube-speed").addEventListener("change", event => window.foxSettings.setYouTubeSpeed?.(Number(event.target.value)));
document.querySelector("#image-search-engine").addEventListener("change", event => window.foxSettings.setImageSearchEngine?.(event.target.value));
document.querySelector("#youtube-quality").addEventListener("change", event => window.foxSettings.setYouTubeQuality?.(event.target.value));
document.querySelector("#restart-fox").addEventListener("click", () => window.foxSettings.restart?.());

const memorySaverPref = document.querySelector("#pref-memory-saver");
memorySaverPref.addEventListener("change", () => window.foxSettings.setUiPref?.("memorySaver", memorySaverPref.checked));
const sleepMinutes = document.querySelector("#sleep-minutes");
const archiveHoursChoice = document.querySelector("#archive-hours");
archiveHoursChoice.addEventListener("change", () => window.foxSettings.setArchiveHours?.(Number(archiveHoursChoice.value)));
sleepMinutes.addEventListener("change", () => window.foxSettings.setSleepMinutes?.(Number(sleepMinutes.value)));

function removableRow(text, buttonLabel, onRemove) {
  const row = document.createElement("li");
  const label = document.createElement("code");
  label.textContent = text;
  const button = document.createElement("button");
  button.textContent = buttonLabel;
  button.addEventListener("click", async () => {
    await onRemove();
    await render();
  });
  row.append(label, button);
  return row;
}

const contentBlockingPref = document.querySelector("#pref-content-blocking");
contentBlockingPref.addEventListener("change", () => window.foxSettings.setUiPref?.("contentBlocking", contentBlockingPref.checked));
document.querySelector("#update-blocklists").addEventListener("click", async event => {
  event.target.disabled = true;
  document.querySelector("#blocker-status").textContent = "Downloading lists…";
  const result = await window.foxSettings.updateBlocklists?.();
  event.target.disabled = false;
  status.textContent = result?.ok ? "Blocklists updated." : "Could not download the lists; the saved copy is still used.";
  await render();
});
const restoreSessionPref = document.querySelector("#pref-restore-session");
restoreSessionPref.addEventListener("change", () => window.foxSettings.setUiPref?.("restoreSession", restoreSessionPref.checked));

document.querySelector("#clear-history").addEventListener("click", async () => {
  if (!confirm("Clear all browsing history? Address suggestions start fresh.")) return;
  const result = await window.foxSettings.clearHistory?.();
  status.textContent = result?.ok ? "Browsing history cleared." : "Could not clear history.";
  await render();
});

/* Passwords */
let lastCredentials = [];
let editingId = null;
const revealed = new Map();

function credentialButton(label, onClick) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", onClick);
  return element;
}

/* Two-factor codes: fetched from Squelch (the secret never leaves it), then counted down here. */
const totpCodes = new Map();
function totpRing() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const className of ["track", "ring"]) {
    const circle = document.createElementNS(ns, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "9");
    circle.setAttribute("class", className);
    if (className === "ring") circle.setAttribute("stroke-dasharray", String(2 * Math.PI * 9));
    svg.append(circle);
  }
  return svg;
}
async function loadTotp(id) {
  const result = await window.foxSettings.totpCode(id);
  if (result?.ok && result.otp) { totpCodes.set(id, { ...result.otp, at: Date.now() }); syncTotpTimer(); }
  paintTotp();
}
function paintTotp() {
  for (const element of document.querySelectorAll("[data-totp-id]")) {
    const state = totpCodes.get(element.dataset.totpId);
    if (!state) continue;
    const left = Math.max(0, state.remaining - Math.floor((Date.now() - state.at) / 1000));
    const code = state.code.length > 6 ? `${state.code.slice(0, 4)} ${state.code.slice(4)}` : `${state.code.slice(0, 3)} ${state.code.slice(3)}`;
    element.querySelector("code").textContent = code;
    element.querySelector("code").setAttribute("aria-label", `Two-factor code ${state.code.split("").join(" ")}, ${left} seconds left`);
    element.querySelector(".left").textContent = `${left}s`;
    const ring = element.querySelector(".ring");
    ring.setAttribute("stroke-dashoffset", String(2 * Math.PI * 9 * (1 - left / state.period)));
    ring.classList.toggle("low", left <= 5);
    if (left <= 0 && !state.loading) {
      state.loading = true;
      void loadTotp(element.dataset.totpId);
    }
  }
}
// The 1 s repaint only runs while some two-factor code is on screen.
let totpTimer = null;
function syncTotpTimer() {
  if (totpCodes.size && !totpTimer) totpTimer = setInterval(paintTotp, 1000);
  else if (!totpCodes.size && totpTimer) { clearInterval(totpTimer); totpTimer = null; }
}

function totpLine(entry) {
  const line = document.createElement("span");
  line.className = "totp";
  line.dataset.totpId = entry.id;
  const code = document.createElement("code");
  code.textContent = "••• •••";
  const left = Object.assign(document.createElement("span"), { className: "left" });
  line.append(totpRing(), code, left, credentialButton("Copy code", async () => {
    const result = await window.foxSettings.copyTotp(entry.id);
    status.textContent = result.ok ? "Two-factor code copied — it's cleared from the clipboard in 45 seconds." : result.error;
  }), credentialButton("Remove 2FA", async () => {
    if (!confirm(`Remove the two-factor secret for ${entry.username || "this login"} on ${entry.origin}? Make sure you can still sign in without it.`)) return;
    totpCodes.delete(entry.id);
    syncTotpTimer();
    await window.foxSettings.updateCredential(entry.id, { totp: "" });
  }));
  if (!totpCodes.has(entry.id)) void loadTotp(entry.id);
  return line;
}

function credentialRow(entry) {
  const row = document.createElement("li");
  if (entry.hasTotp) row.className = "has-totp";
  const site = document.createElement("span");
  site.className = "site";
  site.textContent = entry.origin.replace(/^https:\/\//u, "");
  site.title = entry.origin;
  if (entry.weak) site.append(Object.assign(document.createElement("span"), { className: "badge", textContent: "Weak" }));
  if (entry.reused) site.append(Object.assign(document.createElement("span"), { className: "badge reused", textContent: "Reused" }));
  if (editingId === entry.id) {
    const username = Object.assign(document.createElement("input"), { type: "text", value: entry.username, placeholder: "Username" });
    const password = Object.assign(document.createElement("input"), { type: "text", value: revealed.get(entry.id) ?? "", placeholder: "New password (leave empty to keep)" });
    const totp = Object.assign(document.createElement("input"), { type: "password", value: "", placeholder: entry.hasTotp ? "New 2FA secret (empty keeps it)" : "2FA secret or otpauth:// (optional)", autocomplete: "off" });
    const actions = document.createElement("span");
    actions.className = "actions";
    actions.append(
      credentialButton("Save", async () => {
        const result = await window.foxSettings.updateCredential(entry.id, { username: username.value, password: password.value, ...(totp.value.trim() ? { totp: totp.value.trim() } : {}) });
        status.textContent = result.ok ? "Login updated." : result.error;
        if (result.ok) { editingId = null; revealed.delete(entry.id); }
        renderCredentials();
      }),
      credentialButton("Cancel", () => { editingId = null; renderCredentials(); }));
    row.append(site, username, password, actions, totp);
    totp.style.gridColumn = "1 / -1";
    return row;
  }
  const user = document.createElement("span");
  user.className = "user";
  user.textContent = entry.username || "(no username)";
  const secret = document.createElement("span");
  secret.className = "secret";
  secret.textContent = revealed.get(entry.id) ?? "••••••••••";
  const actions = document.createElement("span");
  actions.className = "actions";
  actions.append(
    credentialButton(revealed.has(entry.id) ? "Hide" : "Show", async () => {
      if (revealed.has(entry.id)) revealed.delete(entry.id);
      else {
        const result = await window.foxSettings.revealCredential(entry.id);
        if (result.ok) revealed.set(entry.id, result.password);
      }
      renderCredentials();
    }),
    credentialButton("Copy", async () => {
      const result = await window.foxSettings.copyCredential(entry.id, "password");
      status.textContent = result.ok ? "Password copied — it's cleared from the clipboard in 45 seconds." : result.error;
    }),
    credentialButton("Edit", () => { editingId = entry.id; renderCredentials(); }),
    credentialButton("Remove", async () => {
      if (!confirm(`Remove the saved password for ${entry.username || "this login"} on ${entry.origin}?`)) return;
      revealed.delete(entry.id);
      await window.foxSettings.removeCredential(entry.id);
    }));
  row.append(site, user, secret, actions);
  if (entry.hasTotp) row.append(totpLine(entry));
  return row;
}

function renderCredentials() {
  const words = document.querySelector("#credential-search").value.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const shown = lastCredentials.filter(entry => words.every(word => `${entry.origin} ${entry.username}`.toLowerCase().includes(word)));
  const list = document.querySelector("#credentials");
  list.replaceChildren(...shown.map(credentialRow));
  if (!lastCredentials.length) {
    const empty = document.createElement("li");
    empty.textContent = "No saved passwords yet. Sign in on a site and Squelch will offer to save it, or import them from another browser.";
    list.append(empty);
  }
  const weak = lastCredentials.filter(entry => entry.weak).length;
  const reused = lastCredentials.filter(entry => entry.reused).length;
  document.querySelector("#password-health").textContent = lastCredentials.length
    ? `${lastCredentials.length} saved${weak ? ` · ${weak} weak` : ""}${reused ? ` · ${reused} reused on more than one site` : ""}${!weak && !reused ? " · all look strong and unique" : ""}`
    : "";
}

document.querySelector("#credential-search").addEventListener("input", renderCredentials);
document.querySelector("#import-passwords").addEventListener("click", async () => {
  const result = await window.foxSettings.importPasswords();
  if (result?.cancelled) return;
  status.textContent = result.ok
    ? `Imported ${result.added} new and updated ${result.updated} password${result.updated === 1 ? "" : "s"}${result.same ? ` (${result.same} already saved)` : ""}${result.codes ? `, with ${result.codes} two-factor code${result.codes === 1 ? "" : "s"}` : ""}${result.skipped ? `; ${result.skipped} rows without a web address or password were skipped` : ""}${result.badTotp ? `; ${result.badTotp} two-factor secret${result.badTotp === 1 ? " couldn't" : "s couldn't"} be read` : ""}. Delete the CSV file now — it isn't encrypted.`
    : result.error;
});
document.querySelector("#export-passwords").addEventListener("click", async () => {
  const result = await window.foxSettings.exportPasswords();
  if (result?.cancelled) return;
  status.textContent = result.ok ? `Exported ${result.count} passwords. Keep the file safe and delete it when you're done.` : result.error;
});

async function newPassword() {
  const length = Number(document.querySelector("#gen-length").value);
  document.querySelector("#gen-length-value").textContent = String(length);
  const result = await window.foxSettings.generatePassword?.({ length, symbols: document.querySelector("#gen-symbols").checked });
  if (result?.ok) document.querySelector("#generated-password").textContent = result.password;
}
document.querySelector("#gen-length").addEventListener("input", () => void newPassword());
document.querySelector("#gen-symbols").addEventListener("change", () => void newPassword());
document.querySelector("#gen-new").addEventListener("click", () => void newPassword());
document.querySelector("#gen-copy").addEventListener("click", async () => {
  const result = await window.foxSettings.copyPassword(document.querySelector("#generated-password").textContent);
  status.textContent = result.ok ? "Password copied — it's cleared from the clipboard in 45 seconds." : result.error;
});
void newPassword();
window.foxSettings.onFocus?.(section => {
  const target = document.getElementById(String(section));
  const group = groups.find(({ element }) => element.contains(target));
  if (!group) return;
  showGroup(group);
  const owner = target.closest("section");
  if (owner) goToSection(owner);
  else scroller.scrollTop = 0;
});

/* Privacy switches */
function renderPrivacy(privacy) {
  if (!privacy) return;
  const select = document.querySelector("#secure-dns");
  if (select.options.length !== privacy.dnsOptions.length) {
    select.replaceChildren(...privacy.dnsOptions.map(({ id, name }) => Object.assign(document.createElement("option"), { value: id, textContent: name })));
  }
  if (document.activeElement !== select) select.value = privacy.dns.mode;
  const custom = document.querySelector("#secure-dns-custom");
  custom.hidden = document.querySelector("#secure-dns-save").hidden = select.value !== "custom";
  if (document.activeElement !== custom) custom.value = privacy.dns.custom;
  const list = document.querySelector("#http-exceptions");
  list.replaceChildren(...privacy.httpExceptions.map(host => {
    const chip = document.createElement("li");
    const remove = Object.assign(document.createElement("button"), { type: "button", textContent: "×" });
    remove.setAttribute("aria-label", `Require HTTPS for ${host} again`);
    remove.addEventListener("click", () => void window.foxSettings.removeHttpException?.(host));
    chip.append(document.createTextNode(`${host} (HTTP allowed)`), remove);
    return chip;
  }));
}
document.querySelector("#secure-dns").addEventListener("change", async event => {
  const mode = event.target.value;
  const custom = document.querySelector("#secure-dns-custom");
  custom.hidden = document.querySelector("#secure-dns-save").hidden = mode !== "custom";
  if (mode === "custom") return custom.focus();
  const result = await window.foxSettings.setSecureDns?.(mode);
  status.textContent = result?.ok ? "DNS setting saved." : result?.error ?? "";
});
document.querySelector("#secure-dns-save").addEventListener("click", async () => {
  const result = await window.foxSettings.setSecureDns?.("custom", document.querySelector("#secure-dns-custom").value.trim());
  status.textContent = result?.ok ? "Custom DNS saved." : result?.error ?? "";
});

/* Search */
let searchKeywords = [];
function renderSearch(search) {
  if (!search) return;
  const select = document.querySelector("#search-engine");
  if (select.options.length !== search.engines.length) {
    select.replaceChildren(...search.engines.map(({ id, name }) => Object.assign(document.createElement("option"), { value: id, textContent: name })));
  }
  select.value = search.engine;
  searchKeywords = search.keywords;
  document.querySelector("#search-keywords").replaceChildren(...search.keywords.map(item => {
    const row = document.createElement("li");
    const word = Object.assign(document.createElement("code"), { textContent: item.keyword });
    const name = Object.assign(document.createElement("span"), { textContent: item.name });
    const url = Object.assign(document.createElement("span"), { className: "url", textContent: item.url, title: item.url });
    const remove = Object.assign(document.createElement("button"), { type: "button", textContent: "Remove" });
    remove.addEventListener("click", () => void saveKeywords(searchKeywords.filter(other => other.keyword !== item.keyword)));
    row.append(word, name, url, remove);
    return row;
  }));
}
async function saveKeywords(keywords) {
  const result = await window.foxSettings.setSearch?.({ keywords });
  if (!result?.ok) status.textContent = result?.error ?? "Couldn't save the keywords.";
  return result?.ok;
}
document.querySelector("#search-engine").addEventListener("change", event => void window.foxSettings.setSearch?.({ engine: event.target.value }));
document.querySelector("#keyword-add").addEventListener("click", async () => {
  const keyword = document.querySelector("#keyword-word").value.trim().toLowerCase();
  const name = document.querySelector("#keyword-name").value.trim();
  const url = document.querySelector("#keyword-url").value.trim();
  if (searchKeywords.some(item => item.keyword === keyword)) return void (status.textContent = `“${keyword}” is already a keyword.`);
  if (await saveKeywords([...searchKeywords, { keyword, name, url }])) {
    for (const id of ["#keyword-word", "#keyword-name", "#keyword-url"]) document.querySelector(id).value = "";
    status.textContent = `Type “${keyword} something” in the address bar to search ${name}.`;
  }
});
document.querySelector("#keyword-reset").addEventListener("click", () => void window.foxSettings.setSearch?.({ resetKeywords: true }));

/* Backup and restore */
document.querySelector("#backup-create").addEventListener("click", async () => {
  const password = document.querySelector("#backup-password").value;
  if (password.length < 8) return void (status.textContent = "Use a backup password of at least 8 characters.");
  if (password !== document.querySelector("#backup-password-again").value) return void (status.textContent = "The two passwords don't match.");
  const parts = [["#backup-passwords", "passwords"], ["#backup-history", "history"], ["#backup-tabs", "tabs"]]
    .filter(([selector]) => document.querySelector(selector).checked).map(([, part]) => part);
  status.textContent = "Creating backup…";
  const result = await window.foxSettings.backup?.(parts, password);
  if (result?.cancelled) return void (status.textContent = "");
  if (!result?.ok) return void (status.textContent = result?.error ?? "The backup didn't work.");
  document.querySelector("#backup-password").value = document.querySelector("#backup-password-again").value = "";
  const summary = result.summary;
  const bits = [`${summary.settings?.bookmarks ?? 0} bookmarks`];
  if (summary.passwords !== null) bits.push(`${summary.passwords} passwords`);
  if (summary.history !== null) bits.push(`${summary.history} history pages`);
  if (summary.tabs !== null) bits.push(`${summary.tabs} tabs`);
  status.textContent = `Saved ${result.name}: settings, ${bits.join(", ")}.`;
});

let restoreToken = null;
document.querySelector("#restore-open").addEventListener("click", async () => {
  const result = await window.foxSettings.restoreOpen?.();
  if (result?.cancelled) return;
  if (!result?.ok) return void (status.textContent = result?.error ?? "That file can't be restored.");
  restoreToken = result.token;
  const when = result.createdAt ? ` (made ${new Date(result.createdAt).toLocaleString()})` : "";
  document.querySelector("#restore-file").textContent = `${result.name}${when}`;
  document.querySelector("#restore-unlock").hidden = false;
  document.querySelector("#restore-choose").hidden = true;
  document.querySelector("#restore-password").value = "";
  document.querySelector("#restore-password").focus();
});
async function unlockRestore() {
  const result = await window.foxSettings.restoreUnlock?.(restoreToken, document.querySelector("#restore-password").value);
  if (!result?.ok) return void (status.textContent = result?.error ?? "Couldn't open the backup.");
  status.textContent = "";
  const s = result.summary;
  const options = [
    ["settings", s.settings && `Settings, workspaces, and ${s.settings.bookmarks} bookmarks`],
    ["passwords", s.passwords !== null && `${s.passwords} passwords`],
    ["history", s.history !== null && `${s.history} history pages`],
    ["tabs", s.tabs !== null && `${s.tabs} tabs`]
  ].filter(([, label]) => label);
  document.querySelector("#restore-parts").replaceChildren(...options.map(([part, label]) => {
    const item = document.createElement("label");
    const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: part !== "tabs", value: part });
    item.append(box, document.createTextNode(` ${label}`));
    return item;
  }));
  document.querySelector("#restore-unlock").hidden = true;
  document.querySelector("#restore-choose").hidden = false;
}
document.querySelector("#restore-unlock-button").addEventListener("click", () => void unlockRestore());
document.querySelector("#restore-password").addEventListener("keydown", event => { if (event.key === "Enter") void unlockRestore(); });
document.querySelector("#restore-apply").addEventListener("click", async () => {
  const parts = [...document.querySelectorAll("#restore-parts input:checked")].map(box => box.value);
  if (!parts.length) return;
  const result = await window.foxSettings.restoreApply?.(restoreToken, parts);
  if (!result?.ok) return void (status.textContent = result?.error ?? "The restore didn't work.");
  const done = [];
  if (result.bookmarks !== undefined) done.push(`settings and ${result.bookmarks} new bookmarks`);
  if (result.passwords !== undefined) done.push(`${result.passwords} passwords`);
  if (result.history !== undefined) done.push(`${result.history} history pages`);
  if (result.tabs !== undefined) done.push(`${result.tabs} tabs`);
  status.textContent = `Restored ${done.join(", ")}.`;
  document.querySelector("#restore-choose").hidden = true;
  document.querySelector("#restore-file").textContent = "";
  restoreToken = null;
});

/* Translation */
let translationNames = null;
async function renderTranslation(prefs) {
  if (!prefs) return;
  if (!translationNames) {
    const list = await window.foxSettings.translationLanguages?.().catch(() => []) ?? [];
    translationNames = new Map(list.map(({ code, name }) => [code, name]));
    const select = document.querySelector("#translate-target");
    select.replaceChildren(...list.map(({ code, name }) => Object.assign(document.createElement("option"), { value: code, textContent: name })));
  }
  const name = code => translationNames.get(code) ?? (() => { try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code); } catch { return code; } })();
  const select = document.querySelector("#translate-target");
  if (![...select.options].some(option => option.value === prefs.target)) select.append(Object.assign(document.createElement("option"), { value: prefs.target, textContent: name(prefs.target) }));
  select.value = prefs.target;
  document.querySelector("#translate-offer").checked = prefs.offer !== false;
  const chips = (items, label, onRemove) => items.length ? items.map(item => {
    const chip = document.createElement("li");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${label(item)}`);
    remove.addEventListener("click", () => onRemove(item));
    chip.append(document.createTextNode(label(item)), remove);
    return chip;
  }) : [Object.assign(document.createElement("li"), { className: "empty", textContent: "None" })];
  document.querySelector("#translate-always").replaceChildren(...chips(prefs.always, name,
    item => void window.foxSettings.setTranslation({ always: prefs.always.filter(other => other !== item) })));
  const never = [...prefs.never.map(code => ({ code })), ...prefs.neverSites.map(site => ({ site }))];
  document.querySelector("#translate-never").replaceChildren(...chips(never, item => item.site ?? name(item.code), item => void window.foxSettings.setTranslation(
    item.site ? { neverSites: prefs.neverSites.filter(other => other !== item.site) } : { never: prefs.never.filter(other => other !== item.code) })));
  const packs = prefs.packs ?? [];
  document.querySelector("#translate-packs").replaceChildren(...(packs.length ? packs.map(pack => Object.assign(document.createElement("li"), {
    textContent: `${name(pack.from)} → ${name(pack.to)} · ${Math.round(pack.bytes / 1048576)} MB`
  })) : [Object.assign(document.createElement("li"), { className: "empty", textContent: "None yet — they download the first time you translate." })]));
  document.querySelector("#translate-remove-packs").disabled = !packs.length;
}
document.querySelector("#translate-target").addEventListener("change", event => void window.foxSettings.setTranslation?.({ target: event.target.value }));
document.querySelector("#translate-offer").addEventListener("change", event => void window.foxSettings.setTranslation?.({ offer: event.target.checked }));
document.querySelector("#translate-remove-packs").addEventListener("click", async () => {
  if (!confirm("Delete the downloaded language packs? They download again the next time you translate.")) return;
  const result = await window.foxSettings.removeTranslationPacks?.();
  status.textContent = result?.ok ? "Language packs deleted." : result?.error ?? "";
});

let focusDirty = false;
let focusInfo = null;
const focusSites = document.querySelector("#focus-sites");
const focusQuiet = document.querySelector("#focus-quiet");
focusSites.addEventListener("input", () => { focusDirty = true; });
focusQuiet.addEventListener("change", () => { focusDirty = true; });
document.querySelector("#focus-defaults").addEventListener("click", () => {
  focusSites.value = "youtube.com\nreddit.com\nx.com\ntwitter.com\nfacebook.com\ninstagram.com\ntiktok.com\nnetflix.com\ntwitch.tv";
  focusDirty = true;
});
document.querySelector("#focus-preferences").addEventListener("submit", async event => {
  event.preventDefault();
  const status = document.querySelector("#focus-save-status");
  const sites = focusSites.value.split(/[\n,]+/u).map(site => site.trim()).filter(Boolean);
  const result = await window.foxSettings.setFocusPreferences({ sites, quietNotifications: focusQuiet.checked }).catch(error => ({ ok: false, error: error.message }));
  status.textContent = result?.ok ? "Focus settings saved." : result?.error ?? "Focus settings could not be saved.";
  if (result?.ok) { focusDirty = false; focusSites.value = result.focus.sites.join("\n"); }
});
// The 1 s refresh only runs while a session is counting down.
let focusTimer = null;
function renderFocusSettings(info) {
  if (!info) return;
  focusInfo = info;
  const running = info.running && info.endAt > Date.now();
  if (running && !focusTimer) focusTimer = setInterval(() => renderFocusSettings(focusInfo), 1000);
  else if (!running && focusTimer) { clearInterval(focusTimer); focusTimer = null; }
  const left = Math.max(0, Math.ceil((info.endAt - Date.now()) / 60000));
  if (!focusDirty) { focusSites.value = info.sites.join("\n"); focusQuiet.checked = info.quietNotifications; }
  document.querySelector("#focus-summary").textContent = info.running && left > 0 ? (info.kind === "break" ? "Break" : "Focus session") + ": " + left + " min left" : "Ready for your next focus session. Use Focus session in Squelch's menu or the command bar to begin.";
  document.querySelector("#focus-totals").textContent = info.sessionsCompleted + " sessions completed | " + info.minutesThisWeek + " minutes focused this week";
}

async function render() {
  const state = await window.foxSettings.getState();
  contentBlockingPref.checked = state.ui?.contentBlocking !== false;
  for (const [selector, name] of TOOL_PREFS) document.querySelector(selector).checked = Boolean(state.ui?.[name]);
  document.querySelector("#pref-cookie-reject").disabled = !state.ui?.cookieBanners;
  const customized = Object.entries(state.boosts ?? {}).sort(([a], [b]) => a.localeCompare(b));
  document.querySelector("#customized-sites").replaceChildren(...(customized.length
    ? customized.map(([site, value]) => {
      const row = removableRow(site + (value.enabled ? "" : " (off)"), "Remove", () => window.foxSettings.removeBoost(site));
      row.querySelector("button").setAttribute("aria-label", "Remove customizations for " + site);
      return row;
    }) : [Object.assign(document.createElement("li"), { textContent: "No customized sites yet." })]));
  const tools = state.tools ?? {};
  const categories = document.querySelector("#sponsor-categories");
  categories.replaceChildren(...Object.entries(tools.sponsorOptions ?? {}).map(([key, label]) => {
    const item = document.createElement("label");
    const box = Object.assign(document.createElement("input"), { type: "checkbox", value: key, checked: (tools.sponsorCategories ?? []).includes(key), disabled: !state.ui?.sponsorBlock });
    box.addEventListener("change", () => window.foxSettings.setSponsorCategories?.([...categories.querySelectorAll("input:checked")].map(input => input.value)));
    item.append(box, document.createTextNode(label));
    return item;
  }));
  const speed = document.querySelector("#youtube-speed");
  speed.replaceChildren(...(tools.youtubeSpeeds ?? [1]).map(value => Object.assign(document.createElement("option"), { value: String(value), textContent: value === 1 ? "Normal" : `${value}×` })));
  speed.value = String(tools.youtubeSpeed ?? 1);
  const zoomSelect = document.querySelector("#default-zoom");
  zoomSelect.replaceChildren(...(tools.zoomLevels ?? [1]).map(value => new Option(`${Math.round(value * 100)}%`, String(value))));
  zoomSelect.value = String(tools.defaultZoom ?? 1);
  const quality = document.querySelector("#youtube-quality");
  quality.replaceChildren(...(tools.youtubeQualities ?? []).map(([value, label]) => new Option(label, value)));
  quality.value = tools.youtubeQuality ?? "auto";
  const searchEngine = document.querySelector("#image-search-engine");
  searchEngine.replaceChildren(...(tools.imageSearchEngines ?? []).map(([value, label]) => new Option(label, value)));
  searchEngine.value = tools.imageSearchEngine ?? "lens";
  const darkWanted = Boolean(state.ui?.forceDark);
  const needsRestart = darkWanted !== Boolean(tools.forceDarkActive);
  document.querySelector("#force-dark-status").textContent = needsRestart ? "Restart Squelch to apply this change." : darkWanted ? "Dark mode is on for websites." : "";
  document.querySelector("#restart-fox").hidden = !needsRestart;
  renderFocusSettings(state.focus);
  memorySaverPref.checked = state.ui?.memorySaver !== false;
  const saver = state.memorySaver ?? { minutes: 60, options: [60], neverSleep: [] };
  if (document.activeElement !== archiveHoursChoice) archiveHoursChoice.value = String(state.tabArchiveHours ?? 24);
  sleepMinutes.replaceChildren(...saver.options.map(minutes => Object.assign(document.createElement("option"), {
    value: String(minutes), textContent: minutes < 60 ? `${minutes} minutes` : `${minutes / 60} ${minutes === 60 ? "hour" : "hours"}`
  })));
  sleepMinutes.value = String(saver.minutes);
  sleepMinutes.disabled = !memorySaverPref.checked;
  document.querySelector("#never-sleep").replaceChildren(...(saver.neverSleep.length
    ? saver.neverSleep.map(site => removableRow(site, "Allow sleep", () => window.foxSettings.wakeSite?.(site)))
    : [Object.assign(document.createElement("li"), { textContent: "None — right-click a tab and choose “Keep … awake” to add one." })]));
  document.querySelector("#cert-exceptions").replaceChildren(...((state.certExceptions ?? []).length
    ? state.certExceptions.map(item => removableRow(item.host, "Remove", () => window.foxSettings.removeCertException?.(item.host)))
    : [Object.assign(document.createElement("li"), { textContent: "None." })]));
  const blocker = state.blocker ?? {};
  document.querySelector("#blocker-status").textContent = blocker.ready
    ? `${blocker.hosts.toLocaleString()} ad and tracker domains loaded${blocker.basicRules ? " (basic rules for now)" : ""}`
    : "Lists not downloaded yet — they download automatically, or click Update.";
  document.querySelector("#blocker-allowlist").replaceChildren(...(blocker.allowlist ?? []).map(site => {
    const row = document.createElement("li");
    const label = document.createElement("code");
    label.textContent = `${site} · ads allowed`;
    const remove = document.createElement("button");
    remove.textContent = "Block again";
    remove.addEventListener("click", async () => {
      await window.foxSettings.unblockSite?.(site);
      await render();
    });
    row.append(label, remove);
    return row;
  }));
  document.querySelector("#popup-allowlist").replaceChildren(...(blocker.popupAllowlist ?? []).map(site => {
    const row = document.createElement("li");
    const label = document.createElement("code");
    label.textContent = `${site} · pop-ups allowed`;
    const remove = document.createElement("button");
    remove.textContent = "Block again";
    remove.addEventListener("click", async () => {
      await window.foxSettings.removePopupAllowed?.(site);
      await render();
    });
    row.append(label, remove);
    return row;
  }));
  const permissionList = document.querySelector("#site-permissions");
  permissionList.replaceChildren(...(state.sitePermissions?.length ? state.sitePermissions.map(entry => {
    const row = document.createElement("li");
    const label = document.createElement("code");
    label.textContent = `${entry.origin} · ${entry.value === "allow" ? "Allowed" : "Blocked"}: ${entry.label}`;
    const remove = document.createElement("button");
    remove.textContent = "Reset";
    remove.addEventListener("click", async () => {
      await window.foxSettings.forgetPermission?.(entry.origin, entry.key);
      await render();
    });
    row.append(label, remove);
    return row;
  }) : [Object.assign(document.createElement("li"), { textContent: "No site has asked yet." })]));
  document.querySelector("#history-size").textContent =
    `${state.historySize ?? 0} ${state.historySize === 1 ? "site" : "sites"} in history`;
  verticalTabsPref.checked = Boolean(state.ui?.verticalTabs);
  renderAppearance(state.appearance);
  renderStartPage(state.startPage);
  markCurrentSection();
  restoreSessionPref.checked = state.ui?.restoreSession !== false;
  void renderTranslation(state.translation);
  renderSearch(state.search);
  renderPrivacy(state.privacy);
  lastCredentials = state.credentials ?? [];
  renderCredentials();
  const never = state.neverSaveLogins ?? [];
  document.querySelector("#never-save-empty").hidden = never.length > 0;
  document.querySelector("#never-save").replaceChildren(...never.map(origin => {
    const row = document.createElement("li");
    const label = document.createElement("code");
    label.textContent = origin;
    const forget = document.createElement("button");
    forget.textContent = "Allow saving again";
    forget.addEventListener("click", () => void window.foxSettings.forgetNeverSave?.(origin));
    row.append(label, forget);
    return row;
  }));
}


document.querySelector("#save-credential").addEventListener("click", async () => {
  const origin = document.querySelector("#credential-origin").value.trim();
  const username = document.querySelector("#credential-username").value;
  const passwordInput = document.querySelector("#credential-password");
  const totpInput = document.querySelector("#credential-totp");
  const result = await window.foxSettings.saveCredential({ origin, username, password: passwordInput.value, ...(totpInput.value.trim() ? { totp: totpInput.value.trim() } : {}) });
  status.textContent = result.ok ? "Login saved securely." : result.error;
  if (result.ok) {
    passwordInput.value = "";
    totpInput.value = "";
    document.querySelector("#credential-username").value = "";
    await render();
  }
});

document.querySelector("#fill-active-login").addEventListener("click", async () => {
  const result = await window.foxSettings.fillLoginForActiveTab();
  status.textContent = result?.error ?? (result?.ok ? "Saved login filled; form not submitted." : "No login filled.");
});


window.foxSettings.onState(render);
await render();

/* Updates */
const UPDATE_STATUS = {
unavailable: () => "Updates are unavailable right now.",
off: () => "Squelch doesn't check for updates. Choose Check for updates to look once.",
available: info => info.installFailed
? `Squelch ${info.latest.version} couldn't install itself (it was tried twice). Download it and run the installer; your tabs and settings stay.`
: info.updateError
? `Squelch ${info.latest.version} is available, but getting it ready didn't work: ${info.updateError} Squelch tries again later; you can also download it and run the installer yourself.`
: `Squelch ${info.latest.version} is available (this is ${info.currentVersion}). Download it and run the installer; your tabs and settings stay.`,
downloading: info => `Downloading Squelch ${info.latest.version} in the background… you can keep browsing.`,
  idle: () => "Squelch hasn't checked for updates yet.",
  checking: () => "Checking for updates…",
  current: info => `Squelch is up to date.${info.reason ? ` ${info.reason}` : ""}`,
  found: info => `An update is available (${info.notes.length} change${info.notes.length === 1 ? "" : "s"}). Choose Check for updates to get it ready.`,
  building: () => "Getting the update ready in the background… you can keep browsing.",
  ready: info => info.mode === "auto"
    ? "The update is ready. It installs when you close Squelch, or restart now."
    : "The update is ready. Restart Squelch to install it.",
error: info => `Couldn't check for updates: ${info.error}`
};

function renderEngine(engine) {
  if (!engine) return;
  const base = `Web engine: Chromium ${engine.chromium} (Electron ${engine.electron}${engine.drm ? ", castLabs Widevine edition" : ""}).`;
  document.querySelector("#engine-status").textContent = !engine.supported
    ? `${base} This Electron version no longer gets security fixes — run “npm run update:electron -- --major” in Squelch's folder.`
    : engine.patch
      ? `${base} A security update is out (Electron ${engine.patch}) — run “npm run update:electron” in Squelch's folder; it tests and commits it, then Squelch updates itself.`
      : engine.checkedAt ? `${base} Up to date.` : base;
}

function renderUpdates(info) {
  if (!info) return;
  renderEngine(info.engine);
  const when = info.checkedAt ? ` Last checked ${new Date(info.checkedAt).toLocaleString()}.` : "";
  const build = info.current ? ` This Squelch: ${info.current.commit}${info.current.builtAt ? `, built ${new Date(info.current.builtAt).toLocaleDateString()}` : ""}.` : info.currentVersion ? ` This Squelch: ${info.currentVersion}.` : "";
  document.querySelector("#update-status").textContent = `${(UPDATE_STATUS[info.status] ?? UPDATE_STATUS.idle)(info)}${info.status === "current" ? when : ""}${build}${info.note ? ` ${info.note}` : ""}`;
  document.querySelector("#update-mode").value = info.mode;
  document.querySelector("#update-mode").disabled = !info.available;
  document.querySelector("#update-check").disabled = !info.available || info.status === "checking" || info.status === "building";
  document.querySelector("#update-restart").hidden = !info.ready;
  const download = document.querySelector("#update-download");
  if (download) download.hidden = info.status !== "available";
  const notes = document.querySelector("#update-notes");
  notes.replaceChildren(...(info.notes ?? []).map(note => {
    const item = document.createElement("li");
    item.textContent = note.subject;
    item.title = note.commit;
    return item;
  }));
  document.querySelector("#update-notes-title").hidden = !(info.notes ?? []).length;
}

void window.foxSettings.updates?.().then(result => renderUpdates(result?.updates));
window.foxSettings.onUpdates?.(renderUpdates);
document.querySelector("#update-mode").addEventListener("change", async event => {
  const result = await window.foxSettings.setUpdateMode?.(event.target.value);
  if (!result?.ok) status.textContent = result?.error ?? "Couldn't change the update setting.";
});
document.querySelector("#update-check").addEventListener("click", async () => {
  const result = await window.foxSettings.checkForUpdates?.();
  if (result?.ok) renderUpdates(result.updates);
});
document.querySelector("#update-restart").addEventListener("click", () => { void window.foxSettings.restartToUpdate?.(); });
document.querySelector("#update-download")?.addEventListener("click", () => { void window.foxSettings.downloadUpdate?.(); });
document.querySelector("#report-problem").addEventListener("click", () => { void window.foxSettings.reportProblem?.(); });
document.querySelector("#support").addEventListener("click", () => { void window.foxSettings.openSupport?.(); });

/* Extensions */
function renderExtensionList(list) {
  if (!Array.isArray(list)) return;
  const box = document.querySelector("#extension-list");
  if (!list.length) {
    box.replaceChildren(Object.assign(document.createElement("li"), { className: "empty", textContent: "No extensions yet." }));
    return;
  }
  box.replaceChildren(...list.map(item => {
    const row = document.createElement("li");
    row.className = "extension-row";
    const icon = document.createElement("img");
    icon.alt = "";
    icon.width = icon.height = 20;
    void window.foxSettings.extensionIcon?.(item.id).then(result => { if (result?.icon) icon.src = result.icon; });
    const label = document.createElement("span");
    label.className = "extension-name";
    label.textContent = `${item.name} ${item.version ? `(${item.version})` : ""}`;
    if (item.error) {
      const error = document.createElement("small");
      error.className = "extension-error";
      error.textContent = item.error;
      label.append(document.createElement("br"), error);
    }
    const toggle = (text, checked, changes) => {
      const wrap = document.createElement("label");
      const box = Object.assign(document.createElement("input"), { type: "checkbox", checked });
      box.addEventListener("change", async () => {
        const result = await window.foxSettings.setExtension?.(item.id, changes(box.checked));
        if (result?.ok) renderExtensionList(result.extensions);
      });
      wrap.append(box, ` ${text}`);
      return wrap;
    };
    const remove = Object.assign(document.createElement("button"), { type: "button", textContent: "Remove" });
    remove.addEventListener("click", async () => {
      if (!confirm(`Remove ${item.name}? Its settings and saved data are deleted too.`)) return;
      const result = await window.foxSettings.removeExtension?.(item.id);
      if (result?.ok) renderExtensionList(result.extensions);
    });
    row.append(icon, label, toggle("On", item.enabled, value => ({ enabled: value })), toggle("Pinned", item.pinned, value => ({ pinned: value })), remove);
    return row;
  }));
}

void window.foxSettings.extensions?.().then(result => renderExtensionList(result?.extensions));
window.foxSettings.onExtensions?.(renderExtensionList);
document.querySelector("#extension-add").addEventListener("click", async () => {
  const input = document.querySelector("#extension-input");
  if (!input.value.trim()) return;
  status.textContent = "Getting the extension…";
  const result = await window.foxSettings.addExtension?.(input.value.trim());
  if (!result?.ok) return void (status.textContent = result?.error ?? "Couldn't add that extension.");
  if (result.cancelled) return void (status.textContent = "");
  input.value = "";
  status.textContent = result.updated ? `${result.name} is up to date.` : `Added ${result.name}.`;
});
document.querySelector("#extension-store").addEventListener("click", () => { void window.foxSettings.openWebStore?.(); });
document.querySelector("#extension-update").addEventListener("click", async () => {
  status.textContent = "Checking for extension updates…";
  const result = await window.foxSettings.updateExtensions?.();
  status.textContent = result?.ok ? (result.updated ? `Updated ${result.updated} extension${result.updated === 1 ? "" : "s"}.` : "Extensions are up to date.") : (result?.error ?? "Couldn't check for updates.");
});

/* Sync */
let syncFolder = "";
let syncInfo = null;

const syncTypes = () => [...document.querySelectorAll("#sync-types input:checked")].map(input => input.value);

function showSyncFolder(info) {
  syncFolder = info?.folder ?? "";
  document.querySelector("#sync-folder").textContent = syncFolder || "No folder chosen";
  const joining = Boolean(info?.existing);
  document.querySelector("#sync-join-hint").hidden = !joining;
  document.querySelector("#sync-passphrase-again").hidden = joining;
  document.querySelector("#sync-start").textContent = joining ? "Join sync" : "Turn on sync";
}

function renderSync(info) {
  if (!info) return;
  syncInfo = info;
  document.querySelector("#sync-off").hidden = info.on;
  document.querySelector("#sync-on").hidden = !info.on;
  document.querySelector("#sync-start").hidden = info.on;
  document.querySelector("#sync-now").hidden = !info.on;
  document.querySelector("#sync-stop").hidden = !info.on;
  document.querySelector("#sync-remove-wrap").hidden = !info.on;
  document.querySelector("#sync-now").disabled = info.syncing;
  for (const input of document.querySelectorAll("#sync-types input")) input.checked = info.types.includes(input.value);
  if (!document.querySelector("#sync-device").value) document.querySelector("#sync-device").value = info.deviceName;
  if (info.on) {
    const when = info.lastSync ? `last synced ${new Date(info.lastSync).toLocaleString()}` : "not synced yet";
    document.querySelector("#sync-state").textContent = info.syncing ? `Syncing ${info.deviceName} with ${info.folder}…`
      : `${info.deviceName} syncs with ${info.folder} — ${when}.${info.lastError ? ` ${info.lastError}` : ""}`;
    document.querySelector("#sync-devices").replaceChildren(...(info.devices.length ? info.devices.map(device => {
      const item = document.createElement("li");
      item.textContent = `${device.deviceName} — last seen ${device.updatedAt ? new Date(device.updatedAt).toLocaleString() : "never"}${device.tabs ? `, ${device.tabs} open tab${device.tabs === 1 ? "" : "s"}` : ""}`;
      return item;
    }) : [Object.assign(document.createElement("li"), { textContent: "No other PCs yet — set up sync with the same folder and passphrase on your other PC." })]));
  } else {
    const box = document.querySelector("#sync-suggestions");
    box.replaceChildren(...info.suggestions.map(place => {
      const button = Object.assign(document.createElement("button"), { type: "button", textContent: `Use ${place.name}` });
      button.title = place.suggested;
      button.addEventListener("click", () => showSyncFolder({ folder: place.suggested, existing: place.existing }));
      return button;
    }));
  }
}

void window.foxSettings.sync?.().then(result => renderSync(result?.sync));
window.foxSettings.onSync?.(renderSync);
document.querySelector("#sync-pick").addEventListener("click", async () => {
  const result = await window.foxSettings.pickSyncFolder?.();
  if (result?.ok && !result.cancelled) showSyncFolder(result);
});
document.querySelector("#sync-start").addEventListener("click", async () => {
  const passphrase = document.querySelector("#sync-passphrase").value;
  const joining = !document.querySelector("#sync-join-hint").hidden;
  if (!syncFolder) return void (status.textContent = "Choose a folder your cloud storage syncs.");
  if (!joining && passphrase.length < 10) return void (status.textContent = "Use a sync passphrase of at least 10 characters.");
  if (!joining && passphrase !== document.querySelector("#sync-passphrase-again").value) return void (status.textContent = "The two passphrases don't match.");
  status.textContent = joining ? "Joining sync…" : "Turning on sync…";
  const result = await window.foxSettings.setUpSync?.({ folder: syncFolder, passphrase, types: syncTypes(), deviceName: document.querySelector("#sync-device").value.trim() });
  if (!result?.ok) return void (status.textContent = result?.error ?? "Sync couldn't be set up.");
  document.querySelector("#sync-passphrase").value = document.querySelector("#sync-passphrase-again").value = "";
  status.textContent = result.joined ? "Joined — this PC now syncs with your other PCs." : "Sync is on. Set it up on your other PC with the same folder and passphrase.";
  renderSync(result.status);
});
document.querySelector("#sync-types").addEventListener("change", async () => {
  if (!syncInfo?.on) return;
  const result = await window.foxSettings.setSyncTypes?.(syncTypes());
  if (result?.ok) renderSync(result.sync);
});
document.querySelector("#sync-now").addEventListener("click", async () => {
  const result = await window.foxSettings.syncNow?.();
  if (result?.ok) renderSync(result.sync);
});
document.querySelector("#sync-stop").addEventListener("click", async () => {
  if (!confirm("Turn off sync on this PC? Your data stays here; other PCs keep syncing.")) return;
  const result = await window.foxSettings.turnOffSync?.(document.querySelector("#sync-remove-mine").checked);
  if (result?.ok) {
    showSyncFolder(null);
    renderSync(result.sync);
    status.textContent = "Sync is off on this PC.";
  }
});

/* Fact check */
function renderFactCheck(info) {
  if (!info) return;
  document.querySelector("#factcheck-state").textContent = info.hasKey ? "A key is saved. Fact check is ready." : "No key yet: fact check is off.";
  document.querySelector("#factcheck-remove").hidden = !info.hasKey;
  const select = document.querySelector("#factcheck-model");
  if (!select.options.length) select.append(...info.models.map(model => new Option(model.name, model.id)));
  select.value = info.model;
}
void window.foxSettings.factCheck?.().then(result => renderFactCheck(result?.factcheck));
document.querySelector("#factcheck-save").addEventListener("click", async () => {
  const input = document.querySelector("#factcheck-key");
  const result = await window.foxSettings.setFactCheckKey?.(input.value);
  if (!result?.ok) return void (status.textContent = result?.error ?? "The key couldn't be saved.");
  input.value = "";
  status.textContent = "Fact check key saved.";
  renderFactCheck(result.factcheck);
});
document.querySelector("#factcheck-remove").addEventListener("click", async () => {
  const result = await window.foxSettings.removeFactCheckKey?.();
  if (result?.ok) renderFactCheck(result.factcheck);
});
document.querySelector("#factcheck-model").addEventListener("change", async event => {
  const result = await window.foxSettings.setFactCheckModel?.(event.target.value);
  if (result?.ok) renderFactCheck(result.factcheck);
});

/* Reddit filters */
const redditLists = { subreddits: "#reddit-subreddits", keywords: "#reddit-keywords", users: "#reddit-users" };
function renderRedditFilters(filters) {
  for (const [name, selector] of Object.entries(redditLists)) document.querySelector(selector).value = (filters?.[name] ?? []).join("\n");
}
void window.foxSettings.redditFilters?.().then(result => renderRedditFilters(result?.redditFilters));
document.querySelector("#reddit-save").addEventListener("click", async () => {
  const input = Object.fromEntries(Object.entries(redditLists).map(([name, selector]) => [name, document.querySelector(selector).value]));
  const result = await window.foxSettings.setRedditFilters?.(input);
  if (!result?.ok) return void (status.textContent = result?.error ?? "The filters couldn't be saved.");
  renderRedditFilters(result.redditFilters);
  status.textContent = "Reddit filters saved. They apply to Reddit pages you open or reload.";
});
