const api = window.foxArchive;
const $ = selector => document.querySelector(selector);
let items = [];
let workspaces = [];
let busy = false;
const dayKey = time => new Date(time).toDateString();
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(label, run, name = label) {
  const node = el("button", "", label);
  node.type = "button";
  node.setAttribute("aria-label", name);
  node.disabled = busy;
  node.addEventListener("click", run);
  return node;
}
const workspaceName = item => workspaces.find(workspace => workspace.id === item.workspaceId)?.name ?? item.workspaceId;
async function load() {
  const result = await api.list();
  if (!result?.ok) { $("#status").textContent = result?.error ?? "Couldn't read archived tabs."; return; }
  items = result.items;
  workspaces = result.workspaces ?? [];
  if (!busy) render();
}
async function act(run, message) {
  if (busy) return;
  busy = true;
  for (const node of document.querySelectorAll("#timeline button")) node.disabled = true;
  try {
    const result = await run();
    $("#status").textContent = result?.ok ? message : result?.error ?? "Couldn't update archived tabs.";
  } catch { $("#status").textContent = "Couldn't update archived tabs."; }
  finally { busy = false; await load(); $("#search").focus(); }
}
function render() {
  const words = $("#search").value.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const visible = items.filter(item => words.every(word => `${item.title} ${item.url} ${workspaceName(item)} ${item.groupName}`.toLocaleLowerCase().includes(word)));
  const groups = new Map();
  for (const item of visible) {
    const key = dayKey(item.archivedAt);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const sections = [...groups].map(([key, entries]) => {
    const section = el("section", "archive-day");
    const date = new Date(entries[0].archivedAt);
    const label = key === dayKey(Date.now()) ? "Today" : date.toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
    const header = el("header");
    header.append(el("h2", "", label), button("Restore all from this day", () => void act(
      () => api.restore(items.filter(item => dayKey(item.archivedAt) === key).map(item => item.id)), "Tabs restored."), `Restore all tabs archived ${label}`));
    section.append(header);
    for (const item of entries) {
      const title = item.title || item.url;
      const row = el("div", "visit");
      row.dataset.id = item.id;
      let icon = el("span", "letter", new URL(item.url).hostname[0]?.toUpperCase() || "•");
      // Remote favicon addresses are retained as metadata, but never fetched by this page.
      if (/^data:image\/(png|jpeg|webp|gif);base64,/iu.test(item.favicon)) {
        icon = el("img"); icon.src = item.favicon; icon.alt = "";
      }
      const page = el("div", "page");
      const restore = () => void act(() => api.restore([item.id]), "Tab restored.");
      const open = button(title, restore, `Restore ${title}`);
      open.title = item.url;
      page.append(open, el("small", "", [item.url, workspaceName(item), item.groupName].filter(Boolean).join(" · ")));
      const actions = el("div", "actions");
      actions.append(button("Restore", restore, `Restore ${title}`), button("Delete", () => void act(() => api.remove([item.id]), "Archived tab deleted."), `Delete ${title}`));
      row.append(icon, page, actions);
      section.append(row);
    }
    return section;
  });
  $("#timeline").replaceChildren(...sections);
  $("#summary").textContent = `${visible.length} of ${items.length} tabs`;
  $("#empty").hidden = visible.length > 0;
  $("#empty").textContent = words.length ? "No archived tabs match your search." : "No archived tabs yet.";
}
$("#search").addEventListener("input", render);
api.onChanged(() => void load());
window.addEventListener("focus", () => void load());
await load();
