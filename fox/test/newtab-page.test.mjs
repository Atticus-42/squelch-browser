// The start page itself, in jsdom: what each template shows, and that nothing about films stays behind.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { runStartPage } from "../ui/newtab-page.mjs";
import { coverSpecs } from "../ui/film-cover.mjs";
import { filmRows } from "../ui/film-rows.mjs";
import { readStart } from "../ui/newtab-data.mjs";

test("returning series keep the full list's artwork on the start page and command bar", async t => {
  const films = Array.from({ length: 50 }, (_, i) => ({
    url: `https://films.test/${i}`, title: `Film ${i % 13} S1E${i + 1}`, position: 60, duration: 3600
  }));
  const specs = coverSpecs(films);
  const decorated = films.map((film, i) => ({ ...film, cover: specs[i] }));
  const data = readStart(encode({ watching: films }));
  assert.equal(data.films.length, 6);
  assert.deepEqual(data.films.map(film => film.cover), specs.slice(0, 6));
  assert.deepEqual(filmRows({ films: decorated.slice(0, 6) }).rows.map(row => row.cover), specs.slice(0, 5));
  const main = await readFile(new URL("../main.mjs", import.meta.url), "utf8");
  const watchingRow = /function watchingRow\(\) \{([\s\S]*?)\n\}/u.exec(main)[1];
  const calls = [];
  const row = Function("watchProgress", "withFilmCovers", watchingRow)(
    { recent: limit => { calls.push(limit); return films.slice(0, limit); } },
    list => list.map((film, i) => ({ ...film, cover: coverSpecs(list)[i] }))
  );
  assert.deepEqual(calls, [Infinity]);
  assert.deepEqual(row.map(film => film.cover), specs.slice(0, 6));
  const { doc, win } = await open({ watching: decorated.slice(0, 6) });
  t.after(() => win.close());
  const { drawCover } = await import("../ui/film-cover.mjs");
  const pictures = [...doc.querySelectorAll(".cut svg")];
  assert.equal(pictures.length, 6);
  for (const [i, svg] of pictures.entries()) {
    assert.equal(svg.innerHTML, drawCover(doc, { ...specs[i], label: "" }).innerHTML);
    assert.equal(svg.parentElement.querySelector(".episode").textContent, specs[i].label);
  }
});

test("Before bed has a Now line even after bedtime and dims only the overrun", async t => {
  for (const bedtime of [23 * 60, 20 * 60]) {
    const { doc, win } = await open({ watching: FILMS, start: { template: "bed", bedtime } });
    t.after(() => win.close());
    assert.match(doc.querySelector(".now-line")?.textContent ?? "", /^Now 20:52/u);
    assert.equal(doc.querySelector(".now-line").style.left, "0%");
    if (bedtime === 23 * 60) {
      assert.match(doc.querySelector(".bed-line").textContent, /^Bed 23:00/u);
      const after = doc.querySelector(".after");
      assert.ok(parseFloat(after.style.left) > 0 && parseFloat(after.style.left) < 100);
    } else {
      assert.equal(doc.querySelector(".bed-line"), null);
      for (const after of doc.querySelectorAll(".after")) assert.equal(after.style.left, "0%");
    }
  }
});

const NOW = new Date(2026, 11, 24, 20, 52);
const FILMS = [
  { url: "https://filmhall.test/eleven", title: "Watch Eleven Miles of Salt (2019) Full Movie HD - FilmHall", position: 2537, duration: 6857 },
  { url: "https://tv.test/s1e3", title: "<img src=x onerror=alert(1)> S01E03", position: 60, duration: 1680 },
  { url: "https://long.test/a", title: "A Small Moon for Two", position: 100, duration: 100 + 169 * 60 }
];
const encode = value => encodeURIComponent(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));

