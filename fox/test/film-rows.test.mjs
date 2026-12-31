import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

import { FILM_LIMIT, filmHeading, filmRows, timeLimit } from "../ui/film-rows.mjs";
import { progressKey } from "../film-key.mjs";
import { progressKey as storeKey } from "../watch-progress.mjs";
import { appSource } from "./load-app.mjs";

const film = (name, minutesLeft, extra = {}) => ({ url: `https://films.example/${name}`, title: `${name} film`, position: 7200 - minutesLeft * 60, duration: 7200, ...extra });
const titles = result => result.rows.map(row => row.title);

test("command bar held places mark exact progress; unknown lengths have no marker", async t => {
  for (const percent of [0, 2, 50, 97, 100, null]) {
    const ui = await mount({ films: [film("held", 1, { position: percent ?? 0, duration: percent === null ? 0 : 100 })] });
    t.after(() => ui.window.close());
    await ui.open();
    const marker = ui.document.querySelector(".film-progress .held-place");
    if (percent === null) {
      assert.equal(marker, null);
      assert.equal(ui.filmRows().length, 0, "unknown lengths are omitted from the command bar");
    }
    else {
      assert.ok(marker, `${percent}%`);
      assert.equal(marker.style.left, `clamp(var(--held-half, 4px), ${percent}%, calc(100% - var(--held-half, 4px)))`);
      assert.equal(marker.getAttribute("aria-hidden"), "true");
    }
    assert.equal(ui.document.querySelector(".film-cover .held-place"), null);
  }
});

test("a length is read as time, and nothing else is", () => {
  for (const [text, minutes] of [["30 min", 30], ["30min", 30], ["30m", 30], ["30 Minutes", 30], ["1 h", 60], ["1h", 60], ["2 hours", 120], ["1 h 30 min", 90], ["1h30m", 90],
    ["1.5 h", 90], ["1,5 h", 90], ["under 45 min", 45], ["less than 45 min", 45], ["up to 1 h", 60], ["< 20 min", 20], ["  30 min  ", 30], ["30 min left", 30]]) assert.equal(timeLimit(text), minutes, text);
  for (const text of ["", "30", "min", "h", "under", "1 h later", "mi 30", "30 mint", "0 min", "12 monkeys", "30min.example", "5 m/s", null, undefined]) assert.equal(timeLimit(text), null, String(text));
});

test("a length lists the films with that much or less left, by the minutes the row shows", () => {
  const films = [film("a", 31), film("b", 30.9), film("c", 30), film("d", 5), film("e", 90)];
  assert.deepEqual(titles(filmRows({ films, query: "30 min" })), ["b film", "c film", "d film"]);
  assert.deepEqual(titles(filmRows({ films, query: "1 h" })), ["a film", "b film", "c film", "d film"]);
  assert.equal(filmHeading("30 min"), "Films with 30 min or less left");
  assert.equal(filmHeading("90m"), "Films with 1 h 30 min or less left");
  assert.equal(filmHeading("dark"), "Unfinished films");
});

test("two episodes of one series can be told apart", () => {
  const films = [film("a", 20, { title: "Soup Weather S1E4" }), film("b", 20, { title: "Soup Weather S1E5" }), film("c", 20)];
  assert.deepEqual(filmRows({ films }).rows.map(row => `${row.title}|${row.episode}`), ["Soup Weather|S1 E4", "Soup Weather|S1 E5", "c film|"]);
});

test("rows carry the cleaned title, the full one, the exact share, time left and the place", () => {
  const { rows: [row] } = filmRows({ films: [{ url: "https://films.example/salt", title: "Watch Eleven Miles of Salt Full Movie HD - FilmHall", position: 2537, duration: 5400 }] });
  assert.equal(row.title, "Eleven Miles of Salt");
  assert.equal(row.original, "Watch Eleven Miles of Salt Full Movie HD - FilmHall");
  assert.equal(row.share, 2537 / 5400);
  assert.equal(row.left, "47 min left");
  assert.equal(row.action, "Resume at 42:17");
  assert.equal(filmRows({ films: [film("x", 20, { title: "" })] }).rows[0].title, "films.example");
});

