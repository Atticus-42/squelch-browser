import test from "node:test";
import assert from "node:assert/strict";

import { byteCapacity, dataBits, encodeQr, errorCorrection, formatBits, generatorPolynomial, penalty, qrRows, qrSvg, smallestVersion, versionBits } from "../qr.mjs";

// Whole symbols (all modules, row by row, as hex) produced by an independent QR library with the mask forced.
const VECTORS = [
  { text: "https://a.io/x", mask: 0, version: 1, size: 21, hex: "1fc67f828a0dd1176e92bb75d5d82520ff55fc0140154012fceb887ce5e972252522800bd9ff375e083677520aba1ad5d6c5609025fd01b" },
  { text: "https://example.com/path?query=value&other=1", mask: 3, version: 4, size: 33, hex: "1fdddf27f82fc2f20dd24eb176eb6e3abb740c9a5d824c18a0ff55555fc0301a4016e10f94b5caa9d36d3a160fee2658a35157926a9819c4e213610bd0580403af9b9676278d4cd4d47ed9bf3e51d9a37214a07668510c8df761a69d8c63b4d22aa4c7514ffc5f300a1f18d7f4a0dd420afc7e3d74d4b3f6babe7815dd4a283b208cfcbf3fda6ca14" },
  { text: "https://example.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", mask: 5, version: 5, size: 37, hex: "1fccceb47f82d3306a0dd5f8f4976ea37732bb742a7205d826dae0a0ff555555fc02e812a0105845dece8d720a31b271e16ef8fc6de0c99336f5313690c55f91d4135ce609ef76a3a21df7ceb09cd551602ad914f95b78a5774e86a8929fc6a5edc81233730a4db6d509ed5108129f6bdafeb363ddf6815904dc9161d8e7084223bf6fb085bfd00c9f91887f378bb54608b18ae2774ab09ff5ba58a17e2dd02da340e09c06aab3fdaf13169" },
  { text: "https://example.com/bcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbc?q=1", mask: 2, version: 8, size: 49, hex: "1fcbd3206a17f82142ed62ba0dd7e26cd50d76eab74b95f4bb754a4ffd085d82e812306a20ff555555555fc025d88eb06017c565fca7f7c4119f5de847c43c3d5583543f742e006b0421ccfb4fca5f2de0c77a5e9c2d6369c7583dc1d5036685084a3c5511bd377ac1d30545c846813751f55d5c2de10801eb04e144971f42798564ef346f947c57c0ddf8357dfa2e598eb0625f5d41d42f55d98b0322f958c77d8edf835fdcf42e126b0204c7aae102f65d64ddc52f8c1437adc928f9b7f761c148902005f5f582c3f9f41df77a354502d7f36ab159ec32181aea9a0574b3900a7b55e81577be8414236e85a837bfdc76692eb0201c4991fca7ffd00c9323e848c7f2045583557e0b3898eb02217591c7c87dfdbaa45e1f0dbcdd5ac6e8f509208c4ec568383fd825190360f" },
  { text: "https://example.org/xyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyzxyz", mask: 6, version: 10, size: 57, hex: "1fd4dc175767e7f82ce428d60d120dd7a8530290f976e85edde3f7f4bb7523657f2c525d8245bb62561e20ff55555555555fc00fbf088d610013f152e7cb90697c4d04f86fee7f97fc5314c1ac1aee539d05760d64cd2654a33d95d492a04369175aeda157db2b3ec1acd90523e854441c0da2645d847927c80f4d21abb7d6685a1748ff88868c95a2ead8f0d6097eae5d625079cc9b0955a98ce7e7e951b6ffbf1ac12bf1671a5500d20cb6c0e14189d94523d656dcf5a7db05fc77cdf41a87c0e375c08c44463fd5ad90579cfb5028a858e2fc368d8fce3fdf888a7f613895830d60c3e76020380fdc8cb792f06bbefee98e134f6611ac139ae6106e86086188b7b258f95d9f8360f3ebdfc2f4f02bb26e2bc1cc883a55619544445190699445bdcb310e9a1e4bcecb6bbf358304d8888774145b3036d60f3a77b46606f148cb8141e1be6e7f7953577aef1ac93bfe73ccd8e0d69e8077c60fd5957f200d81be2c37d887f624035c1ae5720a4dc08c4442397538dbff14b9f0baf1367474ae345d1cc2a7888866e0933acd8d70a9ffd46ee28b18468" }
];

