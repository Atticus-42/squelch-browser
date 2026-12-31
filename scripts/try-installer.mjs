// Tries the real, published installer on a PC that has never seen Squelch: install, first start, a page,
// a blocked ad while the ad lists can't be downloaded, a second start, the self-update, and the uninstall.
// The release workflow runs it on the new installer, and publishes nothing unless every check passes.
// Updates come from a feed on this PC, signed with a throwaway key, that redirects as GitHub does.
// It installs and removes Squelch for the current user, so it only runs on a throwaway machine:
// GitHub's Windows runners, or Windows Sandbox with SQUELCH_THROWAWAY_PC=yes.
// Usage: node scripts/try-installer.mjs <new Setup.exe> [<older Setup.exe>] [<folder for pictures>]
// SQUELCH_PART=first, update or previous does one part, so three machines can share the work.
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";

if (process.env.GITHUB_ACTIONS !== "true" && process.env.SQUELCH_THROWAWAY_PC !== "yes") {
  console.error("This test installs and uninstalls Squelch. Run it only on a throwaway Windows machine.");
  process.exit(2);
}
const [newSetup, oldSetup, shots = "clean-pc"] = process.argv.slice(2);
const home = join(process.env.LOCALAPPDATA, "Programs", "Squelch Browser");
const exe = join(home, "Squelch Browser.exe");
const profile = join(process.env.APPDATA, "Squelch Browser");
const shortcut = join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Squelch Browser.lnk");
const PORT = 9333;
const part = process.env.SQUELCH_PART || "all";
const wanted = name => part === "all" || part === name;
mkdirSync(shots, { recursive: true });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, ms, every = 500) => {
  const end = Date.now() + ms;
  for (;;) {
    let value = null;
    try { value = await check(); } catch { /* not yet */ }
    if (value) return value;
    if (Date.now() > end) return null;
    await wait(every);
  }
};
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : ` (${detail})`}`);
  return Boolean(ok);
};
const versionOf = setup => /Setup-(.+)\.exe$/iu.exec(basename(setup))?.[1];
const installed = () => { try { return JSON.parse(readFileSync(join(home, "resources", "app", "package.json"), "utf8")).version; } catch { return null; } };
const reg = key => spawnSync("reg", ["query", key], { encoding: "utf8" });
const running = () => /Squelch Browser\.exe/iu.test(spawnSync("tasklist", ["/FI", "IMAGENAME eq Squelch Browser.exe", "/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout ?? "");

// A page of the running app, over Chromium's own debugging port.
const targets = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
async function talk(target, method, params = {}) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("no connection")); });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} took too long`)), 30_000);
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      };
      socket.send(JSON.stringify({ id: 1, method, params }));
    });
  } finally {
    socket.close();
  }
}
const run = async (target, expression) => {
  const result = await talk(target, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
// How Chromium says a request from this page ended: "ok", or its error ("net::ERR_BLOCKED_BY_CLIENT" is Squelch).
async function outcome(target, url) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("no connection")); });
  try {
    return await new Promise(resolve => {
      const timer = setTimeout(resolve, 20_000, "no answer");
      const done = value => { clearTimeout(timer); resolve(value); };
      let asked = null;
      socket.onmessage = event => {
        const { method, params } = JSON.parse(event.data);
        if (method === "Network.requestWillBeSent" && params.request.url === url) asked = params.requestId;
        else if (params?.requestId !== asked || !asked) return;
        else if (method === "Network.loadingFailed") done(params.errorText);
        else if (method === "Network.loadingFinished") done("ok");
      };
      socket.send(JSON.stringify({ id: 1, method: "Network.enable" }));
      socket.send(JSON.stringify({ id: 2, method: "Runtime.evaluate", params: { expression: `fetch(${JSON.stringify(url)}, { mode: "no-cors", cache: "no-store" }).catch(() => {}); 1` } }));
    });
  } finally {
    socket.close();
  }
}
const page = (part, ms = 30_000) => until(async () => (await targets()).find(item => item.type !== "service_worker" && item.url.includes(part)), ms);
const picture = async (target, name) => {
  try { writeFileSync(join(shots, `${name}.png`), Buffer.from((await talk(target, "Page.captureScreenshot")).data, "base64")); } catch (error) { console.log(`     no picture of ${name}: ${error.message}`); }
};

