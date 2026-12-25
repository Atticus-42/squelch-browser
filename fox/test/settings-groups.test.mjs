import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM, VirtualConsole } from "jsdom";

const here = new URL("../ui/", import.meta.url);

const GROUPS = {
  Look: ["appearance", "websites"],
  Watching: ["video", "youtube"],
  Privacy: ["privacy", "cookies-links"],
  Tabs: ["tab-strip", "performance", "focus"],
  "Your data": ["logins", "import", "backup", "sync"],
  Advanced: ["default-browser", "search", "translation", "tools", "page-extras", "extensions", "shortcuts", "updates", "reddit", "factcheck", "developer"]
};

// The section ids from before the groups: openSettings(id) and links use them.
const OLD_SECTIONS = ["default-browser", "appearance", "import", "search", "backup", "sync", "translation", "tools", "focus", "performance",
  "factcheck", "extensions", "reddit", "page-extras", "updates", "developer", "privacy", "shortcuts", "logins"];

// Every control the page had before the groups; each keeps its id.
const CONTROLS = `make-default theme-choice accent-choice density-choice bookmarks-bar-mode pref-rounded-frame pref-vertical-tabs
  pref-sidebar-collapsed pref-restore-session pref-check-spelling import-browser default-zoom search-engine pref-search-suggestions
  keyword-word keyword-name keyword-url keyword-add keyword-reset backup-passwords backup-history backup-tabs backup-password
  backup-password-again backup-create restore-open restore-password restore-unlock-button restore-apply sync-pick sync-passphrase
  sync-passphrase-again sync-device sync-types sync-start sync-now sync-stop sync-remove-mine translate-target translate-offer
  translate-remove-packs pref-peek customized-sites pref-clean-links pref-cookie-banners pref-cookie-reject pref-sponsorblock
  sponsor-categories youtube-quality youtube-speed pref-youtube-shorts pref-yt-dislikes pref-yt-volume pref-yt-cinema pref-yt-expand
  pref-yt-loop pref-yt-channel-speed pref-yt-end-cards pref-yt-screenshot pref-backspace-back pref-video-speed pref-tab-previews
  pref-jump-frequent pref-jump-closed pref-auto-pip pref-scroll-top pref-film-mode pref-video-button pref-resume-videos
  pref-continue-watching pref-always-jpeg pref-pdf-editor pref-force-dark restart-fox focus-sites focus-quiet focus-defaults
  archive-hours pref-memory-saver sleep-minutes never-sleep factcheck-key factcheck-save factcheck-remove factcheck-model
  extension-input extension-add extension-store extension-update pref-reddit-old pref-reddit-promoted pref-reddit-never-ending
  pref-reddit-keyboard pref-reddit-expandos pref-reddit-user-tags pref-reddit-comment-nav reddit-subreddits reddit-keywords
  reddit-users reddit-save pref-wayback pref-image-search image-search-engine pref-page-qr pref-json-viewer pref-auto-refresh
  update-mode update-check update-restart developer-coding-tools developer-port developer-restart developer-extension-bridges
  clear-history pref-https-only http-exceptions secure-dns secure-dns-custom secure-dns-save pref-fingerprint pref-gpc
  pref-content-blocking pref-popup-blocker pref-overlay-blocker update-blocklists blocker-allowlist popup-allowlist cert-exceptions
  site-permissions pref-offer-passwords credential-search import-passwords export-passwords credential-origin credential-username
  credential-password credential-totp save-credential fill-active-login gen-length gen-symbols gen-new gen-copy never-save`.trim().split(/\s+/u);

async function openPage() {
  const html = await readFile(new URL("settings.html", here), "utf8");
  const app = (await readFile(new URL("settings.mjs", here), "utf8")).replace(/^import .*;\s*/mu, "");
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", error => errors.push(error));
  const dom = new JSDOM(html, { runScripts: "dangerously", virtualConsole });
  const { window } = dom;
  const scrolled = [];
  window.Element.prototype.scrollIntoView = function () { scrolled.push(this.id); };
  window.createLibraryOptions = () => ({ render: async () => {} });
  let focusSection;
  window.foxSettings = {
    platform: "win32",
    getState: async () => ({ allowlist: [], credentials: [] }),
    getActivity: async () => [],
    onState() {},
    onFocus: listener => { focusSection = listener; },
    libraryRequest: async () => ({ ok: true, status: 200, body: {} })
  };
  await window.eval(`(async () => { ${app} })()`);
  const { document } = window;
  return {
    document, window, scrolled, errors,
    openSection: id => focusSection(id),
    search(text) {
      document.querySelector("#settings-search").value = text;
      document.querySelector("#settings-search").dispatchEvent(new window.Event("input"));
    },
    shownGroups: () => [...document.querySelectorAll(".settings-group")].filter(group => !group.hidden).map(group => group.querySelector(".group-name").textContent),
    shownSections: () => [...document.querySelectorAll(".settings-group:not([hidden]) section:not([hidden])")].map(section => section.id)
  };
}

