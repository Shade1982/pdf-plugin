import {
  BlendMode,
  LineCapStyle,
  LineJoinStyle,
  PDFDocument,
  PDFHexString,
  PDFString,
  StandardFonts,
  appendBezierCurve,
  closePath,
  degrees,
  fill,
  fillAndStroke,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  setFillingRgbColor,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  stroke,
  type PDFFont,
  type PDFImage,
  type PDFOperator,
  type PDFPage,
  type RGB,
} from 'pdf-lib';
import { ANNOTATION_KINDS, SHAPE_KINDS, type Overlay, type Point } from '../shared/types';
import { alignOffset, type FontFamily } from '../shared/fonts';
import { displayedRectToPdf, normalizeRotation, type PageBox, type Rect } from './geometry';
import { pruneUnreachable, redactDocument, type Box, type RedactOptions } from './redact';

export interface FlattenOptions {
  /** Fallback used when text can't be encoded in the standard fonts (e.g. non-Latin). */
  rasterizeText?: (overlay: Overlay) => Promise<string>;
  /** Write highlight/underline/strikeout/note as PDF annotations (default) instead of burning them in. */
  annotations?: boolean;
  /** Hooks for the redaction engine (JPEG codecs, warnings). */
  redact?: RedactOptions;
  /**
   * Independent check of the redaction, run on the document after content removal but before
   * overlays are drawn on top; should throw to abort the export. Receives user-space boxes per page.
   */
  verifyRedaction?: (bytes: Uint8Array, redactions: Map<number, Box[]>) => Promise<void>;
}

