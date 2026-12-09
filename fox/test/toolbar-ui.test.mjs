import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM, VirtualConsole } from "jsdom";
import { appSource } from "./load-app.mjs";

const here = new URL("../ui/", import.meta.url);

test("toolbar actions do not leave status words or a login icon beside the controls", async () => {
  const html = await readFile(new URL("index.html", here), "utf8");
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", error => errors.push(error));
  const dom = new JSDOM(html, { runScripts: "dangerously", virtualConsole });
  dom.window.matchMedia = () => ({ matches: false });
  const app = await appSource(dom.window);
  dom.window.foxBrowser = {
    getState: async () => ({ tabs: [], activeTabId: null }),
    onState() {},
    onFocusAddress() {},
    toggleBookmark: async () => ({ error: "Open a site first." })
  };

  await dom.window.eval(`(async () => { ${app} })()`);
  dom.window.document.querySelector("#bookmark-toggle").click();
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(dom.window.document.querySelector("#toolbar-message"), null);
  assert.equal(dom.window.document.querySelector("#fill-login"), null);
  assert.deepEqual(errors, []);
  dom.window.close();
});

test("settings exposes saved-login filling through its own control", async () => {
  const html = await readFile(new URL("settings.html", here), "utf8");
  const app = (await readFile(new URL("settings.mjs", here), "utf8"))
    .replace(/^import .*;\s*/mu, "");
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", error => errors.push(error));
  const dom = new JSDOM(html, { runScripts: "dangerously", virtualConsole });
  let fillCalls = 0;
  dom.window.createLibraryOptions = () => ({ render: async () => {} });
  dom.window.foxSettings = {
    getState: async () => ({ allowlist: [], credentials: [] }),
    getActivity: async () => [],
    onState() {},
    fillLoginForActiveTab: async () => { fillCalls += 1; return { ok: true }; },
    libraryRequest: async () => ({ ok: true, status: 200, body: {} })
  };

  await dom.window.eval(`(async () => { ${app} })()`);
  dom.window.document.querySelector("#fill-active-login").click();
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(fillCalls, 1);
  assert.deepEqual(errors, []);
  dom.window.close();
});
