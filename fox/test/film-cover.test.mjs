import test from "node:test";
import assert from "node:assert/strict";
import { coverSpec, coverSpecs, drawCover, withFilmCovers } from "../ui/film-cover.mjs";

const film = { title: "Paper Lanterns", url: "https://streamdock.example/watch/1" };
const colours = spec => spec.colours.join("/");

test("supplied covers keep only known art and derive text and geometry from the film", () => {
  const [saved] = withFilmCovers([film]);
  assert.deepEqual(withFilmCovers([saved]), [saved]);
  for (const cover of [null, {}, { ...saved.cover, way: 7 }, { ...saved.cover, colours: ["url(x)"] }, { ...saved.cover, key: "other" }]) {
    assert.deepEqual(withFilmCovers([{ ...film, cover }])[0].cover, coverSpec(film));
  }
  const changed = withFilmCovers([{ ...saved, cover: { ...saved.cover, label: "injected", title: "injected" } }])[0];
  assert.equal(changed.cover.label, "");
  assert.equal(changed.cover.title, film.title);
});

test("a cover depends on the cleaned title and site, not the URL path", () => {
  const spec = coverSpec(film);
  assert.deepEqual(coverSpec(film), spec);
  assert.deepEqual(coverSpec({ title: "Watch Paper Lanterns Full Movie HD - StreamDock", url: "https://www.streamdock.example/watch/2" }), spec);
  assert.notDeepEqual(coverSpec({ ...film, url: "https://other.example/" }), spec);
  assert.ok(Number.isInteger(spec.way) && spec.way >= 0 && spec.way < 6);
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

test("the reference offers twelve six-colour palettes", () => {
  const pairs = new Map(Array.from({ length: 300 }, (_, i) => coverSpec({ ...film, title: `Film ${i}` })).map(spec => [colours(spec), spec.colours]));
  assert.equal(pairs.size, 12);
  for (const pair of pairs.values()) {
    assert.equal(pair.length, 6);
    assert.notEqual(pair[0], pair[1]);
    for (const colour of pair) {
      assert.match(colour, /^#[0-9a-f]{6}$/i);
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
  const other = films.find(item => colours(coverSpecs([film, item])[1]) === colours(coverSpec(item)) && coverSpec(item).way !== coverSpec(film).way);
  assert.deepEqual(coverSpecs([film, other]), [coverSpec(film), coverSpec(other)]);
  const clash = films.find(item => item.title !== film.title && colours(coverSpec(item)) === colours(coverSpec(film)));
  const spread = coverSpecs([film, clash]);
  assert.deepEqual(spread[0], coverSpec(film));
  assert.notEqual(colours(spread[0]), colours(spread[1]));
  assert.deepEqual({ ...spread[1], colours: null, way: null }, { ...coverSpec(clash), colours: null, way: null });
});

test("six films in a row look different, and a longer list starts with the same covers", () => {
  const films = Array.from({ length: 40 }, (_, i) => ({ ...film, title: `Film ${i}` }));
  const specs = coverSpecs(films);
  for (let i = 0; i + 6 <= specs.length; i++) assert.equal(new Set(specs.slice(i, i + 6).map(colours)).size, 6, `from ${i}`);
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

test("SVG scenes use only safe nodes and presentation attributes", () => {
  const spec = coverSpec({ ...film, title: "<img src=x onerror=alert(1)>", season: 2, episode: 7 });
  const svg = drawCover(fakeDocument(), spec, { width: 240, height: 135 });
  assert.equal(svg.tag, "svg");
  assert.equal(svg.attrs["aria-hidden"], "true");
  assert.equal(svg.attrs.focusable, "false");
  assert.equal(svg.attrs.viewBox, "0 0 320 200");
  assert.equal(svg.attrs.width, "240");
  assert.equal(svg.attrs.height, "135");
  assert.ok(svg.children.slice(0, -1).every(node => node.tag === "path"));
  assert.equal(svg.children.at(-1).textContent, "2·7");
  assert.ok(svg.children.every(node => spec.colours.includes(node.attrs.fill)));
  assert.doesNotMatch(svg.children[1].attrs.d, /NaN|Infinity/);
  assert.equal(svg.children.at(-1).attrs.dir, "auto");
  const markup = "<script>alert(1)</script>";
  assert.equal(drawCover(fakeDocument(), { ...spec, label: markup }).children.at(-1).textContent, markup);
});

test("invalid dimensions fall back to usable finite sizes", () => {
  const spec = coverSpec(film);
  for (const value of [0, -1, NaN, Infinity, "240"]) {
    const svg = drawCover(fakeDocument(), spec, { width: value, height: value });
    assert.equal(svg.attrs.viewBox, "0 0 320 200");
    assert.doesNotMatch(svg.children[1].attrs.d, /NaN|Infinity/);
  }
});

test("all six cuts are used; distinct neighbours differ in palette and cut", () => {
  const specs = coverSpecs(Array.from({ length: 100 }, (_, i) => ({ ...film, title: `Film ${i}` })));
  assert.equal(new Set(specs.map(spec => spec.way)).size, 6);
  for (let i = 1; i < specs.length; i++) {
    assert.notEqual(specs[i].way, specs[i - 1].way);
    assert.notDeepEqual(specs[i].colours, specs[i - 1].colours);
  }
});

test("safe bounded scenes scale identical geometry at every size", () => {
  for (const title of ["<script>alert(1)</script>", "🚀🌙", "", "夜の灯台", "رسالة من البحر", "x".repeat(500), "a ".repeat(250)]) {
    const spec = coverSpec({ ...film, title });
    const large = drawCover(fakeDocument(), spec, { width: 640, height: 720 });
    const small = drawCover(fakeDocument(), spec, { width: 64, height: 36 });
    const picture = svg => svg.children.map(({ tag, attrs, textContent }) => ({ tag, attrs, textContent }));
    assert.deepEqual(picture(large), picture(small));
    assert.equal(large.attrs.preserveAspectRatio, "xMidYMid slice");
    assert.equal(small.attrs.preserveAspectRatio, "xMidYMid slice");
    assert.ok(large.children.length >= 6 && large.children.length <= 11);
    assert.ok(large.children.filter(node => node.attrs.opacity === "0.3").length <= 4);
    for (const node of large.children) assert.doesNotMatch(JSON.stringify(node.attrs), /NaN|Infinity|<script|onerror/);
  }
});

test("episodes reuse art when adjacent or separated in a list", () => {
  for (const between of [[], [film]]) {
    const specs = coverSpecs([{ ...film, title: "Soup Weather S1E4" }, ...between, { ...film, title: "Soup Weather S1E5" }]);
    assert.deepEqual({ ...specs[0], label: "" }, { ...specs.at(-1), label: "" });
  }
});

test("a returning series keeps its art without a palette clash beside its later episode", () => {
  for (let count = 6; count < 40; count++) {
    const series = { ...film, title: "Soup Weather S1E4" };
    const films = [series, ...Array.from({ length: count }, (_, i) => ({ ...film, title: `Film ${i}` })), { ...series, title: "Soup Weather S1E5" }];
    const specs = coverSpecs(films);
    assert.deepEqual({ ...specs[0], label: "" }, { ...specs.at(-1), label: "" });
    for (let i = 1; i < specs.length; i++) assert.notDeepEqual(specs[i].colours, specs[i - 1].colours);
  }
});
