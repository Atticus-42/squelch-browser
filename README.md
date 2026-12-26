# Squelch Browser

A free Windows browser, built on Electron, that blocks ads and trackers, translates pages on your own PC, and hides its toolbars when you want the whole screen.

**Download:** <https://atticus-42.github.io/squelch-browser/> or the [Releases page](https://github.com/Atticus-42/squelch-browser/releases).

## Install

1. Download `Squelch-Browser-Setup` and run it. No administrator rights are needed.
2. Uninstall from Windows Settings > Apps.

Prefer a ZIP? Extract it and run `Install Squelch Browser.cmd` in the extracted folder.

The program isn't code-signed, so Windows may show an "unknown publisher" warning. New versions install by themselves when you close Squelch, after a check against the project's signing key. Versions 0.4.0 to 0.5.1 can't update themselves: download the current one and run it once. DRM-protected streams don't play.

Squelch sends no usage data. [What it connects to](https://atticus-42.github.io/squelch-browser/#connections) and [privacy](https://atticus-42.github.io/squelch-browser/#privacy). To report a problem, open an [issue](https://github.com/Atticus-42/squelch-browser/issues).

## Build from source

Requires Windows and Node.js 24 or later.

```powershell
npm ci
npm test
npm run package:fox:win32-x64
```

The packaged app and its installer go to `dist/Squelch Browser-win32-x64`. Internal names such as the `fox` folder come from the project's earlier name.

## License

GPL-3.0-only. See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
