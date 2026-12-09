import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CAPABILITIES_KEY, CLIENT_KEY, EXE_TOKEN, FILE_ASSOCIATIONS, PROG_ID_KEY, REGISTERED_APPS_KEY, REMOVED_KEYS, REMOVED_VALUES, registryEntries
} from "../default-browser-registry.mjs";
import {
  DEFAULTS_FALLBACK_URI, DEFAULTS_URI, defaultBrowserStatus, makeDefault, openDefaultApps, parseProgId, regAddArgs, registerBrowser
} from "../default-browser.mjs";

const EXE = "C:\\Profiles\\sam\\AppData\\Local\\Programs\\Squelch Browser\\Squelch Browser.exe";

const entry = (entries, key, name) => entries.find(item => item.key === key && item.name === name);

test("the registry plan has Squelch's browser entries, with the program path quoted where it holds a command", () => {
  const entries = registryEntries(EXE);
  assert.equal(entry(entries, CLIENT_KEY, null).value, "Squelch Browser");
  assert.equal(entry(entries, `${CLIENT_KEY}\\DefaultIcon`, null).value, `${EXE},0`);
  assert.equal(entry(entries, `${CLIENT_KEY}\\shell\\open\\command`, null).value, `"${EXE}"`);
  assert.equal(entry(entries, CAPABILITIES_KEY, "ApplicationName").value, "Squelch Browser");
  assert.match(entry(entries, CAPABILITIES_KEY, "ApplicationDescription").value, /^[^.]+\.$/u);
  assert.equal(entry(entries, CAPABILITIES_KEY, "ApplicationIcon").value, `${EXE},0`);
  for (const scheme of ["http", "https"]) assert.equal(entry(entries, `${CAPABILITIES_KEY}\\URLAssociations`, scheme).value, "SquelchHTML");
  assert.deepEqual(FILE_ASSOCIATIONS, [".htm", ".html", ".shtml", ".xht", ".xhtml", ".svg", ".webp", ".pdf"]);
  for (const extension of FILE_ASSOCIATIONS) assert.equal(entry(entries, `${CAPABILITIES_KEY}\\FileAssociations`, extension).value, "SquelchHTML");
  assert.equal(entry(entries, `${CAPABILITIES_KEY}\\StartMenu`, "StartMenuInternet").value, "SquelchBrowser");
  assert.equal(entry(entries, PROG_ID_KEY, null).value, "Squelch HTML Document");
  assert.equal(entry(entries, `${PROG_ID_KEY}\\shell\\open\\command`, null).value, `"${EXE}" --single-argument %1`);
  assert.equal(entry(entries, REGISTERED_APPS_KEY, "Squelch Browser").value, CAPABILITIES_KEY);
  assert.ok(entries.every(item => !item.key.startsWith("HKEY") && !/^HKCU/u.test(item.key)), "keys are relative to HKCU");
});

test("reg.exe arguments write one value each, passing the spaced program path as a single argument", () => {
  assert.deepEqual(regAddArgs({ key: CLIENT_KEY, name: null, value: "Squelch Browser" }),
    ["add", `HKCU\\${CLIENT_KEY}`, "/ve", "/t", "REG_SZ", "/d", "Squelch Browser", "/f"]);
  const command = registryEntries(EXE).find(item => item.key === `${PROG_ID_KEY}\\shell\\open\\command`);
  const args = regAddArgs(command);
  assert.equal(args[args.indexOf("/d") + 1], `"${EXE}" --single-argument %1`);
  assert.equal(args.filter(item => item === EXE).length, 0);
});

test("registering writes every entry through the injected runner, and only for an installed copy", async () => {
  const calls = [];
  const run = async (file, args) => { calls.push([file, args]); return { code: 0, stdout: "", stderr: "" }; };
  const result = await registerBrowser({ exe: EXE, isPackaged: true, run });
  assert.deepEqual(result, { ok: true, registered: true });
  assert.equal(calls.length, registryEntries(EXE).length);
  assert.ok(calls.every(([file, args]) => file === "reg.exe" && args[0] === "add" && args[1].startsWith("HKCU\\Software\\")));

  calls.length = 0;
  const dev = await registerBrowser({ exe: "C:\\electron\\electron.exe", isPackaged: false, run });
  assert.equal(calls.length, 0);
  assert.equal(dev.ok, true);
  assert.equal(dev.registered, false);
  assert.match(dev.note, /source folder/u);
});

test("a failing reg.exe stops the registration and reports it", async () => {
  let count = 0;
  const run = async () => ({ code: ++count === 3 ? 1 : 0, stdout: "", stderr: "Access is denied" });
  const result = await registerBrowser({ exe: EXE, isPackaged: true, run });
  assert.equal(result.ok, false);
  assert.equal(count, 3);
});

test("parses the ProgId out of reg query output", () => {
  const output = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice\r\n    ProgId    REG_SZ    ChromeHTML\r\n    Hash    REG_SZ    9/CYYrrSO0Y=\r\n\r\n";
  assert.equal(parseProgId(output), "ChromeHTML");
  assert.equal(parseProgId("    ProgId    REG_SZ    Firefox-308046B0AF4A39CB\r\n"), "Firefox-308046B0AF4A39CB");
  assert.equal(parseProgId("ERROR: The system was unable to find the specified registry key or value."), null);
  assert.equal(parseProgId(""), null);
  assert.equal(parseProgId(undefined), null);
});

