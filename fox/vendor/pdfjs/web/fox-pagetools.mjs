// Squelch's page tools panel for the PDF editor (not part of pdf.js): page thumbnails you can
// reorder, rotate, delete, extract, split, merge into and compress. Everything happens in this page;
// nothing is uploaded. Changes are kept as a plan (see fox-page-ops.mjs) and written into the open
// document with "Apply" or automatically when the document is saved.
import * as PDFLib from "../../pdf-lib/pdf-lib.esm.min.js";
import {
  blankEntry, build, compress, deletePages, extract, insertEntries, isUntouched, moveBy, moveSelected, newPlan, rotatePages, split
} from "./fox-page-ops.mjs";

const THUMB_WIDTH = 120;
const CACHE_LIMIT = 400;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (key === "text") node.textContent = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children);
  return node;
}

async function start() {
  while (!window.PDFViewerApplication) await new Promise(resolve => setTimeout(resolve, 20));
  const app = window.PDFViewerApplication;
  await app.initializedPromise;
  const pdfjsLib = window.pdfjsLib;

  // ---- state -------------------------------------------------------------------------------
  let plan = [];
  let docKey = null; // fingerprint of the open document the plan belongs to
  let undoStack = [];
  let redoStack = [];
  let externals = []; // { bytes, pdf } for documents added with "Add pages from a PDF"
  let selected = new Set();
  let anchor = null;
  let lastApplied = null; // bytes before the last Apply, for one undo of it
  let busy = false;
  const items = new Map(); // entry id -> <li>
  const rendered = new Map(); // "id:rot" -> true, in the order it was rendered (the cache)
  let queue = [];
  let rendering = false;

  // ---- DOM ---------------------------------------------------------------------------------
  const button = (id, label, extra = {}) => el("button", { id, type: "button", class: "foxPtButton", ...extra }, label);
  const status = el("p", { id: "foxPtStatus", role: "status", "aria-live": "polite", class: "foxPtStatus" });
  const list = el("ul", { id: "foxPtList", role: "listbox", "aria-multiselectable": "true", "aria-label": "Pages", class: "foxPtList" });
  const positionInput = el("input", { id: "foxPtPosition", type: "number", min: "0", value: "0", class: "foxPtNumber", "aria-describedby": "foxPtPositionHelp" });
  const splitMode = el("select", { id: "foxPtSplitMode", "aria-label": "Split into" },
    el("option", { value: "1", text: "Single pages" }), el("option", { value: "n", text: "Every N pages" }));
  const splitCount = el("input", { id: "foxPtSplitCount", type: "number", min: "2", value: "2", class: "foxPtNumber", "aria-label": "Pages per file", hidden: true });
  const filePicker = el("input", { id: "foxPtFile", type: "file", accept: "application/pdf,.pdf", hidden: true, tabindex: "-1", "aria-hidden": "true" });
  const toggle = el("button", { id: "foxPageToolsToggle", type: "button", class: "foxPtToggle", "aria-expanded": "false", "aria-controls": "foxPageTools", title: "Page tools: reorder, rotate, delete, extract, split and merge pages" }, "Pages");

  const buttons = {
    left: button("foxPtRotateLeft", "Rotate left", { "aria-label": "Rotate selected pages 90 degrees left" }),
    right: button("foxPtRotateRight", "Rotate right", { "aria-label": "Rotate selected pages 90 degrees right" }),
    remove: button("foxPtDelete", "Delete", { "aria-label": "Delete selected pages" }),
    blank: button("foxPtBlank", "Insert blank page", { "aria-label": "Insert a blank page at the position below" }),
    add: button("foxPtAdd", "Add pages from a PDF…", { "aria-label": "Add pages from another PDF file at the position below" }),
    extract: button("foxPtExtract", "Extract selected", { "aria-label": "Extract the selected pages to a new PDF" }),
    split: button("foxPtSplit", "Split", { "aria-label": "Split into separate PDF files" }),
    compress: button("foxPtCompress", "Compress and save a copy", { "aria-label": "Compress and save a copy" }),
    undo: button("foxPtUndo", "Undo", { "aria-label": "Undo the last page change" }),
    redo: button("foxPtRedo", "Redo", { "aria-label": "Redo the page change" }),
    apply: button("foxPtApply", "Apply to document", { class: "foxPtButton foxPtPrimary", "aria-label": "Apply the page changes to the open document" })
  };

  const group = (label, ...children) => el("div", { role: "group", "aria-label": label, class: "foxPtGroup" }, ...children);
  const panel = el("aside", { id: "foxPageTools", class: "foxPageTools", "aria-label": "Page tools", hidden: true },
    el("div", { class: "foxPtHeader" },
      el("h2", { class: "foxPtTitle", text: "Page tools" }),
      el("button", { id: "foxPtClose", type: "button", class: "foxPtButton", "aria-label": "Close page tools" }, "Close")),
    el("div", { class: "foxPtActions", role: "toolbar", "aria-label": "Page actions" },
      group("Edit", buttons.undo, buttons.redo, buttons.left, buttons.right, buttons.remove),
      group("Insert",
        el("label", { for: "foxPtPosition", class: "foxPtLabel", text: "After page" }), positionInput,
        el("span", { id: "foxPtPositionHelp", class: "foxPtHelp", text: "0 puts new pages first" }),
        buttons.blank, buttons.add),
      group("Save pieces", buttons.extract, splitMode, splitCount, buttons.split, buttons.compress)),
    el("div", { class: "foxPtApplyRow" }, buttons.apply),
    status,
    el("p", { id: "foxPtKeys", class: "foxPtHelp", text: "Arrow keys move between pages. Space selects. Shift+arrows extends the selection. Alt+arrows moves the selected pages. Delete removes them." }),
    list,
    filePicker);

  document.getElementById("toolbarViewerLeft")?.append(toggle);
  document.getElementById("outerContainer")?.append(panel);

  // ---- helpers -----------------------------------------------------------------------------
  const say = text => { status.textContent = text; };
  const pageCount = () => app.pagesCount || 0;
  const dirty = () => !isUntouched(plan, pageCount());
  const selectionIds = () => plan.filter(entry => selected.has(entry.id)).map(entry => entry.id);
  const fileName = () => app._docFilename || "document.pdf";
  const stem = () => fileName().replace(/\.pdf$/iu, "");

  function sourceDoc(entry) {
    return entry.doc === 0 ? app.pdfDocument : externals[entry.doc - 1]?.pdf;
  }

  function setPlan(next, message) {
    if (next === plan) return false;
    undoStack.push(plan);
    if (undoStack.length > 200) undoStack.shift();
    redoStack = [];
    plan = next;
    selected = new Set([...selected].filter(id => plan.some(entry => entry.id === id)));
    refresh();
    if (message) say(message);
    return true;
  }

  function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
  }

  // ---- thumbnails --------------------------------------------------------------------------
  const observer = new IntersectionObserver(entries => {
    for (const hit of entries) {
      if (hit.isIntersecting) enqueue(hit.target);
    }
  }, { root: list, rootMargin: "300px 0px" });

  function enqueue(li) {
    if (li.dataset.state === "done" && li.dataset.rot === li.dataset.drawn) return;
    if (queue.includes(li)) return;
    queue.push(li);
    void pump();
  }

  async function pump() {
    if (rendering) return;
    rendering = true;
    while (queue.length) {
      const li = queue.shift();
      const entry = plan.find(candidate => candidate.id === li.dataset.id);
      if (!entry || !li.isConnected) continue;
      try {
        await drawThumb(li, entry);
      } catch {
        li.dataset.state = "error";
      }
    }
    rendering = false;
  }

  async function drawThumb(li, entry) {
    const canvas = li.querySelector("canvas");
    const rot = entry.rot ?? 0;
    if (entry.blank) {
      const turned = rot % 180 !== 0;
      const [w, h] = turned ? [entry.height, entry.width] : [entry.width, entry.height];
      const scale = THUMB_WIDTH / w;
      canvas.width = THUMB_WIDTH;
      canvas.height = Math.max(1, Math.round(h * scale));
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
    } else {
      const page = await sourceDoc(entry).getPage(entry.index + 1);
      const viewport0 = page.getViewport({ scale: 1, rotation: (page.rotate + rot) % 360 });
      const viewport = page.getViewport({ scale: THUMB_WIDTH / viewport0.width, rotation: (page.rotate + rot) % 360 });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport, background: "rgb(255,255,255)" }).promise;
      page.cleanup();
    }
    li.dataset.state = "done";
    li.dataset.drawn = String(rot);
    li.classList.remove("foxPtPending");
    rendered.delete(`${entry.id}`);
    rendered.set(`${entry.id}`, li);
    while (rendered.size > CACHE_LIMIT) {
      const [oldId, old] = rendered.entries().next().value;
      rendered.delete(oldId);
      old.dataset.state = "";
      old.querySelector("canvas").width = 0;
      old.classList.add("foxPtPending");
    }
  }

  // ---- list --------------------------------------------------------------------------------
  function describe(entry, index) {
    const parts = [`Page ${index + 1} of ${plan.length}`];
    if (entry.blank) parts.push("blank page");
    else if (entry.doc !== 0) parts.push(`from ${externals[entry.doc - 1]?.name ?? "another PDF"}, page ${entry.index + 1}`);
    else if (entry.index !== index) parts.push(`originally page ${entry.index + 1}`);
    if (entry.rot) parts.push(`turned ${entry.rot} degrees`);
    return parts.join(", ");
  }

  function makeItem(entry) {
    const canvas = el("canvas", { "aria-hidden": "true", class: "foxPtCanvas" });
    const label = el("span", { class: "foxPtNumberLabel" });
    const li = el("li", { role: "option", draggable: "true", class: "foxPtItem foxPtPending", tabindex: "-1" }, canvas, label);
    li.dataset.id = entry.id;
    items.set(entry.id, li);
    observer.observe(li);
    li.addEventListener("click", event => select(entry.id, event));
    li.addEventListener("dragstart", event => {
      if (!selected.has(entry.id)) { selected = new Set([entry.id]); anchor = entry.id; syncSelection(); }
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", `${selected.size} pages`);
      li.classList.add("foxPtDragging");
    });
    li.addEventListener("dragend", () => { li.classList.remove("foxPtDragging"); clearDrop(); });
    li.addEventListener("dragover", event => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const box = li.getBoundingClientRect();
      const after = event.clientX > box.left + box.width / 2;
      clearDrop();
      li.classList.add(after ? "foxPtDropAfter" : "foxPtDropBefore");
    });
    li.addEventListener("dragleave", () => li.classList.remove("foxPtDropBefore", "foxPtDropAfter"));
    li.addEventListener("drop", event => {
      event.preventDefault();
      const after = li.classList.contains("foxPtDropAfter");
      clearDrop();
      const at = plan.findIndex(candidate => candidate.id === entry.id);
      const before = plan[at + (after ? 1 : 0)];
      dropBefore(before ? before.id : null);
    });
    return li;
  }

  const clearDrop = () => list.querySelectorAll(".foxPtDropBefore, .foxPtDropAfter").forEach(node => node.classList.remove("foxPtDropBefore", "foxPtDropAfter"));

  function dropBefore(beforeId) {
    const ids = selectionIds();
    if (!ids.length) return;
    const next = moveSelected(plan, ids, beforeId);
    if (setPlan(next)) say(`Moved ${plural(ids.length, "page")} to position ${plan.findIndex(entry => entry.id === ids[0]) + 1}.`);
  }
  list.addEventListener("dragover", event => event.preventDefault());
  list.addEventListener("drop", event => {
    if (event.target === list) { event.preventDefault(); dropBefore(null); }
  });

  function syncSelection() {
    plan.forEach((entry, index) => {
      const li = items.get(entry.id);
      if (!li) return;
      const on = selected.has(entry.id);
      li.setAttribute("aria-selected", String(on));
      li.classList.toggle("foxPtSelected", on);
      li.setAttribute("aria-label", describe(entry, index));
      li.querySelector(".foxPtNumberLabel").textContent = String(index + 1);
    });
    const count = selected.size;
    for (const key of ["left", "right", "remove", "extract"]) buttons[key].disabled = !count || busy;
    buttons.remove.disabled = !count || count >= plan.length || busy;
    if (count && positionInput !== document.activeElement) {
      const last = Math.max(...plan.map((entry, index) => (selected.has(entry.id) ? index + 1 : 0)));
      positionInput.value = String(last);
    }
  }

  function refresh() {
    const keep = new Set(plan.map(entry => entry.id));
    for (const [id, li] of items) {
      if (!keep.has(id)) { observer.unobserve(li); li.remove(); items.delete(id); rendered.delete(id); }
    }
    const fragment = document.createDocumentFragment();
    plan.forEach(entry => {
      const li = items.get(entry.id) ?? makeItem(entry);
      if (li.dataset.drawn !== String(entry.rot ?? 0) && li.dataset.state === "done") {
        li.dataset.state = "";
        li.classList.add("foxPtPending");
        if (li.isConnected) enqueue(li);
      }
      fragment.append(li);
    });
    list.append(fragment);
    const current = list.querySelector("[tabindex='0']");
    if (!current && plan.length) items.get(plan[0].id)?.setAttribute("tabindex", "0");
    positionInput.max = String(plan.length);
    buttons.undo.disabled = busy || (!undoStack.length && !lastApplied);
    buttons.redo.disabled = busy || !redoStack.length;
    buttons.apply.disabled = busy || !dirty();
    buttons.blank.disabled = buttons.add.disabled = busy;
    buttons.split.disabled = buttons.compress.disabled = busy || !plan.length;
    syncSelection();
    panel.classList.toggle("foxPtDirty", dirty());
  }

  function select(id, event = {}) {
    const index = plan.findIndex(entry => entry.id === id);
    if (index < 0) return;
    if (event.shiftKey && anchor) {
      const from = plan.findIndex(entry => entry.id === anchor);
      const [lo, hi] = from < index ? [from, index] : [index, from];
      selected = new Set(plan.slice(lo, hi + 1).map(entry => entry.id));
    } else if (event.ctrlKey || event.metaKey || event.toggle) {
      selected = new Set(selected);
      selected.has(id) ? selected.delete(id) : selected.add(id);
      anchor = id;
    } else {
      selected = new Set([id]);
      anchor = id;
    }
    focusItem(id);
    syncSelection();
    const entry = plan[index];
    if (!dirty() && entry.doc === 0) app.pdfViewer.scrollPageIntoView({ pageNumber: entry.index + 1 });
  }

  function focusItem(id) {
    for (const li of items.values()) li.setAttribute("tabindex", li.dataset.id === id ? "0" : "-1");
    const li = items.get(id);
    li?.focus({ preventScroll: true });
    li?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  }

  list.addEventListener("keydown", event => {
    const li = event.target.closest?.("li");
    if (!li) return;
    const index = plan.findIndex(entry => entry.id === li.dataset.id);
    const key = event.key;
    const focusAt = next => {
      const target = plan[Math.max(0, Math.min(plan.length - 1, next))];
      if (target) { event.shiftKey ? select(target.id, { shiftKey: true }) : focusItem(target.id); }
    };
    if (event.altKey && (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown")) {
      event.preventDefault();
      if (!selected.has(li.dataset.id)) { selected = new Set([li.dataset.id]); anchor = li.dataset.id; }
      const delta = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
      const ids = selectionIds();
      if (setPlan(moveBy(plan, ids, delta))) {
        say(`Moved ${plural(ids.length, "page")} ${delta < 0 ? "earlier" : "later"}. Now at position ${plan.findIndex(entry => entry.id === li.dataset.id) + 1}.`);
        focusItem(li.dataset.id);
      }
    } else if (key === "ArrowLeft" || key === "ArrowUp") { event.preventDefault(); focusAt(index - 1); }
    else if (key === "ArrowRight" || key === "ArrowDown") { event.preventDefault(); focusAt(index + 1); }
    else if (key === "Home") { event.preventDefault(); focusAt(0); }
    else if (key === "End") { event.preventDefault(); focusAt(plan.length - 1); }
    else if (key === " " || key === "Enter") { event.preventDefault(); select(li.dataset.id, { toggle: key === " " || event.ctrlKey }); }
    else if ((key === "a" || key === "A") && (event.ctrlKey || event.metaKey)) { event.preventDefault(); selected = new Set(plan.map(entry => entry.id)); syncSelection(); say(`Selected all ${plural(plan.length, "page")}.`); }
    else if (key === "Delete" || key === "Backspace") { event.preventDefault(); removeSelected(); }
    else if ((key === "z" || key === "Z") && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.shiftKey ? redo() : undo(); }
    else if ((key === "y" || key === "Y") && (event.ctrlKey || event.metaKey)) { event.preventDefault(); redo(); }
  });

  // ---- actions -----------------------------------------------------------------------------
  function rotate(degrees) {
    const ids = selectionIds();
    if (setPlan(rotatePages(plan, ids, degrees), `Turned ${plural(ids.length, "page")} ${degrees < 0 ? "left" : "right"}.`)) return;
    if (!ids.length) say("Select a page first.");
  }

  function removeSelected() {
    const ids = selectionIds();
    if (!ids.length) return say("Select a page first.");
    const at = Math.min(...ids.map(id => plan.findIndex(entry => entry.id === id)));
    if (!setPlan(deletePages(plan, ids), `Deleted ${plural(ids.length, "page")}.`)) return say("A PDF needs at least one page.");
    selected = new Set();
    const next = plan[Math.min(at, plan.length - 1)];
    if (next) { focusItem(next.id); selected = new Set([next.id]); anchor = next.id; syncSelection(); }
  }

  function position() {
    const value = Number.parseInt(positionInput.value, 10);
    return Number.isFinite(value) ? Math.max(0, Math.min(plan.length, value)) : plan.length;
  }

  async function insertBlank() {
    const after = position();
    const near = plan[Math.max(0, after - 1)] ?? plan[0];
    let width = 612;
    let height = 792;
    try {
      if (near?.blank) { width = near.width; height = near.height; }
      else if (near) {
        const page = await sourceDoc(near).getPage(near.index + 1);
        const [x0, y0, x1, y1] = page.view;
        width = x1 - x0;
        height = y1 - y0;
        if ((page.rotate + (near.rot ?? 0)) % 180 !== 0) [width, height] = [height, width];
      }
    } catch {
      // Letter size.
    }
    const entry = blankEntry(Math.round(width), Math.round(height));
    setPlan(insertEntries(plan, after, [entry]), `Inserted a blank page at position ${after + 1}.`);
    selected = new Set([entry.id]);
    anchor = entry.id;
    syncSelection();
    focusItem(entry.id);
  }

  async function addPdfBytes(bytes, name = "another PDF") {
    const data = new Uint8Array(bytes);
    // Load it for thumbnails; pdf.js also tells us right away if it isn't a usable PDF.
    const pdf = await pdfjsLib.getDocument({ data: data.slice(), isEvalSupported: false }).promise;
    externals.push({ bytes: data, pdf, name });
    const entries = newPlan(pdf.numPages, externals.length);
    const after = position();
    setPlan(insertEntries(plan, after, entries), `Added ${plural(pdf.numPages, "page")} from ${name} after page ${after}.`);
    selected = new Set(entries.map(entry => entry.id));
    anchor = entries[0].id;
    syncSelection();
    focusItem(entries[0].id);
    return pdf.numPages;
  }

  async function sources() {
    // The open document's bytes include any annotations and form entries made so far.
    const main = await app.pdfDocument.saveDocument();
    return [main, ...externals.map(external => external.bytes)];
  }

  async function guarded(task, fail) {
    if (busy) return undefined;
    busy = true;
    refresh();
    try {
      return await task();
    } catch (error) {
      say(`${fail} ${String(error?.message ?? error).slice(0, 120)}`);
      return undefined;
    } finally {
      busy = false;
      refresh();
    }
  }

  function download(bytes, name) {
    app.downloadManager.download(bytes, null, name);
  }

  const extractNow = () => guarded(async () => {
    const ids = selectionIds();
    if (!ids.length) return say("Select the pages to extract first.");
    const bytes = await extract(PDFLib, await sources(), plan, ids);
    download(bytes, `${stem()} (extract).pdf`);
    say(`Saved ${plural(ids.length, "page")} as a new PDF.`);
  }, "Couldn't extract the pages.");

  const splitNow = () => guarded(async () => {
    const every = splitMode.value === "n" ? Math.max(2, Number.parseInt(splitCount.value, 10) || 2) : 1;
    const files = await split(PDFLib, await sources(), plan, every);
    const width = String(files.length).length;
    files.forEach((bytes, index) => download(bytes, `${stem()} (part ${String(index + 1).padStart(width, "0")}).pdf`));
    say(`Saved ${plural(files.length, "file")}.`);
  }, "Couldn't split the PDF.");

  const compressNow = () => guarded(async () => {
    const before = (await app.pdfDocument.saveDocument()).length;
    const bytes = await compress(PDFLib, await sources(), plan);
    download(bytes, `${stem()} (compressed).pdf`);
    const saved = Math.round((1 - bytes.length / before) * 100);
    say(saved > 0 ? `Saved a compressed copy, ${saved}% smaller.` : "Saved a copy. This PDF was already compact.");
  }, "Couldn't compress the PDF.");

  async function apply() {
    if (!dirty()) return true;
    const result = await guarded(async () => {
      const all = await sources();
      const bytes = await build(PDFLib, all, plan);
      lastApplied = { bytes: all[0], name: fileName() };
      const name = fileName();
      undoStack = [];
      redoStack = [];
      await app.open({ data: bytes, filename: name });
      docKey = null;
      syncPlanWithDocument();
      say(`Applied. The document now has ${plural(app.pagesCount, "page")}.`);
      return true;
    }, "Couldn't apply the changes.");
    return Boolean(result);
  }

  async function undo() {
    if (undoStack.length) {
      redoStack.push(plan);
      plan = undoStack.pop();
      selected = new Set([...selected].filter(id => plan.some(entry => entry.id === id)));
      refresh();
      say("Undid the last page change.");
    } else if (lastApplied) {
      const { bytes, name } = lastApplied;
      lastApplied = null;
      await guarded(async () => {
        await app.open({ data: bytes, filename: name });
        docKey = null;
        syncPlanWithDocument();
        say("Undid the applied page changes.");
      }, "Couldn't undo.");
    }
  }

  function redo() {
    if (!redoStack.length) return;
    undoStack.push(plan);
    plan = redoStack.pop();
    refresh();
    say("Redid the page change.");
  }

  // ---- wiring ------------------------------------------------------------------------------
  buttons.left.addEventListener("click", () => rotate(-90));
  buttons.right.addEventListener("click", () => rotate(90));
  buttons.remove.addEventListener("click", removeSelected);
  buttons.blank.addEventListener("click", () => void insertBlank());
  buttons.add.addEventListener("click", () => filePicker.click());
  buttons.extract.addEventListener("click", () => void extractNow());
  buttons.split.addEventListener("click", () => void splitNow());
  buttons.compress.addEventListener("click", () => void compressNow());
  buttons.undo.addEventListener("click", () => void undo());
  buttons.redo.addEventListener("click", redo);
  buttons.apply.addEventListener("click", () => void apply());
  splitMode.addEventListener("change", () => { splitCount.hidden = splitMode.value !== "n"; });
  document.getElementById("foxPtClose").addEventListener("click", () => setOpen(false));
  filePicker.addEventListener("change", async () => {
    const file = filePicker.files?.[0];
    filePicker.value = "";
    if (!file) return;
    await guarded(async () => { await addPdfBytes(await file.arrayBuffer(), file.name); }, `Couldn't read ${file.name}.`);
  });

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("foxPageToolsOpen", open);
    if (open) { syncPlanWithDocument(); items.get(plan[0]?.id)?.focus({ preventScroll: true }); } else toggle.focus();
  }
  toggle.addEventListener("click", () => setOpen(panel.hidden));
  panel.addEventListener("keydown", event => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } });

  // The plan belongs to one open document; a new document starts a fresh plan.
  function syncPlanWithDocument() {
    const doc = app.pdfDocument;
    const key = doc?.fingerprints?.[0] ?? null;
    if (!doc || key === docKey) return;
    docKey = key;
    for (const li of items.values()) { observer.unobserve(li); li.remove(); }
    items.clear();
    rendered.clear();
    queue = [];
    for (const external of externals) void external.pdf.destroy();
    externals = [];
    undoStack = [];
    redoStack = [];
    selected = new Set();
    anchor = null;
    plan = newPlan(app.pagesCount);
    list.setAttribute("aria-label", `Pages of ${fileName()}`);
    refresh();
  }
  app.eventBus.on("pagesloaded", () => syncPlanWithDocument());
  if (app.pdfDocument) syncPlanWithDocument();

  // Saving or downloading writes the page changes in first.
  for (const name of ["save", "download"]) {
    const original = app[name];
    app[name] = async function (...args) {
      if (dirty()) await apply();
      return original.apply(this, args);
    };
  }

  // For Squelch's own checks, and for scripts that want to drive the tools.
  window.foxPageTools = {
    open: () => setOpen(true),
    state: () => ({ plan: plan.map(entry => ({ ...entry })), selected: selectionIds(), dirty: dirty(), canUndo: undoStack.length > 0 }),
    select: ids => { selected = new Set(ids); anchor = ids[0] ?? null; syncSelection(); },
    rotate, remove: removeSelected, undo, redo, apply, extract: extractNow, split: splitNow, compress: compressNow,
    move: (ids, beforeId = null) => { selected = new Set(ids); dropBefore(beforeId); },
    insertBlank, addPdfBytes,
    setPosition: value => { positionInput.value = String(value); }
  };
}

start();
