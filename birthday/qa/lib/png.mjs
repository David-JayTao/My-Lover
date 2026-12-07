/**
 * qa/lib/png.mjs
 *
 * Dependency-free PNG reader used by the screenshot harness to answer
 * objective questions about a frame: is it blank? is it black? how much
 * visual variation does it have? Playwright saves 8-bit RGB/RGBA,
 * non-interlaced PNGs, which is all this reader supports (and all we need).
 *
 * No image libraries, no native deps -- just node:zlib.
 */

import { inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const round = (value, digits = 2) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/**
 * Decode a PNG buffer into raw 8-bit samples.
 * Supports color types 0 (gray), 2 (RGB), 4 (gray+alpha), 6 (RGBA), bit depth 8,
 * non-interlaced -- exactly what Chromium/Playwright emits.
 *
 * @param {Buffer|Uint8Array} input
 * @returns {{ width: number, height: number, channels: number, colorType: number, data: Buffer }}
 */
export function decodePng(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('not a PNG file (bad signature)');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];
  let offset = 8;

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`truncated PNG chunk "${type}"`);
    }
    if (type === 'IHDR') {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
      interlace = buffer[dataStart + 12];
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height) throw new Error('PNG has no valid IHDR');
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth ${bitDepth} (expected 8)`);
  if (interlace !== 0) throw new Error('interlaced PNGs are not supported');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported PNG color type ${colorType}`);

  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const expected = height * (stride + 1);
  if (raw.length < expected) {
    throw new Error(`PNG data truncated (${raw.length} of ${expected} bytes)`);
  }

  const out = Buffer.alloc(height * stride);
  let cursor = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const rowStart = y * stride;
    const prevStart = rowStart - stride;
    for (let x = 0; x < stride; x += 1) {
      const byte = raw[cursor];
      cursor += 1;
      const left = x >= channels ? out[rowStart + x - channels] : 0;
      const up = y > 0 ? out[prevStart + x] : 0;
      const upLeft = x >= channels && y > 0 ? out[prevStart + x - channels] : 0;
      let value;
      switch (filter) {
        case 0:
          value = byte;
          break;
        case 1:
          value = byte + left;
          break;
        case 2:
          value = byte + up;
          break;
        case 3:
          value = byte + ((left + up) >> 1);
          break;
        case 4: {
          // Paeth predictor
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          value = byte + predictor;
          break;
        }
        default:
          throw new Error(`invalid PNG filter type ${filter} on row ${y}`);
      }
      out[rowStart + x] = value & 0xff;
    }
  }

  return { width, height, channels, colorType, data: out };
}

/**
 * Compute cheap but useful frame statistics from a PNG screenshot.
 * Sampling is strided so a 3x mobile screenshot stays fast.
 *
 * Heuristics (deliberately lenient):
 *   isBlack -> nothing bright anywhere: maxLuma < 8
 *   isBlank -> no variation at all: stdDev < 1.2 AND fewer than 6 distinct colors
 *
 * @param {Buffer|Uint8Array} input
 * @param {{ maxSamples?: number }} [options]
 */
export function imageStats(input, { maxSamples = 60000 } = {}) {
  const image = decodePng(input);
  const { width, height, channels, data } = image;
  const totalPixels = width * height;
  const step = Math.max(1, Math.floor(totalPixels / maxSamples));

  let sum = 0;
  let sumSq = 0;
  let minLuma = 255;
  let maxLuma = 0;
  let samples = 0;
  let nonBlack = 0;
  let nonWhite = 0;
  const distinctColors = new Set();

  for (let pixel = 0; pixel < totalPixels; pixel += step) {
    const base = pixel * channels;
    let r;
    let g;
    let b;
    if (channels >= 3) {
      r = data[base];
      g = data[base + 1];
      b = data[base + 2];
    } else {
      r = g = b = data[base];
    }
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += luma;
    sumSq += luma * luma;
    if (luma < minLuma) minLuma = luma;
    if (luma > maxLuma) maxLuma = luma;
    if (luma > 8) nonBlack += 1;
    if (luma < 247) nonWhite += 1;
    if (distinctColors.size < 4096) {
      distinctColors.add((r << 16) | (g << 8) | b);
    }
    samples += 1;
  }

  const meanLuma = sum / samples;
  const variance = Math.max(0, sumSq / samples - meanLuma * meanLuma);
  const stdDev = Math.sqrt(variance);

  return {
    width,
    height,
    channels,
    samples,
    meanLuma: round(meanLuma),
    minLuma: round(minLuma),
    maxLuma: round(maxLuma),
    stdDev: round(stdDev),
    distinctColors: distinctColors.size,
    nonBlackFraction: round(nonBlack / samples, 4),
    nonWhiteFraction: round(nonWhite / samples, 4),
    isBlack: maxLuma < 8,
    isBlank: stdDev < 1.2 && distinctColors.size < 6,
  };
}
