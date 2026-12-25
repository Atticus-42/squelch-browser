import { createModal } from "./internal-modal.mjs";

const api = window.foxHistory;
const $ = selector => document.querySelector(selector);
const clearModal = createModal($("#clear"), { cancel: "#clear-cancel", initialFocus: "#clear-range", fallbackFocus: "#search" });
const askModal = createModal($("#ask"), { cancel: "#ask-cancel", initialFocus: "#ask-cancel", fallbackFocus: "#search" });

let view = "all";
let query = "";
let visits = [];
let more = false;
let closed = [];
let selected = new Set();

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

let toastTimer = null;
function toast(message) {
  const box = $("#toast");
  box.replaceChildren(el("span", {}, message));
  box.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), 3000);
}

const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./u, ""); } catch { return url; } };

function dayLabel(time) {
  const date = new Date(time);
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const full = date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  if (time >= start) return `Today — ${full}`;
  if (time >= start - 86_400_000) return `Yesterday — ${full}`;
  return full;
}

function ask(title, detail, okLabel = "OK") {
  $("#ask-title").textContent = title;
  $("#ask-detail").textContent = detail;
  $("#ask-ok").textContent = okLabel;
  askModal.open();
  $("#ask-cancel").focus();
  return new Promise(resolve => {
    const form = $("#ask form");
    const done = value => {
      askModal.close();
      form.removeEventListener("submit", submit);
      $("#ask-cancel").removeEventListener("click", cancel);
      resolve(value);
    };
    const submit = event => { event.preventDefault(); done(true); };
    const cancel = () => done(false);
    form.addEventListener("submit", submit);
    $("#ask-cancel").addEventListener("click", cancel);
  });
}

async function load({ append = false } = {}) {
  const before = append && visits.length ? visits.at(-1).time : undefined;
  const result = await api.timeline({ query, before });
  visits = append ? [...visits, ...(result?.visits ?? [])] : result?.visits ?? [];
  more = Boolean(result?.more);
  render();
}

async function loadClosed() {
  closed = (await api.state())?.closed ?? [];
  renderFilters();
  if (view === "closed") render();
}

function renderFilters() {
  const entry = (key, label, count = "") => el("button", {
    type: "button", class: view === key ? "selected" : "",
    onclick: () => { view = key; selected.clear(); render(); }
  }, el("span", { class: "label" }, label), el("span", { class: "count" }, String(count)));
  $("#filters").replaceChildren(entry("all", "All history"), entry("closed", "Recently closed", closed.length || ""));
}

function visitRow(visit) {
  const open = event => {
    event.preventDefault();
    void api.open(visit.url, event.ctrlKey || event.metaKey || event.button === 1);
  };
  const key = visit.url;
  const checkbox = el("input", {
    type: "checkbox", checked: selected.has(key), ariaLabel: `Select ${visit.title || visit.url}`,
    onchange: () => {
      if (checkbox.checked) selected.add(key); else selected.delete(key);
      row.classList.toggle("selected", checkbox.checked);
      renderSelection();
    }
  });
  const row = el("div", { class: `visit${selected.has(key) ? " selected" : ""}` },
    checkbox,
    el("time", {}, new Date(visit.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })),
    el("span", { class: "letter" }, (hostOf(visit.url)[0] ?? "?").toUpperCase()),
    el("span", { class: "page", title: visit.url },
      el("a", { href: visit.url, onclick: open, onauxclick: event => { if (event.button === 1) open(event); } }, visit.title || visit.url),
      el("small", {}, visit.host)),
    el("span", { class: "actions" },
      el("button", { type: "button", title: "Show only this site", onclick: () => { query = visit.host; $("#search").value = visit.host; void load(); } }, "More from site"),
      el("button", { type: "button", onclick: () => forgetSite(visit.host) }, "Forget site"),
      el("button", { type: "button", title: "Remove from history", ariaLabel: "Remove from history", onclick: () => removeUrls([visit.url]) }, "×")));
  return row;
}

function closedRow(tab) {
  return el("div", { class: "visit" },
    el("span"),
    el("time", {}, new Date(tab.closedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })),
    el("span", { class: "letter" }, (hostOf(tab.url)[0] ?? "?").toUpperCase()),
    el("span", { class: "page", title: tab.url },
      el("a", { href: tab.url, onclick: event => { event.preventDefault(); void api.reopenClosed(tab.index).then(loadClosed); } }, tab.title || tab.url),
      el("small", {}, hostOf(tab.url))),
    el("span", { class: "actions" }, el("button", { type: "button", onclick: () => void api.reopenClosed(tab.index).then(loadClosed) }, "Reopen")));
}

