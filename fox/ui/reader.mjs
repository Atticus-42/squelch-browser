import { sanitizeArticleHtml } from "./reader-sanitize.mjs";

const $ = selector => document.querySelector(selector);
const prefs = (() => {
  try { return JSON.parse(localStorage.getItem("fox-reader") ?? "{}"); } catch { return {}; }
})();

function applyPrefs() {
  const size = Math.min(Math.max(Number(prefs.size) || 19, 14), 28);
  const theme = ["dark", "sepia", "light"].includes(prefs.theme) ? prefs.theme : "dark";
  document.documentElement.style.setProperty("--size", `${size}px`);
  document.body.className = `theme-${theme}`;
  $("#theme").value = theme;
  try { localStorage.setItem("fox-reader", JSON.stringify({ size, theme })); } catch { /* storage unavailable */ }
  prefs.size = size;
  prefs.theme = theme;
}

$("#smaller").addEventListener("click", () => { prefs.size = (prefs.size ?? 19) - 1; applyPrefs(); });
$("#larger").addEventListener("click", () => { prefs.size = (prefs.size ?? 19) + 1; applyPrefs(); });
$("#theme").addEventListener("change", event => { prefs.theme = event.target.value; applyPrefs(); });
$("#exit").addEventListener("click", () => history.back());
applyPrefs();

const article = await globalThis.foxReader?.load(location.hash.slice(1)).catch(() => null);
if (!article) {
  $("#title").textContent = "This article is no longer available";
  $("#content").textContent = "Go back to the page and open reader view again.";
} else {
  document.title = article.title || "Reader view";
  $("#title").textContent = article.title || "";
  $("#byline").textContent = article.byline || "";
  const minutes = Math.max(1, Math.round((article.length || 0) / 5 / 230));
  let site = article.siteName || "";
  try { site ||= new URL(article.url).hostname.replace(/^www\./u, ""); } catch { /* no URL */ }
  $("#meta").textContent = `${site}${site ? " · " : ""}${minutes} min read`;
  const body = sanitizeArticleHtml(article.content);
  $("#content").replaceChildren(...[...body.childNodes].map(node => document.importNode(node, true)));
}
