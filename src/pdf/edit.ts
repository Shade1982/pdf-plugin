import {
  BlendMode,
  LineCapStyle,
  LineJoinStyle,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  StandardFonts,
  appendBezierCurve,
  beginText,
  closePath,
  degrees,
  endText,
  fill,
  fillAndStroke,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  setFillingRgbColor,
  setFontAndSize,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  setTextMatrix,
  showText,
  stroke,
  type PDFFont,
  type PDFImage,
  type PDFOperator,
  type PDFPage,
  type RGB,
} from 'pdf-lib';
import { ANNOTATION_KINDS, SHAPE_KINDS, type Overlay, type Point } from '../shared/types';
import { BUNDLED_FONTS, alignOffset, isBundledFamily, standardFamilyOf, type BundledFamily, type DocFontInfo, type StandardFamily } from '../shared/fonts';
import { loadDocFont, siblingFonts, type DocFont } from './doc-font';
import { displayedRectToPdf, normalizeRotation, type PageBox, type Rect } from './geometry';
import { attachEdits, overlaysForRecord, removeEdits } from './edits-record';
import { pruneUnreachable, redactDocument, stripHiddenInfo, type Box, type FontUse, type HiddenInfoReport, type PageStats, type RedactOptions } from './redact';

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
  /** Also strip document metadata, bookmarks, attachments and scripts (see `stripHiddenInfo`). */
  stripHiddenInfo?: boolean;
  /** Embed the pre-overlay document and the overlays so the file can be reopened for editing. */
  keepEditable?: boolean;
  /** Receives what the redaction removed, after content removal and before overlays are drawn. */
  onRedactionSummary?: (summary: RedactionSummary) => void;
  /** Supplies the bytes of a bundled font (public/fonts) so it can be embedded; null when unavailable. */
  loadFont?: (family: BundledFamily, bold: boolean, italic: boolean) => Promise<Uint8Array | null>;
  /** Supplies the same font from the computer's font store, if installed and embeddable. */
  loadInstalledFont?: (font: DocFontInfo) => Promise<{ bytes: Uint8Array; subsetAllowed: boolean; name: string } | null>;
  /** Reports characters that had to be drawn in a stand-in font because the requested font lacks them. */
  onTextFallback?: (info: TextFallback) => void;
}

export interface RedactionSummary {
  pages: PageStats[];
  hiddenInfo: HiddenInfoReport | null;
}

export interface TextFallback {
  page: number;
  /** The characters concerned (deduplicated). */
  chars: string;
  /** Human-readable name of the font that was used instead. */
  usedFont: string;
}