const STANDARD_FONTS: Record<FontFamily, [regular: StandardFonts, bold: StandardFonts, italic: StandardFonts, boldItalic: StandardFonts]> = {
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

/** The standard-14 font matching a text overlay's family and bold/italic flags. */
export function standardFontFor(ov: Pick<Overlay, 'fontFamily' | 'bold' | 'italic'>): StandardFonts {
  const variants = STANDARD_FONTS[ov.fontFamily ?? 'helvetica'] ?? STANDARD_FONTS.helvetica;
  return variants[(ov.bold ? 1 : 0) + (ov.italic ? 2 : 0)]!;
}

/** Horizontal padding (points) between the text box edge and the text. */
export const TEXT_PAD = 2;

export function hexToRgb(hex: string | undefined): RGB {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
  if (!m) return rgb(0, 0, 0);
  return rgb(parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255);
}

interface PdfPageBox extends PageBox {
  ox: number;
  oy: number;
}

function pageBox(page: PDFPage): PdfPageBox {
  const crop = page.getCropBox();
  return {
    width: crop.width,
    height: crop.height,
    rotation: normalizeRotation(page.getRotation().angle),
    ox: crop.x,
    oy: crop.y,
  };
}

/** Maps a point in the displayed frame to PDF user space. */
export function displayedPointToPdf(p: Point, box: PdfPageBox): Point {
  const { width: W, height: H, rotation } = box;
  let x: number, y: number;
  switch (rotation) {
    case 90:
      x = p.y;
      y = p.x;
      break;
    case 180:
      x = W - p.x;
      y = p.y;
      break;
    case 270:
      x = W - p.y;
      y = H - p.x;
      break;
    default:
      x = p.x;
      y = H - p.y;
  }
  return { x: x + box.ox, y: y + box.oy };
}

/** Axis-aligned user-space rect for a displayed rect (rotation is a multiple of 90°). */
function displayedRectToPdfRect(r: Rect, box: PdfPageBox): Rect {
  const a = displayedPointToPdf({ x: r.x, y: r.y }, box);
  const b = displayedPointToPdf({ x: r.x + r.w, y: r.y + r.h }, box);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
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

// ---------------------------------------------------------------------------
// Shapes (burnt into the content stream)
// ---------------------------------------------------------------------------

const KAPPA = 0.5522847498;
function ellipsePath(cx: number, cy: number, rx: number, ry: number): PDFOperator[] {
  const ox = rx * KAPPA, oy = ry * KAPPA;
  return [
    moveTo(cx - rx, cy),
    appendBezierCurve(cx - rx, cy + oy, cx - ox, cy + ry, cx, cy + ry),
    appendBezierCurve(cx + ox, cy + ry, cx + rx, cy + oy, cx + rx, cy),
    appendBezierCurve(cx + rx, cy - oy, cx + ox, cy - ry, cx, cy - ry),
    appendBezierCurve(cx - ox, cy - ry, cx - rx, cy - oy, cx - rx, cy),
    closePath(),
  ];
}

function arrowHead(from: Point, to: Point, size: number): [Point, Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  return [
    to,
    { x: to.x - size * Math.cos(angle - spread), y: to.y - size * Math.sin(angle - spread) },
    { x: to.x - size * Math.cos(angle + spread), y: to.y - size * Math.sin(angle + spread) },
  ];
}

function drawShape(doc: PDFDocument, page: PDFPage, ov: Overlay, box: PdfPageBox) {
  const alpha = ov.opacity ?? 1;
  const ops: PDFOperator[] = [pushGraphicsState()];
  if (alpha < 1) {
    const gs = page.node.newExtGState('GS', doc.context.obj({ Type: 'ExtGState', CA: alpha, ca: alpha }));
    ops.push(setGraphicsState(gs));
  }
  const strokeColor = hexToRgb(ov.color ?? '#000000');
  const strokeWidth = ov.strokeWidth ?? 2;
  const hasStroke = Boolean(ov.color) && strokeWidth > 0;
  const fillColor = ov.fill ? hexToRgb(ov.fill) : null;
  ops.push(setLineWidth(strokeWidth), setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round));
  ops.push(setStrokingRgbColor(strokeColor.red, strokeColor.green, strokeColor.blue));
  if (fillColor) ops.push(setFillingRgbColor(fillColor.red, fillColor.green, fillColor.blue));
  const paint = () => (fillColor && hasStroke ? fillAndStroke() : fillColor ? fill() : stroke());
  const toPdf = (p: Point) => displayedPointToPdf({ x: ov.x + p.x, y: ov.y + p.y }, box);

  switch (ov.kind) {
    case 'rect': {
      const r = displayedRectToPdfRect(ov, box);
      ops.push(rectangle(r.x, r.y, r.w, r.h), paint());
      break;
    }
    case 'ellipse': {
      const r = displayedRectToPdfRect(ov, box);
      ops.push(...ellipsePath(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2), paint());
      break;
    }
    case 'line':
    case 'arrow': {
      const pts = ov.points ?? [{ x: 0, y: 0 }, { x: ov.w, y: ov.h }];
      const a = toPdf(pts[0]!);
      const b = toPdf(pts[pts.length - 1]!);
      ops.push(moveTo(a.x, a.y), lineTo(b.x, b.y), stroke());
      if (ov.kind === 'arrow') {
        const head = arrowHead(a, b, Math.max(8, strokeWidth * 4));
        ops.push(setFillingRgbColor(strokeColor.red, strokeColor.green, strokeColor.blue));
        ops.push(moveTo(head[0]!.x, head[0]!.y), lineTo(head[1]!.x, head[1]!.y), lineTo(head[2]!.x, head[2]!.y), closePath(), fill());
      }
      break;
    }
    case 'ink': {
      const pts = ov.points ?? [];
      if (pts.length) {
        const first = toPdf(pts[0]!);
        ops.push(moveTo(first.x, first.y));
        for (const p of pts.slice(1)) {
          const q = toPdf(p);
          ops.push(lineTo(q.x, q.y));
        }
        ops.push(stroke());
      }
      break;
    }
    default:
      break;
  }
  ops.push(popGraphicsState());
  page.pushOperators(...ops);
}

// ---------------------------------------------------------------------------
// Annotations (highlight / underline / strikeout / sticky note)
// ---------------------------------------------------------------------------

function pdfDate(ts = Date.now()): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function defaultMarkupColor(kind: Overlay['kind']): string {
  return kind === 'highlight' ? '#ffeb3b' : kind === 'note' ? '#ffc107' : '#d93025';
}

function markupRects(ov: Overlay, box: PdfPageBox): Rect[] {
  return (ov.quads?.length ? ov.quads : [ov]).map((q) => displayedRectToPdfRect(q, box));
}

/** Adds a text-markup annotation (Highlight/Underline/StrikeOut) with an appearance stream. */
function addMarkupAnnotation(doc: PDFDocument, page: PDFPage, ov: Overlay, box: PdfPageBox) {
  const quads = markupRects(ov, box);
  if (!quads.length) return;
  const color = hexToRgb(ov.color ?? defaultMarkupColor(ov.kind));
  const minX = Math.min(...quads.map((q) => q.x));
  const minY = Math.min(...quads.map((q) => q.y));
  const maxX = Math.max(...quads.map((q) => q.x + q.w));
  const maxY = Math.max(...quads.map((q) => q.y + q.h));
  const quadPoints: number[] = [];
  for (const q of quads) quadPoints.push(q.x, q.y + q.h, q.x + q.w, q.y + q.h, q.x, q.y, q.x + q.w, q.y);

  // Appearance stream so viewers that don't synthesise markup appearances still show it.
  const ops: PDFOperator[] = [setFillingRgbColor(color.red, color.green, color.blue)];
  for (const q of quads) {
    if (ov.kind === 'highlight') ops.push(rectangle(q.x, q.y, q.w, q.h), fill());
    else if (ov.kind === 'underline') ops.push(rectangle(q.x, q.y, q.w, Math.max(1, q.h * 0.07)), fill());
    else ops.push(rectangle(q.x, q.y + q.h * 0.42, q.w, Math.max(1, q.h * 0.07)), fill());
  }
  const isHighlight = ov.kind === 'highlight';
  if (isHighlight) ops.unshift(setGraphicsState('GSMul'));
  const ap = doc.context.formXObject(ops, {
    BBox: [minX, minY, maxX, maxY],
    Resources: isHighlight ? { ExtGState: { GSMul: { Type: 'ExtGState', BM: 'Multiply', CA: ov.opacity ?? 1, ca: ov.opacity ?? 1 } } } : {},
  });
  const apRef = doc.context.register(ap);

  const subtype = ov.kind === 'highlight' ? 'Highlight' : ov.kind === 'underline' ? 'Underline' : 'StrikeOut';
  const annot = doc.context.obj({
    Type: 'Annot',
    Subtype: subtype,
    Rect: [minX, minY, maxX, maxY],
    QuadPoints: quadPoints,
    C: [color.red, color.green, color.blue],
    CA: ov.opacity ?? 1,
    F: 4,
    P: page.ref,
    M: PDFString.of(pdfDate(ov.createdAt)),
    T: PDFHexString.fromText(ov.author ?? ''),
    Contents: PDFHexString.fromText(ov.text ?? ''),
    NM: PDFString.of(ov.id),
    AP: { N: apRef },
  });
  page.node.addAnnot(doc.context.register(annot));
}

/** Adds a sticky-note (/Text) annotation with a popup. */
function addNoteAnnotation(doc: PDFDocument, page: PDFPage, ov: Overlay, box: PdfPageBox) {
  const r = displayedRectToPdfRect(ov, box);
  const color = hexToRgb(ov.color ?? defaultMarkupColor('note'));
  const annotRef = doc.context.nextRef();
  const popupRef = doc.context.nextRef();
  const date = PDFString.of(pdfDate(ov.createdAt));
  const annot = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [r.x, r.y, r.x + r.w, r.y + r.h],
    Contents: PDFHexString.fromText(ov.text ?? ''),
    T: PDFHexString.fromText(ov.author ?? ''),
    M: date,
    CreationDate: date,
    C: [color.red, color.green, color.blue],
    CA: ov.opacity ?? 1,
    Name: 'Comment',
    F: 28, // Print | NoZoom | NoRotate
    P: page.ref,
    NM: PDFString.of(ov.id),
    Popup: popupRef,
  });
  const popup = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Popup',
    Rect: [r.x + r.w, r.y - 100, r.x + r.w + 180, r.y + r.h],
    Parent: annotRef,
    Open: false,
    P: page.ref,
  });
  doc.context.assign(annotRef, annot);
  doc.context.assign(popupRef, popup);
  page.node.addAnnot(annotRef);
  page.node.addAnnot(popupRef);
}