// Most of these are about Tonight, so that is the page unless a test names another.
async function open(given, { hash, answers = {} } = {}) {
  const data = given && { ...given, start: { template: "tonight", ...given.start } };
  hash ??= data ? `#${encode(data)}` : "";
  const html = await readFile(new URL("../ui/newtab.html", import.meta.url), "utf8");
  const dom = new JSDOM(html, { url: `https://fox.local/newtab.html${hash}`, pretendToBeVisual: true });
  const win = dom.window;
  const calls = [];
  const timers = new Set();
  win.setTimeout = () => { timers.add(timers.size + 1); return timers.size; };
  win.clearTimeout = id => timers.delete(id);
  let current = data;
  let changed = null;
  win.foxStart = {
    data: async () => (calls.push(["data"]), `#${encode(current ?? {})}`),
    onChanged: run => { changed = run; },
    set: async (...args) => { calls.push(["set", ...args]); current = { ...current, start: { ...current.start, [args[0]]: args[1] } }; return true; },
    hideViewing: async hide => { calls.push(["hide", hide]); current = hide ? { viewing: "hidden", start: current.start } : data; return true; },
    opening: (...args) => calls.push(["opening", ...args]),
    switchTo: async (url, action) => (calls.push(["switch", url, action]), true),
    ...answers
  };
  win.foxNewTab = { forgetWatching: async url => { calls.push(["forget", url]); current = { ...current, watching: current.watching.filter(item => item.url !== url) }; return true; } };
  const page = runStartPage(win, { clock: () => NOW });
  await tick();
  return { dom, win, doc: win.document, calls, page, timers, change: async (next, dropNames = false) => { current = next; changed(dropNames); const atOnce = win.document.querySelector("#stage").textContent; await tick(); return atOnce; } };
}
const text = doc => doc.querySelector("#stage").textContent;

test("bed strips use the cover's sheets rather than its sky or light", async t => {
  const { doc, win } = await open({ watching: FILMS, start: { template: "bed" } });
  t.after(() => win.close());
  const specs = coverSpecs(FILMS);
  assert.equal(doc.querySelectorAll(".strip").length, FILMS.length);
  for (const strip of doc.querySelectorAll(".strip")) {
    const i = FILMS.findIndex(film => strip.closest(".lane").dataset.key === `film ${film.url}`);
    assert.ok(i >= 0);
    const expected = doc.createElement("span");
    expected.style.backgroundColor = specs[i].colours[2];
    expected.style.borderBottomColor = specs[i].colours[5];
    assert.equal(strip.style.backgroundColor, expected.style.backgroundColor);
    assert.equal(strip.style.borderBottomColor, expected.style.borderBottomColor);
  }
});

test("held places mark exact progress on lines, never across art", async t => {
  for (const percent of [0, 2, 50, 97, 100, null]) {
    const watching = [0, 1].map(i => ({ ...FILMS[i], position: percent ?? 0, duration: percent === null ? 0 : 100 }));
    const { doc, win } = await open({ watching });
    t.after(() => win.close());
    assert.equal(doc.querySelector(".cut .bolt, .cut .bolt-edge, .cut .veil, .cut .held-place"), null);
    for (const selector of [".lead", ".also .about"]) {
      const marker = doc.querySelector(`${selector} .bar .held-place`);
      if (percent === null) assert.equal(marker, null);
      else {
        assert.ok(marker, `${selector} at ${percent}%`);
        assert.equal(marker.style.left, `clamp(var(--held-half, 4px), ${percent}%, calc(100% - var(--held-half, 4px)))`);
        assert.equal(marker.getAttribute("aria-hidden"), "true");
        assert.equal(doc.querySelector(`${selector} .bar i`).style.width, `${percent}%`);
      }
    }
  }
});

