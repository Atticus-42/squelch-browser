// Scripts run in an isolated world to save and restore what a person had on a page:
// scroll position and edited form fields (never passwords, hidden, or file inputs).

export const CAPTURE_SNAPSHOT = `(() => {
  const skip = new Set(["password", "hidden", "file", "submit", "button", "image", "reset"]);
  const fields = [...document.querySelectorAll("input, textarea, select")].slice(0, 500).map((element, index) => {
    const type = (element.type || "").toLowerCase();
    if (skip.has(type)) return null;
    let value;
    let changed;
    if (type === "checkbox" || type === "radio") {
      value = element.checked;
      changed = element.checked !== element.defaultChecked;
    } else if (element.tagName === "SELECT") {
      value = element.value;
      changed = [...element.options].some(option => option.selected !== option.defaultSelected);
    } else {
      value = String(element.value).slice(0, 100000);
      changed = element.value !== element.defaultValue;
    }
    return changed ? { index, tag: element.tagName, name: element.name || "", id: element.id || "", type, value } : null;
  }).filter(Boolean);
  return { x: Math.round(scrollX), y: Math.round(scrollY), fields };
})()`;

export function restoreSnapshotScript(snapshot) {
  return `((snapshot) => {
  const all = [...document.querySelectorAll("input, textarea, select")];
  for (const field of snapshot.fields) {
    const element = all[field.index];
    if (!element || element.tagName !== field.tag || (element.name || "") !== field.name || (element.id || "") !== field.id) continue;
    if (field.type === "checkbox" || field.type === "radio") element.checked = field.value;
    else {
      // The native setter lets framework-managed inputs (React and others) notice the change.
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set;
      if (setter) setter.call(element, field.value);
      else element.value = field.value;
    }
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const scroll = () => window.scrollTo(snapshot.x, snapshot.y);
  scroll();
  setTimeout(scroll, 400);
  setTimeout(scroll, 1200);
  return true;
})(${JSON.stringify(snapshot)})`;
}

export function isSnapshot(value) {
  return Boolean(value) && Number.isFinite(value.x) && Number.isFinite(value.y) && Array.isArray(value.fields);
}
