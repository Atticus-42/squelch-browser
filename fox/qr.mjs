// A compact QR code encoder: byte mode, error correction level M, versions 1 to 10 (up to 213
// bytes), which covers page addresses up to about 200 characters. Runs fully offline.

// Per version: error-correction codewords per block, and the blocks as [count, data codewords].
const BLOCKS = {
  1: [10, [[1, 16]]], 2: [16, [[1, 28]]], 3: [26, [[1, 44]]], 4: [18, [[2, 32]]], 5: [24, [[2, 43]]],
  6: [16, [[4, 27]]], 7: [18, [[4, 31]]], 8: [22, [[2, 38], [2, 39]]], 9: [22, [[3, 36], [2, 37]]], 10: [26, [[4, 43], [1, 44]]]
};
const ALIGNMENT = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const REMAINDER_BITS = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };
export const MAX_VERSION = 10;

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let value = 1;
  for (let power = 0; power < 255; power++) {
    EXP[power] = value;
    LOG[value] = power;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let power = 255; power < 512; power++) EXP[power] = EXP[power - 255];
}
const multiply = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

// The generator polynomial for `degree` error-correction codewords (highest power first, leading 1 left out).
export function generatorPolynomial(degree) {
  let poly = [1];
  for (let power = 0; power < degree; power++) {
    const next = new Array(poly.length + 1).fill(0);
    poly.forEach((coefficient, index) => {
      next[index] ^= coefficient;
      next[index + 1] ^= multiply(coefficient, EXP[power]);
    });
    poly = next;
  }
  return poly.slice(1);
}

// The error-correction codewords for one block of data codewords.
export function errorCorrection(data, degree) {
  const generator = generatorPolynomial(degree);
  const remainder = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift();
    remainder.push(0);
    generator.forEach((coefficient, index) => { remainder[index] ^= multiply(coefficient, factor); });
  }
  return remainder;
}

const dataCodewords = version => BLOCKS[version][1].reduce((sum, [count, size]) => sum + count * size, 0);
export const byteCapacity = version => dataCodewords(version) - (version < 10 ? 2 : 3);

export function smallestVersion(length) {
  for (let version = 1; version <= MAX_VERSION; version++) if (length <= byteCapacity(version)) return version;
  return null;
}

// Mode, length, the bytes, a terminator and padding, as codewords.
export function dataBits(bytes, version) {
  const bits = [];
  const push = (value, count) => { for (let at = count - 1; at >= 0; at--) bits.push((value >>> at) & 1); };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  const capacity = dataCodewords(version) * 8;
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const words = [];
  for (let at = 0; at < bits.length; at += 8) words.push(parseInt(bits.slice(at, at + 8).join(""), 2));
  for (let pad = 0; words.length < dataCodewords(version); pad++) words.push(pad % 2 ? 0x11 : 0xec);
  return words;
}

// Data and error-correction codewords, interleaved across blocks.
export function interleave(words, version) {
  const [ecSize, groups] = BLOCKS[version];
  const blocks = [];
  let at = 0;
  for (const [count, size] of groups) {
    for (let index = 0; index < count; index++) {
      const data = words.slice(at, at + size);
      at += size;
      blocks.push({ data, ec: errorCorrection(data, ecSize) });
    }
  }
  const result = [];
  const longest = Math.max(...blocks.map(block => block.data.length));
  for (let index = 0; index < longest; index++) for (const block of blocks) if (index < block.data.length) result.push(block.data[index]);
  for (let index = 0; index < ecSize; index++) for (const block of blocks) result.push(block.ec[index]);
  return result;
}

const bit = (value, index) => ((value >>> index) & 1) === 1;