function render() {
  renderFilters();
  const timeline = $("#timeline");
  const empty = $("#empty");
  if (view === "closed") {
    timeline.replaceChildren(...closed.map(closedRow));
    empty.hidden = closed.length > 0;
    empty.textContent = "No tabs closed since Squelch started.";
    $("#load-more").hidden = true;
    $("#summary").textContent = "";
    renderSelection();
    return;
  }
  const nodes = [];
  let lastDay = "";
  for (const visit of visits) {
    const label = dayLabel(visit.time);
    if (label !== lastDay) {
      nodes.push(el("h2", { class: "day" }, label));
      lastDay = label;
    }
    nodes.push(visitRow(visit));
  }
  timeline.replaceChildren(...nodes);
  empty.hidden = visits.length > 0;
  empty.textContent = query ? "No history matches your search." : "No browsing history yet.";
  $("#load-more").hidden = !more;
  $("#summary").textContent = visits.length ? `${visits.length}${more ? "+" : ""} visits${query ? ` matching “${query}”` : ""}` : "";
  renderSelection();
}

function renderSelection() {
  const count = view === "closed" ? 0 : selected.size;
  $("#selection-label").textContent = count ? `${count} page${count === 1 ? "" : "s"} selected` : "No pages selected";
  $("#open-selected").disabled = !count;
  $("#delete-selected").disabled = !count;
}

async function removeUrls(urls) {
  const result = await api.remove(urls);
  if (!result?.ok) return toast(result?.error ?? "That didn't work.");
  for (const url of urls) selected.delete(url);
  toast(`Removed ${result.removed} page${result.removed === 1 ? "" : "s"} from history`);
  await load();
}

async function forgetSite(host) {
  const sure = await ask(`Forget ${host}?`, "Removes every page from this site and its subdomains from history, Continue watching and recently closed tabs, and deletes its cookies and saved site data. You'll be signed out of it.", "Forget");
  if (!sure) return;
  const result = await api.forgetSite(host);
  if (!result?.ok) return toast(result?.error ?? "That didn't work.");
  toast(`Forgot ${host}: ${result.removed} page${result.removed === 1 ? "" : "s"} removed`);
  if (query === host) { query = ""; $("#search").value = ""; }
  await load();
}

/* Clear browsing data */
function openClear() {
  clearModal.open();
  $("#clear-status").hidden = true;
  $("#clear-range").focus();
}
$("#open-clear").addEventListener("click", openClear);
$("#clear-cancel").addEventListener("click", () => { clearModal.close(); });
$("#clear form").addEventListener("submit", async event => {
  event.preventDefault();
  const options = {
    range: $("#clear-range").value,
    history: $("#clear-history").checked,
    downloads: $("#clear-downloads").checked,
    cookies: $("#clear-cookies").checked,
    cache: $("#clear-cache").checked
  };
  if (!options.history && !options.downloads && !options.cookies && !options.cache) return;
  const result = await api.clear(options);
  if (!result?.ok) {
    $("#clear-status").textContent = result?.error ?? "That didn't work.";
    $("#clear-status").hidden = false;
    return;
  }
  clearModal.close();
  toast(options.history ? `Cleared ${result.removed} visit${result.removed === 1 ? "" : "s"} and the other data you chose` : "Cleared");
  selected.clear();
  await load();
});

$("#search").addEventListener("input", event => {
  query = event.target.value.trim();
  if (view !== "all") view = "all";
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void load(), 150);
});
let searchTimer = null;
$("#load-more").addEventListener("click", () => void load({ append: true }));
$("#open-selected").addEventListener("click", () => {
  for (const url of [...selected].slice(0, 30)) void api.open(url, true);
});
$("#delete-selected").addEventListener("click", () => void removeUrls([...selected]));

document.addEventListener("keydown", event => {
  if (document.querySelector(".overlay:not([hidden])")) return;
  const typing = event.target.closest?.("input[type=search], select");
  if (event.key === "Escape") {
    if (query) { query = ""; $("#search").value = ""; void load(); }
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
    event.preventDefault();
    $("#search").focus();
  } else if (!typing && event.key === "Delete" && selected.size) {
    void removeUrls([...selected]);
  }
});
window.addEventListener("focus", () => { void loadClosed(); if (view === "all" && !selected.size) void load(); });
api.onShowClear?.(openClear);

await loadClosed();
await load();
