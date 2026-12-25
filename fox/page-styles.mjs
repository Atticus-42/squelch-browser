// Which hiding styles each open document already has. Styles are attached to a document, so a new page
// needs all of them, and a page that opened before its filter lists were ready needs the missing ones.
//   sheetsFor(url): { name: css } for a page, empty values for the ones that don't apply (async)
export function createPageStyles({ sheetsFor }) {
  const documents = new WeakMap(); // webContents -> names of the sheets its current document has

  async function add(contents, url, have) {
    if (contents.isDestroyed() || !/^https?:/u.test(url)) return;
    const sheets = await sheetsFor(url);
    // The tab may have moved on while the settings were read; its new page is handled by its own call.
    if (contents.isDestroyed() || documents.get(contents) !== have) return;
    for (const [name, css] of Object.entries(sheets)) {
      if (!css || have.has(name)) continue;
      have.add(name);
      await contents.insertCSS(css, { cssOrigin: "user" }).catch(() => {});
      if (contents.isDestroyed() || documents.get(contents) !== have) return;
    }
  }

  return {
    // The tab shows a new document.
    navigated(contents, url) {
      const have = new Set();
      documents.set(contents, have);
      return add(contents, url, have);
    },
    // More lists are ready: a page that is already open gets only what it doesn't have yet.
    async refresh(contents) {
      const have = documents.get(contents);
      if (have && !contents.isDestroyed()) await add(contents, contents.getURL(), have);
    }
  };
}
