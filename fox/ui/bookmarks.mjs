import { createModal } from "./internal-modal.mjs";

const api = window.foxBookmarks;
const $ = selector => document.querySelector(selector);
const editModal = createModal($("#edit"), { cancel: "#edit-cancel", initialFocus: "#edit-name", fallbackFocus: "#search" });
const askModal = createModal($("#ask"), { cancel: "#ask-cancel", initialFocus: "#ask-input", fallbackFocus: "#search" });
const importModal = createModal($("#import"), { cancel: "#import-cancel", initialFocus: "#import-bookmarks", fallbackFocus: "#search" });
const BAR = "__bar__";
const BAR_LABEL = "Bookmarks bar";

let state = { bookmarks: [], folders: [], duplicates: [], linkStatus: {} };
let view = "all";
let query = "";
let selected = new Set();
let focusId = null;
let dragIds = [];

const LINK_LABELS = { ok: "Works", dead: "Broken", unsure: "Couldn't tell", checking: "Checking…" };

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node[key] = value;
  }
  node.append(...children.filter(child => child !== null && child !== undefined));
  return node;
}

const folderLabel = path => (path ? path.split("/").join(" › ") : BAR_LABEL);
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./u, ""); } catch { return url; } };
const currentFolder = () => (view.startsWith("folder:") ? view.slice(7) : null);

let toastTimer = null;
function toast(message, action = null) {
  const box = $("#toast");
  box.replaceChildren(el("span", {}, message));
  if (action) box.append(el("button", { type: "button", onclick: () => { box.classList.remove("show"); action.run(); } }, action.label));
  box.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), action ? 8000 : 3000);
}

async function call(promise, success) {
  const result = await promise;
  if (!result?.ok) {
    toast(result?.error ?? "That didn't work.");
    return null;
  }
  if (success) success(result);
  return result;
}

/* What is shown */
function duplicateIds() {
  return new Set(state.duplicates.flat());
}

function shown() {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  let list = state.bookmarks;
  if (words.length) {
    return list.filter(bookmark => {
      const text = `${bookmark.title} ${bookmark.url} ${bookmark.folder ?? ""}`.toLowerCase();
      return words.every(word => text.includes(word));
    });
  }
  if (view === "duplicates") {
    const order = state.duplicates.flat();
    const byId = new Map(list.map(bookmark => [bookmark.id, bookmark]));
    return order.map(id => byId.get(id)).filter(Boolean);
  }
  if (view === "dead") return list.filter(bookmark => state.linkStatus[bookmark.id] === "dead");
  const folder = currentFolder();
  if (folder !== null) list = list.filter(bookmark => (bookmark.folder ?? "") === folder);
  return list;
}

/* Sidebar */
function folderOrder() {
  const children = new Map();
  for (const path of state.folders) {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    children.set(parent, [...(children.get(parent) ?? []), path]);
  }
  const ordered = [];
  const walk = parent => {
    for (const path of (children.get(parent) ?? []).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))) {
      ordered.push(path);
      walk(path);
    }
  };
  walk("");
  return ordered;
}

function dropTarget(button, folder) {
  button.addEventListener("dragover", event => {
    if (!dragIds.length) return;
    event.preventDefault();
    button.classList.add("drop-target");
  });
  button.addEventListener("dragleave", () => button.classList.remove("drop-target"));
  button.addEventListener("drop", event => {
    event.preventDefault();
    button.classList.remove("drop-target");
    const ids = dragIds;
    dragIds = [];
    void call(api.move(ids, folder), () => toast(`Moved ${ids.length} to ${folderLabel(folder)}`));
  });
}

