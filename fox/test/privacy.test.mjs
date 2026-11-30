import test from "node:test";
import assert from "node:assert/strict";

import { hostResolverConfig, httpsUpgrade, isLocalHost, secureDnsPrefs } from "../privacy.mjs";

test("upgrades public http addresses to https, but not local ones or exceptions", () => {
  assert.equal(httpsUpgrade("http://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(httpsUpgrade("http://example.com:80/"), "https://example.com/");
  assert.equal(httpsUpgrade("https://example.com/"), null);
  assert.equal(httpsUpgrade("http://example.com:8080/"), null, "custom ports are left alone");
  assert.equal(httpsUpgrade("http://old.example/", ["old.example"]), null);
  assert.equal(httpsUpgrade("http://random123.old.example/", ["old.example"]), null, "covers subdomains");
  assert.equal(httpsUpgrade("http://notold.example/", ["old.example"]), "https://notold.example/");
  for (const host of ["localhost", "127.0.0.1", "192.168.1.1", "10.0.0.5", "172.20.1.1", "router", "nas.local", "app.test", "[::1]"]) {
    assert.equal(isLocalHost(host.replace(/^\[|\]$/gu, "")), true, host);
    assert.equal(httpsUpgrade(`http://${host}/`), null, host);
  }
  assert.equal(isLocalHost("172.40.1.1"), false);
  assert.equal(isLocalHost("example.com"), false);
});

test("maps the encrypted DNS choice to Chromium's resolver settings", () => {
  assert.deepEqual(hostResolverConfig(secureDnsPrefs({})), { enableBuiltInResolver: true, secureDnsMode: "automatic", secureDnsServers: [] });
  assert.deepEqual(hostResolverConfig(secureDnsPrefs({ secureDns: { mode: "quad9" } })).secureDnsServers, ["https://dns.quad9.net/dns-query"]);
  assert.equal(hostResolverConfig(secureDnsPrefs({ secureDns: { mode: "off" } })).secureDnsMode, "off");
  assert.deepEqual(hostResolverConfig(secureDnsPrefs({ secureDns: { mode: "custom", custom: "https://dns.example/dns-query" } })).secureDnsServers, ["https://dns.example/dns-query"]);
  assert.equal(secureDnsPrefs({ secureDns: { mode: "custom", custom: "http://insecure" } }).mode, "automatic");
});