function burnMarkup(page: PDFPage, ov: Overlay, box: PdfPageBox) {
  const color = hexToRgb(ov.color ?? defaultMarkupColor(ov.kind));
  for (const q of markupRects(ov, box)) {
    if (ov.kind === 'highlight') {
      page.drawRectangle({ x: q.x, y: q.y, width: q.w, height: q.h, color, opacity: ov.opacity ?? 1, blendMode: BlendMode.Multiply });
    } else if (ov.kind === 'underline') {
      page.drawRectangle({ x: q.x, y: q.y, width: q.w, height: Math.max(1, q.h * 0.07), color });
    } else {
      page.drawRectangle({ x: q.x, y: q.y + q.h * 0.42, width: q.w, height: Math.max(1, q.h * 0.07), color });
    }
  }
}

// ---------------------------------------------------------------------------
// Flatten
// ---------------------------------------------------------------------------

function centreOf(x: number, y: number, w: number, h: number, rotDeg: number): Point {
  const rad = (rotDeg * Math.PI) / 180;
  const cx = w / 2, cy = h / 2;
  return { x: x + cx * Math.cos(rad) - cy * Math.sin(rad), y: y + cx * Math.sin(rad) + cy * Math.cos(rad) };
}

function rotateAround(p: Point, c: Point, deg: number): Point {
  const rad = (deg * Math.PI) / 180;
  const dx = p.x - c.x, dy = p.y - c.y;
  return { x: c.x + dx * Math.cos(rad) - dy * Math.sin(rad), y: c.y + dx * Math.sin(rad) + dy * Math.cos(rad) };
}

