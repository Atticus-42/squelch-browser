// Runs the start page: reads its data, draws the chosen template, and redraws when the minute turns or
// something changes. Takes the window as an argument so the tests can hand it one of their own.
import { moveBedtime } from "./newtab-bed.mjs";
import { TEMPLATES, readStart } from "./newtab-data.mjs";
import { make } from "./newtab-dom.mjs";
import { bed, desk, quiet, tonight } from "./newtab-templates.mjs";

const DRAW = { tonight, bed, desk, quiet };

export function runStartPage(win, { clock = () => new Date() } = {}) {
  const doc = win.document;
  const bridge = win.foxStart;
  const stage = doc.querySelector("#stage");
  const dock = doc.querySelector("#dock");
  const status = doc.querySelector("#status");
  let data = readStart(win.location.hash);
  let timer = null;
  let asked = 0;
  const go = url => { win.location.href = url; };
  const say = text => { status.textContent = text; };

  // Once read, the films leave the address: they must not come back from the tab's history (Back, a tab
  // waking up) after they were hidden or forgotten. Returning here with an empty address asks again.
  if (data) win.history.replaceState(null, "", "#");

  async function refresh() {
    const ticket = ++asked;
    const hash = await Promise.resolve(bridge?.data()).catch(() => null);
    // A slower, older answer must not undo a newer one.
    if (ticket !== asked) return;
    const next = readStart(hash ?? "") ?? data ?? readStart("%7B%7D");
    if (JSON.stringify(next) === JSON.stringify(data)) return;
    data = next;
    draw();
  }

  async function choose(name, value) {
    data = { ...data, [name]: value };
    asked++; // answers on their way are older than this choice
    draw();
    await bridge?.set(name, value);
  }

  const does = {
    go,
    opening: (film, action) => bridge?.opening(film.url, action),
    async switchTo(film, action = "resume") {
      // Not open anywhere (any more): open it here.
      if (await Promise.resolve(bridge?.switchTo(film.url, action)).catch(() => false)) return;
      does.opening(film, action);
      go(film.url);
    },
    async forget(film, title) {
      if (!(await win.foxNewTab?.forgetWatching(film.url))) return;
      data = { ...data, films: data.films.filter(item => item.url !== film.url) };
      draw();
      say(`${title} forgotten`);
      // The button that was pressed is gone: carry on from the first thing on the page.
      if (doc.activeElement === doc.body) stage.querySelector("a, button, [tabindex]")?.focus();
      void refresh(); // another film may move up
    },
    async hide(hidden) {
      // Off the page first, saved second.
      if (hidden) data = { ...data, viewing: "hidden", films: [], recent: [], favourites: [] };
      asked++;
      draw();
      await bridge?.hideViewing(hidden);
      await refresh();
      say(hidden ? "Viewing details hidden" : "Viewing details shown");
    },
    moveBed: by => choose("bedtime", moveBedtime(data.bedtime, by))
  };

  function draw() {
    const kept = doc.activeElement?.getAttribute?.("data-key");
    const words = doc.querySelector("#search input")?.value;
    const name = data.private ? "desk" : data.template;
    doc.documentElement.dataset.template = name;
    stage.replaceChildren(...DRAW[name](doc, data, clock(), does));
    drawDock();
    const field = doc.querySelector("#search input");
    if (field && words) field.value = words;
    if (kept) [...doc.querySelectorAll("[data-key]")].find(element => element.getAttribute("data-key") === kept)?.focus();
  }

  // The dock keeps its elements between draws, so arrowing through the pages never loses the keyboard.
  const pages = make(doc, "fieldset", { class: "pages" }, make(doc, "legend", { class: "sr", text: "Start page" }),
    ...TEMPLATES.map(([id, label]) => make(doc, "label", {},
      make(doc, "input", { type: "radio", name: "template", value: id, onchange: () => void choose("template", id) }), make(doc, "span", { text: label }))));
  const toggle = (label, name) => make(doc, "label", { class: "switch" },
    make(doc, "input", { type: "checkbox", onchange: event => void choose(name, event.target.checked) }), make(doc, "span", { text: label }));
  const quietOptions = make(doc, "span", { class: "options" }, toggle("Clock", "clock"), toggle("Logo", "logo"));
  const hideSwitch = make(doc, "label", { class: "switch hide" },
    make(doc, "input", { type: "checkbox", id: "hide-viewing", onchange: event => void does.hide(event.target.checked) }), make(doc, "span", { text: "Hide viewing details" }));

  function drawDock() {
    dock.hidden = data.private;
    if (data.private) return;
    if (!dock.firstChild) dock.append(hideSwitch, quietOptions, pages);
    for (const input of pages.querySelectorAll("input")) input.checked = input.value === data.template;
    hideSwitch.querySelector("input").checked = data.viewing === "hidden";
    quietOptions.hidden = data.template !== "quiet";
    const [clockBox, logoBox] = quietOptions.querySelectorAll("input");
    clockBox.checked = data.clock;
    logoBox.checked = data.logo;
  }

  // One timer, set for the turn of the next minute, and none while the page is hidden or has no time on it.
  function wait() {
    win.clearTimeout(timer);
    timer = null;
    if (doc.hidden) return;
    const now = clock();
    timer = win.setTimeout(() => {
      if (data && data.template !== "desk" && !data.private && !doc.querySelector(".full:hover")) draw();
      wait();
    }, 60_050 - (now.getSeconds() * 1000 + now.getMilliseconds()));
  }
  doc.addEventListener("visibilitychange", () => {
    wait();
    if (!doc.hidden && data) { draw(); void refresh(); }
  });
  // Kept in memory for Back, the page must not hold films that may be hidden by the time it returns.
  win.addEventListener("pagehide", () => { data = null; asked++; stage.replaceChildren(); win.clearTimeout(timer); });
  win.addEventListener("pageshow", event => { if (event.persisted) { void refresh(); wait(); } });
  // `dropNames`: something was hidden or forgotten. What is on the page goes at once, before the answer
  // that says what may stay.
  bridge?.onChanged(dropNames => {
    if (dropNames && data) {
      data = { ...data, films: [], recent: [], favourites: [] };
      draw();
    }
    void refresh();
  });

  if (data) draw();
  else void refresh();
  wait();
  return { does, refresh, state: () => data, waiting: () => timer !== null };
}
