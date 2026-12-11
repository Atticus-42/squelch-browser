// Recently visited sites arrive in the URL hash from the main process; this page has no other data source.
function readRecent() {
  try {
    const data = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    return (Array.isArray(data?.recent) ? data.recent : []).filter(item => {
      try { return ["http:", "https:"].includes(new URL(item.url).protocol); } catch { return false; }
    }).slice(0, 100);
  } catch {
    return [];
  }
}

function tick() {
  const now = new Date();
  document.querySelector("#clock").textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const hour = now.getHours();
  document.querySelector("#greeting").textContent =
    `${hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"} · ${now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}`;
}

const recent = readRecent();
const form = document.querySelector("#search");
const input = form.querySelector("input");
const list = document.querySelector("#suggestions");
let matches = [];
let selected = -1;

function shortUrl(url) {
  return url.replace(/^https?:\/\/(www\.)?/u, "").replace(/\/$/u, "");
}

function render() {
  list.hidden = !matches.length;
  input.setAttribute("aria-expanded", String(matches.length > 0));
  if (selected >= 0 && matches[selected]) input.setAttribute("aria-activedescendant", `recent-${selected}`);
  else input.removeAttribute("aria-activedescendant");
  list.replaceChildren(...matches.map((item, index) => {
    const row = document.createElement("li");
    row.id = `recent-${index}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(index === selected));
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = item.title || shortUrl(item.url);
    const url = document.createElement("span");
    url.className = "url";
    url.textContent = shortUrl(item.url);
    row.append(title, url);
    row.addEventListener("mousedown", event => {
      event.preventDefault();
      location.href = item.url;
    });
    return row;
  }));
}

input.addEventListener("input", () => {
  const words = input.value.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  matches = words.length
    ? recent.filter(item => words.every(word => `${shortUrl(item.url)} ${item.title}`.toLowerCase().includes(word))).slice(0, 6)
    : [];
  selected = -1;
  render();
});
input.addEventListener("keydown", event => {
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length) {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    selected = (selected + step + matches.length + 1) % (matches.length + 1);
    if (selected === matches.length) selected = -1;
    render();
  } else if (event.key === "Escape") {
    matches = [];
    render();
  }
});
input.addEventListener("blur", () => { matches = []; render(); });
// The search engine chosen in Settings, also passed in the URL hash ("%s" marks the words).
function searchTemplate() {
  try {
    const template = JSON.parse(decodeURIComponent(location.hash.slice(1)))?.search;
    return typeof template === "string" && /^https:\/\/[^\s]+%s/u.test(template) ? template : null;
  } catch {
    return null;
  }
}

form.addEventListener("submit", event => {
  if (selected >= 0 && matches[selected]) {
    event.preventDefault();
    location.href = matches[selected].url;
    return;
  }
  const template = searchTemplate();
  const words = input.value.trim();
  if (template && words) {
    event.preventDefault();
    location.href = template.replace("%s", encodeURIComponent(words));
  }
});

tick();
// No clock updates while the page is hidden; catch up the moment it is shown again.
let clockTimer = null;
function syncClock() {
  if (document.hidden) { clearInterval(clockTimer); clockTimer = null; return; }
  tick();
  clockTimer ??= setInterval(tick, 10_000);
}
document.addEventListener("visibilitychange", syncClock);
syncClock();

// Continue watching: long videos left unfinished arrive in the hash (see watch-progress.mjs); the x
// forgets one through the preload's foxNewTab bridge, and the card goes without reloading the page.
function readWatching() {
  try {
    const data = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    return (Array.isArray(data?.watching) ? data.watching : []).filter(item => {
      try { return ["http:", "https:"].includes(new URL(item.url).protocol) && Number.isFinite(item.position) && Number.isFinite(item.duration) && item.duration > 0; } catch { return false; }
    }).slice(0, 6);
  } catch {
    return [];
  }
}

const watching = document.querySelector("#watching");
const watchingList = document.querySelector("#watching-list");
function watchingCard(item) {
  const host = new URL(item.url).hostname.replace(/^www\./u, "");
  const card = document.createElement("li");
  const link = document.createElement("a");
  link.href = item.url;
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = item.title || host;
  const site = document.createElement("span");
  site.className = "host";
  site.textContent = host;
  const bar = document.createElement("span");
  bar.className = "bar";
  const fill = document.createElement("i");
  fill.style.width = `${Math.round(Math.min(1, Math.max(0, item.position / item.duration)) * 100)}%`;
  bar.append(fill);
  const left = document.createElement("span");
  left.className = "left";
  left.textContent = `${Math.max(1, Math.ceil((item.duration - item.position) / 60))} min left`;
  link.append(title, site, bar, left);
  const forget = document.createElement("button");
  forget.type = "button";
  forget.className = "forget";
  forget.textContent = "×";
  forget.setAttribute("aria-label", `Forget ${item.title || host}`);
  forget.addEventListener("click", async () => {
    if (await window.foxNewTab?.forgetWatching(item.url)) {
      card.remove();
      watching.hidden = !watchingList.children.length;
    }
  });
  card.append(link, forget);
  return card;
}
const watchingItems = readWatching();
if (watching && watchingItems.length) {
  watchingList.replaceChildren(...watchingItems.map(watchingCard));
  watching.hidden = false;
}
