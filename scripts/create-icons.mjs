import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';

const source = 'assets/icon.svg';
const png = size => sharp(source, { density: 300 }).resize(size, size).png().toBuffer();
fs.writeFileSync('assets/icon.png', await png(1024));

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const images = await Promise.all(icoSizes.map(png));
const header = Buffer.alloc(6 + images.length * 16);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach((image, index) => {
  const position = 6 + index * 16;
  header.writeUInt8(icoSizes[index] === 256 ? 0 : icoSizes[index], position);
  header.writeUInt8(icoSizes[index] === 256 ? 0 : icoSizes[index], position + 1);
  header.writeUInt16LE(1, position + 4);
  header.writeUInt16LE(32, position + 6);
  header.writeUInt32LE(image.length, position + 8);
  header.writeUInt32LE(offset, position + 12);
  offset += image.length;
});
fs.writeFileSync('assets/icon.ico', Buffer.concat([header, ...images]));

if (process.platform === 'darwin') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'c0dex-icon-'));
  const iconset = path.join(directory, 'C0dex.iconset');
  fs.mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    fs.writeFileSync(path.join(iconset, `icon_${size}x${size}.png`), await png(size));
    fs.writeFileSync(path.join(iconset, `icon_${size}x${size}@2x.png`), await png(size * 2));
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', 'assets/icon.icns']);
  fs.rmSync(directory, { recursive: true, force: true });
}
