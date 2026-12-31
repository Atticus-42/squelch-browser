import { retryDelay } from "../error-pages.mjs";

const $ = selector => document.querySelector(selector);
const details = await globalThis.foxErrorPage?.details(location.hash.slice(1)).catch(() => null);

function show(info) {
  document.title = info.title;
  document.body.className = info.kind;
  $("#title").textContent = info.title;
  $("#message").textContent = info.message;
  $("#address").textContent = info.url;
  $("#hints").replaceChildren(...info.hints.map(text => Object.assign(document.createElement("li"), { textContent: text })));
  if (info.searchUrl) {
    const link = $("#search");
    link.hidden = false;
    link.href = info.searchUrl;
    link.textContent = `Search ${info.searchName ?? "the web"} for “${info.searchTerm}”`;
  }
  if (info.archiveUrl) {
    const archive = $("#archive");
    archive.hidden = false;
    archive.href = info.archiveUrl;
    archive.textContent = "Open an archived copy";
  }
  if (info.canBypass) {
    $("#advanced").hidden = false;
    $("#cert-detail").textContent = info.bypassDetail ?? (info.certificate
      ? `Certificate for ${info.certificate.subject || "unknown"}, issued by ${info.certificate.issuer || "unknown"}. Squelch will remember this exact certificate for ${info.host}.`
      : `Squelch will remember this certificate for ${info.host}.`);
    $("#proceed").textContent = info.proceedLabel ?? `Continue to ${info.host} (unsafe)`;
  }
}

function retry() {
  location.replace(details.url);
}

// Retry only while this tab is on screen, and only once the site answers, so nothing flickers.
let attempt = 0;
let timer = null;
function scheduleRetry() {
  clearTimeout(timer);
  if (!details?.autoRetry || document.visibilityState !== "visible") {
    $("#retry-status").textContent = "";
    return;
  }
  const delay = retryDelay(attempt);
  const due = Date.now() + delay;
  const tick = () => {
    const left = Math.max(0, Math.ceil((due - Date.now()) / 1000));
    $("#retry-status").textContent = navigator.onLine ? `Trying again in ${left}s…` : "Waiting for a connection…";
    if (Date.now() < due) {
      timer = setTimeout(tick, 1000);
      return;
    }
    attempt++;
    fetch(details.url, { mode: "no-cors", cache: "no-store" }).then(retry, scheduleRetry);
  };
  tick();
}

$("#back").hidden = history.length < 2;
$("#back").addEventListener("click", () => history.back());
$("#start").addEventListener("click", () => globalThis.foxErrorPage?.startPage());

if (!details) {
  $("#title").textContent = "This page is no longer available";
  $("#retry").hidden = true;
} else {
  show(details);
  $("#retry").addEventListener("click", retry);
  $("#proceed").addEventListener("click", async () => {
    const accepted = await globalThis.foxErrorPage?.acceptRisk(location.hash.slice(1));
    if (!accepted) $("#cert-detail").textContent = "This warning can no longer be bypassed. Try again.";
  });
  document.addEventListener("visibilitychange", scheduleRetry);
  window.addEventListener("online", () => {
    if (details.autoRetry && document.visibilityState === "visible") retry();
  });
  scheduleRetry();
}
