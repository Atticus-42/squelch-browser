import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { appSource } from "./load-app.mjs";
import {
  cleanRecents, DEFAULT_RECENT_COMMANDS, emptyQueryOrder, FOCUS_MINUTES, focusChoiceIndex, KEY_DUPLICATES,
  leadingCommandCount, rankCommands, recentCommandNames, rememberCommand, stepFocusChoice
} from "../ui/palette-model.mjs";

const names = ["new-tab", "reopen-tab", "bookmark", "find", "settings", "zoom-in", "zoom-out", "reload", "back", "forward", "history", "privacy-report"];

test("recents keep the newest first, without repeats, and ignore junk from storage", () => {
  assert.deepEqual(rememberCommand(["a", "b", "c"], "c"), ["c", "a", "b"]);
  assert.deepEqual(rememberCommand([], "a"), ["a"]);
  assert.deepEqual(rememberCommand(["a"], ""), ["a"]);
  assert.deepEqual(cleanRecents(["a", 4, null, "a", "x".repeat(80), "b"]), ["a", "b"]);
  assert.deepEqual(cleanRecents("not a list"), []);
  const many = Array.from({ length: 30 }, (_, index) => `c${index}`);
  assert.equal(rememberCommand(many, "fresh").length, 12);
  assert.equal(rememberCommand(many, "fresh")[0], "fresh");
});

test("the empty bar opens on the five most recent commands, topped up from the defaults", () => {
  assert.deepEqual(recentCommandNames(["history", "find"], names), ["history", "find", "new-tab", "reopen-tab", "bookmark"]);
  assert.deepEqual(recentCommandNames([], names), DEFAULT_RECENT_COMMANDS.slice(0, 5));
  const six = ["history", "find", "bookmark", "settings", "new-tab", "reload"];
  assert.deepEqual(recentCommandNames(six, names), six.slice(0, 5));
  // A command that no longer exists (a conditional row, a removed command) is skipped.
  assert.deepEqual(recentCommandNames(["gone", "history"], names).slice(0, 2), ["history", "new-tab"]);
});

test("the empty list hides only pure duplicates of standard keys, and keeps them if they were used", () => {
  const order = emptyQueryOrder(names, []);
  for (const hidden of KEY_DUPLICATES) assert.ok(!order.includes(hidden), `${hidden} should leave the empty list`);
  assert.deepEqual(order.slice(0, 5), DEFAULT_RECENT_COMMANDS.slice(0, 5));
  assert.ok(order.includes("history") && order.includes("privacy-report"));
  assert.ok(new Set(order).size === order.length, "no command is listed twice");
  // Using Reload on purpose puts it among the recents.
  assert.equal(emptyQueryOrder(names, ["reload"])[0], "reload");
});

test("every command stays searchable, duplicates of keys included", () => {
  const commands = names.map(name => ({ name, label: name.replace("-", " ") }));
  for (const name of KEY_DUPLICATES) {
    const found = rankCommands(commands, name.replace("-", " "));
    assert.ok(found.some(command => command.name === name), `${name} is found by its label`);
  }
  assert.deepEqual(rankCommands(commands, "nothing like this"), []);
});

test("ranking puts a label that starts with the query first, then word starts, then the rest", () => {
  const commands = [
    { name: "a", label: "Reopen closed tab" },
    { name: "b", label: "Tab search" },
    { name: "c", label: "Close tab" },
    { name: "d", label: "Mute or unmute this tab" },
    { name: "e", label: "Settings" }
  ];
  assert.deepEqual(rankCommands(commands, "tab").map(command => command.name), ["b", "a", "c", "d"]);
  // A word that only sits inside another word ranks after one that starts a word.
  assert.deepEqual(rankCommands([{ name: "x", label: "Unmute" }, { name: "y", label: "Mute tab" }], "mute").map(command => command.name), ["y", "x"]);
  // Equal scores follow recent use, then the written order.
  assert.deepEqual(rankCommands(commands, "tab", ["d", "c"]).map(command => command.name), ["b", "d", "c", "a"]);
  assert.deepEqual(rankCommands(commands, "").map(command => command.name), ["a", "b", "c", "d", "e"]);
});