test("status: Squelch is the default when Windows' https choice is SquelchHTML", async () => {
  const answers = { latest: "    ProgId    REG_SZ    SquelchHTML\r\n", classic: "    ProgId    REG_SZ    ChromeHTML\r\n" };
  const queried = [];
  const run = async (file, args) => {
    queried.push(args[1]);
    const latest = args[1].endsWith("UserChoiceLatest\\ProgId");
    return { code: 0, stdout: latest ? answers.latest : answers.classic, stderr: "" };
  };
  assert.deepEqual(await defaultBrowserStatus({ run }), { isDefault: true, progId: "SquelchHTML" });
  assert.equal(queried.length, 1);
  assert.match(queried[0], /UrlAssociations\\https\\UserChoiceLatest\\ProgId$/u);
});

test("status: falls back to UserChoice when UserChoiceLatest is absent, and reports not default otherwise", async () => {
  const run = async (file, args) => (args[1].endsWith("UserChoice")
    ? { code: 0, stdout: "    ProgId    REG_SZ    ChromeHTML\r\n", stderr: "" }
    : { code: 1, stdout: "", stderr: "ERROR" });
  assert.deepEqual(await defaultBrowserStatus({ run }), { isDefault: false, progId: "ChromeHTML" });
  const none = async () => ({ code: 1, stdout: "", stderr: "ERROR" });
  assert.deepEqual(await defaultBrowserStatus({ run: none }), { isDefault: false, progId: null });
  const squelchOnly = async (file, args) => (args[1].endsWith("UserChoice")
    ? { code: 0, stdout: "    ProgId    REG_SZ    SquelchHTML\r\n", stderr: "" }
    : { code: 1, stdout: "", stderr: "" });
  assert.equal((await defaultBrowserStatus({ run: squelchOnly })).isDefault, true);
});

test("opens Windows' Default apps page on Squelch's entry, falling back to the plain page", async () => {
  const opened = [];
  assert.equal(await openDefaultApps(async uri => { opened.push(uri); }), true);
  assert.deepEqual(opened, ["ms-settings:defaultapps?registeredAppUser=Squelch%20Browser"]);
  assert.equal(DEFAULTS_URI, "ms-settings:defaultapps?registeredAppUser=Squelch%20Browser");

  const tried = [];
  const flaky = async uri => { tried.push(uri); if (uri !== DEFAULTS_FALLBACK_URI) throw new Error("no handler"); };
  assert.equal(await openDefaultApps(flaky), true);
  assert.deepEqual(tried, [DEFAULTS_URI, DEFAULTS_FALLBACK_URI]);
  assert.equal(await openDefaultApps(async () => { throw new Error("no"); }), false);
});

test("Make default registers first, then opens Windows' page; from source it registers nothing and opens nothing", async () => {
  const order = [];
  const run = async () => { order.push("reg"); return { code: 0, stdout: "", stderr: "" }; };
  const openExternal = async uri => { order.push(uri); };
  const result = await makeDefault({ exe: EXE, isPackaged: true, run, openExternal });
  assert.equal(result.ok, true);
  assert.equal(order.at(-1), DEFAULTS_URI);
  assert.ok(order.slice(0, -1).every(item => item === "reg"));

  order.length = 0;
  const dev = await makeDefault({ exe: EXE, isPackaged: false, run, openExternal });
  assert.deepEqual(order, []);
  assert.equal(dev.registered, false);
  assert.ok(dev.note);
});

// The installer writes the same keys by hand; this keeps its list and the app's list from drifting apart.
const readScript = name => readFileSync(new URL(`../../scripts/installer/${name}`, import.meta.url), "utf8");

test("Install-Fox.ps1 writes every key path, value name and fixed value in the shared list", () => {
  const lines = readScript("Install-Fox.ps1").split(/\r?\n/u).filter(line => line.startsWith("Set-FoxRegistryValue "));
  const entries = registryEntries(EXE_TOKEN);
  assert.equal(lines.length, entries.length);
  for (const item of entries) {
    const path = `HKCU:\\${item.key}`;
    const found = lines.find(line => line.includes(`"${path}" "${item.name ?? "(default)"}"`));
    assert.ok(found, `Install-Fox.ps1 sets ${path} ${item.name ?? "(default)"}`);
    // Whatever surrounds the program path in the value must be there too (the quotes, ",0", the argument).
    for (const piece of item.value.split(EXE_TOKEN).map(text => text.trim()).filter(text => text.length > 1)) {
      assert.ok(found.includes(piece), `${path} ${item.name ?? "(default)"} contains ${piece}`);
    }
  }
});

test("Uninstall-Fox.ps1 removes the keys and the RegisteredApplications value", () => {
  const script = readScript("Uninstall-Fox.ps1");
  for (const key of REMOVED_KEYS) assert.ok(script.includes(`"HKCU:\\${key}"`), key);
  for (const { key, name } of REMOVED_VALUES) {
    assert.ok(script.split(/\r?\n/u).some(line => line.includes(`"HKCU:\\${key}"`) && line.includes(`-Name "${name}"`)), name);
  }
});
