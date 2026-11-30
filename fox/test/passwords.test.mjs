import test from "node:test";
import assert from "node:assert/strict";

import {
  credentialsFromCsv, credentialsToCsv, generatePassword, loginDecision, originOf, parseCsv, passwordHealth, passwordStrength
} from "../passwords.mjs";

test("generates strong passwords with every kind of character and no look-alikes", () => {
  for (let run = 0; run < 50; run++) {
    const password = generatePassword();
    assert.equal(password.length, 20);
    assert.match(password, /[a-z]/u);
    assert.match(password, /[A-Z]/u);
    assert.match(password, /\d/u);
    assert.match(password, /[^A-Za-z0-9]/u);
    assert.doesNotMatch(password, /[lIO01]/u);
    assert.equal(passwordStrength(password), "strong");
  }
  assert.match(generatePassword({ length: 12, symbols: false }), /^[A-Za-z2-9]{12}$/u);
  assert.equal(generatePassword({ length: 3 }).length, 8);
  assert.equal(generatePassword({ length: 500 }).length, 64);
});

test("rates weak and reused passwords without exposing them", () => {
  assert.equal(passwordStrength("password1"), "weak");
  assert.equal(passwordStrength("abcdefgh"), "weak");
  assert.equal(passwordStrength("Tr0ub4dor&3"), "ok");
  const health = passwordHealth([
    { id: "a", password: "same-Password-123" }, { id: "b", password: "same-Password-123" }, { id: "c", password: "123456" }
  ]);
  assert.deepEqual(health, [
    { id: "a", weak: false, reused: true }, { id: "b", weak: false, reused: true }, { id: "c", weak: true, reused: false }
  ]);
  assert.ok(health.every(item => !("password" in item)));
});

test("decides whether to save, update, or stay quiet after a sign-in", () => {
  const saved = [{ id: "1", username: "sam", password: "old" }];
  assert.deepEqual(loginDecision(saved, { username: "sam", password: "old" }), { action: "none" });
  assert.deepEqual(loginDecision(saved, { username: "sam", password: "new" }), { action: "update", id: "1" });
  assert.deepEqual(loginDecision(saved, { username: "alex", password: "x" }), { action: "save" });
  assert.deepEqual(loginDecision(saved, { username: "", password: "changed" }), { action: "update", id: "1", username: "sam" });
  assert.deepEqual(loginDecision([], { username: "", password: "x" }), { action: "save" });
});

test("imports password exports from Chrome, Firefox, and Bitwarden", () => {
  const chrome = 'name,url,username,password,note\r\nexample.com,https://example.com/login,sam,"pa,ss""word",\r\nbad,,x,y,\r\n';
  assert.deepEqual(credentialsFromCsv(chrome), {
    credentials: [{ origin: "https://example.com", username: "sam", password: 'pa,ss"word' }], skipped: 1
  });
  const firefox = '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n"https://accounts.example.org","me@example.org","hunter22",,"https://accounts.example.org","{1}","1","1","1"\n';
  assert.equal(credentialsFromCsv(firefox).credentials[0].origin, "https://accounts.example.org");
  const bitwarden = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Site,,,0,site.example,bw-user,bw-pass,\n";
  assert.deepEqual(credentialsFromCsv(bitwarden).credentials, [{ origin: "https://site.example", username: "bw-user", password: "bw-pass" }]);
  assert.throws(() => credentialsFromCsv("a,b\n1,2\n"), /password export/);
  assert.equal(originOf("android://abc@com.example"), null);
});

test("exports in Chrome's format and reads its own export back", () => {
  const csv = credentialsToCsv([{ origin: "https://example.com", username: "sam", password: 'a"b,c' }]);
  assert.equal(parseCsv(csv)[0].join(","), "name,url,username,password,note");
  assert.deepEqual(credentialsFromCsv(csv).credentials, [{ origin: "https://example.com", username: "sam", password: 'a"b,c' }]);
});

test("imports and exports two-factor secrets in the login_totp column", () => {
  const bitwarden = 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Example,,,0,https://example.com/login,sam,pw-1,otpauth://totp/Example:sam?secret=GEZDGNBVGY3TQOJQ&issuer=Example&digits=8\n,,login,Plain,,,0,https://plain.example,kim,pw-2,gezd gnbv gy3t qojq\n,,login,Bad,,,0,https://bad.example,lee,pw-3,not a secret!\n,,login,None,,,0,https://none.example,max,pw-4,\n';
  const result = credentialsFromCsv(bitwarden);
  assert.deepEqual(result.credentials.map(item => [item.username, item.totp]), [
    ["sam", "otpauth://totp/Example:sam?secret=GEZDGNBVGY3TQOJQ&issuer=Example&digits=8"],
    ["kim", "GEZDGNBVGY3TQOJQ"],
    ["lee", undefined],
    ["max", undefined]
  ]);
  assert.equal(result.badTotp, 1, "a bad secret keeps the login and is counted");
  assert.equal(credentialsFromCsv("url,username,password,totp\nhttps://a.example,x,y,GEZDGNBV\n").credentials[0].totp, "GEZDGNBV");

  const csv = credentialsToCsv([
    { origin: "https://example.com", username: "sam", password: "pw", totp: "GEZDGNBVGY3TQOJQ" },
    { origin: "https://other.example", username: "kim", password: "pw2" }
  ]);
  assert.match(csv.split("\r\n")[0], /,login_totp$/u);
  assert.deepEqual(credentialsFromCsv(csv).credentials.map(item => item.totp), ["GEZDGNBVGY3TQOJQ", undefined]);
  assert.doesNotMatch(credentialsToCsv([{ origin: "https://a.example", username: "u", password: "p" }]), /login_totp/u);
});
