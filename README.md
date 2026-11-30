# Squelch Browser

A free Windows browser, built on Electron, that blocks ads and trackers, translates pages on your own PC, and hides its toolbars when you want the whole screen.

**Download:** <https://atticus-42.github.io/squelch-browser/> or the [Releases page](https://github.com/Atticus-42/squelch-browser/releases).

## Install

1. Extract the ZIP.
2. Run `Install Squelch Browser.cmd` in the extracted folder. No administrator rights are needed.
3. Uninstall from Windows Settings > Apps.

The program isn't code-signed, so Windows may show an "unknown publisher" warning. This edition doesn't update itself and doesn't play DRM-protected streams.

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
