/**
 * Helpers for embedding user-supplied images without needless re-encoding.
 *
 * pdf-lib stores JPEG bytes verbatim (DCTDecode) and PNGs losslessly, so a
 * JPEG/PNG file can go into the PDF untouched – unless it relies on something
 * pdf-lib does not apply: an EXIF orientation or an (Adobe-inverted) CMYK JPEG.
 */

export interface JpegInfo {
  /** EXIF orientation 1–8; 1 (or missing) means "as stored". */
  orientation: number;
  /** Colour components from the SOF marker: 1 grey, 3 YCbCr/RGB, 4 CMYK/YCCK. */
  components: number;
}

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export function isPng(bytes: Uint8Array): boolean {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return bytes.length > sig.length && sig.every((b, i) => bytes[i] === b);
}

/** Reads orientation and component count from the JPEG marker segments; null if not a parseable JPEG. */
export function inspectJpeg(bytes: Uint8Array): JpegInfo | null {
  if (!isJpeg(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let orientation = 1;
  let components: number | null = null;
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    const marker = bytes[pos + 1]!;
    if (marker === 0xff) {
      pos++;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break; // EOI / start of scan
    const length = view.getUint16(pos + 2);
    if (length < 2 || pos + 2 + length > bytes.length) return null;
    const segment = pos + 4;
    if (marker === 0xe1 && readAscii(bytes, segment, 6) === 'Exif\0\0') {
      orientation = exifOrientation(view, segment + 6, pos + 2 + length) ?? orientation;
    } else if (isSofMarker(marker)) {
      // SOF: precision(1) height(2) width(2) components(1)
      if (segment + 6 <= bytes.length) components = bytes[segment + 5]!;
    }
    pos += 2 + length;
  }
  return components === null ? null : { orientation, components };
}

function isSofMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let s = '';
  for (let i = start; i < start + length && i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

function exifOrientation(view: DataView, tiff: number, end: number): number | null {
  if (tiff + 8 > end) return null;
  const byteOrder = view.getUint16(tiff);
  const little = byteOrder === 0x4949;
  if (!little && byteOrder !== 0x4d4d) return null;
  if (view.getUint16(tiff + 2, little) !== 0x2a) return null;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return null;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return null;
    if (view.getUint16(entry, little) === 0x0112) {
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** Longest side (px) up to which a JPEG/PNG is embedded as-is; larger images are resampled. */
export const MAX_EMBED_SIDE = 4096;

/** Whether the file bytes can be handed to pdf-lib untouched and still look like the browser shows them. */
export function canEmbedVerbatim(bytes: Uint8Array, width: number, height: number): 'image/jpeg' | 'image/png' | null {
  if (Math.max(width, height) > MAX_EMBED_SIDE) return null;
  if (isPng(bytes)) return 'image/png';
  const jpeg = inspectJpeg(bytes);
  if (jpeg && jpeg.orientation === 1 && jpeg.components !== 4) return 'image/jpeg';
  return null;
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return `data:${mime};base64,${btoa(bin)}`;
}

async function pdfLibAccepts(bytes: Uint8Array, mime: 'image/jpeg' | 'image/png'): Promise<boolean> {
  try {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const img = mime === 'image/jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
    return img.width > 0 && img.height > 0;
  } catch {
    return false;
  }
}

export interface EmbeddableImage {
  dataUrl: string;
  /** Pixel size as displayed (EXIF orientation applied). */
  width: number;
  height: number;
}

/**
 * Prepares an uploaded image for placement: JPEG/PNG files are kept byte-for-byte;
 * anything else (other formats, EXIF-rotated or CMYK JPEGs, oversized images) is
 * decoded and re-encoded, resampling with high quality when it has to shrink.
 */
export async function imageFileToDataUrl(file: Blob): Promise<EmbeddableImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const bitmap = await createImageBitmap(file);
  try {
    const mime = canEmbedVerbatim(bytes, bitmap.width, bitmap.height);
    // Make sure pdf-lib can actually parse it now, rather than failing at Save time.
    if (mime && (await pdfLibAccepts(bytes, mime))) return { dataUrl: bytesToDataUrl(bytes, mime), width: bitmap.width, height: bitmap.height };
    const ratio = Math.min(1, MAX_EMBED_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * ratio);
    canvas.height = Math.round(bitmap.height * ratio);
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Photos (JPEG sources) stay JPEG so a re-encoded 4k image does not balloon into a huge PNG.
    const dataUrl = isJpeg(bytes) ? canvas.toDataURL('image/jpeg', 0.95) : canvas.toDataURL('image/png');
    return { dataUrl, width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}