/**
 * Burns overlays (signatures, stamps, typed text, check marks, shapes) into the
 * PDF and writes markup/notes as annotations; returns the new bytes. Existing
 * form-field values must already be present in `pdfBytes`.
 */
export async function flattenOverlays(pdfBytes: Uint8Array, overlays: Overlay[], options: FlattenOptions = {}): Promise<Uint8Array> {
  if (!overlays.length) return pdfBytes;
  const useAnnotations = options.annotations ?? true;
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
  const pages = doc.getPages();

  // Remove the content under whiteout/black-out boxes before anything new is drawn on top.
  const redactions = redactionBoxes(pages, overlays);
  if (redactions.size) {
    await redactDocument(doc, redactions, options.redact);
    if (options.verifyRedaction) await options.verifyRedaction(await doc.save({ useObjectStreams: false }), redactions);
  }

function redactionBoxes(pages: PDFPage[], overlays: Overlay[]): Map<number, Box[]> {
  const map = new Map<number, Box[]>();
  for (const ov of overlays) {
    if (!ov.redact || ov.kind !== 'rect') continue;
    const page = pages[ov.page - 1];
    if (!page) continue;
    const r = displayedRectToPdfRect({ x: ov.x, y: ov.y, w: ov.w, h: ov.h }, pageBox(page));
    const list = map.get(ov.page) ?? [];
    list.push({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h });
    map.set(ov.page, list);
  }
  return map;
}


  const imageCache = new Map<string, PDFImage>();
  const fontCache = new Map<StandardFonts, PDFFont>();
  const fontFor = async (name: StandardFonts) => {
    let f = fontCache.get(name);
    if (!f) fontCache.set(name, (f = await doc.embedFont(name)));
    return f;
  };

  for (const ov of overlays) {
    const page = pages[ov.page - 1];
    if (!page) continue;
    const box = pageBox(page);

    if (ANNOTATION_KINDS.has(ov.kind)) {
      if (ov.kind === 'note') {
        // A burnt-in note has no popup, so notes are only written as annotations.
        if (useAnnotations) addNoteAnnotation(doc, page, ov, box);
      } else if (useAnnotations) addMarkupAnnotation(doc, page, ov, box);
      else burnMarkup(page, ov, box);
      continue;
    }

    if (SHAPE_KINDS.has(ov.kind)) {
      drawShape(doc, page, ov, box);
      continue;
    }

    const place = displayedRectToPdf({ x: ov.x, y: ov.y, w: ov.w, h: ov.h }, box);
    const x = place.x + box.ox;
    const y = place.y + box.oy;
    const extra = ov.rotation ? -ov.rotation : 0; // screen-clockwise → PDF counter-clockwise
    const totalRot = place.rotate + extra;
    const rotate = degrees(totalRot);
    const rad = (totalRot * Math.PI) / 180;
    // Extra rotation spins the box around its centre, so move the anchor accordingly.
    const anchor = extra ? rotateAround({ x, y }, centreOf(x, y, place.width, place.height, place.rotate), extra) : { x, y };
    const opacity = ov.opacity ?? 1;

    if (ov.kind === 'image' && ov.dataUrl) {
      const img = await embedDataUrl(doc, ov.dataUrl, imageCache);
      page.drawImage(img, { x: anchor.x, y: anchor.y, width: place.width, height: place.height, rotate, opacity });
      continue;
    }

    if (ov.kind === 'check') {
      const s = Math.min(ov.w, ov.h);
      const color = hexToRgb(ov.color);
      const thickness = Math.max(1.2, s * 0.12);
      const pts: Array<[number, number]> = [
        [s * 0.18, s * 0.52],
        [s * 0.42, s * 0.25],
        [s * 0.85, s * 0.8],
      ];
      const tx = (px: number, py: number) => ({
        x: anchor.x + px * Math.cos(rad) - py * Math.sin(rad),
        y: anchor.y + px * Math.sin(rad) + py * Math.cos(rad),
      });
      for (let i = 0; i < pts.length - 1; i++) {
        const a = tx(...pts[i]!);
        const b = tx(...pts[i + 1]!);
        page.drawLine({ start: a, end: b, thickness, color, lineCap: 1, opacity });
      }
      continue;
    }

    if (ov.kind === 'text' && ov.text) {
      const font = await fontFor(standardFontFor(ov));
      const size = ov.fontSize ?? 12;
      const lines = ov.text.split('\n');
      let canEncode = true;
      try {
        for (const l of lines) font.encodeText(l);
      } catch {
        canEncode = false;
      }
      if (!canEncode) {
        if (options.rasterizeText) {
          const dataUrl = await options.rasterizeText(ov);
          const img = await embedDataUrl(doc, dataUrl, imageCache);
          page.drawImage(img, { x: anchor.x, y: anchor.y, width: place.width, height: place.height, rotate, opacity });
        }
        continue;
      }
      const lineHeight = size * 1.2;
      const color = hexToRgb(ov.color);
      // Local (unrotated) box coordinates → page coordinates.
      const tx = (lx: number, ly: number) => ({
        x: anchor.x + lx * Math.cos(rad) - ly * Math.sin(rad),
        y: anchor.y + lx * Math.sin(rad) + ly * Math.cos(rad),
      });
      const ruleThickness = Math.max(0.5, size * 0.06);
      lines.forEach((line, i) => {
        const width = font.widthOfTextAtSize(line, size);
        const localX = alignOffset(ov.align, place.width, width, TEXT_PAD);
        const localY = place.height - size * 0.95 - i * lineHeight;
        if (localY < -size) return;
        page.drawText(line, { ...tx(localX, localY), size, font, color, rotate, opacity });
        if (!line || !(ov.underline || ov.strike)) return;
        // Text decorations are not part of the glyphs, so draw them as rules.
        const rules = [ov.underline && localY - size * 0.12, ov.strike && localY + size * 0.28].filter((y): y is number => typeof y === 'number');
        for (const ry of rules) {
          page.drawLine({ start: tx(localX, ry), end: tx(localX + width, ry), thickness: ruleThickness, color, opacity });
        }
      });
    }
  }

  if (redactions.size) pruneUnreachable(doc);
  return doc.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// Page operations
// ---------------------------------------------------------------------------

export interface PageOp {
  /** 1-based page index in the *current* document; output order follows the array. */
  source: number;
  /** Additional rotation to apply (0/90/180/270). */
  rotate?: number;
  /** New crop box in the page's current displayed frame (points, top-left origin). */
  crop?: Rect;
}

/**
 * Rebuilds the document from a list of page operations (reorder/delete/rotate/
 * crop). Pages omitted from `ops` are dropped.
 */
export async function applyPageOps(pdfBytes: Uint8Array, ops: PageOp[]): Promise<Uint8Array> {
  const src = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, ops.map((o) => o.source - 1));
  copied.forEach((page, i) => {
    const op = ops[i]!;
    if (op.crop) {
      const r = displayedRectToPdfRect(op.crop, pageBox(page));
      page.setCropBox(r.x, r.y, r.w, r.h);
      page.setMediaBox(r.x, r.y, r.w, r.h);
    }
    if (op.rotate) page.setRotation(degrees(normalizeRotation(page.getRotation().angle + op.rotate)));
    out.addPage(page);
  });
  const title = src.getTitle();
  if (title) out.setTitle(title);
  return out.save();
}

/** Inserts all pages of `insert` into `pdfBytes` so they start at 0-based index `at`. */
export async function insertPages(pdfBytes: Uint8Array, insert: Uint8Array, at: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const other = await PDFDocument.load(insert, { ignoreEncryption: true });
  const pages = await doc.copyPages(other, other.getPageIndices());
  pages.forEach((p, i) => doc.insertPage(at + i, p));
  return doc.save();
}

/** Extracts the given 1-based pages into a new document. */
export async function extractPages(pdfBytes: Uint8Array, pages: number[]): Promise<Uint8Array> {
  const src = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, pages.map((p) => p - 1));
  copied.forEach((p) => out.addPage(p));
  return out.save();
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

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