export function formatBits(mask) {
  // Level M is 00; BCH(15,5) with generator 0x537, then XOR 0x5412.
  const data = mask;
  let remainder = data;
  for (let step = 0; step < 10; step++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

export function versionBits(version) {
  // BCH(18,6) with generator 0x1F25.
  let remainder = version;
  for (let step = 0; step < 12; step++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
  return (version << 12) | remainder;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => ((((x * y) % 2) + ((x * y) % 3)) % 2) === 0,
  (x, y) => ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0
];

// The lower the better: runs of one colour, 2x2 blocks, finder-like patterns and the dark/light balance.
export function penalty(modules) {
  const size = modules.length;
  let score = 0;
  const lines = [];
  for (let index = 0; index < size; index++) {
    lines.push(modules[index]);
    lines.push(modules.map(row => row[index]));
  }
  for (const line of lines) {
    let run = 1;
    for (let at = 1; at <= size; at++) {
      if (at < size && line[at] === line[at - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    const text = line.map(value => (value ? "1" : "0")).join("");
    for (const pattern of ["10111010000", "00001011101"]) {
      for (let from = text.indexOf(pattern); from !== -1; from = text.indexOf(pattern, from + 1)) score += 40;
    }
  }
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const value = modules[y][x];
      if (value === modules[y][x + 1] && value === modules[y + 1][x] && value === modules[y + 1][x + 1]) score += 3;
    }
  }
  const dark = modules.flat().filter(Boolean).length;
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

function baseMatrix(version) {
  const size = 17 + 4 * version;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y][x] = dark;
    fixed[y][x] = true;
  };
  for (let index = 0; index < size; index++) {
    set(6, index, index % 2 === 0);
    set(index, 6, index % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, distance !== 2 && distance !== 4);
      }
    }
  }
  const centers = ALIGNMENT[version];
  centers.forEach((cy, row) => {
    centers.forEach((cx, column) => {
      const last = centers.length - 1;
      if ((row === 0 && column === 0) || (row === 0 && column === last) || (row === last && column === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    });
  });
  return { size, modules, fixed, set };
}

function drawFormat(set, size, mask) {
  const bits = formatBits(mask);
  for (let index = 0; index <= 5; index++) set(8, index, bit(bits, index));
  set(8, 7, bit(bits, 6));
  set(8, 8, bit(bits, 7));
  set(7, 8, bit(bits, 8));
  for (let index = 9; index < 15; index++) set(14 - index, 8, bit(bits, index));
  for (let index = 0; index < 8; index++) set(size - 1 - index, 8, bit(bits, index));
  for (let index = 8; index < 15; index++) set(8, size - 15 + index, bit(bits, index));
  set(8, size - 8, true);
}

function drawVersion(set, size, version) {
  if (version < 7) return;
  const bits = versionBits(version);
  for (let index = 0; index < 18; index++) {
    const a = size - 11 + (index % 3);
    const b = Math.floor(index / 3);
    set(a, b, bit(bits, index));
    set(b, a, bit(bits, index));
  }
}

// Encodes text as UTF-8 bytes. `mask` (0 to 7) forces a mask pattern; by default the best one is chosen.
// Returns { version, size, mask, modules } (modules[row][column] is true for a dark module), or null if too long.
export function encodeQr(text, { mask = null } = {}) {
  const bytes = [...new TextEncoder().encode(String(text))];
  const version = smallestVersion(bytes.length);
  if (!version) return null;
  const codewords = interleave(dataBits(bytes, version), version);
  const stream = [];
  for (const word of codewords) for (let at = 7; at >= 0; at--) stream.push((word >>> at) & 1);
  for (let pad = 0; pad < REMAINDER_BITS[version]; pad++) stream.push(0);

  const { size, modules, fixed, set } = baseMatrix(version);
  drawFormat(set, size, 0);
  drawVersion(set, size, version);
  // Data goes in two-column strips from the bottom right, up and down in turn, skipping the timing column.
  const cells = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset++) {
        const x = right - offset;
        if (!fixed[y][x]) cells.push([x, y]);
      }
    }
    upward = !upward;
  }
  cells.forEach(([x, y], index) => { modules[y][x] = stream[index] === 1; });

  const build = chosen => {
    const result = modules.map(row => row.slice());
    for (const [x, y] of cells) if (MASKS[chosen](x, y)) result[y][x] = !result[y][x];
    const apply = (px, py, dark) => { result[py][px] = dark; };
    drawFormat(apply, size, chosen);
    drawVersion(apply, size, version);
    return result;
  };
  if (mask !== null) return { version, size, mask, modules: build(mask) };
  let best = null;
  for (let candidate = 0; candidate < 8; candidate++) {
    const built = build(candidate);
    const score = penalty(built);
    if (!best || score < best.score) best = { score, mask: candidate, modules: built };
  }
  return { version, size, mask: best.mask, modules: best.modules };
}

// "#" for dark and "." for light, one string per row.
export const qrRows = qr => qr.modules.map(row => row.map(dark => (dark ? "#" : ".")).join(""));

// An SVG of the code with the standard four-module quiet zone.
export function qrSvg(qr, { margin = 4, dark = "#000", light = "#fff" } = {}) {
  const total = qr.size + margin * 2;
  const path = [];
  qr.modules.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) { x++; continue; }
      let end = x;
      while (end < row.length && row[end]) end++;
      path.push(`M${x + margin} ${y + margin}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR code">`
    + `<rect width="${total}" height="${total}" fill="${light}"/><path d="${path.join("")}" fill="${dark}"/></svg>`;
}