const hexOf = qr => {
  const bits = qr.modules.flat().map(dark => (dark ? "1" : "0")).join("");
  return BigInt(`0b${bits}`).toString(16).padStart(Math.ceil(bits.length / 4), "0");
};

for (const vector of VECTORS) {
  test(`version ${vector.version} symbol for ${vector.text.slice(0, 30)} matches the reference modules`, () => {
    const qr = encodeQr(vector.text, { mask: vector.mask });
    assert.equal(qr.version, vector.version);
    assert.equal(qr.size, vector.size);
    assert.equal(hexOf(qr), vector.hex);
  });
}

test("Reed-Solomon: the textbook 1-M example (HELLO WORLD) gets its known error-correction codewords", () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(errorCorrection(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test("the degree-10 generator polynomial has the standard coefficients", () => {
  // alpha exponents 251, 67, 46, 61, 118, 70, 64, 94, 32, 45 (the leading 1 is left out)
  const exp = [1];
  for (let index = 1; index < 255; index++) {
    let value = exp[index - 1] << 1;
    if (value & 256) value ^= 0x11d;
    exp.push(value);
  }
  assert.deepEqual(generatorPolynomial(10), [251, 67, 46, 61, 118, 70, 64, 94, 32, 45].map(power => exp[power]));
});

test("format and version information use the standard BCH codes", () => {
  assert.equal(formatBits(0), 0b101010000010010);
  assert.equal(formatBits(5), 0b100000011001110);
  assert.equal(versionBits(7), 0x07c94);
  assert.equal(versionBits(8), 0x085bc);
  assert.equal(versionBits(10), 0x0a4d3);
});

test("byte-mode capacity at level M, and the smallest version that fits", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(byteCapacity), [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
  assert.equal(smallestVersion(14), 1);
  assert.equal(smallestVersion(15), 2);
  assert.equal(smallestVersion(213), 10);
  assert.equal(smallestVersion(214), null);
  assert.equal(encodeQr("x".repeat(214)), null);
});

test("data codewords: mode, length, bytes, terminator, then the 0xEC 0x11 padding", () => {
  const words = dataBits([...new TextEncoder().encode("hi")], 1);
  assert.equal(words.length, 16);
  assert.deepEqual(words.slice(0, 4), [0x40, 0x26, 0x86, 0x90]);
  assert.deepEqual(words.slice(4, 8), [0xec, 0x11, 0xec, 0x11]);
});

test("with no mask forced, the lowest-penalty mask is chosen", () => {
  const url = "https://example.com/some/page?x=1";
  const best = encodeQr(url);
  const scores = [0, 1, 2, 3, 4, 5, 6, 7].map(mask => penalty(encodeQr(url, { mask }).modules));
  assert.equal(scores[best.mask], Math.min(...scores));
});

test("a 200-character address fits (version 10) and non-ASCII text is encoded as UTF-8", () => {
  assert.equal(encodeQr("https://example.com/" + "a".repeat(180)).version, 10);
  assert.equal(encodeQr("é".repeat(20)).version, 3);
});

test("the SVG has a quiet zone and a path of dark modules", () => {
  const qr = encodeQr("https://a.io/x");
  const svg = qrSvg(qr);
  assert.match(svg, /viewBox="0 0 29 29"/u);
  assert.ok(svg.includes("<path"));
  assert.equal(qrRows(qr).length, 21);
  assert.ok(qrRows(qr)[0].startsWith("#######"));
});
