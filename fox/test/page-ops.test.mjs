import test from "node:test";
import assert from "node:assert/strict";
import * as PDFLib from "pdf-lib";

import {
  blankEntry, build, compress, deletePages, extract, insertEntries, isUntouched, moveBy, moveSelected, newPlan, rotatePages, split, splitPlan
} from "../vendor/pdfjs/web/fox-page-ops.mjs";

// A PDF whose page n is (base + n) points wide, so a page can be told apart after any shuffle.
async function makePdf(count, base = 100) {
  const pdf = await PDFLib.PDFDocument.create();
  for (let n = 0; n < count; n++) pdf.addPage([base + n, 200]);
  return pdf.save();
}
const widths = async bytes => (await PDFLib.PDFDocument.load(bytes)).getPages().map(page => page.getWidth());
const ids = (plan, ...at) => at.map(index => plan[index].id);
const order = plan => plan.map(entry => entry.index);

test("reorder: selected pages move before a page, or to the end", () => {
  const plan = newPlan(5);
  assert.deepEqual(order(moveSelected(plan, ids(plan, 3), plan[0].id)), [3, 0, 1, 2, 4]);
  assert.deepEqual(order(moveSelected(plan, ids(plan, 0, 1), null)), [2, 3, 4, 0, 1]);
  assert.deepEqual(order(moveSelected(plan, ids(plan, 0, 4), plan[2].id)), [1, 0, 4, 2, 3]);
  assert.equal(moveSelected(plan, ids(plan, 1), plan[1].id), plan, "dropping on itself changes nothing");
  assert.equal(moveSelected(plan, ids(plan, 4), null), plan, "already last");
});

test("reorder with the keyboard: one step, stopping at the edges", () => {
  const plan = newPlan(4);
  assert.deepEqual(order(moveBy(plan, ids(plan, 2), -1)), [0, 2, 1, 3]);
  assert.deepEqual(order(moveBy(plan, ids(plan, 1, 2), 1)), [0, 3, 1, 2]);
  assert.equal(moveBy(plan, ids(plan, 0), -1), plan);
  assert.equal(moveBy(plan, ids(plan, 3), 1), plan);
  assert.equal(moveBy(plan, ids(plan, 0, 1), -1), plan);
});

test("rotate: quarter turns add up and wrap around", () => {
  let plan = newPlan(3);
  plan = rotatePages(plan, ids(plan, 1), 90);
  assert.deepEqual(plan.map(entry => entry.rot), [0, 90, 0]);
  plan = rotatePages(plan, ids(plan, 1, 2), -90);
  assert.deepEqual(plan.map(entry => entry.rot), [0, 0, 270]);
  plan = rotatePages(plan, ids(plan, 2), 180);
  assert.equal(plan[2].rot, 90);
});

test("delete: removes pages but never the last one", () => {
  const plan = newPlan(3);
  assert.deepEqual(order(deletePages(plan, ids(plan, 0, 2))), [1]);
  assert.equal(deletePages(plan, ids(plan, 0, 1, 2)), plan);
  assert.equal(deletePages(plan, []), plan);
});

test("insert: blank pages and other documents go where asked", () => {
  const plan = newPlan(3);
  assert.deepEqual(insertEntries(plan, 0, [blankEntry()]).map(entry => Boolean(entry.blank)), [true, false, false, false]);
  assert.deepEqual(insertEntries(plan, 99, [blankEntry()]).map(entry => Boolean(entry.blank)), [false, false, false, true]);
  const merged = insertEntries(plan, 1, newPlan(2, 1));
  assert.deepEqual(merged.map(entry => `${entry.doc}:${entry.index}`), ["0:0", "1:0", "1:1", "0:1", "0:2"]);
  assert.equal(isUntouched(plan, 3), true);
  assert.equal(isUntouched(merged, 3), false);
});

test("build: applies reorder, rotate and delete to the real file", async () => {
  const source = await makePdf(4);
  let plan = newPlan(4);
  plan = moveSelected(plan, ids(plan, 3), plan[0].id); // 3 0 1 2
  plan = rotatePages(plan, ids(plan, 1), 90); // page 0 turned
  plan = deletePages(plan, ids(plan, 2)); // page 1 gone
  const bytes = await build(PDFLib, [source], plan);
  assert.deepEqual(await widths(bytes), [103, 100, 102]);
  const pages = (await PDFLib.PDFDocument.load(bytes)).getPages();
  assert.deepEqual(pages.map(page => page.getRotation().angle), [0, 90, 0]);
});