test("six groups hold every section, and every old section id still exists", async () => {
  const { document, window } = await openPage();
  const groups = [...document.querySelectorAll(".settings-group")];
  assert.deepEqual(groups.map(group => group.querySelector(".group-name").textContent), Object.keys(GROUPS));
  for (const [index, ids] of Object.values(GROUPS).entries()) {
    const found = [...groups[index].querySelectorAll("section")].map(section => section.id).filter(id => !/^section-\d+$/u.test(id));
    assert.deepEqual(found, ids);
  }
  for (const id of OLD_SECTIONS) assert.equal(document.getElementById(id)?.tagName, "SECTION", id);
  assert.equal(document.querySelectorAll("section").length, document.querySelectorAll(".settings-group > section").length, "no section outside a group");
  window.close();
});

test("every setting is in exactly one group", async () => {
  const { document, window } = await openPage();
  for (const id of CONTROLS) {
    const found = document.querySelectorAll(`[id="${id}"]`);
    assert.equal(found.length, 1, id);
    assert.ok(found[0].closest(".settings-group > section"), `${id} is in a group`);
  }
  // Nothing new slips in outside the groups either; only the search box belongs to the whole page.
  const outside = [...document.querySelectorAll("main :is(input, select, textarea, button)")].filter(control => !control.closest(".settings-group"));
  assert.deepEqual(outside.map(control => control.id), ["settings-search"]);
  window.close();
});

test("one group shows at a time, and the sidebar lists its sections", async () => {
  const { document, window, shownGroups, shownSections, scrolled, errors } = await openPage();
  assert.deepEqual(shownGroups(), ["Look"]);
  const watching = document.querySelector('#settings-nav a[href="#group-watching"]');
  watching.click();
  assert.deepEqual(shownGroups(), ["Watching"]);
  assert.deepEqual(shownSections(), GROUPS.Watching);
  assert.equal(document.querySelector("h1").textContent, "Watching");
  assert.equal(watching.getAttribute("aria-current"), "page");
  assert.equal(document.querySelectorAll('#settings-nav [aria-current="page"]').length, 1);
  const lists = [...document.querySelectorAll("#settings-nav li ul")].filter(list => !list.hidden);
  assert.deepEqual(lists.map(list => [...list.querySelectorAll("a")].map(link => link.textContent)), [["Films and video", "YouTube"]]);
  document.querySelector('#settings-nav a[href="#youtube"]').click();
  assert.deepEqual(scrolled, ["youtube"]);
  assert.equal(document.activeElement, document.querySelector("#youtube h2"), "keyboard focus follows to the section");
  assert.equal(document.querySelector('#settings-nav a[href="#youtube"]').getAttribute("aria-current"), "true");
  assert.deepEqual(errors, []);
  window.close();
});

test("opening a section by id shows its group and scrolls to it, also during a search", async () => {
  const { document, window, openSection, search, shownGroups, scrolled } = await openPage();
  for (const id of OLD_SECTIONS) {
    search("zoom");
    openSection(id);
    const [name] = Object.entries(GROUPS).find(([, ids]) => ids.includes(id));
    assert.deepEqual(shownGroups(), [name], id);
    assert.equal(document.getElementById(id).hidden, false, id);
    assert.equal(scrolled.at(-1), id);
    assert.equal(document.querySelector("#settings-search").value, "");
  }
  openSection("no-such-section");
  assert.equal(shownGroups().length, 1);
  window.close();
});

test("search looks through every group and still knows the old section names", async () => {
  const { document, window, search, shownGroups, shownSections } = await openPage();
  search("old reddit");
  assert.deepEqual(shownSections(), ["reddit"]);
  assert.equal(document.querySelector("h1").textContent, "Search results");
  // Settings that moved out of a section are still found under that section's old name.
  for (const [query, id] of [
    ["Built-in tools", "youtube"], ["Built-in tools", "video"], ["Built-in tools", "cookies-links"], ["Built-in tools", "tab-strip"],
    ["Built-in tools", "websites"], ["Built-in tools", "tools"], ["Pages and video", "video"], ["Dark mode", "websites"],
    ["Appearance vertical tabs", "tab-strip"], ["Appearance check spelling", "tools"], ["Search default page zoom", "websites"]
  ]) {
    search(query);
    assert.ok(shownSections().includes(id), `"${query}" finds ${id}`);
  }
  for (const name of ["Default browser", "Appearance", "Bookmarks and import", "Search", "Backup and restore", "Sync", "Translation", "Built-in tools",
    "Focus", "Performance", "Fact check", "Extensions", "Reddit", "Page extras", "Updates", "Developer", "Privacy", "Keyboard shortcuts", "Passwords"]) {
    search(name);
    const heading = [...document.querySelectorAll("section:not([hidden]) h2")].map(item => item.textContent);
    assert.ok(heading.includes(name), `"${name}" finds its section`);
  }
  // A group's own name lists the whole group.
  search("watching");
  for (const id of GROUPS.Watching) assert.ok(shownSections().includes(id));
  search("no setting says this");
  assert.deepEqual(shownGroups(), []);
  assert.equal(document.querySelector("#no-matches").hidden, false);
  search("");
  assert.deepEqual(shownGroups(), ["Look"], "clearing the search returns to the open group");
  assert.equal(document.querySelector("#no-matches").hidden, true);
  window.close();
});
