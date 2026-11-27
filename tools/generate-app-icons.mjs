import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// Draws the app icon without an image library: a rounded square with a cyan-to-violet gradient,
// an antenna mast and two signal arcs on each side.
const ACCENT_START = [34, 211, 238];
const ACCENT_END = [167, 139, 250];
const GLYPH_COLOR = [4, 34, 43];
const SUPERSAMPLE = 4;

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function calculateCrc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildPngChunk(type, data) {
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const chunk = Buffer.alloc(8 + data.length + 4);
  chunk.writeUInt32BE(data.length, 0);
  typeAndData.copy(chunk, 4);
  chunk.writeUInt32BE(calculateCrc32(typeAndData), 8 + data.length);
  return chunk;
}

function encodePng(sizePx, readPixel) {
  const rowLength = 1 + sizePx * 4;
  const raw = Buffer.alloc(rowLength * sizePx);
  for (let y = 0; y < sizePx; y += 1) {
    for (let x = 0; x < sizePx; x += 1) raw.set(readPixel(x, y), y * rowLength + 1 + x * 4);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(sizePx, 0);
  header.writeUInt32BE(sizePx, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), buildPngChunk('IHDR', header), buildPngChunk('IDAT', deflateSync(raw, { level: 9 })), buildPngChunk('IEND', Buffer.alloc(0))]);
}

// Coordinates are in a unit square, from 0 to 1.
function readIconColorAt(u, v) {
  const cornerRadius = 0.22;
  const distanceToCornerX = Math.max(cornerRadius - u, u - (1 - cornerRadius), 0);
  const distanceToCornerY = Math.max(cornerRadius - v, v - (1 - cornerRadius), 0);
  if (Math.hypot(distanceToCornerX, distanceToCornerY) > cornerRadius) return null;
  const gradientProgress = (u + v) / 2;
  const background = ACCENT_START.map((start, channel) => start + (ACCENT_END[channel] - start) * gradientProgress);
  const centerX = 0.5;
  const antennaTopY = 0.4;
  const isMast = Math.abs(u - centerX) < 0.035 && v > antennaTopY && v < 0.8;
  const isTip = Math.hypot(u - centerX, v - antennaTopY) < 0.075;
  const distanceFromTip = Math.hypot(u - centerX, v - antennaTopY);
  const isBesideMast = Math.abs(v - antennaTopY) < Math.abs(u - centerX) * 0.9;
  const isArc = isBesideMast && (Math.abs(distanceFromTip - 0.17) < 0.028 || Math.abs(distanceFromTip - 0.29) < 0.028);
  return isMast || isTip || isArc ? GLYPH_COLOR : background;
}

function drawIcon(sizePx) {
  return encodePng(sizePx, (x, y) => {
    const sum = [0, 0, 0, 0];
    for (let sampleY = 0; sampleY < SUPERSAMPLE; sampleY += 1) {
      for (let sampleX = 0; sampleX < SUPERSAMPLE; sampleX += 1) {
        const color = readIconColorAt((x + (sampleX + 0.5) / SUPERSAMPLE) / sizePx, (y + (sampleY + 0.5) / SUPERSAMPLE) / sizePx);
        if (!color) continue;
        sum[0] += color[0];
        sum[1] += color[1];
        sum[2] += color[2];
        sum[3] += 1;
      }
    }
    const coverage = sum[3] / (SUPERSAMPLE * SUPERSAMPLE);
    return coverage === 0 ? [0, 0, 0, 0] : [Math.round(sum[0] / sum[3]), Math.round(sum[1] / sum[3]), Math.round(sum[2] / sum[3]), Math.round(coverage * 255)];
  });
}

mkdirSync('assets', { recursive: true });
writeFileSync('assets/app-icon.png', drawIcon(512));
writeFileSync('assets/tray-icon.png', drawIcon(32));
console.log('icons written to assets/');
