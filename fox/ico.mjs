// Writes Windows .ico files (used for the taskbar menu's icons). Each image is a top-down BGRA
// bitmap, as Electron's nativeImage.toBitmap() returns on Windows, stored as a 32-bit DIB whose
// alpha channel gives the transparency (the AND mask is left empty).
export function icoFromBitmaps(images) {
  const list = images.filter(image => Number.isInteger(image?.size) && image.size > 0 && image.size <= 256 && image.bgra?.length === image.size * image.size * 4);
  if (!list.length) throw new Error("no usable images");
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(list.length, 4);
  const directory = Buffer.alloc(16 * list.length);
  const blobs = list.map(({ size, bgra }) => dib(size, bgra));
  let offset = header.length + directory.length;
  list.forEach(({ size }, index) => {
    const at = index * 16;
    directory.writeUInt8(size === 256 ? 0 : size, at);
    directory.writeUInt8(size === 256 ? 0 : size, at + 1);
    directory.writeUInt8(0, at + 2);
    directory.writeUInt8(0, at + 3);
    directory.writeUInt16LE(1, at + 4);
    directory.writeUInt16LE(32, at + 6);
    directory.writeUInt32LE(blobs[index].length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += blobs[index].length;
  });
  return Buffer.concat([header, directory, ...blobs]);
}

function dib(size, bgra) {
  const maskRow = Math.ceil(size / 32) * 4;
  const info = Buffer.alloc(40);
  info.writeUInt32LE(40, 0);
  info.writeInt32LE(size, 4);
  info.writeInt32LE(size * 2, 8); // colour rows plus mask rows
  info.writeUInt16LE(1, 12);
  info.writeUInt16LE(32, 14);
  info.writeUInt32LE(0, 16);
  info.writeUInt32LE(size * size * 4 + maskRow * size, 20);
  const pixels = Buffer.alloc(size * size * 4);
  // DIB rows run bottom to top.
  for (let row = 0; row < size; row++) bgra.copy(pixels, (size - 1 - row) * size * 4, row * size * 4, (row + 1) * size * 4);
  return Buffer.concat([info, pixels, Buffer.alloc(maskRow * size)]);
}