test("Tonight leads with the last film: cleaned title, exact bar, time left and the place to resume", async () => {
  const { doc, calls, win } = await open({ watching: FILMS });
  const title = doc.querySelector("h1");
  assert.equal(title.textContent, "Eleven Miles of Salt");
  assert.equal(title.getAttribute("dir"), "auto");
  assert.equal(doc.getElementById(title.getAttribute("aria-describedby")).textContent, FILMS[0].title, "the site's own title stays reachable");
  assert.equal(title.tabIndex, 0);
  assert.equal(doc.querySelector(".left").textContent, "1 h 12 min left");
  assert.equal(doc.querySelector(".ends").textContent, "Start now and it ends at 22:04");
  assert.ok(Math.abs(parseFloat(doc.querySelector(".lead .bar i").style.width) - 2537 / 68.57) < .01);
  const resume = doc.querySelector('[data-key="resume"]');
  assert.equal(resume.textContent, "Resume at 42:17");
  assert.equal(resume.href, FILMS[0].url);
  resume.addEventListener("click", event => event.preventDefault());
  resume.click();
  assert.deepEqual(calls.at(-1), ["switch", FILMS[0].url, "resume"], "a tab that has it by now comes first");
  resume.dispatchEvent(new win.MouseEvent("click", { ctrlKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(calls.at(-1), ["opening", FILMS[0].url, "resume"]);
  const over = doc.querySelector('[data-key="over"]');
  over.addEventListener("click", event => event.preventDefault());
  over.dispatchEvent(new win.MouseEvent("click", { ctrlKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(calls.at(-1), ["opening", FILMS[0].url, "over"]);
  assert.equal(doc.querySelectorAll(".also .card").length, 2);
  assert.equal(doc.querySelectorAll("#stage img").length, 0, "a title is never read as HTML");
  assert.equal(doc.querySelector(".also .episode").textContent, "1·3");
  win.close();
});

test("Start over reaches a tab that has the film by now", async () => {
  const { doc, calls, win } = await open({ watching: FILMS });
  doc.querySelector('[data-key="over"]').click();
  await tick();
  assert.deepEqual(calls.at(-1), ["switch", FILMS[0].url, "over"]);
  win.close();
});

test("a film forgotten elsewhere is off the page before the new data arrives", async () => {
  const { win, doc, change } = await open({ watching: FILMS });
  const atOnce = await change({ watching: FILMS.slice(1) }, true);
  assert.doesNotMatch(atOnce, /Eleven|Small Moon/u);
  assert.match(text(doc), /Small Moon/u, "what may stay comes back");
  assert.doesNotMatch(text(doc), /Eleven/u);
  win.close();
});

test("only the chosen template is drawn, and choosing another is remembered", async () => {
  const { doc, calls, win } = await open({ watching: FILMS });
  assert.equal(doc.querySelector("#stage").children.length, 1);
  assert.ok(!doc.querySelector(".bed, .desk, .quiet"));
  const radio = doc.querySelector('.pages input[value="bed"]');
  radio.focus();
  radio.click();
  await tick();
  assert.ok(doc.querySelector(".bed") && !doc.querySelector(".tonight"));
  assert.deepEqual(calls.at(-1), ["set", "template", "bed"]);
  assert.equal(doc.activeElement, radio, "the keyboard stays on the choice");
  win.close();
});

test("Before bed says which films fit and moves with the bedtime, keeping the keyboard", async () => {
  const { doc, calls, win } = await open({ watching: FILMS, start: { template: "bed" } });
  assert.equal(doc.querySelector("h1").textContent, "2 h 38 min until bed");
  assert.deepEqual([...doc.querySelectorAll(".fits, .misses")].map(item => item.textContent), ["Fits", "Fits", "11 min too long"]);
  doc.querySelector('[data-key="later"]').focus();
  doc.activeElement.click();
  await tick();
  assert.deepEqual(calls.at(-1), ["set", "bedtime", 1425]);
  assert.equal(doc.querySelector("output").textContent, "23:45");
  assert.equal(doc.querySelectorAll(".fits").length, 3);
  assert.equal(doc.activeElement.getAttribute("data-key"), "later");
  win.close();
});

test("the films leave the address once read, and coming back asks for them again", async () => {
  const first = await open({ watching: FILMS });
  assert.equal(first.win.location.hash, "");
  assert.equal(first.calls.length, 0, "a fresh tab needs no question");
  first.win.close();
  const back = await open({ viewing: "hidden" }, { hash: "" });
  assert.deepEqual(back.calls, [["data"]]);
  assert.match(text(back.doc), /Viewing details are hidden/u);
  back.win.close();
});

test("hiding takes every word about the films out of the page, in every template, and showing brings them back", async () => {
  const data = { watching: FILMS, recent: [{ url: FILMS[0].url, title: FILMS[0].title }], favourites: [{ url: FILMS[2].url, title: FILMS[2].title }] };
  for (const template of ["tonight", "bed", "desk", "quiet"]) {
    const { doc, win, dom, page } = await open({ ...data, start: { template } });
    doc.querySelector("#hide-viewing").click();
    assert.doesNotMatch(dom.serialize() + win.location.href, /eleven|salt|small moon|onerror|42:17|min left/iu, `${template}, at once`);
    await tick(); await tick();
    assert.doesNotMatch(dom.serialize() + JSON.stringify(page.state()), /eleven|salt|small moon|onerror|42:17|min left/iu, template);
    assert.equal(doc.querySelector("#hide-viewing").checked, true);
    if (template === "tonight") {
      doc.querySelector('[data-key="show"]').click();
      await tick(); await tick();
      assert.equal(doc.querySelector("h1").textContent, "Eleven Miles of Salt");
    }
    win.close();
  }
});

test("hiding somewhere else clears an open page too", async () => {
  const { doc, win, change } = await open({ watching: FILMS });
  await change({ viewing: "hidden", start: { template: "tonight" } });
  assert.match(text(doc), /Viewing details are hidden/u);
  assert.doesNotMatch(text(doc), /Salt/u);
  win.close();
});

test("Forget takes the film away and the next one moves up", async () => {
  const { doc, calls, win } = await open({ watching: FILMS.slice(0, 2) });
  doc.querySelector('[data-key="forget"]').click();
  await tick(); await tick();
  assert.deepEqual(calls[0], ["forget", FILMS[0].url]);
  assert.match(doc.querySelector("h1").textContent, /img src/u);
  assert.match(doc.querySelector("#status").textContent, /Eleven Miles of Salt forgotten/u);
  doc.querySelector('[data-key="forget"]').click();
  await tick(); await tick();
  assert.equal(doc.querySelector("h1").textContent, "What’s on tonight?");
  win.close();
});

test("a film already open offers its tab, not a second copy", async () => {
  const { doc, calls, win } = await open({ watching: [{ ...FILMS[0], open: true }] });
  const button = doc.querySelector('[data-key="resume"]');
  assert.equal(button.textContent, "Switch to tab");
  assert.equal(doc.querySelector('[data-key="over"]'), null);
  button.click();
  assert.deepEqual(calls.at(-1), ["switch", FILMS[0].url, "resume"]);
  win.close();
});

test("a film of unknown length shows no time left and never reaches Before bed", async () => {
  const live = { url: "https://live.test/a", title: "Some Stream", position: 50, duration: null };
  const tonight = await open({ watching: [live] });
  assert.equal(tonight.doc.querySelector(".left, .bar, .ends"), null);
  assert.equal(tonight.doc.querySelector('[data-key="resume"]').textContent, "Resume");
  tonight.win.close();
  const bed = await open({ watching: [live], start: { template: "bed" } });
  assert.match(text(bed.doc), /length of your unfinished films isn’t known/u);
  assert.doesNotMatch(text(bed.doc), /Some Stream/u);
  bed.win.close();
});

test("every template has something to say when there is nothing to list", async () => {
  for (const [template, words] of [["tonight", /What’s on tonight/u], ["bed", /Nothing is left unfinished/u], ["desk", /will collect here/u], ["quiet", /20:52/u]]) {
    const { doc, win } = await open({ start: { template } });
    assert.match(text(doc), words);
    win.close();
  }
  const off = await open({ viewing: "off" });
  assert.match(text(off.doc), /switched off/u);
  off.win.close();
});

test("a private window has its own plain page and no choices to change", async () => {
  const { doc, win } = await open({ private: true, recent: [], watching: [] });
  assert.equal(doc.querySelector("h1").textContent, "Private window");
  assert.equal(doc.querySelector("#dock").hidden, true);
  assert.ok(doc.querySelector("#search input"));
  win.close();
});

test("Desk searches with the chosen engine and ignores keys an input method is using", async () => {
  const { doc, win } = await open({ start: { template: "desk" }, recent: [{ url: "https://a.test/x", title: "Alpha" }], favourites: [{ url: "https://b.test/", title: "Beta" }], watching: FILMS, search: "https://find.test/?q=%s" });
  assert.deepEqual([...doc.querySelectorAll(".label b")].map(item => item.textContent), ["Beta", "a.test"]);
  assert.equal(doc.querySelectorAll(".side .card").length, 3);
  const input = doc.querySelector("#search input");
  input.value = "alp"; input.dispatchEvent(new win.Event("input"));
  const press = (key, extra) => input.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
  press("ArrowDown", { isComposing: true });
  assert.equal(input.hasAttribute("aria-activedescendant"), false);
  press("ArrowDown");
  assert.equal(input.getAttribute("aria-activedescendant"), "recent-0");
  press("ArrowDown");
  assert.equal(input.hasAttribute("aria-activedescendant"), false, "one further is the typed text again");
  win.close();
});

test("no timer runs while the page is hidden", async () => {
  const { doc, win, page } = await open({ watching: FILMS });
  assert.equal(page.waiting(), true);
  Object.defineProperty(doc, "hidden", { value: true, configurable: true });
  doc.dispatchEvent(new win.Event("visibilitychange"));
  assert.equal(page.waiting(), false);
  Object.defineProperty(doc, "hidden", { value: false, configurable: true });
  doc.dispatchEvent(new win.Event("visibilitychange"));
  assert.equal(page.waiting(), true);
  win.close();
});

test("the markup has no inline styles or scripts, and nothing on the page moves", async () => {
  const html = await readFile(new URL("../ui/newtab.html", import.meta.url), "utf8");
  const css = await readFile(new URL("../ui/newtab.css", import.meta.url), "utf8");
  assert.doesNotMatch(html, /\sstyle=|<style|\son\w+=|<script(?![^>]*src=)/u);
  assert.doesNotMatch(css, /animation|transition|@keyframes|url\(|gradient/u);
});
