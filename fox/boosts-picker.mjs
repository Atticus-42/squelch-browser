import { selectorFor } from "./boosts.mjs";

// One selection per call. The owner persists it, applies the sheet, then resumes picking.
function pickElement(selectorFor) {
  window.__foxStopZap?.();
  return new Promise(resolve => {
    const host = document.createElement("fox-zap-picker");
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important";
    const shadow = host.attachShadow({ mode: "closed" });
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;box-sizing:border-box;border:3px solid #0078d4;background:#0078d422;pointer-events:none";
    const label = document.createElement("div");
    label.setAttribute("role", "status");
    label.style.cssText = "position:fixed;left:12px;top:12px;background:#161616;color:#fff;padding:10px;border:2px solid #80caff;border-radius:8px;font:14px/1.4 system-ui;max-width:calc(100vw - 48px)";
    const hint = "Zap: click to hide · Tab to select · Enter to hide · Esc to stop";
    label.textContent = hint;
    shadow.append(box, label);
    document.documentElement.append(host);
    let target = null;
    const eligible = node => node?.nodeType === 1 && !["HTML", "BODY", "SCRIPT", "STYLE", "LINK"].includes(node.tagName) && !node.closest("fox-zap-picker, fox-page-tools");
    const outline = node => {
      target = eligible(node) ? node : null;
      box.hidden = !target;
      if (!target) { label.textContent = hint; return; }
      const rect = target.getBoundingClientRect();
      Object.assign(box.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      label.textContent = `${target.localName} · ${Math.round(rect.width)} × ${Math.round(rect.height)} px · ${hint}`;
    };
    const stop = value => {
      host.remove();
      for (const [type, fn] of listeners) window.removeEventListener(type, fn, true);
      delete window.__foxStopZap;
      resolve(value || "");
    };
    const move = event => { event.stopImmediatePropagation(); outline(event.target); };
    const click = event => {
      event.preventDefault(); event.stopImmediatePropagation();
      if (eligible(event.target)) stop(selectorFor(event.target));
    };
    const block = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    const key = event => {
      event.stopImmediatePropagation();
      if (!["Escape", "Tab", "Enter", " "].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Escape") return stop("");
      if (event.key === "Tab") {
        const nodes = [...document.querySelectorAll("body *")].filter(node => eligible(node) && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
        const at = nodes.indexOf(target);
        const next = nodes[(at + (event.shiftKey ? -1 : 1) + nodes.length) % nodes.length];
        next?.scrollIntoView({ block: "nearest", behavior: "instant" });
        outline(next);
      } else if (target) stop(selectorFor(target));
    };
    const refresh = () => outline(target);
    const listeners = [["pointermove", move], ["click", click], ["pointerdown", block], ["pointerup", block], ["keydown", key], ["scroll", refresh], ["resize", refresh]];
    for (const [type, fn] of listeners) window.addEventListener(type, fn, true);
    window.__foxStopZap = () => stop("");
    box.hidden = true;
  });
}

export const ZAP_SCRIPT = `(${pickElement})(${selectorFor})`;
export const STOP_ZAP_SCRIPT = "window.__foxStopZap?.()";