test("films are found by either title or the address, and held to the group limit", () => {
  const films = Array.from({ length: 12 }, (_, index) => film(`part${index}`, 20));
  assert.equal(filmRows({ films }).rows.length, FILM_LIMIT);
  assert.deepEqual(titles(filmRows({ films, query: "part11" })), ["part11 film"]);
  assert.equal(filmRows({ films, query: "nothing like it" }).rows.length, 0);
});

test("an open film offers its tab, matched by the key the saved places use", () => {
  assert.equal(progressKey, storeKey);
  const films = [film("a", 30, { url: "https://films.example/watch?e=1" }), film("b", 30, { url: "https://films.example/watch?e=2" }), film("c", 30, { elsewhere: true })];
  const tabs = [{ id: "1", url: "https://films.example/watch?e=1#t=99" }, { id: "2", url: "" }];
  const { rows, keys } = filmRows({ films, tabs, activeTabId: "2" });
  assert.deepEqual(rows.map(row => row.action), ["Switch to tab", "Resume at 1:30:00", "Switch to tab"]);
  assert.ok(keys.has(progressKey(tabs[0].url)));
  assert.deepEqual(titles(filmRows({ films, tabs, activeTabId: "1" })), ["b film", "c film"], "the film on screen is not offered");
});

test("films with an odd length or place are left out", () => {
  assert.equal(filmRows({ films: [null, film("a", 10, { duration: Infinity }), film("b", 10, { position: NaN }), film("c", 10, { url: "file:///c" }), film("d", 10, { position: 9000 })] }).rows.length, 0);
});

async function mount({ films = [], ...extra } = {}) {
  const dom = new JSDOM(await readFile(new URL("../ui/index.html", import.meta.url), "utf8"), { runScripts: "dangerously" });
  const { window } = dom;
  const calls = [];
  let command, push;
  let answer = Promise.resolve(films);
  const base = {
    tabs: [{ id: "a", title: "Active page", url: "https://active.test/" }, { id: "b", title: "Second page", url: "https://second.test/" }],
    activeTabId: "a", bookmarks: [], ui: {}, shortcuts: {}
  };
  window.foxBrowser = {
    getState: async () => ({ ...base, ...extra }),
    onState: callback => { push = callback; }, onFocusAddress() {}, onCommand: callback => { command = callback; }, setOverlay() {}, setChrome() {},
    listFilms: () => { calls.push(["list"]); return answer; }, openFilm: url => calls.push(["film", url]),
    navigate: (id, text) => calls.push(["go", text]), activateTab: id => calls.push(["activate", id]), createTab: () => calls.push(["new-tab"])
  };
  await window.eval(`(async () => { ${await appSource(window)} })()`);
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  await settle();
  const document = window.document;
  const input = document.querySelector("#palette-input");
  const rows = () => [...document.querySelectorAll('#palette-results [role="option"]')];
  return {
    window, document, calls, rows, settle, input, push: state => push(state), later: promise => { answer = promise; },
    filmRows: () => [...document.querySelectorAll("#palette-results .film")],
    headings: () => [...document.querySelectorAll("#palette-results .group-heading")].map(node => node.textContent),
    chosen: () => document.querySelector('#palette-results [aria-selected="true"] .label')?.firstChild.textContent,
    key: (name, options = {}) => input.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options })),
    type: text => { input.value = text; input.dispatchEvent(new window.Event("input", { bubbles: true })); },
    open: async () => { command("command-bar"); await settle(); }
  };
}

