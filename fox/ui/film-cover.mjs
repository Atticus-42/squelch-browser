import { filmTitle } from "./film-info.mjs";

// Paper, sky, light and six cuts from the cover study, in fixed 320 by 200 coordinates.
const PAPER = [ // sky, light, then sheets from far to near
  ["#f0c9a4", "#fff1d6", "#d98f6c", "#a8574f", "#6b3346", "#2f1b33"], ["#9cc7cf", "#f2f6e8", "#6aa0ad", "#3d7585", "#23505f", "#102b38"],
  ["#e6b7c0", "#fdeee6", "#c17f98", "#8d5078", "#573259", "#2a1a38"], ["#c9d3a6", "#f8f5dc", "#94ab75", "#5d8160", "#33594d", "#163230"],
  ["#a9b6dc", "#f3eff2", "#7b88c0", "#525c98", "#343a6b", "#191c3d"], ["#eed9a0", "#c8503c", "#c9ab68", "#90804f", "#54593f", "#26322c"],
  ["#223a5c", "#e9e4d0", "#54749c", "#3a5a86", "#23385a", "#0c1830"], ["#d6d2c4", "#c8503c", "#a9aba2", "#75807d", "#475658", "#1e2b30"],
  ["#1d4a4c", "#f0dcae", "#5b9288", "#377370", "#1c4646", "#0a2325"], ["#f1b08a", "#f9e7cf", "#cf6f5e", "#94445a", "#5a2c50", "#271637"],
  ["#5b2436", "#f3b99a", "#a34a4f", "#7d3345", "#4b1c35", "#220d20"], ["#cfe0dc", "#e58f63", "#8fb5b3", "#5a8a90", "#345f6c", "#173440"]
];
const seedOf = text => { let v = 2166136261; for (const c of text) v = Math.imul(v ^ c.codePointAt(0), 16777619); v ^= v >>> 15; v = Math.imul(v, 2246822507); return (v ^ v >>> 13) >>> 0; };
const rise = c => /[\p{Lu}\p{Lo}]/u.test(c) ? .8 + seedOf(c) % 20 / 100 : /[bdfhklt0-9]/u.test(c) ? .84 : /[gjpqy]/u.test(c) ? .12 : .4 + seedOf(c) % 24 / 100;

function keyFor(title, url) {
  let site = "";
  try { site = new URL(url).hostname.toLowerCase().replace(/^www\./u, ""); } catch { /* No site hint. */ }
  return `${title.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim()}\n${site}`;
}

const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

// Specs travel with films: drawing only scales the picture.
export function coverSpec({ title = "", url = "", season, episode } = {}) {
  const read = filmTitle({ title, url });
  const key = keyFor(read.title, url);
  const s = number(season === undefined ? read.season : season);
  const e = number(episode === undefined ? read.episode : episode);
  return {
    key,
    title: read.title.normalize("NFC").replace(/\s+/gu, " ").trim(),
    colours: [...PAPER[seedOf(key + "/paper") % PAPER.length]],
    way: seedOf(key + "/way") % 6,
    label: e !== null && e > 0 ? (s !== null ? `${s}·${e}` : String(e)) : ""
  };
}

// Use the same ordered source list before filtering on every surface. Episodes reuse their
// series' first art. Reserve its palette beside later episodes too, then spread recent palettes.
export function coverSpecs(films) {
  const taken = [], series = new Map();
  const specs = films.map(film => coverSpec(film));
  const neighbours = new Map(specs.map(spec => [spec.key, new Set()]));
  for (let i = 1; i < specs.length; i++) {
    const a = specs[i - 1].key, b = specs[i].key;
    if (a === b) continue;
    neighbours.get(a).add(b);
    neighbours.get(b).add(a);
  }
  return specs.map(spec => {
    if (series.has(spec.key)) {
      const art = series.get(spec.key);
      taken.push(art);
      return { ...art, colours: [...art.colours], label: spec.label };
    }
    const start = PAPER.findIndex(paper => paper[0] === spec.colours[0]);
    const candidates = PAPER.map((_, i) => (start + i) % PAPER.length);
    const beside = [...neighbours.get(spec.key)].map(key => series.get(key)).filter(Boolean);
    const adjacent = new Set(beside.map(art => art.colours[0]));
    const recent = taken.slice(-5).map(art => art.colours[0]);
    // Shared series art takes priority if a pathological list exhausts the twelve palettes.
    const index = candidates.find(i => !adjacent.has(PAPER[i][0]) && !recent.includes(PAPER[i][0]))
      ?? candidates.find(i => !adjacent.has(PAPER[i][0])) ?? start;
    const cuts = new Set(beside.map(art => art.way));
    const ways = Array.from({ length: 6 }, (_, i) => (spec.way + i) % 6);
    const way = ways.find(value => !cuts.has(value)) ?? ways.find(value => value !== taken.at(-1)?.way) ?? spec.way;
    const art = { ...spec, colours: [...PAPER[index]], way };
    taken.push(art);
    series.set(spec.key, art);
    return art;
  });
}

// Keep assigned art when a surface receives only part of the list. Hash data is untrusted:
// accept only our palettes and cuts, and derive all text and geometry seeds from the film.
export function withFilmCovers(films) {
  let fallback;
  return films.map((film, i) => {
    const base = coverSpec(film);
    const saved = film.cover;
    const paper = PAPER.find(paper => paper.every((colour, i) => colour === saved?.colours?.[i]));
    const valid = saved?.key === base.key && paper && Number.isInteger(saved.way) && saved.way >= 0 && saved.way < 6;
    const cover = valid ? { ...base, colours: [...paper], way: saved.way } : (fallback ??= coverSpecs(films))[i];
    return { ...film, cover };
  });
}

