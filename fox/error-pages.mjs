// Chromium net error codes (net/base/net_error_list.h) grouped the way people understand them.
const OFFLINE = new Set([-106, -21]);
const DNS = new Set([-105, -137]);
const REFUSED = new Set([-102, -109, -104]);
const TIMEOUT = new Set([-118, -7]);
const DROPPED = new Set([-100, -101, -324, -15]);

export const IGNORED_CODES = new Set([-3, -27]);

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ""; }
}

// Describes a failed page load for Squelch's error page. `canBypass` is true only for certificate
// problems, where the person may knowingly continue (routers, home servers, dev machines).
export function classifyLoadError(code, url) {
  const host = hostOf(url) || "This site";
  if (code <= -200 && code > -300) {
    const clock = code === -201;
    return {
      kind: "certificate",
      title: "Your connection isn't private",
      message: `${host} presented a security certificate Squelch can't trust, so someone could be reading or changing what you send.`,
      hints: clock
        ? ["The certificate looks expired or not yet valid. Check that your computer's date and time are correct."]
        : ["For a website you don't control, go back — don't enter passwords or payment details.",
          "For your own device (router, home server, dev machine) you can continue; Squelch remembers this certificate and warns again if it changes."],
      canRetry: true,
      canBypass: !clock,
      autoRetry: false
    };
  }
  if (OFFLINE.has(code)) {
    return { kind: "offline", title: "You're offline", message: "Squelch can't reach the internet right now.", hints: ["Check your Wi-Fi or network cable.", "This page reloads by itself when you're back online."], canRetry: true, canBypass: false, autoRetry: true };
  }
  if (DNS.has(code)) {
    return { kind: "dns", title: "This site can't be found", message: `Squelch couldn't find the server for ${host}.`, hints: ["Check the address for typos.", "If other sites don't open either, check your connection."], canRetry: true, canBypass: false, autoRetry: true };
  }
  if (REFUSED.has(code)) {
    return { kind: "refused", title: `${host} refused to connect`, message: "The server is there but isn't accepting connections.", hints: ["The site may be down, or a local server may not be running."], canRetry: true, canBypass: false, autoRetry: true };
  }
  if (TIMEOUT.has(code)) {
    return { kind: "timeout", title: `${host} took too long to respond`, message: "The server didn't answer in time.", hints: ["The site may be overloaded. Try again in a moment."], canRetry: true, canBypass: false, autoRetry: true };
  }
  if (DROPPED.has(code)) {
    return { kind: "dropped", title: "The connection was interrupted", message: `The connection to ${host} closed unexpectedly.`, hints: ["Try again. If it keeps happening, the site may be having problems."], canRetry: true, canBypass: false, autoRetry: true };
  }
  if (code === -310) {
    return { kind: "redirects", title: `${host} redirected too many times`, message: "The page keeps sending Squelch somewhere else in a loop.", hints: ["Clearing this site's cookies (use another workspace to test) often fixes it."], canRetry: true, canBypass: false, autoRetry: false };
  }
  if (code === 1) {
    return { kind: "crashed", title: "This tab crashed", message: "Something went wrong while showing this page.", hints: ["Reload to try again. Your other tabs are fine."], canRetry: true, canBypass: false, autoRetry: false };
  }
  return { kind: "generic", title: "This page couldn't load", message: `Squelch couldn't open ${host}.`, hints: ["Try again in a moment."], canRetry: true, canBypass: false, autoRetry: false };
}

// HTTPS-only mode tried a secure connection for an http:// address and the site didn't offer one.
export function httpsOnlyError(host) {
  return {
    kind: "https-only",
    title: "Secure connection not available",
    message: `${host} doesn't support a secure (HTTPS) connection, so anyone on your network could see or change what you send.`,
    hints: ["Don't enter passwords or payment details on this site.", "If it's a site you trust, you can continue over an unsecured connection."],
    canRetry: true,
    canBypass: true,
    autoRetry: false,
    proceedLabel: `Continue to ${host} (not secure)`,
    bypassDetail: "Squelch will open this site over HTTP from now on. You can undo this in Settings › Privacy."
  };
}

// Backoff for automatic retries while an error page is visible: 5s, 10s, 20s ... up to 5 minutes.
export function retryDelay(attempt) {
  return Math.min(5000 * 2 ** Math.max(0, attempt), 300_000);
}