test("search-only words find a row without showing on it", () => {
  const found = rankCommands([{ name: "focus-session", label: "Focus session", keywords: ["start pomodoro 25 50 90"] }], "pomodoro");
  assert.deepEqual(found.map(command => command.name), ["focus-session"]);
});

test("the focus row steps through 25, 50 and 90 and stops at the ends", () => {
  assert.deepEqual([...FOCUS_MINUTES], [25, 50, 90]);
  assert.equal(stepFocusChoice(0, 1), 1);
  assert.equal(stepFocusChoice(1, 1), 2);
  assert.equal(stepFocusChoice(2, 1), null);
  assert.equal(stepFocusChoice(0, -1), null);
  assert.equal(stepFocusChoice(2, -1), 1);
  assert.equal(focusChoiceIndex(90), 2);
  assert.equal(focusChoiceIndex("50"), 1);
  assert.equal(focusChoiceIndex(33), 0);
  assert.equal(focusChoiceIndex(null), 0);
});

async function mount(extra = {}) {
  const dom = new JSDOM(await readFile(new URL("../ui/index.html", import.meta.url), "utf8"), { runScripts: "dangerously" });
  const { window } = dom;
  const calls = [];
  let command;
  const base = {
    tabs: [{ id: "a", title: "Active page", url: "https://active.test/" }, { id: "b", title: "Second page", url: "https://second.test/" }],
    activeTabId: "a", bookmarks: [], ui: {}, shortcuts: { "new-tab": "Ctrl+T", "focus-menu": "Ctrl+Shift+F" }
  };
  window.foxBrowser = {
    getState: async () => ({ ...base, ...extra }),
    onState() {}, onFocusAddress() {}, onCommand: callback => { command = callback; }, setOverlay() {}, setChrome() {},
    focusCommand: name => calls.push(["focus", name]),
    runCommand: name => calls.push(["run", name]),
    createTab: () => calls.push(["run", "new-tab"]),
    activateTab: id => calls.push(["activate", id])
  };
  await window.eval(`(async () => { ${await appSource(window)} })()`);
  await new Promise(resolve => setTimeout(resolve, 0));
  const document = window.document;
  const input = document.querySelector("#palette-input");
  const rows = () => [...document.querySelectorAll('#palette-results [role="option"]')];
  // The label span can also hold a grey detail (a tab's host); the row's own text is its first node.
  const labels = () => rows().map(row => row.querySelector(".label").firstChild.textContent);
  const rowOf = label => rows().find(row => row.querySelector(".label").firstChild.textContent === label);
  const key = (name, options = {}) => input.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options }));
  const type = text => { input.value = text; input.dispatchEvent(new window.Event("input", { bubbles: true })); };
  return { dom, window, document, input, calls, rows, labels, rowOf, key, type, open: () => command("command-bar") };
}

test("the empty command bar shows five commands, then tabs, one Focus session row and no duplicate-key rows", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  ui.open();
  const labels = ui.labels();
  assert.deepEqual(labels.slice(0, 5), ["New tab", "Reopen closed tab", "Bookmark this page", "Find in page", "Open settings"]);
  assert.equal(labels[5], "Second page", "open tabs follow the recent commands");
  assert.equal(labels.filter(label => /focus session/iu.test(label)).length, 1);
  assert.ok(!labels.includes("End focus session"), "End focus session only shows while one runs");
  for (const hidden of ["Zoom in", "Zoom out", "Reload page", "Go back", "Go forward"]) assert.ok(!labels.includes(hidden), `${hidden} is hidden when nothing is typed`);
});

test("actions show a glyph instead of the word Action; tabs keep their label", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  ui.open();
  const [first, , , , , tab] = ui.rows();
  assert.ok(first.querySelector(".kind.glyph svg"));
  assert.equal(first.querySelector(".kind").textContent, "");
  assert.equal(tab.querySelector(".kind").textContent, "Tab");
  assert.ok(!ui.document.querySelector("#palette-results").textContent.includes("Action"));
});

test("typing finds the hidden duplicates and the old focus wording", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  ui.open();
  ui.type("zoom");
  assert.deepEqual(ui.labels().filter(label => /^Zoom/u.test(label)), ["Zoom in", "Zoom out"]);
  ui.type("reload");
  assert.ok(ui.labels().includes("Reload page"));
  ui.type("start focus");
  assert.ok(ui.labels().includes("Focus session"));
  ui.type("pomodoro");
  assert.ok(ui.labels().includes("Focus session"));
});

