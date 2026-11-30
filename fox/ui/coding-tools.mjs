// The toolbar badge shown while coding tools can control Squelch (Settings > Developer), and the
// bar on a tab an extension is debugging, with Cancel. Kept apart from app.mjs; it listens to the
// same browser state.
const fox = window.foxBrowser;
const badge = document.querySelector("#coding-tools-badge");
const bar = document.querySelector("#debugger-bar");
let activeTabId = null;
let state = {};

// Updates can carry part of the state, like app.mjs's render.
function render(next) {
  state = { ...state, ...next };
  const tools = state?.codingTools ?? {};
  badge.hidden = !tools.remoteControl;
  const label = `Coding tools can control Squelch: any program on this PC can read and control your tabs through port ${tools.port}. Click to change.`;
  badge.title = label;
  badge.setAttribute("aria-label", label);
  activeTabId = state?.activeTabId ?? null;
  const names = (tools.debuggers ?? {})[activeTabId] ?? [];
  bar.hidden = !names.length;
  if (names.length) {
    const who = document.createElement("strong");
    who.textContent = [...new Set(names)].join(", ");
    document.querySelector("#debugger-text").replaceChildren(who, document.createTextNode(names.length > 1 ? " are debugging this browser" : " is debugging this browser"));
  }
}

badge.addEventListener("click", () => fox.openSettings?.("developer"));
document.querySelector("#debugger-cancel").addEventListener("click", () => {
  if (activeTabId) void fox.cancelDebugger?.(activeTabId);
});
fox.onState?.(render);
void fox.getState?.().then(render).catch(() => {});
