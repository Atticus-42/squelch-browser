import test from "node:test";
import assert from "node:assert/strict";
import { coverSpec, coverSpecs, drawCover } from "../ui/film-cover.mjs";

const film = { title: "Paper Lanterns", url: "https://streamdock.example/watch/1" };
const colours = spec => spec.colours.join("/");

test("a cover depends on the cleaned title and site, not the URL path", () => {
  const spec = coverSpec(film);
  assert.deepEqual(coverSpec(film), spec);
  assert.deepEqual(coverSpec({ title: "Watch Paper Lanterns Full Movie HD - StreamDock", url: "https://www.streamdock.example/watch/2" }), spec);
  assert.notDeepEqual(coverSpec({ ...film, url: "https://other.example/" }), spec);
  assert.ok(Number.isFinite(spec.angle));
  assert.ok(spec.place >= .3 && spec.place <= .7);
  assert.equal(spec.label, "");
});

test("episodes share paper and seams, with a small numeric label", () => {
  const first = coverSpec({ ...film, title: "Paper Lanterns S01E02" });
  const next = coverSpec({ ...film, season: 1, episode: 3 });
  assert.equal(first.label, "1·2");
  assert.equal(next.label, "1·3");
  assert.deepEqual({ ...first, label: "" }, { ...next, label: "" });
  assert.equal(coverSpec({ ...film, episode: 5 }).label, "5");
  assert.equal(coverSpec({ ...film, season: "<script>", episode: "<img>" }).label, "");
  assert.equal(coverSpec({ ...film, episode: Infinity }).label, "");
});

test("emoji-only titles get distinct covers and Unicode normalization is stable", () => {
  const specs = ["🚀🌙", "🔥🔥🔥", "🌊", "😀", "😃"].map(title => coverSpec({ ...film, title }));
  assert.equal(new Set(specs.map(spec => JSON.stringify(spec))).size, specs.length);
  assert.deepEqual(coverSpec({ ...film, title: "Café" }), coverSpec({ ...film, title: "Cafe\u0301" }));
});

test("the palette offers at least eight pairs with no yellow", () => {
  const pairs = new Map(Array.from({ length: 300 }, (_, i) => coverSpec({ ...film, title: `Film ${i}` })).map(spec => [colours(spec), spec.colours]));
  assert.ok(pairs.size >= 8);
  for (const pair of pairs.values()) {
    assert.equal(pair.length, 2);
    assert.notEqual(pair[0], pair[1]);
    for (const colour of pair) {
      assert.match(colour, /^#[0-9a-f]{6}$/i);
      const [r, g, b] = [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16));
      assert.ok(!(r > b * 1.3 && g > b * 1.3 && Math.abs(r - g) < 70), colour);
    }
  }
});

test("lists spread neighbouring colours and preserve covers that do not collide", () => {
  const films = Array.from({ length: 100 }, (_, i) => ({ ...film, title: `Film ${i}` }));
  const before = structuredClone(films);
  const specs = coverSpecs(films);
  assert.deepEqual(coverSpecs(films), specs);
  assert.deepEqual(films, before);
  assert.deepEqual(coverSpecs([film]), [coverSpec(film)]);
  assert.deepEqual(coverSpecs([]), []);
  for (let i = 1; i < specs.length; i++) assert.notEqual(colours(specs[i]), colours(specs[i - 1]));
  const other = films.find(item => colours(coverSpecs([film, item])[1]) === colours(coverSpec(item)));
  assert.deepEqual(coverSpecs([film, other]), [coverSpec(film), coverSpec(other)]);
  const clash = films.find(item => item.title !== film.title && colours(coverSpec(item)) === colours(coverSpec(film)));
  const spread = coverSpecs([film, clash]);
  assert.deepEqual(spread[0], coverSpec(film));
  assert.notEqual(colours(spread[0]), colours(spread[1]));
  assert.deepEqual({ ...spread[1], colours: null }, { ...coverSpec(clash), colours: null });
});

test("six films in a row look different, and a longer list starts with the same covers", () => {
  const hue = { "#275b64": "teal", "#386c71": "teal", "#3d5c60": "teal", "#55416d": "purple", "#603e66": "purple", "#733e50": "pink", "#754458": "pink", "#295d4e": "green", "#344e78": "blue", "#4b5270": "blue", "#254b67": "blue", "#843f38": "red" };
  const films = Array.from({ length: 40 }, (_, i) => ({ ...film, title: `Film ${i}` }));
  const specs = coverSpecs(films);
  for (let i = 0; i + 6 <= specs.length; i++) assert.equal(new Set(specs.slice(i, i + 6).map(spec => hue[spec.colours[0]])).size, 6, `from ${i}`);
  assert.deepEqual(coverSpecs(films.slice(0, 6)), specs.slice(0, 6));
});

function fakeDocument() {
  return {
    createElementNS(ns, tag) {
      assert.equal(ns, "http://www.w3.org/2000/svg");
      return {
        tag, attrs: {}, children: [], textContent: "",
        setAttribute(key, value) { assert.notEqual(key, "style"); this.attrs[key] = String(value); },
        appendChild(child) { this.children.push(child); return child; },
        set innerHTML(value) { assert.fail(`innerHTML used: ${value}`); },
        get style() { assert.fail("inline style used"); }
      };
    }
  };
}

test("SVG uses only safe nodes and presentation attributes, with no letter or scene", () => {
  const spec = coverSpec({ ...film, title: "<img src=x onerror=alert(1)>", season: 2, episode: 7 });
  const svg = drawCover(fakeDocument(), spec, { width: 240, height: 135 });
  assert.equal(svg.tag, "svg");
  assert.equal(svg.attrs["aria-hidden"], "true");
  assert.equal(svg.attrs.focusable, "false");
  assert.equal(svg.attrs.viewBox, "0 0 240 135");
  assert.equal(svg.attrs.width, "240");
  assert.equal(svg.attrs.height, "135");
  assert.deepEqual(svg.children.map(node => node.tag), ["rect", "path", "text"]);
  assert.equal(svg.children[2].textContent, "2·7");
  assert.deepEqual(new Set(svg.children.map(node => node.attrs.fill)), new Set(spec.colours));
  assert.doesNotMatch(svg.children[1].attrs.d, /NaN|Infinity/);
  assert.equal(svg.children[2].attrs.dir, "auto");
  const markup = "<script>alert(1)</script>";
  assert.equal(drawCover(fakeDocument(), { ...spec, label: markup }).children[2].textContent, markup);
  assert.equal(drawCover(fakeDocument(), coverSpec(film)).children.length, 2);
});

test("invalid dimensions fall back to usable finite sizes", () => {
  const spec = coverSpec(film);
  for (const value of [0, -1, NaN, Infinity, "240"]) {
    const svg = drawCover(fakeDocument(), spec, { width: value, height: value });
    assert.equal(svg.attrs.viewBox, "0 0 320 180");
    assert.doesNotMatch(svg.children[1].attrs.d, /NaN|Infinity/);
  }
});