function renderFolders() {
  const count = predicate => state.bookmarks.filter(predicate).length;
  const entry = (key, label, total, depth = 0, folder = null) => {
    const button = el("button", {
      type: "button", class: view === key && !query ? "selected" : "", title: label,
      onclick: () => { view = key; query = ""; $("#search").value = ""; selected.clear(); render(); }
    }, el("span", { class: "label" }, label), el("span", { class: "count" }, String(total)));
    if (depth) button.style.paddingLeft = `${12 + depth * 14}px`;
    if (folder !== null) dropTarget(button, folder);
    return button;
  };
  const items = [
    entry("all", "All bookmarks", state.bookmarks.length),
    entry("folder:", BAR_LABEL, count(bookmark => !bookmark.folder), 0, "")
  ];
  for (const path of folderOrder()) {
    items.push(entry(`folder:${path}`, path.split("/").at(-1), count(bookmark => bookmark.folder === path), path.split("/").length, path));
  }
  const dead = count(bookmark => state.linkStatus[bookmark.id] === "dead");
  items.push(el("hr"), entry("duplicates", "Duplicates", duplicateIds().size));
  if (dead || view === "dead") items.push(entry("dead", "Broken links", dead));
  $("#filters").replaceChildren(...items);
}

/* Table */
function linkCell(bookmark) {
  const status = state.linkStatus[bookmark.id];
  if (status) return el("span", { class: `link ${status}` }, LINK_LABELS[status] ?? status);
  if (duplicateIds().has(bookmark.id)) return el("span", { class: "link duplicate" }, "Duplicate");
  return el("span", { class: "link" }, "");
}

