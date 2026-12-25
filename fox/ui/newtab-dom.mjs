// Small DOM helpers for the start page. Text only ever goes in as text nodes, and styles only through
// the style object: the page's content security policy refuses style attributes in markup.
import { drawCover } from "./film-cover.mjs";
import { boltShare, filmTimes, filmTitle, formatClock, formatLeft } from "./film-info.mjs";
import { hostOf } from "./newtab-data.mjs";

// make(doc, "p", { class: "x", text: "…", onclick: fn, "aria-label": "…" }, child, …)
export function make(doc, tag, props = {}, ...children) {
  const element = doc.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === "text") element.textContent = value;
    else if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children.filter(Boolean));
  return element;
}

// A film as the page shows it: the cleaned title, what was cut from it, and exact times.
export function describe(film, now) {
  const host = hostOf(film.url);
  const read = filmTitle(film);
  const title = read.title.trim() || host;
  const times = filmTimes({ position: film.position, duration: film.duration, now });
  const part = read.episode ? (read.season ? `Season ${read.season}, episode ${read.episode}` : `Episode ${read.episode}`) : "";
  return {
    title, host, ...times,
    full: read.original.trim() && read.original.trim() !== title ? read.original.trim() : "",
    part: [part, read.year].filter(Boolean).join(", "),
    place: times.share === null ? "" : formatClock(film.position),
    leftText: times.left === null ? "" : formatLeft(times.left)
  };
}

let ids = 0;
// The site's own title, shown under a name while it is pointed at or has the keyboard, and read out with it.
export function fullTitle(doc, owner, info) {
  if (!info.full && info.title.length <= 28) return null;
  const note = make(doc, "span", { class: "full", id: `full-${++ids}`, dir: "auto", text: info.full || info.title });
  if (info.full) owner.setAttribute("aria-describedby", note.id);
  return note;
}

// The cover, in colour up to the bolt and quiet after it. Decoration: the bolt stays clear of both ends,
// and the exact place is the plain bar and the text.
export function cover(doc, spec, share, size) {
  const box = make(doc, "span", { class: "cut", "aria-hidden": "true" });
  box.style.setProperty("--p", `${boltShare(share) * 100}%`);
  const art = drawCover(doc, { ...spec, label: "" }, size);
  art.setAttribute("preserveAspectRatio", "xMidYMid slice");
  box.append(art);
  // Unknown progress has no "now" to mark.
  if (share !== null) box.append(make(doc, "span", { class: "veil" }), make(doc, "span", { class: "bolt-edge" }), make(doc, "span", { class: "bolt" }));
  if (spec.label) box.append(make(doc, "span", { class: "episode", text: spec.label }));
  return box;
}

export function progressBar(doc, share) {
  if (share === null) return null;
  const fill = make(doc, "i");
  fill.style.width = `${share * 100}%`;
  return make(doc, "span", { class: "bar", "aria-hidden": "true" }, fill);
}
