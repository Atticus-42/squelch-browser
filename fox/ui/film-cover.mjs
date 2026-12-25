import { filmTitle } from "./film-info.mjs";

// Two sheets per cover. Yellow belongs to the browser controls and the bolt.
const PAIRS = [
  ["#275b64", "#96bec1"], ["#55416d", "#b8a6cd"],
  ["#733e50", "#ce9bac"], ["#295d4e", "#92b4a5"],
  ["#344e78", "#a0b8d3"], ["#843f38", "#d18e80"],
  ["#4b5270", "#acb0c8"], ["#386c71", "#acd0ce"],
  ["#603e66", "#bd9cc1"], ["#3d5c60", "#a9bfc0"],
  ["#254b67", "#87b6ca"], ["#754458", "#d2adb9"]
];
// What each pair looks like at a glance: two of one hue are hard to tell apart on a small cover.
const HUES = ["teal", "purple", "pink", "green", "blue", "red", "blue", "teal", "purple", "teal", "blue", "pink"];

function hash(text) {
  let value = 2166136261;
  // Code points preserve emoji, including titles with no letters at all.
  for (const ch of text) value = Math.imul(value ^ ch.codePointAt(0), 16777619);
  value ^= value >>> 16;
  return value >>> 0;
}

function keyFor(title, url) {
  let site = "";
  try { site = new URL(url).hostname.toLowerCase().replace(/^www\./u, ""); } catch { /* No site hint. */ }
  return `${title.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim()}\n${site}`;
}

const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

// Public spec: { colours: [hex, hex], angle: degrees, place: share of height, label }.
// Explicit episode fields override title metadata; invalid fields cannot become SVG markup.
export function coverSpec({ title = "", url = "", season, episode } = {}) {
  const read = filmTitle({ title, url });
  const key = keyFor(read.title, url), seed = hash(key);
  const s = number(season === undefined ? read.season : season);
  const e = number(episode === undefined ? read.episode : episode);
  return {
    colours: [...PAIRS[seed % PAIRS.length]],
    angle: (hash(`${key}/angle`) % 1601 - 800) / 100,
    place: .3 + hash(`${key}/place`) % 4001 / 10000,
    label: e !== null && e > 0 ? (s !== null ? `${s}·${e}` : String(e)) : ""
  };
}

// Covers for a list. A film keeps its own pair unless one of the five before it already has a pair of that
// hue; then it takes the next pair of a hue not among them. Only earlier films count, so the start of a
// longer list gets the same covers as a shorter one: a film looks alike wherever the newest films are shown.
export function coverSpecs(films) {
  const taken = [];
  return films.map(film => {
    const spec = coverSpec(film);
    const recent = taken.slice(-(new Set(HUES).size - 1));
    let index = PAIRS.findIndex(pair => pair[0] === spec.colours[0]);
    while (recent.includes(HUES[index])) index = (index + 1) % PAIRS.length;
    taken.push(HUES[index]);
    return { ...spec, colours: [...PAIRS[index]] };
  });
}

const dimension = (value, fallback) => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1e6 ? value : fallback;
const round = value => Math.round(value * 100) / 100;

export function drawCover(document, spec, { width = 320, height = 180 } = {}) {
  const w = dimension(width, 320), h = dimension(height, 180);
  const node = (tag, attrs) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
    return element;
  };
  const svg = node("svg", { viewBox: `0 0 ${w} ${h}`, width: w, height: h, "aria-hidden": "true", focusable: "false" });
  const [base, cut] = spec.colours;
  const middle = h * spec.place, lean = Math.tan(spec.angle * Math.PI / 180) * w / 2;
  const edge = value => round(Math.max(h * .08, Math.min(h * .92, value)));
  svg.appendChild(node("rect", { width: w, height: h, fill: base }));
  // A few small changes of direction give the seam a cut-paper edge, without a scene.
  svg.appendChild(node("path", {
    d: `M0 ${edge(middle - lean)} L${round(w * .37)} ${edge(middle - lean * .26 + h * .008)} L${round(w * .71)} ${edge(middle + lean * .42 - h * .006)} L${w} ${edge(middle + lean)} V${h} H0 Z`,
    fill: cut
  }));
  if (spec.label) {
    const label = node("text", {
      x: round(w * .94), y: round(h * .9), fill: base,
      "font-family": "Candara, Segoe UI, sans-serif", "font-size": round(Math.min(h * .15, w * .1)),
      "font-weight": "700", "text-anchor": "end", dir: "auto"
    });
    label.textContent = spec.label;
    svg.appendChild(label);
  }
  return svg;
}
