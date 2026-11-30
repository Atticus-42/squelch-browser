// The Windows registry entries that make Squelch appear in Settings > Default apps. One list, used by
// the app's repair button and by the tests that keep scripts/installer/Install-Fox.ps1 in step.
// All keys are under HKEY_CURRENT_USER, so no administrator rights are needed.

export const BROWSER_NAME = "Squelch Browser";
export const BROWSER_DESCRIPTION = "Squelch Browser is a private web browser with built-in tracker and ad blocking.";
export const PROG_ID = "SquelchHTML";
export const CLIENT_KEY = "Software\\Clients\\StartMenuInternet\\SquelchBrowser";
export const CAPABILITIES_KEY = `${CLIENT_KEY}\\Capabilities`;
export const PROG_ID_KEY = `Software\\Classes\\${PROG_ID}`;
export const REGISTERED_APPS_KEY = "Software\\RegisteredApplications";
export const URL_ASSOCIATIONS = ["http", "https"];
export const FILE_ASSOCIATIONS = [".htm", ".html", ".shtml", ".xht", ".xhtml", ".svg", ".webp", ".pdf"];
export const EXE_TOKEN = "{exe}";

// Each entry: a key under HKCU, a value name (null = the key's default value) and its text.
// `exe` is the full path of Squelch Browser.exe; it may contain spaces, so commands quote it.
export function registryEntries(exe) {
  const quoted = `"${exe}"`;
  return [
    { key: CLIENT_KEY, name: null, value: BROWSER_NAME },
    { key: `${CLIENT_KEY}\\DefaultIcon`, name: null, value: `${exe},0` },
    { key: `${CLIENT_KEY}\\shell\\open\\command`, name: null, value: quoted },
    { key: CAPABILITIES_KEY, name: "ApplicationName", value: BROWSER_NAME },
    { key: CAPABILITIES_KEY, name: "ApplicationDescription", value: BROWSER_DESCRIPTION },
    { key: CAPABILITIES_KEY, name: "ApplicationIcon", value: `${exe},0` },
    ...URL_ASSOCIATIONS.map(name => ({ key: `${CAPABILITIES_KEY}\\URLAssociations`, name, value: PROG_ID })),
    ...FILE_ASSOCIATIONS.map(name => ({ key: `${CAPABILITIES_KEY}\\FileAssociations`, name, value: PROG_ID })),
    { key: `${CAPABILITIES_KEY}\\StartMenu`, name: "StartMenuInternet", value: "SquelchBrowser" },
    { key: PROG_ID_KEY, name: null, value: "Squelch HTML Document" },
    { key: `${PROG_ID_KEY}\\DefaultIcon`, name: null, value: `${exe},0` },
    { key: `${PROG_ID_KEY}\\shell\\open\\command`, name: null, value: `${quoted} --single-argument %1` },
    { key: REGISTERED_APPS_KEY, name: BROWSER_NAME, value: CAPABILITIES_KEY }
  ];
}

// What the uninstaller deletes: two whole keys and Squelch's value under RegisteredApplications.
export const REMOVED_KEYS = [CLIENT_KEY, PROG_ID_KEY];
export const REMOVED_VALUES = [{ key: REGISTERED_APPS_KEY, name: BROWSER_NAME }];
