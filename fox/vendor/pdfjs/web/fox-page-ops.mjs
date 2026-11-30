// Squelch's page tools, the logic part (not part of pdf.js). A "plan" is a list of entries, one per
// page of the result: { id, doc, index, rot } for page `index` of source document `doc`, or
// { id, blank: true, width, height } for a new blank page. The plan functions are pure and cheap, so
// undo is just keeping older plans; build() turns a plan into PDF bytes with pdf-lib, which the
// caller passes in (the viewer loads the vendored copy, tests load the npm package).

let nextId = 1;
export const newId = () => `p${nextId++}`;

export const normalizeRotation = degrees => (((Math.round(degrees / 90) * 90) % 360) + 360) % 360;

export const newPlan = (count, doc = 0) => Array.from({ length: count }, (_, index) => ({ id: newId(), doc, index, rot: 0 }));

const idSet = ids => (ids instanceof Set ? ids : new Set(ids));

// Moves the selected pages (keeping their order) so they land before the page `beforeId`; null means the end.
export function moveSelected(plan, ids, beforeId = null) {
  const picked = idSet(ids);
  const moving = plan.filter(entry => picked.has(entry.id));
  if (!moving.length || picked.has(beforeId)) return plan;
  const rest = plan.filter(entry => !picked.has(entry.id));
  const at = beforeId === null ? rest.length : rest.findIndex(entry => entry.id === beforeId);
  if (at < 0) return plan;
  const next = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  return next.every((entry, index) => entry === plan[index]) ? plan : next;
}

// Keyboard alternative: one step earlier (-1) or later (1) per call. Selected pages bunch up at the edge.
export function moveBy(plan, ids, delta) {
  const picked = idSet(ids);
  if (!picked.size || !delta) return plan;
  const next = [...plan];
  const step = Math.sign(delta);
  const order = step < 0 ? [...next.keys()] : [...next.keys()].reverse();
  let moved = false;
  for (const index of order) {
    const target = index + step;
    if (!picked.has(next[index].id) || target < 0 || target >= next.length || picked.has(next[target].id)) continue;
    [next[index], next[target]] = [next[target], next[index]];
    moved = true;
  }
  return moved ? next : plan;
}

export function rotatePages(plan, ids, degrees) {
  const picked = idSet(ids);
  if (!picked.size) return plan;
  return plan.map(entry => (picked.has(entry.id) ? { ...entry, rot: normalizeRotation((entry.rot ?? 0) + degrees) } : entry));
}

// The last page can't be deleted: a PDF needs at least one.
export function deletePages(plan, ids) {
  const picked = idSet(ids);
  const next = plan.filter(entry => !picked.has(entry.id));
  return next.length && next.length !== plan.length ? next : plan;
}

// `after` is how many pages come before the new ones (0 = at the start).
export function insertEntries(plan, after, entries) {
  const at = Math.max(0, Math.min(plan.length, Math.trunc(after)));
  return [...plan.slice(0, at), ...entries, ...plan.slice(at)];
}

export const blankEntry = (width = 612, height = 792) => ({ id: newId(), blank: true, width, height, rot: 0 });

// A plan that still equals "the document as it is".
export const isUntouched = (plan, count) => plan.length === count && plan.every((entry, index) => entry.doc === 0 && entry.index === index && !entry.rot && !entry.blank);

// Split: single pages, or every N pages. Returns arrays of entries.
export function splitPlan(plan, every = 1) {
  const size = Math.max(1, Math.trunc(every) || 1);
  const parts = [];
  for (let start = 0; start < plan.length; start += size) parts.push(plan.slice(start, start + size));
  return parts;
}

const hasForm = pdf => {
  try {
    return Boolean(pdf.catalog.lookup(pdf.context.obj("AcroForm")));
  } catch {
    return false;
  }
};

// Builds the PDF for `entries`. sources[doc] are the bytes of each source PDF.
// mode "fresh" copies the pages into a new file, so removed pages leave nothing behind; "keep" edits
// the first source in place, which keeps its form fields working. "auto" uses "keep" only for forms.
export async function build(PDFLib, sources, entries, { mode = "auto", compress = false } = {}) {
  const { PDFDocument, PDFPage, degrees } = PDFLib;
  if (!entries.length) throw new Error("There are no pages to save.");
  const loaded = new Map();
  const get = async doc => {
    if (!loaded.has(doc)) loaded.set(doc, await PDFDocument.load(sources[doc], { ignoreEncryption: true, updateMetadata: false }));
    return loaded.get(doc);
  };
  const keep = mode === "keep" || (mode === "auto" && entries.every(entry => entry.blank || entry.doc === 0) && hasForm(await get(0)));
  const out = keep ? await get(0) : await PDFDocument.create();
  const originals = keep ? out.getPages() : [];
  const pages = new Map();
  const wanted = new Map();
  for (const entry of entries) {
    if (entry.blank) continue;
    if (keep && entry.doc === 0) pages.set(entry, originals[entry.index]);
    else wanted.set(entry.doc, [...(wanted.get(entry.doc) ?? []), entry]);
  }
  for (const [doc, list] of wanted) {
    const copies = await out.copyPages(await get(doc), list.map(entry => entry.index));
    list.forEach((entry, at) => pages.set(entry, copies[at]));
  }
  for (const entry of entries) {
    if (entry.blank) {
      const page = PDFPage.create(out);
      page.setSize(entry.width, entry.height);
      pages.set(entry, page);
    } else if (!pages.get(entry)) {
      throw new Error("A page of this document couldn't be found.");
    }
  }
  if (keep) for (let index = out.getPageCount() - 1; index >= 0; index--) out.removePage(index);
  for (const entry of entries) {
    const page = pages.get(entry);
    if (entry.rot) page.setRotation(degrees(normalizeRotation(page.getRotation().angle + entry.rot)));
    out.addPage(page);
  }
  return out.save({ useObjectStreams: compress, addDefaultPage: false });
}

// Extract: the selected pages, in their order in the plan, as a new file.
export const extract = (PDFLib, sources, plan, ids) => build(PDFLib, sources, plan.filter(entry => idSet(ids).has(entry.id)), { mode: "fresh", compress: true });

export async function split(PDFLib, sources, plan, every = 1) {
  const files = [];
  for (const part of splitPlan(plan, every)) files.push(await build(PDFLib, sources, part, { mode: "fresh", compress: true }));
  return files;
}

// Compress: re-save with object streams (and, when there's no form, without leftovers of removed pages).
export const compress = (PDFLib, sources, plan) => build(PDFLib, sources, plan, { mode: "auto", compress: true });
