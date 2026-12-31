/**
 * Pixel-level helpers for redacting raster images: undo PNG/TIFF predictors
 * and zero the samples inside rectangular regions. Works on raw sample data of
 * any bit depth / component count, without interpreting colours.
 */

export interface ImageRegion {
  /** Pixel columns [x0, x1) and rows [y0, y1), row 0 at the top. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RawImageInfo {
  width: number;
  height: number;
  bpc: number;
  components: number;
  predictor: { predictor: number; colors: number; bpc: number; columns: number } | null;
  /** Write 1-bits instead of 0-bits (stencil masks: 1 = leave unpainted with the default Decode). */
  fillOnes?: boolean;
}

export interface DecodedPixels {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  data: Uint8ClampedArray<ArrayBuffer>;
}

/** Returns unpredicted sample data with the regions zeroed, or null when the data doesn't match the geometry. */
export function blankImageRegion(raw: Uint8Array, info: RawImageInfo, regions: ImageRegion[]): Uint8Array | null {
  let data = raw;
  if (info.predictor) {
    const un = undoPredictor(raw, info.predictor);
    if (!un) return null;
    data = un;
  } else {
    data = raw.slice();
  }
  const bitsPerPixel = info.bpc * info.components;
  const rowBytes = Math.ceil((info.width * bitsPerPixel) / 8);
  if (data.length < rowBytes * info.height) return null;
  for (const r of regions) {
    const x0 = Math.max(0, Math.min(info.width, r.x0));
    const x1 = Math.max(0, Math.min(info.width, r.x1));
    const y0 = Math.max(0, Math.min(info.height, r.y0));
    const y1 = Math.max(0, Math.min(info.height, r.y1));
    if (x1 <= x0 || y1 <= y0) continue;
    const bitStart = x0 * bitsPerPixel;
    const bitEnd = x1 * bitsPerPixel;
    for (let y = y0; y < y1; y++) setBits(data, y * rowBytes, bitStart, bitEnd, info.fillOnes ? 1 : 0);
  }
  return data;
}

function setBits(data: Uint8Array, rowOffset: number, bitStart: number, bitEnd: number, value: 0 | 1): void {
  let firstByte = bitStart >> 3;
  const lastByte = (bitEnd - 1) >> 3;
  const headBits = bitStart & 7;
  const tailBits = bitEnd & 7;
  const apply = (index: number, mask: number) => {
    if (value) data[rowOffset + index]! |= mask;
    else data[rowOffset + index]! &= ~mask & 0xff;
  };
  if (firstByte === lastByte) {
    apply(firstByte, (0xff >> headBits) & (tailBits ? (0xff << (8 - tailBits)) & 0xff : 0xff));
    return;
  }
  if (headBits) {
    apply(firstByte, 0xff >> headBits);
    firstByte++;
  }
  const fullEnd = tailBits ? lastByte : lastByte + 1;
  if (fullEnd > firstByte) data.fill(value ? 0xff : 0, rowOffset + firstByte, rowOffset + fullEnd);
  if (tailBits) apply(lastByte, (0xff << (8 - tailBits)) & 0xff);
}

export function undoPredictor(raw: Uint8Array, p: RawImageInfo['predictor'] & object): Uint8Array | null {
  const bpp = Math.max(1, Math.ceil((p.colors * p.bpc) / 8));
  const rowLen = Math.ceil((p.colors * p.bpc * p.columns) / 8);
  if (p.predictor === 2) {
    if (p.bpc !== 8) return null;
    const out = raw.slice();
    const rows = Math.floor(out.length / rowLen);
    for (let r = 0; r < rows; r++) {
      const off = r * rowLen;
      for (let i = bpp; i < rowLen; i++) out[off + i] = (out[off + i]! + out[off + i - bpp]!) & 0xff;
    }
    return out;
  }
  if (p.predictor < 10) return null;
  const rows = Math.floor(raw.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const ft = raw[r * (rowLen + 1)]!;
    const src = raw.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1));
    const row = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= bpp ? row[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      let v = src[i]!;
      switch (ft) {
        case 1: v += a; break;
        case 2: v += b; break;
        case 3: v += (a + b) >> 1; break;
        case 4: {
          const pp = a + b - c;
          const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default: break;
      }
      row[i] = v & 0xff;
    }
    prev = row;
  }
  return out;
}
