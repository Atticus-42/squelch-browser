import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { heldPlace } from "../ui/held-place.mjs";

test("unknown and invalid held places never create a bolt", t => {
  const dom = new JSDOM();
  t.after(() => dom.window.close());
  for (const share of [null, undefined, NaN, Infinity, -Infinity, "0.5"])
    assert.equal(heldPlace(dom.window.document, share), null);
});

test("held-place ink is 22px on the lead film and 12px on both kinds of small row", async t => {
  for (const [file, large, expectedHeight, expectedWidth] of [
    ["newtab.css", true, "22px", "14px"], ["newtab.css", false, "12px", "8px"], ["app.css", false, "12px", "8px"]
  ]) {
    const dom = new JSDOM();
    t.after(() => dom.window.close());
    const doc = dom.window.document;
    const style = doc.createElement("style");
    style.textContent = await readFile(new URL(`../ui/${file}`, import.meta.url), "utf8");
    doc.head.append(style);
    const root = doc.createElement("div");
    root.className = large ? "lead" : "about";
    if (file === "app.css") root.id = "palette-results";
    const row = doc.createElement("li");
    const bar = doc.createElement("span");
    bar.className = file === "app.css" ? "film-progress" : "bar";
    const marker = heldPlace(doc, .5);
    bar.append(marker);
    row.append(bar);
    root.append(row);
    // The lead selector requires its progress line to be a direct child.
    if (large) root.replaceChildren(bar);
    doc.body.append(root);
    const actual = dom.window.getComputedStyle(marker);
    assert.equal(actual.height, expectedHeight, `${file}, large=${large}`);
    assert.equal(actual.width, expectedWidth);
    assert.equal(actual.position, "absolute");
    assert.equal(actual.top, "50%");

    const forced = [...style.sheet.cssRules].filter(rule => rule.conditionText === "(forced-colors: active)");
    const matching = () => forced.flatMap(rule => [...rule.cssRules]).filter(rule => rule.selectorText && marker.matches(rule.selectorText));
    const systemStyle = () => Object.assign({}, ...matching().map(rule => ({
      fill: rule.style.getPropertyValue("fill"), stroke: rule.style.getPropertyValue("stroke"),
      adjust: rule.style.getPropertyValue("forced-color-adjust")
    })));
    assert.equal(systemStyle().fill.toLowerCase(), "highlight");
    assert.equal(systemStyle().stroke.toLowerCase(), "canvastext");
    assert.equal(systemStyle().adjust, "none");
    if (file === "app.css") {
      row.setAttribute("aria-selected", "true");
      assert.equal(systemStyle().fill.toLowerCase(), "highlighttext");
      assert.equal(systemStyle().stroke.toLowerCase(), "canvastext");
    }
  }
});
