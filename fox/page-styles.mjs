// Which hiding styles each open document has. Styles are attached to a document, so a new page needs all of
// them, a page that opened before its filter lists were ready needs the missing ones, and newer lists replace
// what older ones hid.
//   sheetsFor(url): { name: css } for a page, empty values for the ones that don't apply (async)
import { createHash } from "node:crypto";

// Sheets can be over a megabyte, so a document only remembers which one it has.
const nameOf = css => (css ? createHash("sha1").update(css).digest("base64") : "");

export function createPageStyles({ sheetsFor }) {
  const documents = new WeakMap(); // webContents -> { sheets: name -> { is, key }, work } for its current document

  async function apply(contents, url, page) {
    const current = () => !contents.isDestroyed() && documents.get(contents) === page;
    if (!current() || !/^https?:/u.test(url)) return;
    const sheets = await sheetsFor(url);
    for (const [name, css] of Object.entries(sheets)) {
      // The tab may have moved on meanwhile; its new page is handled by its own call.
      if (!current()) return;
      const had = page.sheets.get(name);
      const is = nameOf(css);
      if ((had?.is ?? "") === is) continue;
      // The new sheet first, so nothing hidden by both shows up in between.
      const key = css ? await contents.insertCSS(css, { cssOrigin: "user" }).catch(() => null) : null;
      if (!current()) return;
      if (css && !key) continue; // not added: what was there stays, and the next refresh tries again
      page.sheets.set(name, { is, key });
      if (had?.key) await contents.removeInsertedCSS(had.key).catch(() => {});
    }
  }

  // One change at a time per document, or two could both add the same sheet.
  function queue(contents, url, page) {
    const job = page.work.then(() => apply(contents, url, page));
    page.work = job.catch(() => {});
    return job;
  }

  return {
    // The tab shows a new document.
    navigated(contents, url) {
      const page = { sheets: new Map(), work: Promise.resolve() };
      documents.set(contents, page);
      return queue(contents, url, page);
    },
    // The lists have changed: a page that is already open gets the difference.
    async refresh(contents) {
      const page = documents.get(contents);
      if (page && !contents.isDestroyed()) await queue(contents, contents.getURL(), page);
    }
  };
}