test("the bar lists films under a heading of their own, below the first commands", async t => {
  const ui = await mount({ films: [film("alpha", 27, { title: "Watch Alpha Full Movie HD - Site" }), film("beta", 40)] });
  t.after(() => ui.window.close());
  await ui.open();
  assert.deepEqual(ui.headings(), ["Do", "Unfinished films", "Open tabs", "More to do", "Workspaces", "Split view"].filter(name => ui.headings().includes(name)));
  assert.equal(ui.rows().findIndex(row => row.classList.contains("film")), 5);
  const [first] = ui.filmRows();
  assert.equal(first.querySelector(".label").textContent, "Alpha");
  assert.equal(first.title, "Watch Alpha Full Movie HD - Site");
  assert.match(first.getAttribute("aria-label"), /Watch Alpha Full Movie HD - Site, 27 min left\. Resume at 1:33:00/u);
  assert.equal(first.querySelector(".film-progress > span").style.width, "77.5%");
  assert.ok(first.querySelector(".film-cover svg"));
  assert.equal(ui.chosen(), "New tab");
  for (let step = 0; step < 5; step++) ui.key("ArrowDown");
  assert.equal(ui.document.querySelector("#palette-hint").textContent, "Watch Alpha Full Movie HD - Site");
  ui.key("Enter");
  assert.deepEqual(ui.calls.at(-1), ["film", "https://films.example/alpha"]);
});

test("Enter on typed text still searches or runs the same thing, whatever films match", async t => {
  const ui = await mount({ films: [film("history", 20), film("30 min", 20)] });
  t.after(() => ui.window.close());
  for (const text of ["history", "https://films.example/history", "film"]) {
    await ui.open();
    ui.type(text);
    assert.ok(ui.filmRows().length, text);
    ui.key("Enter");
    assert.deepEqual(ui.calls.at(-1), ["go", text]);
  }
  await ui.open();
  ui.key("Enter");
  assert.deepEqual(ui.calls.at(-1), ["new-tab"]);
  await ui.open();
  ui.type("history");
  const labels = ui.rows().map(row => row.querySelector(".label").firstChild.textContent);
  assert.ok(labels.indexOf("History") < labels.indexOf("history film"), "a command named by the query stays above the films");
});

test("an amount of time asks for films: Enter opens the first that fits, and searches when none does", async t => {
  const ui = await mount({ films: [film("long", 50), film("alpha", 27)] });
  t.after(() => ui.window.close());
  await ui.open();
  ui.type("30 min");
  assert.equal(ui.chosen(), "alpha film");
  ui.key("Enter");
  assert.deepEqual(ui.calls.at(-1), ["film", "https://films.example/alpha"]);
  await ui.open();
  ui.type("10 min");
  assert.equal(ui.filmRows().length, 0);
  ui.key("Enter");
  assert.deepEqual(ui.calls.at(-1), ["go", "10 min"]);
});

test("a film keeps its colours when the list is narrowed or it is on screen", () => {
  const films = Array.from({ length: 6 }, (_, index) => film(`title ${index}`, 10 + index * 10));
  const all = filmRows({ films: films.slice(0, 5) }).rows;
  const narrowed = filmRows({ films, query: "title 3" }).rows;
  assert.deepEqual(narrowed[0].cover, all[3].cover);
});

test("films that arrive late leave the chosen row chosen", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  let arrive;
  ui.later(new Promise(resolve => { arrive = resolve; }));
  await ui.open();
  for (let step = 0; step < 5; step++) ui.key("ArrowDown");
  assert.equal(ui.chosen(), "Second page");
  arrive([film("alpha", 27)]);
  await ui.settle();
  assert.equal(ui.filmRows().length, 1);
  assert.equal(ui.chosen(), "Second page");
  // The film chosen, then hidden: the choice goes to the top, not to whatever took its place.
  ui.key("ArrowUp");
  assert.equal(ui.chosen(), "alpha film");
  ui.push({ ui: { hideViewing: true } });
  assert.equal(ui.filmRows().length, 0);
  assert.equal(ui.chosen(), "New tab");
});

