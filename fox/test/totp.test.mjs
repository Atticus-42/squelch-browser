import test from "node:test";
import assert from "node:assert/strict";

import { base32Decode, base32Encode, currentTotp, parseTotp, serializeTotp, totpCode, totpToUri } from "../totp.mjs";

// RFC 6238 appendix B: the shared secret is the ASCII string repeated to the hash's block size.
const SECRETS = {
  SHA1: Buffer.from("12345678901234567890"),
  SHA256: Buffer.from("12345678901234567890123456789012"),
  SHA512: Buffer.from("1234567890123456789012345678901234567890123456789012345678901234")
};
const VECTORS = [
  [59, "94287082", "46119246", "90693936"],
  [1111111109, "07081804", "68084774", "25091201"],
  [1111111111, "14050471", "67062674", "99943326"],
  [1234567890, "89005924", "91819424", "93441116"],
  [2000000000, "69279037", "90698825", "38618901"],
  [20000000000, "65353130", "77737706", "47863826"]
];
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

test("matches the RFC 6238 test vectors for SHA1, SHA256 and SHA512", () => {
  for (const [seconds, sha1, sha256, sha512] of VECTORS) {
    for (const [algorithm, expected] of [["SHA1", sha1], ["SHA256", sha256], ["SHA512", sha512]]) {
      assert.equal(totpCode(SECRETS[algorithm], { time: seconds * 1000, digits: 8, algorithm }), expected, `${algorithm} at ${seconds}`);
    }
  }
});

test("six-digit codes are the last six of the eight-digit code, and 60 s periods step slower", () => {
  assert.equal(totpCode(SECRETS.SHA1, { time: 59_000 }), "287082");
  assert.equal(totpCode(SECRET, { time: 59_000, period: 60 }), totpCode(SECRET, { time: 0, period: 60 }));
  assert.notEqual(totpCode(SECRET, { time: 59_000 }), totpCode(SECRET, { time: 60_000 }));
});

test("base32 secrets decode with spaces, dashes, lowercase and padding, and reject junk", () => {
  assert.equal(base32Decode(SECRET).toString(), "12345678901234567890");
  assert.equal(base32Decode("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq====").toString(), "12345678901234567890");
  assert.equal(base32Encode(Buffer.from("12345678901234567890")), SECRET);
  for (const bad of ["", "not base32!", "A1B8", "1"]) assert.throws(() => base32Decode(bad), /valid two-factor secret/u);
});

test("parses a bare secret and otpauth addresses with issuer, digits, period and algorithm", () => {
  assert.deepEqual(parseTotp("gezd gnbv gy3t qojq gezd gnbv gy3t qojq"), { digits: 6, period: 30, algorithm: "SHA1", secret: SECRET });
  const parsed = parseTotp(`otpauth://totp/Example%20Co:sam%40example.test?secret=${SECRET}&issuer=Example%20Co&digits=8&period=60&algorithm=sha512`);
  assert.deepEqual(parsed, { digits: 8, period: 60, algorithm: "SHA512", issuer: "Example Co", account: "sam@example.test", secret: SECRET });
  assert.equal(parseTotp("otpauth://totp/me?secret=GEZDGNBV&digits=7&period=45").digits, 6, "unsupported digits fall back");
  assert.equal(parseTotp("otpauth://totp/me?secret=GEZDGNBV&digits=7&period=45").period, 30);
  assert.equal(parseTotp("otpauth://totp/Label:me?secret=GEZDGNBV").issuer, "Label", "issuer from the label");
  assert.throws(() => parseTotp("otpauth://hotp/me?secret=GEZDGNBV&counter=1"), /time-based/u);
  assert.throws(() => parseTotp("otpauth://totp/me?secret=GEZDGNBV&algorithm=MD5"), /algorithm/u);
  assert.throws(() => parseTotp("otpauth://totp/me"), /valid two-factor secret/u);
  assert.throws(() => parseTotp("   "), /otpauth/u);
});

test("errors never contain the secret", () => {
  for (const input of ["SECRETSECRET1!", "otpauth://totp/me?secret=SECRET99SECRET&algorithm=MD5"]) {
    assert.throws(() => parseTotp(input), error => !/SECRET/u.test(error.message));
  }
});

test("round-trips through the stored form, and the countdown follows the period", () => {
  const config = parseTotp(`otpauth://totp/Example:sam?secret=${SECRET}&issuer=Example&digits=8&algorithm=SHA256`);
  assert.deepEqual(parseTotp(serializeTotp(config)), config);
  assert.equal(serializeTotp(parseTotp("GEZDGNBVGY3TQOJQ")), "GEZDGNBVGY3TQOJQ");
  assert.match(totpToUri(config, { account: "a b" }), /^otpauth:\/\/totp\/Example:a%20b\?secret=/u);
  const at = currentTotp(parseTotp(SECRET), 59_000);
  assert.deepEqual({ code: at.code, remaining: at.remaining, period: at.period }, { code: "287082", remaining: 1, period: 30 });
  assert.equal(currentTotp(SECRET, 60_000).remaining, 30);
});
