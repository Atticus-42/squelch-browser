// The four start pages and what each shows when it has nothing to list. Each function returns the
// elements for the stage; only the chosen one is ever called. Each part a person can reach carries a
// data-key, so the page can put the keyboard back where it was after a redraw.
import { withFilmCovers } from "./film-cover.mjs";
import { formatFinish } from "./film-info.mjs";
import { bedPlan, clockLabel, hourMarks, spanLabel } from "./newtab-bed.mjs";
import { hostOf, shortUrl, sitesOf } from "./newtab-data.mjs";
import { cover, describe, fullTitle, make, progressBar } from "./newtab-dom.mjs";
import { searchForm } from "./newtab-search.mjs";

const logo = (doc, name = "panther") => make(doc, "img", { class: name, src: "../assets/squelch.svg", alt: "", width: 526, height: 473 });

// A film's link goes to its page, telling Squelch what was pressed so the player starts there. A film
// that is already open in a tab gets that tab instead of a second copy, also when it was opened after
// this page was drawn. Ctrl, Shift and the middle button keep their usual meaning.
function filmLink(doc, film, does, props, ...children) {
  if (film.open) return make(doc, "button", { type: "button", ...props, onclick: () => does.switchTo(film) }, ...children);
  const action = props.action ?? "resume";
  const opening = () => does.opening(film, action);
  const onclick = event => {
    if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return void opening();
    event.preventDefault();
    void does.switchTo(film, action);
  };
  return make(doc, "a", { href: film.url, ...props, action: null, onclick, onauxclick: opening }, ...children);
}

const forgetButton = (doc, film, info, does, props) =>
  make(doc, "button", { type: "button", ...props, "aria-label": `Forget ${info.title}`, "data-key": `forget ${film.url}`, onclick: () => does.forget(film, info.title) });

function panel(doc, { title, lines, actions = [] }) {
  return make(doc, "section", { class: "notice" },
    logo(doc),
    make(doc, "div", { class: "words" },
      make(doc, "h1", { text: title }),
      ...lines.map(text => make(doc, "p", { text })),
      actions.length && make(doc, "div", { class: "actions" }, ...actions)));
}

const showButton = (doc, does) => make(doc, "button", { type: "button", class: "primary", text: "Show viewing details", "data-key": "show", onclick: () => does.hide(false) });

// Why there is no film to show: hidden, switched off, or nothing unfinished yet.
function noFilms(doc, data, does, empty) {
  if (data.viewing === "hidden") {
    return panel(doc, { title: "Viewing details are hidden", lines: ["No film titles, covers or times show here. Nothing has been deleted."], actions: [showButton(doc, does)] });
  }
  if (data.viewing === "off") {
    return panel(doc, { title: "What’s on tonight?", lines: ["Unfinished films are switched off here. Turn on “Show Continue watching on new tabs” in Settings, under Watching, to see them."] });
  }
  return panel(doc, empty);
}

export function tonight(doc, data, now, does) {
  if (!data.films.length) {
    return [noFilms(doc, data, does, {
      title: "What’s on tonight?",
      lines: ["Type a film or a site in the address bar above.", "Leave a long video before it ends and it waits here, ready to carry on from the same minute."]
    })];
  }
  const [film, ...others] = data.films;
  const specs = withFilmCovers(data.films).map(film => film.cover);
  const info = describe(film, now);
  const name = make(doc, "h1", { class: "name", dir: "auto", text: info.title });
  const note = fullTitle(doc, name, info);
  if (note) name.tabIndex = 0;
  const finish = formatFinish(info.finish, now);
  const lead = make(doc, "div", { class: "lead" },
    make(doc, "div", { class: "named" }, name, note),
    make(doc, "p", { class: "meta" }, info.part && make(doc, "span", { text: info.part }), make(doc, "span", { text: info.host })),
    info.leftText && make(doc, "p", { class: "left", text: info.leftText }),
    finish && !film.open && make(doc, "p", { class: "ends", text: `Start now and it ends ${finish}` }),
    film.open && make(doc, "p", { class: "ends", text: `Open in another tab${info.place ? `, at ${info.place}` : ""}` }),
    progressBar(doc, info.share),
    make(doc, "div", { class: "actions" },
      filmLink(doc, film, does, { class: "primary go", "data-key": "resume" },
        make(doc, "span", { text: film.open ? "Switch to tab" : info.place ? `Resume at ${info.place}` : "Resume" })),
      !film.open && filmLink(doc, film, does, { class: "plain", action: "over", "data-key": "over" }, make(doc, "span", { text: "Start over" })),
      make(doc, "button", { type: "button", class: "plain", text: "Forget", "aria-label": `Forget ${info.title}`, "data-key": "forget", onclick: () => does.forget(film, info.title) })));
  return [make(doc, "section", { class: "tonight" },
    make(doc, "div", { class: "poster" }, cover(doc, specs[0], info.share, { width: 640, height: 720 })),
    make(doc, "div", { class: "story" }, lead,
      others.length && make(doc, "section", { class: "also", "aria-labelledby": "also" },
        make(doc, "h2", { id: "also", text: "Also unfinished" }),
        make(doc, "ul", {}, ...others.map((other, index) => filmCard(doc, other, specs[index + 1], now, does))))))];
}

