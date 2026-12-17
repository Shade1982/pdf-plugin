import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import type { Overlay } from '../shared/types';
import { displayedRectToPdf, normalizeRotation, type PageBox } from './geometry';

export interface FlattenOptions {
  /** Fallback used when text can't be encoded in Helvetica (e.g. non-Latin). */
  rasterizeText?: (overlay: Overlay) => Promise<string>;
}

function hexToRgb(hex: string | undefined) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
  if (!m) return rgb(0, 0, 0);
  return rgb(parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255);
}

function pageBox(page: PDFPage): PageBox & { ox: number; oy: number } {
  const crop = page.getCropBox();
  return {
    width: crop.width,
    height: crop.height,
    rotation: normalizeRotation(page.getRotation().angle),
    ox: crop.x,
    oy: crop.y,
  };
}

async function embedDataUrl(doc: PDFDocument, dataUrl: string, cache: Map<string, PDFImage>): Promise<PDFImage> {
  const hit = cache.get(dataUrl);
  if (hit) return hit;
  const bytes = dataUrlToBytes(dataUrl);
  const img = dataUrl.startsWith('data:image/jpeg') ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
  cache.set(dataUrl, img);
  return img;
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const b64 = dataUrl.slice(comma + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Burns overlays (signatures, stamps, typed text, check marks) into the PDF and
 * returns the new bytes. Existing form-field values must already be present in
 * `pdfBytes` (the viewer passes pdf.js' saveDocument output).
 */
export async function flattenOverlays(
  pdfBytes: Uint8Array,
  overlays: Overlay[],
  options: FlattenOptions = {},
): Promise<Uint8Array> {
  if (!overlays.length) return pdfBytes;
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
  const pages = doc.getPages();
  const imageCache = new Map<string, PDFImage>();
  let helvetica: PDFFont | null = null;

  for (const ov of overlays) {
    const page = pages[ov.page - 1];
    if (!page) continue;
    const box = pageBox(page);
    const place = displayedRectToPdf({ x: ov.x, y: ov.y, w: ov.w, h: ov.h }, box);
    const x = place.x + box.ox;
    const y = place.y + box.oy;
    const rotate = degrees(place.rotate);

    if (ov.kind === 'image' && ov.dataUrl) {
      const img = await embedDataUrl(doc, ov.dataUrl, imageCache);
      page.drawImage(img, { x, y, width: place.width, height: place.height, rotate });
      continue;
    }

    if (ov.kind === 'check') {
      const s = Math.min(ov.w, ov.h);
      const color = hexToRgb(ov.color);
      const thickness = Math.max(1.2, s * 0.12);
      // Two strokes of a check mark, drawn in the image-local frame then rotated.
      const pts: Array<[number, number]> = [
        [s * 0.18, s * 0.52],
        [s * 0.42, s * 0.25],
        [s * 0.85, s * 0.8],
      ];
      const rad = (place.rotate * Math.PI) / 180;
      const tx = (px: number, py: number) => ({
        x: x + px * Math.cos(rad) - py * Math.sin(rad),
        y: y + px * Math.sin(rad) + py * Math.cos(rad),
      });
      for (let i = 0; i < pts.length - 1; i++) {
        const a = tx(...pts[i]!);
        const b = tx(...pts[i + 1]!);
        page.drawLine({ start: a, end: b, thickness, color, lineCap: 1 });
      }
      continue;
    }

    if (ov.kind === 'text' && ov.text) {
      helvetica ??= await doc.embedFont(StandardFonts.Helvetica);
      const size = ov.fontSize ?? 12;
      const lines = ov.text.split('\n');
      let canEncode = true;
      try {
        for (const l of lines) helvetica.encodeText(l);
      } catch {
        canEncode = false;
      }
      if (!canEncode) {
        if (options.rasterizeText) {
          const dataUrl = await options.rasterizeText(ov);
          const img = await embedDataUrl(doc, dataUrl, imageCache);
          page.drawImage(img, { x, y, width: place.width, height: place.height, rotate });
        }
        continue;
      }
      const lineHeight = size * 1.2;
      const color = hexToRgb(ov.color);
      // Text baseline of first line sits (ascent) below the top-left of the box,
      // expressed in the image-local frame then rotated into user space.
      const rad = (place.rotate * Math.PI) / 180;
      lines.forEach((line, i) => {
        const localX = 2;
        const localY = place.height - size * 0.95 - i * lineHeight;
        if (localY < -size) return;
        page.drawText(line, {
          x: x + localX * Math.cos(rad) - localY * Math.sin(rad),
          y: y + localX * Math.sin(rad) + localY * Math.cos(rad),
          size,
          font: helvetica!,
          color,
          rotate,
        });
      });
    }
  }

  return doc.save({ useObjectStreams: false });
}

export interface MergeSource {
  name: string;
  bytes: Uint8Array;
  /** 1-based page numbers to include; omit for all. */
  pages?: number[];
}

/** Merges documents in order into a single PDF. */
export async function mergePdfs(sources: MergeSource[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.setProducer('PDF Studio');
  for (const src of sources) {
    const doc = await PDFDocument.load(src.bytes, { ignoreEncryption: true });
    const indices = (src.pages ?? doc.getPageIndices().map((i) => i + 1)).map((p) => p - 1).filter((i) => i >= 0 && i < doc.getPageCount());
    const copied = await out.copyPages(doc, indices);
    for (const p of copied) out.addPage(p);
  }
  return out.save();
}

export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPageCount();
}
