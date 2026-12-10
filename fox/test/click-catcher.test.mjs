import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

// The finder lives inside the sandboxed preload (it can't import files), between two markers.
const source = readFileSync(new URL("../preload-page-tools.cjs", import.meta.url), "utf8");
const block = source.slice(source.indexOf("/* click-catcher:start */"), source.indexOf("/* click-catcher:end */"));
assert.ok(block.includes("function findClickCatchers"), "the finder is in the preload");
const findClickCatchers = new Function(`${block}; return findClickCatchers;`)();

// JSDOM has no layout: a box comes from data-x / data-y / data-w / data-h (default: nothing).
function setup(body) {
  const { window } = new JSDOM(`<!doctype html><html><body>${body}</body></html>`);
  const measure = element => {
    const left = Number(element.dataset?.x ?? 0);
    const top = Number(element.dataset?.y ?? 0);
    const width = Number(element.dataset?.w ?? 0);
    const height = Number(element.dataset?.h ?? 0);
    return { left, top, right: left + width, bottom: top + height, width, height };
  };
  const find = id => findClickCatchers(window.document.getElementById(id), { window, measure, viewport: () => ({ width: 1000, height: 800 }) }).map(element => element.id);
  return { window, find };
}

const PLAYER = `<div id="player" style="position: relative" data-w="640" data-h="360">
  <video id="video" data-w="640" data-h="360"></video>
  <div id="overlay" style="position: absolute" data-w="640" data-h="360"><a id="link" href="https://ads.example/" style="position: absolute" data-w="640" data-h="360"></a></div>
  <div id="controls" style="position: absolute" data-y="320" data-w="640" data-h="40"><button id="play">Play</button></div>
</div>`;

test("a wordless layer over the player is a click-catcher, and so is the bare link inside it", () => {
  const { find } = setup(PLAYER);
  assert.deepEqual(find("overlay"), ["overlay"]);
  assert.deepEqual(find("link"), ["link", "overlay"]);
});

test("a wordless layer over the whole page is a click-catcher even with no player", () => {
  const { find } = setup(`<p>Article</p><div id="cover" style="position: fixed" data-w="1000" data-h="800"></div>`);
  assert.deepEqual(find("cover"), ["cover"]);
});

test("the player, its controls, labelled buttons and page content are never touched", () => {
  const { find } = setup(`${PLAYER}
    <div id="banner" style="position: fixed" data-w="1000" data-h="800"><h1 id="title">Watch now</h1></div>
    <div id="small" style="position: absolute" data-w="40" data-h="40"></div>
    <div id="flow" data-w="1000" data-h="800"></div>
    <div id="form" style="position: fixed" data-w="1000" data-h="800"><input id="field"></div>`);
  assert.deepEqual(find("video"), [], "the video itself");
  assert.deepEqual(find("play"), [], "a labelled button");
  assert.deepEqual(find("controls"), [], "a small control bar");
  assert.deepEqual(find("title"), [], "a layer with words");
  assert.deepEqual(find("small"), [], "something small");
  assert.deepEqual(find("flow"), [], "something not laid over the page");
  assert.deepEqual(find("field"), [], "a form");
  assert.deepEqual(find("player"), [], "a wrapper that holds the player");
});