const STANDARD_FONTS: Record<StandardFamily, [regular: StandardFonts, bold: StandardFonts, italic: StandardFonts, boldItalic: StandardFonts]> = {
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

/** The standard-14 font closest to a text overlay's family and bold/italic flags. */
export function standardFontFor(ov: Pick<Overlay, 'fontFamily' | 'bold' | 'italic' | 'docFont'>): StandardFonts {
  const variants = STANDARD_FONTS[standardFamilyOf(ov)];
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

/** User-space boxes of the redacting overlays, per page, plus which box belongs to which overlay. */
function redactionBoxes(pages: PDFPage[], overlays: Overlay[]): { byPage: Map<number, Box[]>; byOverlay: Map<Overlay, Box> } {
  const byPage = new Map<number, Box[]>();
  const byOverlay = new Map<Overlay, Box>();
  for (const ov of overlays) {
    if (!ov.redact || (ov.kind !== 'rect' && ov.kind !== 'text')) continue;
    const page = pages[ov.page - 1];
    if (!page) continue;
    const r = displayedRectToPdfRect({ x: ov.x, y: ov.y, w: ov.w, h: ov.h }, pageBox(page));
    const box: Box = { x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h };
    const list = byPage.get(ov.page) ?? [];
    list.push(box);
    byPage.set(ov.page, list);
    byOverlay.set(ov, box);
  }
  return { byPage, byOverlay };
}

/**
 * Burns overlays (signatures, stamps, typed text, check marks, shapes) into the
 * PDF and writes markup/notes as annotations; returns the new bytes. Existing
 * form-field values must already be present in `pdfBytes`.
 */
export async function flattenOverlays(pdfBytes: Uint8Array, overlays: Overlay[], options: FlattenOptions = {}): Promise<Uint8Array> {
  if (!overlays.length && !options.stripHiddenInfo) return pdfBytes;
  const useAnnotations = options.annotations ?? true;
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
  const pages = doc.getPages();

  // Remove the content under whiteout/black-out boxes before anything new is drawn on top.
  const redactions = redactionBoxes(pages, overlays);
  let removedFonts = new Map<Box, FontUse[]>();
  let hiddenInfo: HiddenInfoReport | null = null;
  if (options.stripHiddenInfo) hiddenInfo = stripHiddenInfo(doc);
  // A stale record from an earlier save must never be written again (nor end up inside the new one).
  removeEdits(doc);
  // Orphaned objects (replaced content streams, removed images, metadata, old records) would
  // otherwise still be serialised, both into the re-editable snapshot and into the output.
  const purge = redactions.byPage.size > 0 || hiddenInfo !== null || !!options.keepEditable;
  if (redactions.byPage.size) {
    const result = await redactDocument(doc, redactions.byPage, options.redact);
    removedFonts = result.fonts;
    options.onRedactionSummary?.({ pages: result.stats, hiddenInfo });
    pruneUnreachable(doc);
    // getForm() during redaction primes pdf-lib's form cache; never let save() regenerate appearances.
    if (options.verifyRedaction) await options.verifyRedaction(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), redactions.byPage);
  } else {
    if (hiddenInfo) options.onRedactionSummary?.({ pages: [], hiddenInfo });
    if (purge) pruneUnreachable(doc);
  }
  const text = new TextWriter(doc, options, (ov) => {
    const box = redactions.byOverlay.get(ov);
    return box ? (removedFonts.get(box) ?? []) : [];
  });
  // Snapshot for re-editing: redactions applied, nothing drawn yet.
  const editableBase = options.keepEditable ? await doc.save({ useObjectStreams: false, updateFieldAppearances: false }) : null;

  const imageCache = new Map<string, PDFImage>();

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

    if (ov.kind === 'text' && ov.fill) {
      // Whiteout: the box itself is a cover.
      page.drawRectangle({ x: anchor.x, y: anchor.y, width: place.width, height: place.height, rotate, color: hexToRgb(ov.fill), opacity });
    }
    if (ov.kind === 'text' && ov.text) {
      const drawn = await text.draw(page, ov, { anchor, width: place.width, height: place.height, rotate: totalRot, opacity });
      if (!drawn && options.rasterizeText) {
        // No font in the chain can show some character: fall back to an image of the text.
        const dataUrl = await options.rasterizeText(ov);
        const img = await embedDataUrl(doc, dataUrl, imageCache);
        page.drawImage(img, { x: anchor.x, y: anchor.y, width: place.width, height: place.height, rotate, opacity });
      }
    }
  }

  if (purge) pruneUnreachable(doc);
  if (editableBase) attachEdits(doc, editableBase, overlaysForRecord(overlays));
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

// ---------------------------------------------------------------------------
// Typed text
// ---------------------------------------------------------------------------

/** Something that can draw characters: a font already in the document or one pdf-lib embeds. */
interface GlyphSource {
  label: string;
  /** Resource name on the page, assigned lazily. */
  register(page: PDFPage): PDFName;
  encode(char: string): Uint8Array | null;
  /** Advance of one encoded character, in points at `size`. */
  width(char: string, bytes: Uint8Array, size: number): number;
}

/** A chain entry: a ready source, or a loader that is only run when earlier sources lack a glyph. */
type ChainEntry = GlyphSource | (() => Promise<GlyphSource | null>);

interface TextRun {
  source: GlyphSource;
  bytes: number[];
  width: number;
  /** Characters in the run (for fallback reporting). */
  chars: string[];
}

/**
 * Draws text overlays with the best available font: the font of the text being
 * replaced (whiteout), a bundled twin, or a standard-14 font – per glyph, so a
 * single missing character does not force the whole text into a stand-in.
 */
class TextWriter {
  private readonly docFonts = new Map<PDFDict, GlyphSource | null>();
  private readonly libFonts = new Map<string, Promise<GlyphSource | null>>();
  private readonly pageKeys = new Map<PDFPage, Map<GlyphSource, PDFName>>();
  private readonly siblings = new Map<string, DocFont[]>();
  private fontkitRegistered = false;
  private readonly doc: PDFDocument;
  private readonly options: FlattenOptions;
  private readonly removedFonts: (ov: Overlay) => FontUse[];

  constructor(doc: PDFDocument, options: FlattenOptions, removedFonts: (ov: Overlay) => FontUse[]) {
    this.doc = doc;
    this.options = options;
    this.removedFonts = removedFonts;
  }

  /** Returns false when some character cannot be drawn by any font in the chain. */
  async draw(page: PDFPage, ov: Overlay, geo: { anchor: Point; width: number; height: number; rotate: number; opacity: number }): Promise<boolean> {
    const chain = this.chainFor(ov);
    const size = ov.fontSize ?? 12;
    const laid: Array<TextRun[] | null> = [];
    for (const line of (ov.text ?? '').split('\n')) laid.push(await this.layout(line, chain, size));
    if (laid.some((l) => l === null)) return false;
    const lines = laid as TextRun[][];

    const rad = (geo.rotate * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const tx = (lx: number, ly: number): Point => ({ x: geo.anchor.x + lx * cos - ly * sin, y: geo.anchor.y + lx * sin + ly * cos });
    const color = hexToRgb(ov.color);
    const lineHeight = size * (ov.lineHeight ?? 1.2);
    const padTop = ov.padTop ?? 0;
    const padLeft = TEXT_PAD + (ov.padLeft ?? 0);

    const ops: PDFOperator[] = [pushGraphicsState()];
    if (geo.opacity < 1) ops.push(setGraphicsState(this.opacityState(page, geo.opacity)));
    ops.push(beginText(), setFillingRgbColor(color.red, color.green, color.blue));
    const rules: Array<{ from: Point; to: Point }> = [];
    lines.forEach((runs, i) => {
      const width = runs.reduce((w, r) => w + r.width, 0);
      const localX = alignOffset(ov.align, geo.width, width, padLeft);
      const localY = geo.height - padTop - size * 0.95 - i * lineHeight;
      if (localY < -size) return;
      const origin = tx(localX, localY);
      ops.push(setTextMatrix(cos, sin, -sin, cos, origin.x, origin.y));
      for (const run of runs) {
        ops.push(setFontAndSize(run.source.register(page), size), showText(PDFHexString.of(toHex(run.bytes))));
      }
      if (!width) return;
      if (ov.underline) rules.push({ from: tx(localX, localY - size * 0.12), to: tx(localX + width, localY - size * 0.12) });
      if (ov.strike) rules.push({ from: tx(localX, localY + size * 0.28), to: tx(localX + width, localY + size * 0.28) });
    });
    ops.push(endText(), popGraphicsState());
    page.pushOperators(...ops);
    const ruleThickness = Math.max(0.5, size * 0.06);
    for (const r of rules) page.drawLine({ start: r.from, end: r.to, thickness: ruleThickness, color, opacity: geo.opacity });

    this.reportFallback(ov, lines, chain);
    return true;
  }

  /** Splits a line into runs, each drawn by the first source in the chain that has the glyph (loading sources on demand). */
  private async layout(line: string, chain: ChainEntry[], size: number): Promise<TextRun[] | null> {
    const runs: TextRun[] = [];
    for (const ch of line) {
      let hit: { source: GlyphSource; bytes: Uint8Array } | null = null;
      for (let i = 0; i < chain.length; i++) {
        let entry = chain[i]!;
        if (typeof entry === 'function') {
          const loaded = await entry();
          if (!loaded) {
            chain.splice(i--, 1);
            continue;
          }
          chain[i] = entry = loaded;
        }
        const bytes = entry.encode(ch);
        if (bytes) {
          hit = { source: entry, bytes };
          break;
        }
      }
      if (!hit) return null;
      const last = runs[runs.length - 1];
      const width = hit.source.width(ch, hit.bytes, size);
      if (last && last.source === hit.source) {
        last.bytes.push(...hit.bytes);
        last.width += width;
        last.chars.push(ch);
      } else runs.push({ source: hit.source, bytes: [...hit.bytes], width, chars: [ch] });
    }
    return runs;
  }

  private reportFallback(ov: Overlay, lines: TextRun[][], chain: ChainEntry[]): void {
    const primary = chain[0];
    if (!this.options.onTextFallback || typeof primary !== 'object') return;
    // Only meaningful when the user asked for a specific font that lacked glyphs.
    if (ov.fontFamily !== 'document' && !isBundledFamily(ov.fontFamily ?? 'helvetica')) return;
    const byFont = new Map<string, Set<string>>();
    for (const runs of lines) for (const run of runs) {
      if (run.source === primary || run.source.label === primary.label) continue; // another subset of the same font looks identical
      const set = byFont.get(run.source.label) ?? new Set<string>();
      for (const ch of run.chars) if (ch.trim()) set.add(ch);
      byFont.set(run.source.label, set);
    }
    for (const [usedFont, set] of byFont) if (set.size) this.options.onTextFallback({ page: ov.page, chars: [...set].join(''), usedFont });
  }

  // ----- font chain

  private chainFor(ov: Overlay): ChainEntry[] {
    const chain: ChainEntry[] = [];
    const family = ov.fontFamily ?? 'helvetica';
    if (family === 'document') {
      let uses = this.removedFonts(ov);
      if (!uses.length && ov.docFont?.name && ov.docFont.source !== 'installed') {
        // No redaction this time (e.g. a reopened file): find the document's copies of the font by name.
        const byName = this.siblings.get(ov.docFont.name) ?? siblingFonts(this.doc, ov.docFont.name, this.doc.context.obj({}));
        this.siblings.set(ov.docFont.name, byName);
        uses = byName.map((f) => ({ dict: f.dict, ref: f.ref, glyphs: 0, size: 0 }));
      }
      const primary = uses.length ? this.docSource(uses[0]!.dict, uses[0]!.ref) : null;
      if (primary) {
        chain.push(primary);
        const base = loadDocFont(uses[0]!.dict, uses[0]!.ref, this.doc.context)?.baseFont ?? '';
        let sibs = this.siblings.get(base);
        if (!sibs) this.siblings.set(base, (sibs = siblingFonts(this.doc, base, uses[0]!.dict)));
        for (const sib of sibs) {
          if (sib.dict === uses[0]!.dict) continue;
          const src = this.docSource(sib.dict, sib.ref);
          if (src) chain.push(src);
        }
      }
      // The real font from this computer beats a look-alike – and another weight of the document font.
      const docFont = ov.docFont;
      if (docFont?.name) chain.push(() => this.installedSource(docFont));
      // Other fonts that also drew glyphs under the box (e.g. a bold label next to the value).
      for (const use of uses.slice(1)) {
        const src = this.docSource(use.dict, use.ref);
        if (src && !chain.includes(src)) chain.push(src);
      }
      const twin = docFont?.twin;
      if (twin) chain.push(() => this.libSource(twin, !!ov.bold, !!ov.italic));
    } else if (isBundledFamily(family)) {
      chain.push(() => this.libSource(family, !!ov.bold, !!ov.italic));
    }
    chain.push(() => this.standardSource(standardFontFor(ov)));
    return chain;
  }

  private docSource(dict: PDFDict, ref: PDFRef | null): GlyphSource | null {
    if (this.docFonts.has(dict)) return this.docFonts.get(dict)!;
    const font = loadDocFont(dict, ref, this.doc.context);
    const source = font ? this.wrapDocFont(font) : null;
    this.docFonts.set(dict, source);
    return source;
  }

  private wrapDocFont(font: DocFont): GlyphSource {
    const source: GlyphSource = {
      label: font.baseFont || 'document font',
      register: (page) => this.keyFor(page, source, () => existingFontKey(page, font) ?? this.newKey(page, font.ref ?? font.dict)),
      encode: (ch) => font.encode(ch),
      width: (_ch, bytes, size) => (font.widthOf(bytes) / 1000) * size,
    };
    return source;
  }

  private libSource(family: BundledFamily, bold: boolean, italic: boolean): Promise<GlyphSource | null> {
    const id = `${family}:${bold ? 'b' : ''}${italic ? 'i' : ''}`;
    let p = this.libFonts.get(id);
    if (!p) {
      p = (async () => {
        const bytes = await this.options.loadFont?.(family, bold, italic);
        if (!bytes) return null;
        if (!this.fontkitRegistered) {
          // fontkit is large and only needed when a bundled font is actually embedded.
          const { default: fontkit } = await import('@pdf-lib/fontkit');
          this.doc.registerFontkit(fontkit);
          this.fontkitRegistered = true;
        }
        try {
          const font = await this.doc.embedFont(bytes, { subset: true });
          return this.wrapLibFont(font, `${BUNDLED_FONTS[family].css}${bold ? ' Bold' : ''}${italic ? ' Italic' : ''}`);
        } catch {
          return null;
        }
      })();
      this.libFonts.set(id, p);
    }
    return p;
  }

  private installedSource(docFont: DocFontInfo): Promise<GlyphSource | null> {
    const id = `installed:${docFont.installed ?? docFont.name}`;
    let p = this.libFonts.get(id);
    if (!p) {
      p = (async () => {
        const found = await this.options.loadInstalledFont?.(docFont);
        if (!found) return null;
        try {
          if (!this.fontkitRegistered) {
            const { default: fontkit } = await import('@pdf-lib/fontkit');
            this.doc.registerFontkit(fontkit);
            this.fontkitRegistered = true;
          }
          const font = await this.doc.embedFont(found.bytes, { subset: found.subsetAllowed });
          // Same font as the document's, so label it alike: using it is not a visible fallback.
          return this.wrapLibFont(font, docFont.name ?? found.name);
        } catch {
          return null;
        }
      })();
      this.libFonts.set(id, p);
    }
    return p;
  }

  private standardSource(name: StandardFonts): Promise<GlyphSource | null> {
    const id = `std:${name}`;
    let p = this.libFonts.get(id);
    if (!p) {
      p = this.doc.embedFont(name).then((font) => this.wrapLibFont(font, name));
      this.libFonts.set(id, p);
    }
    return p;
  }

  private wrapLibFont(font: PDFFont, label: string): GlyphSource {
    // fontkit-backed fonts do not throw for missing characters; they map them to glyph 0 (.notdef).
    const fk = (font as unknown as { embedder?: { font?: { hasGlyphForCodePoint?: (cp: number) => boolean } } }).embedder?.font;
    const source: GlyphSource = {
      label,
      register: (page) => this.keyFor(page, source, () => this.newKey(page, font.ref)),
      encode: (ch) => {
        if (fk?.hasGlyphForCodePoint) {
          for (const c of ch) if (!fk.hasGlyphForCodePoint(c.codePointAt(0)!)) return null;
        }
        try {
          const bytes = hexToBytes(font.encodeText(ch).asString());
          // Glyph id 0 in a 2-byte CID encoding is .notdef as well.
          if (fk && bytes.length === 2 && bytes[0] === 0 && bytes[1] === 0) return null;
          return bytes;
        } catch {
          return null;
        }
      },
      width: (ch, _bytes, size) => font.widthOfTextAtSize(ch, size),
    };
    return source;
  }

  // ----- page resources

  private keyFor(page: PDFPage, source: GlyphSource, create: () => PDFName): PDFName {
    let keys = this.pageKeys.get(page);
    if (!keys) this.pageKeys.set(page, (keys = new Map()));
    let key = keys.get(source);
    if (!key) keys.set(source, (key = create()));
    return key;
  }

  private newKey(page: PDFPage, font: PDFRef | PDFDict): PDFName {
    const key = page.node.newFontDictionaryKey('F');
    page.node.setFontDictionary(key, font as PDFRef);
    return key;
  }

  private opacityState(page: PDFPage, opacity: number): PDFName {
    const gs = this.doc.context.obj({ Type: 'ExtGState', ca: opacity, CA: opacity });
    const key = page.node.newExtGStateKey('GS');
    page.node.setExtGState(key, this.doc.context.register(gs));
    return key;
  }
}

/** Resource name under which the page already refers to this font, if any. */
function existingFontKey(page: PDFPage, font: DocFont): PDFName | null {
  const fonts = page.node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict);
  if (!fonts) return null;
  for (const [key, value] of fonts.entries()) {
    if (value === font.ref || value === font.dict || (value instanceof PDFRef && font.ref && value.tag === font.ref.tag)) return key;
    if (page.doc.context.lookup(value) === font.dict) return key;
  }
  return null;
}

function toHex(bytes: number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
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