function filmCard(doc, film, spec, now, does, { art = true } = {}) {
  const info = describe(film, now);
  const words = make(doc, "span", { class: "about" },
    make(doc, "span", { class: "title", dir: "auto", text: info.title }),
    make(doc, "span", { class: "small", text: [film.open ? "Open in a tab" : info.leftText, info.part].filter(Boolean).join(" · ") || info.host }),
    progressBar(doc, info.share));
  const link = filmLink(doc, film, does, { class: "film", "data-key": `film ${film.url}` }, art && cover(doc, spec, info.share, { width: 240, height: 136 }), words);
  return make(doc, "li", { class: "card" }, link, fullTitle(doc, link, info),
    forgetButton(doc, film, info, does, { class: "forget", text: "×" }));
}

export function bed(doc, data, now, does) {
  const plan = bedPlan(data.films, data.bedtime, now);
  const head = make(doc, "header", { class: "bed-head" },
    make(doc, "div", {},
      make(doc, "h1", { text: plan.late ? "It’s past bedtime" : `${spanLabel(plan.until)} until bed` }),
      make(doc, "p", { class: "sub", text: bedSummary(plan) })),
    make(doc, "div", { class: "bedtime", role: "group", "aria-label": "Bedtime" },
      make(doc, "span", { text: "Bed at" }),
      make(doc, "button", { type: "button", text: "−", "aria-label": "15 minutes earlier", "data-key": "earlier", onclick: () => does.moveBed(-15) }),
      make(doc, "output", { "aria-live": "polite", text: clockLabel(data.bedtime) }),
      make(doc, "button", { type: "button", text: "+", "aria-label": "15 minutes later", "data-key": "later", onclick: () => does.moveBed(15) })));
  if (!plan.rows.length) {
    return data.viewing === "shown" ? [make(doc, "section", { class: "bed" }, head)] : [noFilms(doc, data, does)];
  }
  // Picked in the films' own order, so each keeps the colours it has on the other pages.
  const covers = withFilmCovers(data.films).map(film => film.cover);
  const specs = plan.rows.map(row => covers[data.films.findIndex(film => film.url === row.film.url)]);
  const lanes = make(doc, "div", { class: "lanes" });
  const axis = make(doc, "div", { class: "axis", "aria-hidden": "true" },
    at(make(doc, "span", { class: "now-line" }, make(doc, "b", { text: `Now ${clockLabel(now.getHours() * 60 + now.getMinutes())}` })), "left", 0),
    ...hourMarks(plan, now).map(({ place, label }) => at(make(doc, "span", { class: "mark", text: label }), "left", place)));
  if (!plan.late) axis.append(at(make(doc, "span", { class: "bed-line" }, make(doc, "b", { text: `Bed ${clockLabel(data.bedtime)}` })), "left", plan.line));
  lanes.append(axis, make(doc, "ul", {}, ...plan.rows.map((row, index) => {
    const info = describe(row.film, now);
    const strip = make(doc, "span", { class: row.inTime ? "strip" : "strip over", "aria-hidden": "true" });
    at(strip, "width", row.end);
    // Two of the cover's sheets, laid level: a slanted cut on a time axis would read as a graph.
    [strip.style.borderBottomColor, strip.style.backgroundColor] = [specs[index].colours[5], specs[index].colours[2]];
    // The part after bedtime goes quiet, exactly from the line on.
    if (!row.inTime) strip.append(at(make(doc, "span", { class: "after" }), "left", Math.min(1, plan.line / row.end)));
    const words = make(doc, "span", { class: "about" },
      make(doc, "span", { class: "title", dir: "auto", text: info.title }),
      make(doc, "span", { class: "small" },
        make(doc, "span", { text: `${info.leftText}, ends ${formatFinish(row.finish, now)}` }),
        make(doc, "span", { class: row.inTime ? "fits" : "misses", text: row.inTime ? "Fits" : plan.late ? "After bedtime" : `${spanLabel(row.finish - plan.bed)} too long` })));
    const link = filmLink(doc, row.film, does, { class: "lane", "data-key": `film ${row.film.url}` }, words, make(doc, "span", { class: "track" }, strip));
    return make(doc, "li", {}, link, fullTitle(doc, link, info));
  })));
  return [make(doc, "section", { class: "bed" }, head, lanes)];
}