test("build: a page's own rotation is kept and added to", async () => {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([100, 200]).setRotation(PDFLib.degrees(90));
  const plan = newPlan(1);
  const bytes = await build(PDFLib, [await pdf.save()], rotatePages(plan, ids(plan, 0), 90));
  assert.equal((await PDFLib.PDFDocument.load(bytes)).getPage(0).getRotation().angle, 180);
});

test("build: blank pages have the size asked for", async () => {
  const source = await makePdf(2);
  const plan = insertEntries(newPlan(2), 1, [blankEntry(300, 400)]);
  const bytes = await build(PDFLib, [source], plan);
  const pages = (await PDFLib.PDFDocument.load(bytes)).getPages();
  assert.deepEqual(pages.map(page => [page.getWidth(), page.getHeight()]), [[100, 200], [300, 400], [101, 200]]);
});

test("extract: the selected pages become a new file in plan order", async () => {
  const source = await makePdf(5);
  const plan = newPlan(5);
  const bytes = await extract(PDFLib, [source], plan, ids(plan, 4, 1));
  assert.deepEqual(await widths(bytes), [101, 104]);
  await assert.rejects(() => extract(PDFLib, [source], plan, []), /no pages/u);
});

test("split: single pages, or every N pages", async () => {
  const source = await makePdf(5);
  const plan = newPlan(5);
  assert.deepEqual(splitPlan(plan, 2).map(part => part.length), [2, 2, 1]);
  const names = async files => Promise.all(files.map(async bytes => (await widths(bytes)).join()));
  assert.deepEqual(await names(await split(PDFLib, [source], plan, 1)), ["100", "101", "102", "103", "104"]);
  assert.deepEqual(await names(await split(PDFLib, [source], plan, 2)), ["100,101", "102,103", "104"]);
  assert.equal((await split(PDFLib, [source], plan, 0)).length, 5, "a bad N means single pages");
});

test("merge: pages of another PDF land at the chosen position", async () => {
  const main = await makePdf(3);
  const other = await makePdf(2, 500);
  const middle = await build(PDFLib, [main, other], insertEntries(newPlan(3), 1, newPlan(2, 1)));
  assert.deepEqual(await widths(middle), [100, 500, 501, 101, 102]);
  const atStart = await build(PDFLib, [main, other], insertEntries(newPlan(3), 0, newPlan(2, 1)));
  assert.deepEqual(await widths(atStart), [500, 501, 100, 101, 102]);
});

test("compress: keeps every page and writes object streams", async () => {
  const source = await makePdf(3);
  const bytes = await compress(PDFLib, [source], newPlan(3));
  assert.deepEqual(await widths(bytes), [100, 101, 102]);
  assert.match(Buffer.from(bytes).toString("latin1"), /\/ObjStm/u);
});

test("a deleted page leaves nothing behind in a fresh copy", async () => {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([100, 100]).drawText("SECRET-TEXT-ON-PAGE-ONE");
  pdf.addPage([101, 100]);
  const plan = newPlan(2);
  const bytes = await build(PDFLib, [await pdf.save({ useObjectStreams: false })], deletePages(plan, ids(plan, 0)), { mode: "fresh" });
  assert.equal(Buffer.from(bytes).toString("latin1").includes("SECRET-TEXT"), false);
});

test("a PDF with a form keeps its form fields when pages are reordered", async () => {
  const pdf = await PDFLib.PDFDocument.create();
  const first = pdf.addPage([100, 100]);
  pdf.addPage([101, 100]);
  pdf.getForm().createTextField("name").addToPage(first, { x: 10, y: 10 });
  const plan = newPlan(2);
  const bytes = await build(PDFLib, [await pdf.save()], moveSelected(plan, ids(plan, 1), plan[0].id));
  const result = await PDFLib.PDFDocument.load(bytes);
  assert.deepEqual(result.getPages().map(page => page.getWidth()), [101, 100]);
  assert.equal(result.getForm().getFields().length, 1);
});