test("an open film is one row, and its tab and bookmark are not listed again", async t => {
  const url = "https://films.example/alpha";
  const ui = await mount({
    films: [film("alpha", 27)], bookmarks: [{ id: "m", title: "alpha film", url }],
    tabs: [{ id: "a", title: "Active", url: "" }, { id: "b", title: "alpha film", url: `${url}#player` }]
  });
  t.after(() => ui.window.close());
  await ui.open();
  ui.type("alpha");
  const kinds = ui.rows().map(row => row.querySelector(".kind")?.textContent ?? "Film");
  assert.deepEqual(kinds.filter(kind => ["Film", "Tab", "Bookmark"].includes(kind)), ["Film"]);
  assert.match(ui.filmRows()[0].textContent, /Switch to tab/u);
});

test("no film shows in a private window or while viewing details are hidden", async t => {
  for (const extra of [{ ui: { hideViewing: true } }, { privateWindow: true }, { activeWorkspace: "private" }]) {
    const ui = await mount({ films: [film("alpha", 27)], ...extra });
    t.after(() => ui.window.close());
    await ui.open();
    ui.type("30 min");
    assert.equal(ui.filmRows().length, 0);
    assert.ok(!ui.document.querySelector("#palette").textContent.includes("alpha"));
  }
});

test("with viewing details hidden, a film's tab, bookmark and archived tab show only the site", async t => {
  const url = "https://films.example/alpha";
  const ui = await mount({
    ui: { hideViewing: true }, hiddenFilms: [url],
    tabs: [{ id: "a", title: "Active", url: "" }, { id: "b", title: "alpha film", url: `${url}#player` }, { id: "c", title: "Tide tables", url: "https://tides.example/" }],
    bookmarks: [{ id: "m", title: "alpha film", url }], archivedTabs: [{ id: "z", title: "alpha film", url }]
  });
  t.after(() => ui.window.close());
  await ui.open();
  const bar = () => ui.document.querySelector("#palette").innerHTML;
  assert.ok(!bar().includes("alpha"));
  assert.ok(bar().includes("Tide tables"), "other tabs keep their names");
  ui.type("films.example");
  const kinds = ui.rows().map(row => row.querySelector(".kind").textContent);
  for (const kind of ["Tab", "Bookmark", "Archived"]) assert.ok(kinds.includes(kind), kind);
  assert.ok(!bar().includes("alpha"));
  ui.type("alpha");
  assert.ok(!ui.rows().some(row => ["Tab", "Bookmark", "Archived", "Split"].includes(row.querySelector(".kind").textContent)));
});

test("switching resuming off takes the films out of an open bar", async t => {
  const ui = await mount({ films: [film("alpha", 27)] });
  t.after(() => ui.window.close());
  await ui.open();
  assert.equal(ui.filmRows().length, 1);
  ui.push({ ui: { resumeVideos: false } });
  assert.equal(ui.filmRows().length, 0);
});

test("titles are text, and keys pressed while composing do nothing", async t => {
  const ui = await mount({ films: [film("alpha", 27, { title: "<img src=x onerror=1> film" })] });
  t.after(() => ui.window.close());
  await ui.open();
  assert.equal(ui.document.querySelector("#palette img"), null);
  ui.type("30 min");
  const before = ui.calls.length;
  ui.key("Enter", { isComposing: true });
  ui.key("ArrowDown", { isComposing: true });
  ui.key("Escape", { isComposing: true });
  assert.equal(ui.calls.length, before);
  assert.equal(ui.document.querySelector("#palette").hidden, false);
  assert.match(ui.chosen(), /film$/u);
});

test("closing the bar forgets the films, and a late answer changes nothing", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  let arrive;
  ui.later(new Promise(resolve => { arrive = resolve; }));
  await ui.open();
  ui.key("Escape");
  arrive([film("alpha", 27)]);
  await ui.settle();
  assert.equal(ui.document.querySelectorAll("#palette-results .film").length, 0);
});