test("Focus session starts the chosen length, from the arrow keys or a click, and remembers it", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  ui.open();
  ui.type("focus session");
  const row = ui.rowOf("Focus session");
  assert.ok(row);
  assert.deepEqual([...row.querySelectorAll(".choice")].map(node => node.textContent), ["25", "50", "90"]);
  assert.equal(row.querySelector('.choice[data-selected="true"]').textContent, "25");
  // The typed text is a "Go" row at the top; the arrows only act once the Focus row is selected.
  ui.key("ArrowDown");
  ui.key("ArrowRight");
  const selectedLength = () => ui.rowOf("Focus session").querySelector('.choice[data-selected="true"]').textContent;
  assert.equal(selectedLength(), "50");
  assert.match(ui.rowOf("Focus session").getAttribute("aria-label"), /50 minutes/u);
  ui.key("ArrowRight");
  ui.key("ArrowRight"); // already at the end: falls through to the text cursor
  assert.equal(selectedLength(), "90");
  ui.key("Enter");
  assert.deepEqual(ui.calls.at(-1), ["focus", "focus-start-90"]);
  assert.equal(ui.document.querySelector("#palette").hidden, true);
  // The row is now among the recents, and clicking a length starts that length.
  ui.open();
  assert.equal(ui.labels()[0], "Focus session");
  ui.rowOf("Focus session").querySelectorAll(".choice")[1].dispatchEvent(new ui.window.MouseEvent("click", { bubbles: true }));
  assert.deepEqual(ui.calls.at(-1), ["focus", "focus-start-50"]);
});

test("End focus session appears only while a session runs", async t => {
  const ui = await mount({ focus: { running: true, endAt: Date.now() + 600000, minutes: 25, kind: "focus" } });
  t.after(() => ui.window.close());
  ui.open();
  assert.ok(ui.labels().includes("End focus session"));
});

test("a command you use moves to the front of the empty list", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  ui.open();
  ui.type("history");
  ui.rowOf("History").click();
  ui.open();
  assert.equal(ui.labels()[0], "History");
  assert.equal(ui.labels().filter(label => label === "History").length, 1);
});

test("the palette scrollbar is themed and has no arrow buttons", async () => {
  const css = await readFile(new URL("../ui/app.css", import.meta.url), "utf8");
  assert.match(css, /#palette-results::-webkit-scrollbar-button\s*\{\s*display:\s*none/u);
  assert.match(css, /#palette-results::-webkit-scrollbar-thumb/u);
});

test("only a command named exactly or from its start leads the results", () => {
  const ranked = [{ label: "History" }, { label: "Clear browsing history" }];
  assert.equal(leadingCommandCount(ranked, "history"), 1);
  assert.equal(leadingCommandCount(ranked, "  Hist "), 1);
  assert.equal(leadingCommandCount(ranked, "h"), 0, "one letter is not a name yet");
  assert.equal(leadingCommandCount(ranked, "browsing"), 0);
  assert.equal(leadingCommandCount(Array.from({ length: 9 }, () => ({ label: "New thing" })), "new"), 3);
});

test("many matching bookmarks and tabs never push a command off the list", async t => {
  const many = prefix => Array.from({ length: 60 }, (_, index) => ({ id: `${prefix}${index}`, title: `history browsing ${prefix} ${index}`, url: `https://${prefix}${index}.example/` }));
  const ui = await mount({ tabs: many("tab"), bookmarks: many("mark"), archivedTabs: many("old") });
  t.after(() => ui.window.close());
  ui.open();
  ui.type("history");
  const labels = ui.labels();
  assert.ok(labels.indexOf("History") >= 0 && labels.indexOf("History") <= 2, "a command named by the query is at the top: " + labels.slice(0, 4).join(", "));
  const count = word => labels.filter(label => label.startsWith(`history browsing ${word}`)).length;
  assert.deepEqual([count("tab"), count("mark"), count("old")], [10, 10, 5]);
  ui.type("browsing");
  assert.ok(ui.labels().includes("Clear browsing data"), "a command that only contains the word is still listed");
});
