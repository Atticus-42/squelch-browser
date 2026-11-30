// "Let coding tools control Squelch": Chromium's remote debugging (the DevTools Protocol) on
// 127.0.0.1 only. The switch must be set before the app is ready, so main.mjs calls
// startRemoteDebugging() synchronously at startup; whether it really started is checked after.
import { app } from "electron";
import { readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { developerSettings, portFailureMessage } from "./coding-tools.mjs";

// What this run of Squelch started with (settings changes need a restart).
let started = null;

const activePortFile = () => join(app.getPath("userData"), "DevToolsActivePort");

function readSettings() {
  try {
    return JSON.parse(readFileSync(join(app.getPath("userData"), "settings.json"), "utf8"));
  } catch {
    return {};
  }
}

export function startRemoteDebugging() {
  if (started) return started;
  const settings = developerSettings(readSettings());
  started = { codingTools: false, port: settings.port, extensionBridges: settings.extensionBridges, status: "off", error: "" };
  // Never listen anywhere but this PC, whatever else is on the command line.
  app.commandLine.removeSwitch("remote-debugging-address");
  if (app.isReady()) {
    // Too late to start it in this run; report what the command line already has.
    started.codingTools = app.commandLine.hasSwitch("remote-debugging-port");
  } else if (settings.codingTools) {
    // Chromium rewrites this file once it's listening; an old one would say it started.
    try { rmSync(activePortFile(), { force: true }); } catch { /* in use: checked below */ }
    app.commandLine.appendSwitch("remote-debugging-port", String(settings.port));
    started.codingTools = true;
  }
  if (started.codingTools) started.status = "starting";
  return started;
}

export const remoteDebugging = () => started ?? startRemoteDebugging();

// After ready: Chromium writes "<port>\n/devtools/browser/<id>" to DevToolsActivePort once it
// listens. If the port was taken, it never does.
export async function confirmRemoteDebugging({ timeout = 6000 } = {}) {
  const state = remoteDebugging();
  if (!state.codingTools) return state;
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const text = await readFile(activePortFile(), "utf8").catch(() => "");
    const [port] = text.split(/\s+/u);
    if (port && Number(port) === state.port) {
      state.status = "on";
      state.error = "";
      return state;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  state.status = "failed";
  state.error = portFailureMessage(state.port);
  return state;
}
