const { ipcRenderer } = require("electron");

// Squelch's page translator, running beside each web page (not inside it). It tells Squelch what language
// the page seems to be in and, when asked, swaps text for its translation while keeping the page's
// own elements (links, buttons, their handlers) in place, so the page keeps working.
(() => {
  if (!/^https?:$/u.test(location.protocol) || window.top !== window) return;

  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "CODE", "PRE", "SVG", "MATH", "CANVAS", "IFRAME", "OBJECT", "EMBED",
    "INPUT", "SELECT", "OPTION", "KBD", "SAMP", "VAR", "TEMPLATE", "HEAD", "AUDIO", "VIDEO"]);
  const INLINE = new Set(["A", "ABBR", "B", "BDI", "BDO", "BR", "CITE", "DATA", "DFN", "EM", "FONT", "I", "IMG", "LABEL", "MARK", "Q", "S",
    "SMALL", "SPAN", "STRONG", "SUB", "SUP", "TIME", "U", "WBR", "DEL", "INS", "BIG", "TT", "STRIKE", "ACRONYM"]);
  const CHUNK = 40;
  const MAX_HTML = 12_000;

  const skipped = element => SKIP.has(element.tagName) || element.isContentEditable ||
    element.closest('[translate="no"], .notranslate, [contenteditable=""], [contenteditable="true"]');
  const hasText = node => /\p{L}/u.test(node.textContent ?? "");
  const onlyInline = element => [...element.querySelectorAll("*")].every(child => INLINE.has(child.tagName) && !SKIP.has(child.tagName));

  // Blocks whose content is text and inline tags translate as a whole (better sentences);
  // stray text inside mixed containers is translated node by node.
  function collect(root, out) {
    if (root.nodeType === Node.TEXT_NODE) {
      if (hasText(root) && root.parentElement && !skipped(root.parentElement) && !state.done.has(root)) out.push({ node: root });
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE || skipped(root) || state.done.has(root)) return;
    if (!INLINE.has(root.tagName) && onlyInline(root)) {
      if (hasText(root) && root.innerHTML.length <= MAX_HTML) out.push({ element: root });
      else if (hasText(root)) for (const child of root.childNodes) collect(child, out);
      return;
    }
    for (const child of root.childNodes) collect(child, out);
  }

  // Serializes a block with a numbered marker on each inline tag and no other attributes,
  // so the translation can be mapped back onto the original elements.
  function serialize(element) {
    const clone = element.cloneNode(true);
    const originals = [...element.querySelectorAll("*")];
    [...clone.querySelectorAll("*")].forEach((node, index) => {
      for (const name of node.getAttributeNames()) node.removeAttribute(name);
      node.setAttribute("x-fox", String(index));
    });
    return { html: clone.innerHTML, originals };
  }

  function rebuild(element, html, originals) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const convert = node => {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.data);
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const original = originals[Number(node.getAttribute("x-fox"))];
      if (!original) return document.createTextNode(node.textContent);
      original.replaceChildren(...[...node.childNodes].map(convert).filter(Boolean));
      return original;
    };
    element.replaceChildren(...[...template.content.childNodes].map(convert).filter(Boolean));
  }

  const state = { session: null, done: new WeakSet(), restore: [], observer: null, pending: new Set(), timer: null, title: null, applying: false };

  function remember(element) {
    // Keep every original child list so "Show original" can put the exact nodes back.
    state.restore.push([element, [...element.childNodes]]);
    for (const child of element.querySelectorAll("*")) state.restore.push([child, [...child.childNodes]]);
  }

  const inView = item => {
    const target = item.element ?? item.node.parentElement;
    const rect = target?.getBoundingClientRect?.();
    return rect && rect.bottom > 0 && rect.top < innerHeight * 1.5;
  };

  async function translate(items, session) {
    // What's on screen first, then the rest of the page from top to bottom.
    items.sort((a, b) => Number(inView(b)) - Number(inView(a)));
    let done = 0;
    for (let start = 0; start < items.length; start += CHUNK) {
      if (state.session !== session) return;
      const chunk = items.slice(start, start + CHUNK).filter(item => (item.element ?? item.node).isConnected);
      const payload = chunk.map(item => {
        if (item.node) return { text: item.node.data };
        const { html, originals } = serialize(item.element);
        item.originals = originals;
        return { html };
      });
      const results = await ipcRenderer.invoke("fox:translate:batch", { token: session.token, items: payload });
      if (state.session !== session || !Array.isArray(results)) return;
      state.applying = true;
      chunk.forEach((item, index) => {
        const result = results[index];
        if (typeof result !== "string") return;
        if (item.node) {
          if (!item.node.isConnected) return;
          const original = item.node.data;
          state.restore.push([item.node, original]);
          // Keep the spaces around the text so words don't run together.
          item.node.data = `${original.match(/^\s*/u)[0]}${result.trim()}${original.match(/\s*$/u)[0]}`;
          state.done.add(item.node);
        } else {
          if (!item.element.isConnected) return;
          remember(item.element);
          rebuild(item.element, result, item.originals);
          state.done.add(item.element);
          for (const child of item.element.querySelectorAll("*")) state.done.add(child);
          for (const text of textNodes(item.element)) state.done.add(text);
        }
      });
      state.applying = false;
      done += chunk.length;
      ipcRenderer.send("fox:translate:progress", { done, total: items.length, token: session.token });
    }
  }

  function textNodes(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const out = [];
    while (walker.nextNode()) out.push(walker.currentNode);
    return out;
  }

  async function start({ token }) {
    stop();
    const session = { token };
    state.session = session;
    const items = [];
    collect(document.body, items);
    if (document.title && /\p{L}/u.test(document.title)) {
      state.title = document.title;
      ipcRenderer.invoke("fox:translate:batch", { token, items: [{ text: document.title }] }).then(result => {
        if (state.session === session && typeof result?.[0] === "string") document.title = result[0];
      });
    }
    await translate(items, session);
    if (state.session !== session) return;
    ipcRenderer.send("fox:translate:progress", { done: items.length, total: items.length, finished: true, token });
    // Content added later (feeds, "load more", single-page apps) is translated as it appears.
    state.observer = new MutationObserver(records => {
      if (state.applying) return;
      for (const record of records) for (const node of record.addedNodes) state.pending.add(node);
      clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        const nodes = [...state.pending].filter(node => node.isConnected);
        state.pending.clear();
        const more = [];
        for (const node of nodes) collect(node, more);
        if (more.length) void translate(more, session);
      }, 600);
    });
    state.observer.observe(document.body, { childList: true, subtree: true });
  }

  function stop() {
    state.session = null;
    state.observer?.disconnect();
    state.observer = null;
    clearTimeout(state.timer);
    state.pending.clear();
    state.applying = true;
    for (const [target, original] of state.restore.reverse()) {
      if (typeof original === "string") target.data = original;
      else target.replaceChildren(...original);
    }
    state.applying = false;
    state.restore = [];
    state.done = new WeakSet();
    if (state.title !== null) document.title = state.title;
    state.title = null;
  }

  ipcRenderer.on("fox:translate:start", (_event, message) => { void start(message ?? {}); });
  ipcRenderer.on("fox:translate:stop", () => stop());

  // Tell Squelch the page's language once it has settled.
  const report = () => {
    const sample = (document.body?.innerText ?? "").replace(/\s+/gu, " ").trim().slice(0, 4000);
    const declared = document.documentElement.lang || document.querySelector('meta[http-equiv="content-language" i]')?.content || "";
    ipcRenderer.send("fox:translate:page", { declared: declared.slice(0, 35), sample });
  };
  if (document.readyState === "complete") setTimeout(report, 800);
  else addEventListener("load", () => setTimeout(report, 800), { once: true });
})();