function rowFor(bookmark) {
  const open = event => {
    event.preventDefault();
    void call(api.open(bookmark.url, event.ctrlKey || event.metaKey || event.button === 1));
  };
  const checkbox = el("input", {
    type: "checkbox", checked: selected.has(bookmark.id), ariaLabel: `Select ${bookmark.title}`,
    onchange: () => { if (checkbox.checked) selected.add(bookmark.id); else selected.delete(bookmark.id); renderSelection(); row.classList.toggle("selected", checkbox.checked); }
  });
  const added = bookmark.createdAt ? new Date(bookmark.createdAt).toLocaleDateString() : "—";
  const row = el("tr", { class: `${selected.has(bookmark.id) ? "selected" : ""} ${focusId === bookmark.id ? "focused" : ""}`, draggable: true },
    el("td", { class: "pick" }, checkbox),
    el("td", { class: "name", title: bookmark.url },
      el("a", { href: bookmark.url, onclick: open, onauxclick: event => { if (event.button === 1) open(event); } }, bookmark.title),
      el("small", {}, bookmark.url.replace(/^https?:\/\//u, ""))),
    el("td", { class: "folder" }, folderLabel(bookmark.folder ?? "")),
    el("td", {}, added),
    el("td", {}, linkCell(bookmark)),
    el("td", { class: "actions" },
      el("button", { type: "button", onclick: () => void call(api.open(bookmark.url, true)) }, "Open"),
      el("button", { type: "button", onclick: () => openEdit(bookmark) }, "Edit"),
      el("button", { type: "button", title: "Delete", ariaLabel: `Delete ${bookmark.title}`, onclick: () => removeIds([bookmark.id]) }, "×")));
  row.dataset.id = bookmark.id;
  row.addEventListener("dblclick", event => { if (!event.target.closest("button, input, a")) openEdit(bookmark); });
  row.addEventListener("dragstart", event => {
    dragIds = selected.has(bookmark.id) ? [...selected] : [bookmark.id];
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/uri-list", bookmark.url);
  });
  row.addEventListener("dragend", () => { dragIds = []; });
  row.addEventListener("dragover", event => {
    if (dragIds.length !== 1 || dragIds[0] === bookmark.id || query) return;
    event.preventDefault();
    row.classList.add("drop-before");
  });
  row.addEventListener("dragleave", () => row.classList.remove("drop-before"));
  row.addEventListener("drop", event => {
    event.preventDefault();
    row.classList.remove("drop-before");
    const [id] = dragIds;
    dragIds = [];
    if (id) void call(api.reorder(id, bookmark.id));
  });
  return row;
}

function renderRows() {
  const list = shown();
  $("#rows").replaceChildren(...list.map(rowFor));
  const empty = $("#empty");
  empty.hidden = list.length > 0;
  if (!list.length) {
    empty.textContent = query ? "No bookmarks match your search."
      : view === "duplicates" ? "No duplicates — every page is saved once."
        : view === "dead" ? "No broken links found."
          : state.bookmarks.length ? "This folder is empty." : "No bookmarks yet. Press Ctrl+D on any page, or Import them from Chrome or Edge.";
  }
  const all = $("#select-all");
  all.checked = list.length > 0 && list.every(bookmark => selected.has(bookmark.id));
  all.indeterminate = !all.checked && list.some(bookmark => selected.has(bookmark.id));
}

function renderSelection() {
  const known = new Set(state.bookmarks.map(bookmark => bookmark.id));
  selected = new Set([...selected].filter(id => known.has(id)));
  const count = selected.size;
  $("#selection-label").textContent = count ? `${count} selected` : "No bookmarks selected";
  for (const id of ["#open-selected", "#delete-selected", "#move-to"]) $(id).disabled = !count;
  const move = $("#move-to");
  move.replaceChildren(el("option", { value: "" }, "Choose…"), el("option", { value: BAR }, BAR_LABEL),
    ...folderOrder().map(path => el("option", { value: path }, folderLabel(path))), el("option", { value: "__new__" }, "New folder…"));
  const folder = currentFolder();
  $("#folder-actions").hidden = !folder || Boolean(query);
  $("#folder-list").replaceChildren(...state.folders.map(path => el("option", { value: path })));
  const all = $("#select-all");
  const list = shown();
  all.checked = list.length > 0 && list.every(bookmark => selected.has(bookmark.id));
  all.indeterminate = !all.checked && list.some(bookmark => selected.has(bookmark.id));
}

function render() {
  if (view.startsWith("folder:") && currentFolder() && !state.folders.includes(currentFolder())) view = "all";
  renderFolders();
  renderRows();
  renderSelection();
}

/* Actions */
function removeIds(ids) {
  if (!ids.length) return;
  void call(api.remove(ids), result => {
    for (const id of ids) selected.delete(id);
    toast(`Deleted ${result.removed ?? ids.length} bookmark${(result.removed ?? ids.length) === 1 ? "" : "s"}`, {
      label: "Undo", run: () => void call(api.undo(), () => toast("Restored"))
    });
  });
}

function ask({ title, detail = "", label = "", value = "", input = true, okLabel = "OK" }) {
  const dialog = $("#ask");
  $("#ask-title").textContent = title;
  $("#ask-detail").textContent = detail;
  $("#ask-label").textContent = label;
  $("#ask-field").hidden = !input;
  $("#ask-ok").textContent = okLabel;
  $("#ask-error").hidden = true;
  const field = $("#ask-input");
  field.value = value;
  askModal.open();
  if (input) { field.focus(); field.select(); } else $("#ask-cancel").focus();
  return new Promise(resolve => {
    const finish = result => {
      askModal.close();
      form.removeEventListener("submit", submit);
      $("#ask-cancel").removeEventListener("click", cancel);
      resolve(result);
    };
    const form = dialog.querySelector("form");
    const submit = event => {
      event.preventDefault();
      if (input && !field.value.trim()) {
        $("#ask-error").textContent = "Type a name first.";
        $("#ask-error").hidden = false;
        return;
      }
      finish(input ? field.value.trim().replaceAll("/", "-") : true);
    };
    const cancel = () => finish(null);
    form.addEventListener("submit", submit);
    $("#ask-cancel").addEventListener("click", cancel);
  });
}

let editing = null;
function openEdit(bookmark) {
  editing = bookmark;
  $("#edit-name").value = bookmark.title;
  $("#edit-url").value = bookmark.url;
  $("#edit-folder").value = bookmark.folder ?? "";
  $("#edit-error").hidden = true;
  editModal.open();
  $("#edit-name").focus();
  $("#edit-name").select();
}

$("#edit form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!editing) return;
  const result = await api.update(editing.id, { title: $("#edit-name").value, url: $("#edit-url").value.trim(), folder: $("#edit-folder").value });
  if (!result?.ok) {
    $("#edit-error").textContent = result?.error ?? "That didn't save.";
    $("#edit-error").hidden = false;
    return;
  }
  editModal.close();
  editing = null;
});
$("#edit-cancel").addEventListener("click", () => { editModal.close(); editing = null; });

$("#search").addEventListener("input", event => { query = event.target.value.trim(); render(); });
$("#select-all").addEventListener("change", event => {
  for (const bookmark of shown()) {
    if (event.target.checked) selected.add(bookmark.id);
    else selected.delete(bookmark.id);
  }
  render();
});
$("#open-selected").addEventListener("click", () => void call(api.openAll([...selected])));
$("#delete-selected").addEventListener("click", () => removeIds([...selected]));
$("#move-to").addEventListener("change", async event => {
  let folder = event.target.value;
  event.target.value = "";
  if (!folder) return;
  if (folder === "__new__") {
    const name = await ask({ title: "New folder", label: "Name", detail: `Inside ${folderLabel(currentFolder() ?? "")}` });
    if (!name) return;
    folder = [currentFolder() ?? "", name].filter(Boolean).join("/");
  }
  const target = folder === BAR ? "" : folder;
  const ids = [...selected];
  await call(api.move(ids, target), () => toast(`Moved ${ids.length} to ${folderLabel(target)}`));
});
$("#new-folder").addEventListener("click", async () => {
  if (!selected.size) {
    toast("Select the bookmarks to put in the new folder first");
    return;
  }
  const parent = currentFolder() ?? "";
  const name = await ask({ title: "New folder", label: "Name", detail: `The ${selected.size} selected bookmark${selected.size === 1 ? "" : "s"} move into it.` });
  if (!name) return;
  const folder = [parent, name].filter(Boolean).join("/");
  await call(api.move([...selected], folder), () => { view = `folder:${folder}`; selected.clear(); });
});
$("#rename-folder").addEventListener("click", async () => {
  const folder = currentFolder();
  if (!folder) return;
  const name = await ask({ title: "Rename folder", label: "Name", value: folder.split("/").at(-1) });
  if (!name) return;
  const parent = folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "";
  const target = [parent, name].filter(Boolean).join("/");
  await call(api.renameFolder(folder, target), () => { view = `folder:${target}`; });
});
$("#delete-folder").addEventListener("click", async () => {
  const folder = currentFolder();
  if (!folder) return;
  const inside = state.bookmarks.filter(bookmark => bookmark.folder === folder || bookmark.folder?.startsWith(`${folder}/`)).length;
  const sure = await ask({ title: `Delete “${folder.split("/").at(-1)}”?`, detail: `This removes the folder and the ${inside} bookmark${inside === 1 ? "" : "s"} in it. You can undo right after.`, input: false, okLabel: "Delete" });
  if (!sure) return;
  await call(api.deleteFolder(folder), () => {
    view = "all";
    toast(`Deleted ${inside} bookmark${inside === 1 ? "" : "s"}`, { label: "Undo", run: () => void call(api.undo(), () => toast("Restored")) });
  });
});
$("#check-links").addEventListener("click", async () => {
  const ids = selected.size ? [...selected] : shown().map(bookmark => bookmark.id);
  if (!ids.length) return;
  const button = $("#check-links");
  button.disabled = true;
  button.textContent = `Checking ${ids.length}…`;
  await call(api.checkLinks(ids), ({ counts }) => {
    if (counts.dead) {
      toast(`${counts.dead} broken, ${counts.unsure} unsure, ${counts.ok} fine`, { label: "Show broken", run: () => { view = "dead"; render(); } });
    } else toast(`No broken links — ${counts.ok} fine${counts.unsure ? `, ${counts.unsure} couldn't be checked` : ""}`);
  });
  button.disabled = false;
  button.textContent = "Check links";
});

/* Import and export */
async function openImport() {
  importModal.open();
  $("#import-status").hidden = true;
  const list = $("#sources");
  list.replaceChildren(el("li", { class: "none" }, "Looking for other browsers…"));
  const result = await api.sources();
  const sources = result?.sources ?? [];
  list.replaceChildren(...(sources.length
    ? sources.map((source, index) => el("li", {}, el("label", {}, el("input", { type: "radio", name: "source", value: source.key, checked: index === 0 }), source.label)))
    : [el("li", { class: "none" }, "No Chrome, Edge, Brave, Vivaldi, or Opera profile was found. You can still import a bookmarks file.")]));
  $("#import-go").disabled = !sources.length;
}

function importSummary(result) {
  const parts = [];
  if (result.bookmarks !== undefined) parts.push(`${result.bookmarks} bookmark${result.bookmarks === 1 ? "" : "s"}`);
  if (result.history) parts.push(`${result.history} history entr${result.history === 1 ? "y" : "ies"}`);
  if (result.preferences?.length) parts.push(result.preferences.join(", "));
  const skipped = result.skipped ? `; ${result.skipped} skipped (already saved, or not web pages)` : "";
  return `Imported ${parts.join(" and ") || "nothing new"}${skipped}.`;
}

function importStatus(text) {
  $("#import-status").textContent = text;
  $("#import-status").hidden = false;
}

$("#open-import").addEventListener("click", () => void openImport());
$("#import-cancel").addEventListener("click", () => { importModal.close(); });
$("#import-go").addEventListener("click", async () => {
  const key = document.querySelector("input[name=source]:checked")?.value;
  const bookmarks = $("#import-bookmarks").checked;
  const history = $("#import-history").checked;
  const preferences = $("#import-preferences").checked;
  if (!key || (!bookmarks && !history && !preferences)) return;
  $("#import-go").disabled = true;
  importStatus("Importing…");
  const result = await api.importBrowser(key, { bookmarks, history, preferences });
  $("#import-go").disabled = false;
  importStatus(result?.ok ? importSummary(result) : result?.error ?? "The import didn't work.");
});
$("#import-file").addEventListener("click", async () => {
  const result = await api.importHtml();
  if (result?.cancelled) return;
  importStatus(result?.ok ? importSummary(result) : result?.error ?? "The import didn't work.");
});
$("#export").addEventListener("click", () => void call(api.exportHtml(), result => {
  if (!result.cancelled) toast(`Exported ${result.count} bookmarks`);
}));

document.addEventListener("keydown", event => {
  if (document.querySelector(".overlay:not([hidden])")) return;
  const typing = event.target.closest?.("input[type=text], input[type=search], select");
  if (event.key === "Escape") {
    if (query) { query = ""; $("#search").value = ""; render(); }
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
    event.preventDefault();
    $("#search").focus();
  } else if (!typing && event.key === "Delete" && selected.size) {
    removeIds([...selected]);
  } else if (!typing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
    event.preventDefault();
    for (const bookmark of shown()) selected.add(bookmark.id);
    render();
  }
});

// The manager can be asked to show a bookmark (after Ctrl+D) or the import dialog, possibly before its state arrived.
let loaded = false;
let pendingFocus = null;
function handleFocus() {
  const focus = pendingFocus;
  if (!focus || !loaded) return;
  pendingFocus = null;
  if (focus.import) {
    void openImport();
    return;
  }
  const bookmark = state.bookmarks.find(item => item.id === focus.id);
  if (!bookmark) return;
  view = `folder:${bookmark.folder ?? ""}`;
  query = "";
  focusId = bookmark.id;
  render();
  document.querySelector(`tr[data-id="${CSS.escape(bookmark.id)}"]`)?.scrollIntoView({ block: "center" });
  openEdit(bookmark);
}

function apply(next) {
  if (!next) return;
  state = { ...state, ...next };
  loaded = true;
  render();
  handleFocus();
}

api.onState(apply);
api.onFocus(focus => {
  pendingFocus = focus;
  handleFocus();
});
apply(await api.getState());
