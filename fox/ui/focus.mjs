const bridge = globalThis.foxFocusPage;
const token = location.hash.slice(1);
const $ = selector => document.querySelector(selector);
async function render() {
  const info = await bridge?.details(token).catch(() => null);
  if (!info) {
    $("#heading").textContent = "This focus page has expired";
    $("#remaining").textContent = "Open a new tab to continue.";
    $("#back").hidden = true;
    $("#allow").hidden = true;
    $("#continue").hidden = true;
    return;
  }
  document.body.classList.toggle("private", info.private);
  $("#site").textContent = info.site;
  const focusing = info.running && info.kind === "focus" && info.held;
  $("#remaining").textContent = focusing ? `Back to focus: ${info.minutesLeft} min left` : "Your focus session has ended. Take a breath.";
  $("#allow").hidden = !focusing || !info.canAllow;
  $("#continue").hidden = focusing;
  $("#note").textContent = focusing && !info.canAllow
    ? "Your five-minute allowance for this site has been used. This page can wait."
    : "This page can wait. Your attention is yours.";
}
$("#back").addEventListener("click", () => bridge.back(token));
$("#allow").addEventListener("click", async () => { await bridge.allow(token); await render(); });
$("#continue").addEventListener("click", () => bridge.continue(token));
await render();
setInterval(render, 1000);
