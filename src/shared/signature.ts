/** Bundled OFL/Apache handwriting fonts (see public/fonts/LICENSES.md) so typed signatures look the same on every OS. */
export const SIGNATURE_FONTS: Array<{ id: string; labelKey: string; css: string }> = [
  { id: 'script', labelKey: 'fontScript', css: '"PDF Studio Great Vibes", "Segoe Script", cursive' },
  { id: 'brush', labelKey: 'fontBrush', css: '"PDF Studio Dancing Script", "Brush Script MT", cursive' },
  { id: 'handwriting', labelKey: 'fontHandwriting', css: '"PDF Studio Caveat", "Lucida Handwriting", cursive' },
  { id: 'freestyle', labelKey: 'fontFreestyle', css: '"PDF Studio Homemade Apple", "Segoe Print", cursive' },
];

/** Ensures the bundled signature fonts are loaded before drawing to a canvas. */
export async function ensureSignatureFonts(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  await Promise.all(SIGNATURE_FONTS.map((f) => document.fonts.load(`56px ${f.css}`).catch(() => undefined)));
}

export interface SignatureImage {
  dataUrl: string;
  width: number;
  height: number;
}

/** Signatures are never placed wider than this unless the user chose a size. */
export const DEFAULT_MAX_PLACE_WIDTH = 200;
/** Range (points) for the per-signature size setting: roughly 1–14 cm. */
export const MIN_PLACE_WIDTH = 28;
export const MAX_PLACE_WIDTH = 400;

export const ptToMm = (pt: number): number => (pt * 25.4) / 72;
export const mmToPt = (mm: number): number => (mm * 72) / 25.4;

/** Width used on the page when no size was saved: the image size, capped. */
export function defaultPlaceWidth(image: { width: number }): number {
  return Math.min(DEFAULT_MAX_PLACE_WIDTH, image.width);
}

/** Size (points) at which a signature is placed, honouring a saved preference. */
export function placeSize(image: { width: number; height: number; placeWidth?: number }): { width: number; height: number } {
  const width = image.placeWidth === undefined ? defaultPlaceWidth(image) : Math.max(MIN_PLACE_WIDTH, Math.min(MAX_PLACE_WIDTH, image.placeWidth));
  return { width, height: image.width ? (width * image.height) / image.width : width };
}

/** Crops transparent margins. Returns a new canvas (or the input if empty). */
export function trimCanvas(source: HTMLCanvasElement, padding = 6): HTMLCanvasElement {
  const ctx = source.getContext('2d')!;
  const { width, height } = source;
  if (!width || !height) return source;
  const data = ctx.getImageData(0, 0, width, height).data;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return source;
  minX = Math.max(0, minX - padding);
  minY = Math.max(0, minY - padding);
  maxX = Math.min(width - 1, maxX + padding);
  maxY = Math.min(height - 1, maxY + padding);
  const out = document.createElement('canvas');
  out.width = maxX - minX + 1;
  out.height = maxY - minY + 1;
  out.getContext('2d')!.drawImage(source, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

export function renderTypedSignature(text: string, fontCss: string, color = '#101828', scale = 3): SignatureImage {
  const fontSize = 56;
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = `${fontSize}px ${fontCss}`;
  const textWidth = Math.ceil(measure.measureText(text).width);
  const canvas = document.createElement('canvas');
  canvas.width = (textWidth + 40) * scale;
  canvas.height = fontSize * 1.8 * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.font = `${fontSize}px ${fontCss}`;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 20, fontSize * 0.9);
  return canvasToSignature(trimCanvas(canvas, 8 * scale), scale);
}

/** Converts a canvas to a PNG data URL; size reported in PDF points (CSS px / scale). */
export function canvasToSignature(canvas: HTMLCanvasElement, scale: number): SignatureImage {
  return {
    dataUrl: canvas.toDataURL('image/png'),
    width: canvas.width / scale,
    height: canvas.height / scale,
  };
}

/** Loads an uploaded image, optionally knocking out near-white background to transparency. */
export async function imageFileToSignature(file: Blob, removeWhite: boolean): Promise<SignatureImage> {
  const bitmap = await createImageBitmap(file);
  const maxSide = 1600;
  const ratio = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * ratio);
  canvas.height = Math.round(bitmap.height * ratio);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  if (removeWhite) {
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
      if (lum > 235) d[i + 3] = 0;
      else if (lum > 180) d[i + 3] = Math.round(d[i + 3]! * ((235 - lum) / 55));
    }
    ctx.putImageData(img, 0, 0);
  }
  const trimmed = trimCanvas(canvas, 4);
  // Scale so the signature is at most ~200pt wide when first placed.
  const scale = Math.max(1, trimmed.width / 200);
  return canvasToSignature(trimmed, scale);
}
