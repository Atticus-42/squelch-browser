const { webFrame } = require("electron");

// Global Privacy Control: tells the page's own scripts that you opt out of the sale or sharing of
// your data, alongside the Sec-GPC header Squelch sends. Squelch only loads this while the setting is on.
if (/^https?:$/u.test(location.protocol)) {
  void webFrame.executeJavaScript(
    "try { Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true }); } catch {}"
  ).catch(() => {});
}
