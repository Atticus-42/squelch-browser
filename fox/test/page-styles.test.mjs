import assert from "node:assert/strict";
import test from "node:test";

import { createPageStyles } from "../page-styles.mjs";

// A page that keeps the style sheets it is given, like Electron's webContents.
function page(url = "https://news.example.com/") {
  let number = 0;
  const sheets = new Map();
  return {
    url, sheets, inserted: 0,
    isDestroyed: () => false,
    getURL() { return this.url; },
    async insertCSS(css) { this.inserted++; const key = `key-${++number}`; sheets.set(key, css); return key; },
    async removeInsertedCSS(key) { sheets.delete(key); },
    shown: () => [...sheets.values()]
  };
}

test("a new document gets its sheets, and sheets that come later are added once", async () => {
  let sheets = { filters: "a{}", cookies: "" };
  const styles = createPageStyles({ sheetsFor: async () => sheets });
  const contents = page();
  await styles.navigated(contents, contents.url);
  assert.deepEqual(contents.shown(), ["a{}"]);
  sheets = { filters: "a{}", cookies: "b{}" };
  await styles.refresh(contents);
  await styles.refresh(contents);
  assert.deepEqual(contents.shown(), ["a{}", "b{}"]);
  assert.equal(contents.inserted, 2);
});

test("when newer lists hide something else, the old sheet makes way", async () => {
  let sheets = { filters: ".ad-box{}" };
  const styles = createPageStyles({ sheetsFor: async () => sheets });
  const contents = page();
  await styles.navigated(contents, contents.url);
  sheets = { filters: ".own-ad{}" };
  await styles.refresh(contents);
  assert.deepEqual(contents.shown(), [".own-ad{}"]);
  sheets = { filters: "" };
  await styles.refresh(contents);
  assert.deepEqual(contents.shown(), [], "nothing to hide any more");
});

test("two refreshes at once leave one sheet", async () => {
  let sheets = { filters: "a{}" };
  const styles = createPageStyles({ sheetsFor: async () => sheets });
  const contents = page();
  await styles.navigated(contents, contents.url);
  sheets = { filters: "b{}" };
  await Promise.all([styles.refresh(contents), styles.refresh(contents)]);
  assert.deepEqual(contents.shown(), ["b{}"]);
});

test("nothing is added to a page that has moved on meanwhile", async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const styles = createPageStyles({ sheetsFor: async url => { if (url.includes("first")) await waiting; return { filters: `${url}{}` }; } });
  const contents = page();
  const first = styles.navigated(contents, "https://first.example/");
  await styles.navigated(contents, "https://second.example/");
  release();
  await first;
  assert.deepEqual(contents.shown(), ["https://second.example/{}"]);
});

test("a sheet that can't be added leaves the old one in place and is tried again", async () => {
  let sheets = { filters: "old{}" };
  const styles = createPageStyles({ sheetsFor: async () => sheets });
  const contents = page();
  await styles.navigated(contents, contents.url);
  sheets = { filters: "new{}" };
  const { insertCSS } = contents;
  contents.insertCSS = async () => { throw new Error("busy"); };
  await styles.refresh(contents);
  assert.deepEqual(contents.shown(), ["old{}"]);
  contents.insertCSS = insertCSS;
  await styles.refresh(contents);
  assert.deepEqual(contents.shown(), ["new{}"]);
});
