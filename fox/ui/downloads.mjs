import { createModal } from "./internal-modal.mjs";

const api = window.foxDownloads;
const $ = selector => document.querySelector(selector);
const batchModal = createModal($("#batch"), { cancel: "#batch-cancel", initialFocus: "#batch-filter", fallbackFocus: "#add-url" });
let state = { list: [], settings: {}, afterAll: "nothing", speedLimits: [0], afterActions: ["nothing"] };
let filter = "all";

const STATUS_FILTERS = [["all", "All"], ["active", "Downloading"], ["queued", "Queued"], ["paused", "Paused"], ["completed", "Completed"], ["failed", "Failed"], ["expired", "Link expired"]];
const TYPE_FILTERS = ["Videos", "Music", "Documents", "Compressed", "Programs", "Images", "Other"];
const AFTER_LABELS = { nothing: "Do nothing", close: "Close Squelch", sleep: "Put the PC to sleep", shutdown: "Shut down the PC" };

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** power).toFixed(power ? 1 : 0)} ${units[power]}`;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

const isActive = item => item.state === "downloading" || item.state === "starting";
function matchesFilter(item) {
  if (filter === "all") return true;
  if (filter === "active") return isActive(item);
  if (filter === "queued") return item.state === "queued";
  if (filter === "paused") return item.state === "paused";
  if (filter === "completed") return item.state === "completed";
  if (filter === "failed") return item.state === "failed" || item.state === "cancelled";
  if (filter === "expired") return item.expired === true && item.state === "failed";
  return item.category === filter;
}

function statusText(item) {
  if (item.state === "queued") return item.held ? "Waiting for queue" : "Queued";
  if (item.state === "starting") return "Connecting…";
  if (item.state === "downloading") return item.kind === "hls" ? "Downloading stream" : `${item.connections || 1} connection${item.connections === 1 ? "" : "s"}`;
  if (item.expired && item.state === "failed") return item.waitingForAddress ? "Link expired · waiting for the new address" : "Link expired";
  if (item.state === "failed") return item.error ? `Failed: ${item.error}` : "Failed";
  return { paused: "Paused", completed: "Completed", cancelled: "Cancelled" }[item.state] ?? item.state;
}

function button(label, onClick) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", onClick);
  return element;
}

function renderFilters() {
  const count = key => state.list.filter(item => {
    const saved = filter;
    filter = key;
    const hit = matchesFilter(item);
    filter = saved;
    return hit;
  }).length;
  const entries = [...STATUS_FILTERS, null, ...TYPE_FILTERS.map(name => [name, name])];
  $("#filters").replaceChildren(...entries.map(entry => {
    if (!entry) return document.createElement("hr");
    const [key, label] = entry;
    const element = document.createElement("button");
    element.type = "button";
    element.className = filter === key ? "selected" : "";
    element.innerHTML = "<span></span><span class=\"count\"></span>";
    element.firstChild.textContent = label;
    element.lastChild.textContent = String(count(key));
    element.addEventListener("click", () => { filter = key; render(); });
    return element;
  }));
}

function renderRows() {
  const items = state.list.filter(matchesFilter);
  $("#empty").hidden = items.length > 0;
  $("#empty").textContent = state.list.length ? "No downloads match this filter. Choose another filter to see your downloads." : "Nothing here yet. Paste a link above, drop one onto this window, or right-click a page and choose \"Download all links\".";
  $("#rows").replaceChildren(...items.map(item => {
    const row = document.createElement("tr");
    const name = document.createElement("td");
    name.className = "name";
    name.textContent = item.fileName;
    name.title = `${item.savePath ?? ""}\n${item.url}`;
    const source = document.createElement("small");
    try { source.textContent = new URL(item.url).hostname; } catch { source.textContent = ""; }
    name.append(source);
    const size = document.createElement("td");
    size.textContent = item.total > 0 ? formatBytes(item.total) : item.state === "completed" ? formatBytes(item.received) : "—";
    const progress = document.createElement("td");
    const track = document.createElement("div");
    track.className = "bar-track";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-label", `Download progress for ${item.fileName}`);
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    const fill = document.createElement("div");
    fill.className = `bar-fill${item.state === "completed" ? " done" : item.state === "failed" ? " bad" : ""}`;
    const fraction = item.state === "completed" ? 1 : item.total > 0 ? item.received / item.total : 0;
    if (item.total > 0 || item.state === "completed") track.setAttribute("aria-valuenow", String(Math.floor(Math.min(1, Math.max(0, fraction)) * 100)));
    fill.style.setProperty("--progress", String(Math.min(1, fraction)));
    track.append(fill);
    progress.append(track);
    progress.title = item.total > 0 ? `${formatBytes(item.received)} of ${formatBytes(item.total)} (${Math.floor(fraction * 100)}%)` : formatBytes(item.received);
    const speed = document.createElement("td");
    speed.textContent = isActive(item) && item.speed ? `${formatBytes(item.speed)}/s` : "—";
    const eta = document.createElement("td");
    eta.textContent = isActive(item) ? formatTime(item.eta) : "—";
    const status = document.createElement("td");
    status.className = `status ${item.expired && item.state === "failed" ? "expired" : item.state}`;
    status.textContent = statusText(item);
    if (item.expired && item.state === "failed") {
      row.classList.add("expired");
      status.title = item.waitingForAddress
        ? "Start this download again from the page you got it from, within 5 minutes. Squelch will use the new address and continue from where it stopped."
        : `The server refused the old address${item.httpStatus ? ` (error ${item.httpStatus})` : ""}. Choose Refresh address to give this download a new one.`;
    }
    const actions = document.createElement("td");
    actions.className = "actions";
    if (item.state === "completed") {
      actions.append(button("Open", () => api.open(item.id)), button("Folder", () => api.show(item.id)));
    } else if (isActive(item)) {
      actions.append(button("Pause", () => api.act(item.id, "pause")), button("Cancel", () => api.act(item.id, "cancel")));
    } else if (item.state === "queued") {
      if (item.held) actions.append(button("Start", () => api.act(item.id, "resume")));
      actions.append(button("Pause", () => api.act(item.id, "pause")), button("Cancel", () => api.act(item.id, "cancel")));
    } else if (item.state === "paused") {
      actions.append(button("Resume", () => api.act(item.id, "resume")), button("Cancel", () => api.act(item.id, "cancel")));
    } else if (item.expired && item.state === "failed") {
      const refresh = button("Refresh address", () => api.refresh(item.id));
      refresh.classList.add("primary");
      refresh.setAttribute("aria-label", `Refresh address for ${item.fileName}`);
      actions.append(refresh, button("Retry", () => api.act(item.id, "retry")));
    } else {
      actions.append(button("Retry", () => api.act(item.id, "retry")));
    }
    actions.append(button("Copy link", () => api.copyLink(item.id)));
    if (!isActive(item)) actions.append(button("×", () => api.act(item.id, "remove")));
    row.append(name, size, progress, speed, eta, status, actions);
    return row;
  }));
}

function fillSelect(select, values, label, current) {
  select.replaceChildren(...values.map(value => Object.assign(document.createElement("option"), { value: String(value), textContent: label(value) })));
  select.value = String(current);
}

function renderOptions() {
  const settings = state.settings;
  fillSelect($("#speed-limit"), state.speedLimits ?? [0], kb => (kb ? (kb >= 1024 ? `${kb / 1024} MB/s` : `${kb} KB/s`) : "Unlimited"), settings.speedLimitKb ?? 0);
  fillSelect($("#connections"), [1, 2, 4, 6, 8, 12, 16], value => String(value), settings.connections ?? 8);
  fillSelect($("#max-concurrent"), [1, 2, 3, 4, 5, 6, 8], value => String(value), settings.maxConcurrent ?? 3);
  fillSelect($("#after-all"), state.afterActions ?? ["nothing"], value => AFTER_LABELS[value] ?? value, state.afterAll ?? "nothing");
  $("#schedule-enabled").checked = Boolean(settings.scheduleEnabled);
  if (document.activeElement !== $("#schedule-time")) $("#schedule-time").value = settings.scheduleTime ?? "02:00";
  $("#sort-by-type").checked = Boolean(settings.sortByType);
  $("#take-over").checked = settings.takeOverBrowserDownloads !== false;
  $("#clipboard").checked = Boolean(settings.clipboard);
  $("#site-folders").replaceChildren(...(settings.siteFolders ?? []).map(rule => {
    const item = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = `${rule.site} → ${rule.folder}`;
    item.append(text, button("Remove", () => api.configure({ siteFolders: settings.siteFolders.filter(other => other !== rule) })));
    return item;
  }));
}

function render() {
  renderFilters();
  renderRows();
  renderOptions();
}

function apply(next) {
  if (!next) return;
  state = { ...state, ...next };
  render();
}

/* Adding links */
async function addFromInput(held) {
  const input = $("#add-url");
  const url = input.value.trim();
  if (!url) return;
  const added = await api.addUrl(url, held);
  if (added) input.value = "";
  else input.select();
}
$("#add-form").addEventListener("submit", event => { event.preventDefault(); void addFromInput(false); });
$("#add-later").addEventListener("click", () => void addFromInput(true));
document.addEventListener("dragover", event => { event.preventDefault(); document.body.classList.add("dragging"); });
document.addEventListener("dragleave", () => document.body.classList.remove("dragging"));
document.addEventListener("drop", event => {
  event.preventDefault();
  document.body.classList.remove("dragging");
  const text = event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain");
  const urls = text.split(/\s+/u).filter(line => /^https?:\/\//iu.test(line));
  if (urls.length) void api.addMany(urls);
});

/* Controls */
$("#resume-all").addEventListener("click", () => api.bulk("resume-all"));
$("#pause-all").addEventListener("click", () => api.bulk("pause-all"));
$("#start-queue").addEventListener("click", () => api.bulk("start-queue"));
$("#clear-finished").addEventListener("click", () => api.bulk("clear-finished"));
$("#open-folder").addEventListener("click", () => api.openFolder());
$("#speed-limit").addEventListener("change", event => api.configure({ speedLimitKb: Number(event.target.value) }));
$("#connections").addEventListener("change", event => api.configure({ connections: Number(event.target.value) }));
$("#max-concurrent").addEventListener("change", event => api.configure({ maxConcurrent: Number(event.target.value) }));
$("#after-all").addEventListener("change", event => api.setAfterAll(event.target.value));
$("#schedule-enabled").addEventListener("change", event => api.configure({ scheduleEnabled: event.target.checked }));
$("#schedule-time").addEventListener("change", event => api.configure({ scheduleTime: event.target.value }));
$("#sort-by-type").addEventListener("change", event => api.configure({ sortByType: event.target.checked }));
$("#take-over").addEventListener("change", event => api.configure({ takeOverBrowserDownloads: event.target.checked }));
$("#clipboard").addEventListener("change", event => api.configure({ clipboard: event.target.checked }));
$("#toggle-options").addEventListener("click", event => {
  const options = $("#options");
  options.hidden = !options.hidden;
  event.target.setAttribute("aria-expanded", String(!options.hidden));
});
$("#add-rule").addEventListener("click", async () => {
  const site = $("#rule-site").value.trim().toLowerCase().replace(/^https?:\/\//u, "").replace(/\/.*$/u, "").replace(/^www\./u, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/u.test(site)) return $("#rule-site").focus();
  const folder = await api.chooseFolder();
  if (!folder) return;
  await api.configure({ siteFolders: [...(state.settings.siteFolders ?? []).filter(rule => rule.site !== site), { site, folder }] });
  $("#rule-site").value = "";
});

/* Batch: download links from a page */
let batch = null;
let batchTypes = new Set();
function batchVisible() {
  const words = $("#batch-filter").value.toLowerCase().split(/\s+/u).filter(Boolean);
  return batch.links.filter(link => batchTypes.has(link.category) && words.every(word => `${link.name} ${link.text} ${link.url}`.toLowerCase().includes(word)));
}
function renderBatch() {
  const categories = [...new Set(batch.links.map(link => link.category))];
  $("#batch-types").replaceChildren(...categories.map(category => {
    const chip = button(`${category} (${batch.links.filter(link => link.category === category).length})`, () => {
      if (batchTypes.has(category)) batchTypes.delete(category);
      else batchTypes.add(category);
      renderBatch();
    });
    chip.className = batchTypes.has(category) ? "on" : "";
    chip.setAttribute("aria-pressed", String(batchTypes.has(category)));
    return chip;
  }));
  const visible = batchVisible();
  $("#batch-list").replaceChildren(...visible.map(link => {
    const item = document.createElement("li");
    const label = document.createElement("label");
    const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: link.selected !== false });
    box.addEventListener("change", () => { link.selected = box.checked; updateBatchCount(); });
    const type = document.createElement("span");
    type.className = "type";
    type.textContent = link.category;
    const what = document.createElement("span");
    what.className = "what";
    what.textContent = link.name;
    what.title = link.url;
    if (link.text && link.text !== link.name) {
      const text = document.createElement("small");
      text.textContent = link.text;
      what.append(text);
    }
    label.append(box, type, what);
    item.append(label);
    return item;
  }));
  $("#batch-empty").hidden = visible.length > 0;
  $("#batch-empty").textContent = batch.links.length ? "No links match these filters. Try another name or file type." : "No downloadable links were found on this page.";
  updateBatchCount();
}
function selectedBatchUrls() {
  return batchVisible().filter(link => link.selected !== false).map(link => link.url);
}
function updateBatchCount() {
  const visible = batchVisible();
  const count = selectedBatchUrls().length;
  $("#batch-all").checked = visible.length > 0 && count === visible.length;
  $("#batch-all").indeterminate = count > 0 && count < visible.length;
  $("#batch-all").disabled = !visible.length;
  $("#batch-count").textContent = `${count} selected`;
  $("#batch-download").disabled = $("#batch-later").disabled = count === 0;
}
async function finishBatch(held) {
  const urls = selectedBatchUrls();
  if (urls.length) await api.addMany(urls, { held, partition: batch.partition, referrer: batch.pageUrl });
  batchModal.close();
  batch = null;
}
$("#batch-filter").addEventListener("input", renderBatch);
$("#batch-all").addEventListener("change", event => {
  for (const link of batchVisible()) link.selected = event.target.checked;
  renderBatch();
});
$("#batch-cancel").addEventListener("click", () => { batchModal.close(); batch = null; });
$("#batch-download").addEventListener("click", () => void finishBatch(false));
$("#batch-later").addEventListener("click", () => void finishBatch(true));
api.onBatch(next => {
  batch = { ...next, links: next.links.map(link => ({ ...link, selected: false })) };
  // Start with the file types people usually want; pages and images are one click away.
  const fileTypes = ["Videos", "Music", "Documents", "Compressed", "Programs", "Other"].filter(type => batch.links.some(link => link.category === type));
  batchTypes = new Set(fileTypes.length ? fileTypes : batch.links.map(link => link.category));
  for (const link of batch.links) link.selected = batchTypes.has(link.category);
  $("#batch-page").textContent = `${next.pageTitle || next.pageUrl} — ${batch.links.length} links found`;
  $("#batch-filter").value = "";
  $("#batch-all").checked = true;
  batchModal.open();
  renderBatch();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("#batch").hidden) { batchModal.close(); batch = null; }
});

api.onState(apply);
apply(await api.getState());