const setup = async file => {
  const started = Date.now();
  const result = spawnSync(file, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-"], { timeout: 300_000 });
  check(`${basename(file)} installs without administrator prompts`, result.status === 0 && existsSync(exe), `exit ${result.status}, ${Math.round((Date.now() - started) / 1000)} s`);
  check("the installed version is the installer's", installed() === versionOf(file), installed());
};
const start = async ({ args = [], env = {} } = {}) => {
  const started = Date.now();
  spawn(exe, [`--remote-debugging-port=${PORT}`, ...args], { detached: true, stdio: "ignore", env: { ...process.env, ...env } }).unref();
  const ui = await page("/ui/index.html", 60_000);
  check("Squelch starts", ui, `${Math.round((Date.now() - started) / 1000)} s`);
  return ui;
};
const downloadedLists = () => { try { return readdirSync(join(profile, "filter-lists")).filter(name => name.endsWith(".txt")); } catch { return []; } };
// What is still running, and the desktop: for a check that failed on a machine nobody can look at.
const explain = name => {
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'Squelch|unins|Setup' } | ForEach-Object { $t = (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).Threads | Group-Object WaitReason | ForEach-Object { "$($_.Name):$($_.Count)" }; "     $($_.ProcessId) from $($_.ParentProcessId) at $($_.CreationDate.ToString('HH:mm:ss')) cpu $([int](($_.KernelModeTime + $_.UserModeTime) / 1e7))s threads $($t -join ',') $($_.CommandLine)".Substring(0, 330) }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save('${join(shots, `${name}.png`)}')`.replace(".Substring(0, 330)", "");
  console.log(`     still running (${new Date().toISOString().slice(11, 19)}):\n${spawnSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 60_000 }).stdout}`);
};
const quit = async () => {
  spawnSync(exe, ["--quit"], { timeout: 30_000 });
  if (!check("Squelch closes when asked", await until(() => !running(), 25_000))) explain("not-closed");
};
const go = async (ui, url) => {
  await run(ui, `window.foxBrowser.getState().then(state => window.foxBrowser.navigate(state.activeTabId, ${JSON.stringify(url)}))`);
  return page(new URL(url).hostname, 30_000);
};
const uninstall = async () => {
  const result = spawnSync(join(home, "unins000.exe"), ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], { timeout: 120_000 });
  check("it uninstalls", result.status === 0 && await until(() => !existsSync(exe), 90_000), `exit ${result.status}`);
  await wait(2000);
  check("nothing stays in the program folder", !existsSync(home) || !readdirSync(home).length, existsSync(home) ? readdirSync(home).slice(0, 8).join(", ") : "");
  check("the Start menu entry is gone", !existsSync(shortcut));
  check("the default-browser entry is gone", reg("HKCU\\Software\\Clients\\StartMenuInternet\\SquelchBrowser").status !== 0 && !/Squelch/u.test(reg("HKCU\\Software\\RegisteredApplications").stdout));
};

if (wanted("first")) {
  console.log("== A new PC");
  check("this PC has never had Squelch", !existsSync(home) && !existsSync(profile));
  await setup(newSetup);
  check("it is in the Start menu", existsSync(shortcut));
  check("Windows can offer it as default browser", /Squelch Browser/u.test(reg("HKCU\\Software\\RegisteredApplications").stdout));
  // The first start can't reach the ad lists' servers: the lists that came with Squelch must do.
  let ui = await start({ args: ["--host-resolver-rules=MAP easylist.to ~NOTFOUND, MAP ublockorigin.github.io ~NOTFOUND, MAP *.fanboy.co.nz ~NOTFOUND"] });
  if (ui) {
    const welcome = await page("welcome.html", 15_000);
    check("the first start shows the welcome", welcome);
    await wait(1500);
    if (welcome) await picture(welcome, "welcome");
    await picture(ui, "first-start");
    if (welcome) await run(welcome, "document.querySelector('#skip-tour').click(); 1").catch(() => {});
    await wait(1500);
    const example = await go(ui, "https://example.com/");
    check("a page opens", example && await until(() => run(example, "location.hostname === 'example.com' && document.body?.innerText.trim().length > 20"), 20_000));
    if (example) {
      const ordinary = await outcome(example, "https://www.iana.org/");
      check("an ordinary request gets through", ordinary === "ok", ordinary);
      const ad = await outcome(example, "https://securepubads.g.doubleclick.net/tag/js/gpt.js");
      check("an ad is blocked on the very first page, without any list downloaded", ad === "net::ERR_BLOCKED_BY_CLIENT" && !downloadedLists().length, [ad, ...downloadedLists()].join(", "));
      await picture(example, "page");
    }
    await quit();
    ui = await start();
    if (ui) {
      check("the second start goes straight to browsing", !(await page("welcome.html", 4000)));
      check("fresh ad lists arrive once their servers can be reached", await until(() => downloadedLists().length, 60_000), downloadedLists().join(", "));
      await run(ui, "window.foxBrowser.openSettings(); 1");
      const settings = await page("settings.html", 20_000);
      if (settings && await until(() => run(settings, "document.readyState === 'complete'"), 10_000)) await run(settings, "document.querySelector('#report-problem').click(); 1");
      // GitHub shows its sign-in page first, with the form's address in its own.
      const form = await until(async () => (await targets()).find(item => decodeURIComponent(item.url).includes("/squelch-browser/issues/new")), 25_000);
      check("Report a problem opens the project's form", form, form ? "" : (await targets()).map(item => item.url.slice(0, 90)).join(" "));
      await quit();
    }
  }
  await uninstall();
  check("your own data is kept by a silent uninstall", existsSync(profile));
}

// Offers `file` as version `to` on a feed on this PC, first with a signature by somebody else's key.
async function selfUpdate(file, to) {
  console.log(`== ${installed()} updates itself to ${to}`);
  const bytes = readFileSync(file);
  const ours = generateKeyPairSync("ed25519");
  const stranger = generateKeyPairSync("ed25519");
  const name = `Squelch-Browser-Setup-${to}.exe`;
  const manifest = Buffer.from(JSON.stringify({ schema: 1, product: "squelch-browser", version: to, released: new Date().toISOString(), setup: { name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } }));
  let signer = stranger;
  const server = createServer((request, response) => {
    const asked = request.url.split("/").at(-1);
    if (asked === "latest") return response.end(JSON.stringify({ tag_name: `v${to}`, html_url: `https://github.com/Atticus-42/squelch-browser/releases/tag/v${to}`, draft: false, prerelease: false }));
    if (request.url.startsWith("/download/")) { response.writeHead(302, { Location: `/storage/${asked}` }); return response.end(); }
    if (asked === "squelch-update.json") return response.end(manifest);
    if (asked === "squelch-update.json.sig") return response.end(sign(null, manifest, signer.privateKey).toString("base64"));
    if (asked === name) return response.end(bytes);
    response.writeHead(404);
    response.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const env = { FOX_E2E_OUT: shots, FOX_UPDATE_FEED_BASE: `http://127.0.0.1:${server.address().port}`, FOX_UPDATE_TEST_PUBLIC_KEY: ours.publicKey.export({ type: "spki", format: "der" }).toString("base64") };
  // The installer puts this file back, so its return shows that the update really went in.
  const licence = join(home, "resources", "app", "LICENSE");
  const ui = await start({ env });
  if (ui) {
    await run(ui, "window.foxBrowser.openSettings(); 1");
    const settings = await page("settings.html", 20_000);
    if (check("Settings opens", settings)) {
      const state = async () => (await run(settings, "window.foxSettings.updates()")).updates;
      const ask = () => run(settings, "window.foxSettings.checkForUpdates().then(() => 1)");
      check("updates are automatic", (await state()).autoInstall, JSON.stringify(await state()));
      await ask();
      const refused = await until(async () => { const now = await state(); return now.updateError || now.ready ? now : null; }, 60_000, 1000);
      check("an update signed by somebody else is refused", refused && !refused.ready, refused?.updateError);
      signer = ours;
      await ask();
      const ready = await until(async () => { const now = await state(); return now.ready ? now : null; }, 60_000, 1000);
      check("the real one downloads and passes its signature check", ready?.readyVersion === to, ready ? "" : JSON.stringify(await state()));
    }
    rmSync(licence, { force: true });
    // Somebody else's program (an antivirus, a backup) has one of Squelch's files open for a while.
    const reader = spawn("powershell", ["-NoProfile", "-Command", "$file = [IO.File]::Open($env:READ_THIS, 'Open', 'Read', 'Read'); Start-Sleep 15; $file.Dispose(); Start-Sleep 600"], { stdio: "ignore", env: { ...process.env, READ_THIS: join(home, "ffmpeg.dll") } });
    await wait(3000);
    await quit();
    check("closing Squelch installs it", await until(() => existsSync(licence) && installed() === versionOf(file), 120_000, 1000), installed());
    check("a program reading Squelch's files is not closed", reader.exitCode === null && reader.signalCode === null);
    reader.kill();
    await until(() => !/Squelch-Browser-Setup/iu.test(spawnSync("tasklist", { encoding: "utf8" }).stdout ?? ""), 60_000, 1000);
    if (await start()) await quit();
  }
  server.closeAllConnections();
  server.close();
}

if (wanted("update")) {
  console.log("\n== The new version can update itself later");
  await setup(newSetup);
  await selfUpdate(newSetup, "99.0.0");
  await uninstall();
}

if (oldSetup && wanted("previous")) {
  console.log(`\n== Coming from ${versionOf(oldSetup)}`);
  await setup(oldSetup);
  // 0.4.0 to 0.5.1 can't update themselves (see fox/release-fetch.mjs): their owners run the new installer once.
  if (/^0\.(?:4\.\d+|5\.[01])$/u.test(versionOf(oldSetup))) await setup(newSetup);
  else await selfUpdate(newSetup, versionOf(newSetup));
  if (await start()) await quit();
  await uninstall();
}
console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
