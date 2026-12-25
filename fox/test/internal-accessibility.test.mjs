import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { runStartPage } from '../ui/newtab-page.mjs';

async function page(name, api = {}, hash = '') {
  const html = await readFile(new URL(`../ui/${name}.html`, import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: `https://fox.local/${name}.html${hash}`, runScripts: 'outside-only' });
  const win = dom.window;
  Object.assign(win, api);
  win.setInterval = () => 0;
  win.setTimeout = () => 0;
  let createModal;
  try { ({ createModal } = await import('../ui/internal-modal.mjs')); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
  win.createModal = createModal;
  const source = (await readFile(new URL(`../ui/${name}.mjs`, import.meta.url), 'utf8')).replace(/^import .*;\r?\n/gmu, '');
  await win.eval(`(async () => { ${source}\n })()`);
  return dom;
}
const key = (win, target, value, extra = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...extra }));

test('history dialogs contain keyboard focus, dismiss with Escape, and restore the opener', async () => {
  const dom = await page('history', { foxHistory: { state: async () => ({}), timeline: async () => ({ visits: [] }) } });
  const { window: win } = dom;
  const doc = win.document;
  const opener = doc.querySelector('#open-clear');
  opener.focus(); opener.click();
  assert.equal(doc.activeElement.id, 'clear-range');
  const last = doc.querySelector('#clear button[type=submit]');
  last.focus(); key(win, last, 'Tab');
  assert.equal(doc.activeElement.id, 'clear-range');
  doc.querySelector('#search').focus();
  assert.equal(doc.activeElement.id, 'clear-range', 'outside focus returns to the dialog');
  key(win, doc.activeElement, 'Escape');
  assert.equal(doc.querySelector('#clear').hidden, true);
  assert.equal(doc.activeElement, opener);
  dom.window.close();
});

test('bookmark import opens on a control and returns focus on close', async () => {
  const dom = await page('bookmarks', { foxBookmarks: { onState() {}, onFocus() {}, getState: async () => ({}), sources: async () => ({ sources: [] }) } });
  const doc = dom.window.document;
  const opener = doc.querySelector('#open-import');
  opener.focus(); opener.click();
  await Promise.resolve();
  assert.equal(doc.activeElement.id, 'import-bookmarks');
  doc.querySelector('#import-cancel').click();
  assert.equal(doc.activeElement, opener);
  dom.window.close();
});

test('download batch dialog manages focus and reports empty filtered results and selection', async () => {
  let onBatch;
  const dom = await page('downloads', { foxDownloads: { onState() {}, getState: async () => ({}), onBatch(fn) { onBatch = fn; } } });
  const { window: win } = dom;
  const doc = win.document;
  const opener = doc.querySelector('#add-url'); opener.focus();
  onBatch({ pageUrl: 'https://site.test', links: [{ url: 'https://site.test/a.zip', name: 'a.zip', category: 'Compressed' }] });
  assert.equal(doc.activeElement.id, 'batch-filter');
  const all = doc.querySelector('#batch-all');
  all.checked = false; all.dispatchEvent(new win.Event('change'));
  assert.equal(all.checked, false);
  const filter = doc.querySelector('#batch-filter'); filter.value = 'missing'; filter.dispatchEvent(new win.Event('input'));
  assert.match(doc.querySelector('#batch-empty').textContent, /No links match/);
  key(win, filter, 'Escape');
  assert.equal(doc.querySelector('#batch').hidden, true);
  assert.equal(doc.activeElement, opener);
  dom.window.close();
});

test('new tab suggestions expose combobox expansion and the active option', async () => {
  const hash = '#' + encodeURIComponent(JSON.stringify({ start: { template: 'desk' }, recent: [{ url: 'https://example.test', title: 'Example' }] }));
  const dom = await page('newtab', { runStartPage }, hash);
  const { window: win } = dom;
  const input = win.document.querySelector('#search input');
  assert.equal(input.getAttribute('role'), 'combobox');
  input.value = 'Example'; input.dispatchEvent(new win.Event('input'));
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  key(win, input, 'ArrowDown');
  const active = win.document.getElementById(input.getAttribute('aria-activedescendant'));
  assert.equal(active?.getAttribute('aria-selected'), 'true');
  key(win, input, 'Escape');
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
  dom.window.close();
});
