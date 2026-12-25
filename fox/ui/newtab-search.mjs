// The search field on Desk: the engine from Settings, with recently used sites offered while you type.
import { matchRecent, shortUrl } from "./newtab-data.mjs";
import { make } from "./newtab-dom.mjs";

export function searchForm(doc, { recent, search }, go) {
  const list = make(doc, "ul", { id: "suggestions", role: "listbox", "aria-label": "Recent sites", hidden: true });
  const input = make(doc, "input", {
    name: "q", type: "search", role: "combobox", "aria-autocomplete": "list", "aria-controls": "suggestions", "aria-expanded": "false",
    placeholder: "Search the web", "aria-label": "Search the web", autocomplete: "off", spellcheck: "false", "data-key": "search"
  });
  const form = make(doc, "form", { id: "search", action: "https://duckduckgo.com/", method: "get", role: "search" }, input, list);
  let matches = [];
  let selected = -1;
  const render = () => {
    list.hidden = !matches.length;
    input.setAttribute("aria-expanded", String(matches.length > 0));
    if (matches[selected]) input.setAttribute("aria-activedescendant", `recent-${selected}`);
    else input.removeAttribute("aria-activedescendant");
    list.replaceChildren(...matches.map((item, index) => make(doc, "li", {
      id: `recent-${index}`, role: "option", "aria-selected": String(index === selected),
      onmousedown: event => { event.preventDefault(); go(item.url); }
    }, make(doc, "span", { class: "title", dir: "auto", text: item.title || shortUrl(item.url) }), make(doc, "span", { class: "url", text: shortUrl(item.url) }))));
  };
  const close = () => { matches = []; selected = -1; render(); };
  input.addEventListener("input", () => { matches = matchRecent(recent, input.value); selected = -1; render(); });
  input.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return; // these keys belong to the input method
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length) {
      event.preventDefault();
      const stops = matches.length + 1; // the extra stop is the typed text itself
      selected = (selected + 1 + (event.key === "ArrowDown" ? 1 : -1) + stops) % stops - 1;
      render();
    } else if (event.key === "Escape") close();
  });
  input.addEventListener("blur", close);
  form.addEventListener("submit", event => {
    const words = input.value.trim();
    if (matches[selected]) {
      event.preventDefault();
      go(matches[selected].url);
    } else if (!words) event.preventDefault();
    else if (search) {
      event.preventDefault();
      go(search.replace("%s", () => encodeURIComponent(words)));
    }
  });
  return form;
}