const dimension = (value, fallback) => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1e6 ? value : fallback;

export function drawCover(document, spec, { width = 320, height = 180 } = {}) {
  const W = 320, H = 200, title = spec.key;
  const node = (tag, attrs) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
    return element;
  };
  const svg = node("svg", { viewBox: "0 0 320 200", width: dimension(width, 320), height: dimension(height, 180), preserveAspectRatio: "xMidYMid slice", "aria-hidden": "true", focusable: "false" });
  const at = (n, from, to) => from + (seedOf(title + "/" + n) % 1000) / 1000 * (to - from), whole = (n, k) => seedOf(title + "/" + n) % k, r = n => Math.round(n * 10) / 10;
  const paper = spec.colours, way = spec.way, xy = pts => pts.map((q, k) => (k ? "L" : "M") + r(q[0]) + " " + r(q[1])).join("");
  let words = spec.title.match(/[\p{L}\p{N}\p{S}\p{M}]+/gu) || ["?"];
  if (words.length === 1) words = [words[0], [...words[0]].reverse().join("")];
  while (words.length > 4) { let i = 0; for (let j = 1; j < words.length - 1; j++) if ((words[j] + words[j + 1]).length < (words[i] + words[i + 1]).length) i = j; words.splice(i, 2, words[i] + words[i + 1]); }
  // The light: a disc with cut corners, high and small, low and huge, or a crescent.
  const big = whole("big", 3) === 0, s = H * (big ? at("s", .3, .42) : at("s", .11, .2)), sx = W * at("x", .16, .84), sy = big ? H * at("y", .42, .56) : H * at("y", .2, .34);
  const disc = (x, y, q, fill) => node("path", { d: xy(Array.from({ length: 18 }, (_, i) => { const a = i / 18 * Math.PI * 2, k = q * (.98 + seedOf(title + i) % 40 / 1000); return [x + Math.cos(a) * k, y + Math.sin(a) * k]; })) + "Z", fill });
  svg.appendChild(node("path", { d: "M0 0H320V200H0Z", fill: paper[0] }));
  svg.appendChild(disc(sx, sy, s, paper[1]));
  if (!big && whole("moon", 3) === 0) svg.appendChild(disc(sx + s * .5, sy - s * .22, s * .86, paper[0]));
  const n = words.length, top = at("top", .4, .56);
  words.forEach((word, i) => {
    const L = [...word], base = H * (top + (.98 - top) * (i + .55) / n), tall = H * at("tall" + i, .2, .36) * (1 - i * .1), count = Math.max(4, Math.min(11, L.length + 2)), step = W / count, move = at("move" + i, -.5, .5) * step;
    const up = j => rise(L[(j + L.length) % L.length]), fill = paper[Math.min(5, 2 + Math.round(i * 3 / Math.max(1, n - 1)))];
    let d;
    if (way === 0) d = xy(Array.from({ length: count * 2 + 4 }, (_, k) => [(k - 1) * step / 2 + move, base - tall * (k % 2 ? up(k >> 1) : up(k >> 1) * .45)])); // ridges
    else if (way === 1) { const p = Array.from({ length: 6 }, (_, k) => [(k - .5) * W / 4 + move * 2, base - tall * .8 * up(k)]); d = `M${r(p[0][0])} ${r(p[0][1])}` + p.slice(1).map((q, k) => `Q${r(p[k][0] + W / 8)} ${r(p[k][1] - tall * .3 * (k % 2 ? 1 : -1))} ${r(q[0])} ${r(q[1])}`).join(""); } // dunes
    else if (way === 2) d = xy(Array.from({ length: count + 2 }, (_, k) => { const x = (k - 1) * step + move, y = base - tall * (up(k) * 1.15 - .15), t = (seedOf(word + k) % 9 - 4) / 100 * H * .4; return [[x, y], [x + step, y + t]]; }).flat()); // roofs
    else if (way === 3) d = xy(Array.from({ length: count + 3 }, (_, k) => { const x = (k - 1) * step + move, y = base - tall * up(k) * 1.2; return [[x, base], [x + step * .5, y], [x + step, base]]; }).flat()); // firs
    else if (way === 4) d = `M-${r(step * 2)} ${r(base)}` + Array.from({ length: count + 4 }, (_, k) => `A${r(step * .56)} ${r(Math.max(6, tall * up(k) * .8))} 0 0 1 ${r((k - 1) * step + move)} ${r(base)}`).join(""); // waves
    else { const lean = tall * (i % 2 ? 1 : -1) * at("lean", .6, 1.3), p = []; for (let k = 0; k <= 5; k++) p.push([k * W / 5 * 1.04 - 6, base - tall * .3 + lean * (k / 5 - .5) - tall * .22 * up(k)]); d = xy(p); } // torn sheets
    const far = H + 9; d += `L${W * 1.4} ${far}L${-W * .4} ${far}Z`;
    svg.appendChild(node("path", { d, fill: paper[5], opacity: .3, transform: `translate(${r(W * .007)} ${r(-H * .012)})` }));
    svg.appendChild(node("path", { d, fill }));
  });
  if (spec.label) {
    const label = node("text", {
      x: W * .94, y: H * .9, fill: paper[1],
      "font-family": "Candara, Segoe UI, sans-serif", "font-size": 30,
      "font-weight": "700", "text-anchor": "end", dir: "auto"
    });
    label.textContent = spec.label;
    svg.appendChild(label);
  }
  return svg;
}
