import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { retryDelay } from "../error-pages.mjs";

async function open(t, details, entries) {
  const html = await readFile(new URL("../ui/error.html", import.meta.url), "utf8");
  const source = (await readFile(new URL("../ui/error.mjs", import.meta.url), "utf8")).replace(/^import .*;\r?\n/u, "");
  const dom = new JSDOM(html, { url: "file:///C:/app/fox/ui/error.html#token", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const win = dom.window;
  const calls = [];
  Object.defineProperty(win.history, "length", { value: entries });
  win.history.back = () => calls.push("back");
  win.foxErrorPage = { details: async () => details, acceptRisk: async () => true, startPage: async () => calls.push("start") };
  win.retryDelay = retryDelay;
  await win.eval(`(async () => { ${source}\n })()`);
  return { win, doc: win.document, calls };
}

for (const details of [null, { title: "Unavailable", kind: "generic", message: "Try later", url: "https://example.test/", hints: [] }]) {
  for (const entries of [1, 2]) {
    test(`start page is reachable with ${entries} history entries and ${details ? "current" : "expired"} details`, async t => {
      const { doc, calls } = await open(t, details, entries);
      const start = doc.querySelector("#start");
      assert.ok(start && !start.hidden);
      assert.equal(start.textContent, "Open the start page");
      assert.equal(doc.querySelector("#back").nextElementSibling, start);
      assert.equal(doc.querySelector("#back").hidden, entries < 2);
      if (entries > 1) {
        doc.querySelector("#back").click();
        assert.deepEqual(calls, ["back"]);
      }
      start.click();
      assert.equal(calls.at(-1), "start");
      assert.equal(doc.querySelector("#retry").hidden, !details);
    });
  }
}