function at(element, side, share) {
  element.style[side] = `${share * 100}%`;
  return element;
}

function bedSummary({ rows, inTime, unknown, late, until }) {
  if (!rows.length && unknown) return "The length of your unfinished films isn’t known, so Squelch can’t say when they end.";
  if (!rows.length) return "Nothing is left unfinished. Leave a long video before it ends, and here you’ll see whether the rest fits before bed.";
  const left = unknown ? ` ${unknown === 1 ? "One film" : `${unknown} films`} of unknown length left out.` : "";
  if (late) return `Bedtime was ${spanLabel(until)} ago. Move it later to see what still fits.${left}`;
  if (inTime === rows.length) return (rows.length === 1 ? "Your unfinished film will end in time." : `Any of these ${rows.length} will end in time.`) + left;
  if (!inTime) return `None of these will end in time.${left}`;
  return `${inTime} of these ${rows.length} will end in time.${left}`;
}

export function desk(doc, data, now, does) {
  const sites = sitesOf(data.recent, data.favourites);
  const label = (item, index, group) => {
    const host = hostOf(item.url);
    const link = make(doc, "a", { href: item.url, class: "label", "data-key": `${group} ${item.url}`, title: shortUrl(item.url) },
      make(doc, "b", { dir: "auto", text: item.title || shortUrl(item.url) }), host !== item.title && make(doc, "span", { text: host }));
    link.classList.add(`tone-${index % 4}`);
    return make(doc, "li", {}, link);
  };
  const group = (id, title, items) => items.length && make(doc, "section", { "aria-labelledby": id },
    make(doc, "h2", { id, text: title }), make(doc, "ul", { class: "labels" }, ...items.map((item, index) => label(item, index, id))));
  const films = data.films.length && make(doc, "section", { class: "side", "aria-labelledby": "desk-films" },
    make(doc, "h2", { id: "desk-films", text: "Unfinished" }),
    make(doc, "ul", {}, ...data.films.slice(0, 4).map(film => filmCard(doc, film, null, now, does, { art: false }))));
  const nothing = !data.favourites.length && !sites.length;
  return [make(doc, "section", { class: films ? "desk with-films" : "desk" },
    make(doc, "div", { class: "main" },
      make(doc, "h1", { text: data.private ? "Private window" : "Where to?" }),
      data.private && make(doc, "p", { class: "sub", text: "Pages and films you open here aren’t remembered once the window closes." }),
      searchForm(doc, data, does.go),
      group("favourites", "Favourites", data.favourites),
      group("sites", "Sites you use", sites),
      nothing && !data.private && make(doc, "p", { class: "sub", text: "Your favourites and the sites you use will collect here. Press Ctrl+D on a page to keep it as a favourite." })),
    films)];
}

export function quiet(doc, data, now) {
  if (!data.clock && !data.logo) return [make(doc, "section", { class: "quiet", "aria-label": "Quiet" })];
  const hour = now.getHours();
  return [make(doc, "section", { class: "quiet" },
    data.clock && make(doc, "div", {},
      make(doc, "p", { class: "clock", text: clockLabel(hour * 60 + now.getMinutes()) }),
      make(doc, "p", { class: "date", text: now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }) }),
      make(doc, "p", { class: "sub", text: hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening" })),
    data.logo && logo(doc))];
}
