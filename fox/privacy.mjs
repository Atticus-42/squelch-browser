// Encrypted DNS providers people commonly pick (DNS-over-HTTPS templates).
export const SECURE_DNS = Object.freeze([
  { id: "off", name: "Off — use my network's DNS" },
  { id: "automatic", name: "Automatic — encrypt when my DNS provider supports it" },
  { id: "cloudflare", name: "Cloudflare (1.1.1.1)", url: "https://cloudflare-dns.com/dns-query" },
  { id: "quad9", name: "Quad9 (blocks known malware sites)", url: "https://dns.quad9.net/dns-query" },
  { id: "mullvad", name: "Mullvad (no logging)", url: "https://dns.mullvad.net/dns-query" },
  { id: "adguard", name: "AdGuard (blocks ads and trackers)", url: "https://dns.adguard-dns.com/dns-query" },
  { id: "google", name: "Google Public DNS", url: "https://dns.google/dns-query" },
  { id: "nextdns", name: "NextDNS", url: "https://dns.nextdns.io" },
  { id: "custom", name: "Custom…" }
]);

export function secureDnsPrefs(settings) {
  const saved = settings?.secureDns ?? {};
  const option = SECURE_DNS.find(item => item.id === saved.mode) ?? SECURE_DNS.find(item => item.id === "automatic");
  const custom = typeof saved.custom === "string" && /^https:\/\/[^\s]+$/u.test(saved.custom) ? saved.custom : "";
  return { mode: option.id === "custom" && !custom ? "automatic" : option.id, custom };
}

// Settings for Electron's app.configureHostResolver.
export function hostResolverConfig(prefs) {
  if (prefs.mode === "off") return { enableBuiltInResolver: true, secureDnsMode: "off", secureDnsServers: [] };
  if (prefs.mode === "automatic") return { enableBuiltInResolver: true, secureDnsMode: "automatic", secureDnsServers: [] };
  const url = prefs.mode === "custom" ? prefs.custom : SECURE_DNS.find(item => item.id === prefs.mode)?.url;
  return { enableBuiltInResolver: true, secureDnsMode: "secure", secureDnsServers: [url] };
}

// Addresses on this computer or the home network, which rarely have HTTPS and don't need it.
export function isLocalHost(host) {
  const name = String(host ?? "").toLowerCase().replace(/^\[|\]$/gu, "");
  if (!name || name === "localhost" || /\.(localhost|local|lan|home|internal|test)$/u.test(name) || (!name.includes(".") && !name.includes(":"))) return true;
  if (name === "::1" || /^f[cd][0-9a-f]{2}:/u.test(name) || /^fe80:/u.test(name)) return true;
  const ip = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u.exec(name);
  if (!ip) return false;
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

// The HTTPS address to try instead of an HTTP one, or null when the page should load as it is.
export function httpsUpgrade(url, exceptions = []) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname;
  // An exception covers the site and its subdomains (some sites hop between random subdomains).
  const excepted = exceptions.some(site => host === site || host.endsWith(`.${site}`));
  if (parsed.protocol !== "http:" || isLocalHost(host) || excepted) return null;
  // A non-standard port is usually a service without HTTPS on the same port; leave it alone.
  if (parsed.port && parsed.port !== "80") return null;
  parsed.protocol = "https:";
  parsed.port = "";
  return parsed.href;
}
