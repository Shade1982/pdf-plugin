/**
 * True redaction: removes the page content under a set of rectangles instead of
 * merely painting over it.
 *
 * The page's content stream (and any Form XObject it draws that reaches into a
 * rectangle) is interpreted far enough to know where each glyph, path and image
 * lands on the page. Glyphs under a rectangle are dropped from the text-showing
 * operator (their advance is kept as a kerning adjustment so the surrounding
 * text does not move), fully covered paths and images are dropped, partially
 * covered images get the covered pixels zeroed, and annotations whose Rect
 * intersects are deleted. Anything that cannot be processed safely is removed
 * rather than left in place.
 *
 * Rectangles are in PDF user space (origin bottom-left, CropBox offset applied).
 */
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFPage,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
  type PDFContext,
  type PDFObject,
} from 'pdf-lib';
import { ContentWriter, formatNumber, tokenizeContent, type ContentOp, type Operand } from './content';
import { arrayOf, dictOf, loadFontInfo, nameOf, numOf, numbersOf, type FontInfo } from './redact-fonts';
import { blankImageRegion, type DecodedPixels, type ImageRegion } from './redact-image';
import { PathBuilder, emitPolygons, emitPolylines, invert as invertMatrix, subtractFromFill, subtractFromStroke } from './redact-path';

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type RedactWarningKind = 'imageRemoved' | 'inlineImageRemoved' | 'unmeasurableText' | 'pathPartiallyCovered';

export interface RedactWarning {
  kind: RedactWarningKind;
  page: number;
}

/** A font that drew glyphs removed from under a box – the natural font for replacement text. */
export interface FontUse {
  dict: PDFDict;
  ref: PDFRef | null;
  glyphs: number;
  /** Effective font size on the page (points), averaged over the removed glyphs. */
  size: number;
}

export interface PageStats {
  page: number;
  glyphs: number;
  textRuns: number;
  imagesRemoved: number;
  imagesEdited: number;
  pathsRemoved: number;
  pathsClipped: number;
  pathsKept: number;
  annotations: number;
  fields: number;
}

export interface RedactResult {
  /** Fonts used by the removed glyphs, per box (same Box objects as passed in), most used first. */
  fonts: Map<Box, FontUse[]>;
  /** What was removed, per page with boxes. */
  stats: PageStats[];
}

export interface RedactOptions {
  /** Decodes DCT (JPEG) image bytes; without it, partially covered JPEGs are removed entirely. */
  decodeJpeg?: (bytes: Uint8Array) => Promise<DecodedPixels>;
  /** Re-encodes RGBA pixels as JPEG; without it, re-encoded JPEGs are stored losslessly (Flate). */
  encodeJpeg?: (pixels: DecodedPixels) => Promise<Uint8Array>;
  onWarning?: (warning: RedactWarning) => void;
}

export class RedactError extends Error {
  readonly reason: 'encrypted' | 'content';
  constructor(reason: 'encrypted' | 'content', message: string) {
    super(message);
    this.reason = reason;
  }
}

/** Overlap below this (points) is treated as "touching", not "covered". */
const TOLERANCE = 0.5;

const PATH_OPS = new Set(['m', 'l', 'c', 'v', 'y', 're', 'h', 'W', 'W*', 'S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);

const UNKNOWN_FONT: FontInfo = {
  decode: (bytes) => Array.from(bytes, (code) => ({ code, length: 1, width: 500, isSpaceByte: code === 32 })),
  ascent: 900,
  descent: -220,
  vertical: false,
  measurable: false,
};
const MAX_FORM_DEPTH = 8;

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function mul(m: Matrix, n: Matrix): Matrix {
  // Apply m, then n.
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function invert(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

function boxOf(points: Array<[number, number]>): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

function unitSquareBox(m: Matrix): Box {
  return boxOf([apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)]);
}

/** True when the boxes overlap by more than a sliver in both directions. */
export function overlaps(a: Box, b: Box): boolean {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  const tolW = Math.min(TOLERANCE, 0.3 * (a.x1 - a.x0));
  const tolH = Math.min(TOLERANCE, 0.3 * (a.y1 - a.y0));
  return w > tolW && h > tolH;
}

function contains(outer: Box, inner: Box): boolean {
  return inner.x0 >= outer.x0 - TOLERANCE && inner.x1 <= outer.x1 + TOLERANCE && inner.y0 >= outer.y0 - TOLERANCE && inner.y1 <= outer.y1 + TOLERANCE;
}

function hitAny(rects: Box[], box: Box): boolean {
  return rects.some((r) => overlaps(box, r));
}

/**
 * Glyph test. Only the font's line box is known, not the glyph's ink, so a box that merely
 * touches the ascender/descender zone must not take the glyph: require 30% of the line box
 * vertically (anything less leaves the glyph legible anyway). Horizontally the advance box is
 * tight, so a small absolute overlap suffices.
 */
function glyphHit(rects: Box[], box: Box): number {
  const gw = box.x1 - box.x0, gh = box.y1 - box.y0;
  const tolW = gw < 2 ? 0.3 * gw : Math.max(TOLERANCE, Math.min(1.5, 0.15 * gw));
  const tolH = gh < 2 ? 0.3 * gh : Math.max(TOLERANCE, 0.3 * gh);
  return rects.findIndex((r) => Math.min(box.x1, r.x1) - Math.max(box.x0, r.x0) > tolW && Math.min(box.y1, r.y1) - Math.max(box.y0, r.y0) > tolH);
}

function insideAny(rects: Box[], box: Box): boolean {
  return rects.some((r) => contains(r, box));
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Removes content under `rectsByPage` (1-based page → user-space boxes) and
 * prunes objects that are no longer referenced, so nothing survives in the file.
 */
export async function redactDocument(doc: PDFDocument, rectsByPage: Map<number, Box[]>, options: RedactOptions = {}): Promise<RedactResult> {
  if (doc.isEncrypted) throw new RedactError('encrypted', 'Encrypted documents cannot be redacted');
  const pages = doc.getPages();
  const ctx: Ctx = { doc, context: doc.context, options, counter: 0, warned: new Set() };
  const fonts = new Map<Box, FontUse[]>();
  const stats: PageStats[] = [];
  for (const [pageNumber, rects] of rectsByPage) {
    const page = pages[pageNumber - 1];
    if (!page || !rects.length) continue;
    const uses = rects.map(() => new Map<PDFDict, FontUse>());
    ctx.stats = { page: pageNumber, glyphs: 0, textRuns: 0, imagesRemoved: 0, imagesEdited: 0, pathsRemoved: 0, pathsClipped: 0, pathsKept: 0, annotations: 0, fields: 0 };
    stats.push(ctx.stats);
    await redactPage(ctx, page, pageNumber, rects, uses);
    rects.forEach((rect, i) => {
      const list = [...uses[i]!.values()].sort((a, b) => b.glyphs - a.glyphs);
      list.forEach((u) => (u.size /= u.glyphs));
      fonts.set(rect, list);
    });
  }
  return { fonts, stats };
}

interface Ctx {
  doc: PDFDocument;
  context: PDFContext;
  options: RedactOptions;
  counter: number;
  /** Dedupes warnings per (kind, page). */
  warned: Set<string>;
  /** Counters for the page being processed. */
  stats?: PageStats;
}

function warn(ctx: Ctx, kind: RedactWarningKind, page: number): void {
  const key = `${kind}:${page}`;
  if (ctx.warned.has(key)) return;
  ctx.warned.add(key);
  ctx.options.onWarning?.({ kind, page });
}

async function redactPage(ctx: Ctx, page: PDFPage, pageNumber: number, rects: Box[], fontUse: Array<Map<PDFDict, FontUse>>): Promise<void> {
  const { context } = ctx;
  const node = page.node;
  const resources = ownResources(ctx, node, node.Resources());
  const source = concatContents(ctx, node.Contents());
  const result = await processContent(ctx, { bytes: source, resources, ctm: IDENTITY, rects, pageNumber, depth: 0, fontUse });
  const stream = context.flateStream(result.bytes);
  node.set(PDFName.of('Contents'), context.register(stream));
  node.delete(PDFName.of('Thumb')); // a cached thumbnail would still show the old content
  removeAnnotations(ctx, page, rects);
  stripStructureText(ctx, node, result.touchedMcids);
}

function concatContents(ctx: Ctx, contents: PDFObject | undefined): Uint8Array {
  const parts: Uint8Array[] = [];
  const push = (obj: PDFObject | undefined) => {
    const stream = ctx.context.lookup(obj as never);
    if (stream instanceof PDFStream) parts.push(decodeStream(stream), Uint8Array.of(0x0a));
  };
  const resolved = ctx.context.lookup(contents as never);
  if (resolved instanceof PDFArray) for (let i = 0; i < resolved.size(); i++) push(resolved.get(i));
  else push(contents);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function decodeStream(stream: PDFStream): Uint8Array {
  try {
    if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
    const s = stream as PDFStream & { getUnencodedContents?: () => Uint8Array };
    return s.getUnencodedContents ? s.getUnencodedContents() : stream.getContents();
  } catch (e) {
    throw new RedactError('content', `Cannot decode content stream: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Resources (copy-on-write)
// ---------------------------------------------------------------------------

/** Gives the owner its own Resources dict (and own XObject/Properties sub-dicts) so edits never leak to other pages. */
function ownResources(ctx: Ctx, owner: PDFDict, inherited: PDFDict | undefined): PDFDict {
  const { context } = ctx;
  const res = context.obj({});
  if (inherited) for (const [k, v] of inherited.entries()) res.set(k, v);
  for (const key of ['XObject', 'Properties']) {
    const sub = context.obj({});
    const orig = dictOf(res.get(PDFName.of(key)), context);
    if (orig) for (const [k, v] of orig.entries()) sub.set(k, v);
    res.set(PDFName.of(key), sub);
  }
  owner.set(PDFName.of('Resources'), res);
  return res;
}

function freshName(ctx: Ctx, dict: PDFDict, prefix: string): PDFName {
  for (;;) {
    const name = PDFName.of(`${prefix}${++ctx.counter}`);
    if (!dict.has(name)) return name;
  }
}

function subDict(resources: PDFDict, key: string, context: PDFContext): PDFDict | null {
  return dictOf(resources.get(PDFName.of(key)), context);
}

// ---------------------------------------------------------------------------
// Content interpreter
// ---------------------------------------------------------------------------

interface Job {
  bytes: Uint8Array;
  resources: PDFDict;
  ctm: Matrix;
  rects: Box[];
  pageNumber: number;
  depth: number;
  /** Per rect (same order as `rects`): fonts of the glyphs removed so far. */
  fontUse: Array<Map<PDFDict, FontUse>>;
}

interface GState {
  ctm: Matrix;
  font: FontInfo | null;
  fontDict: PDFDict | null;
  fontRef: PDFRef | null;
  size: number;
  charSpacing: number;
  wordSpacing: number;
  hscale: number;
  leading: number;
  rise: number;
  lineWidth: number;
}

interface ProcessResult {
  bytes: Uint8Array;
  touchedMcids: Set<number>;
}

/**
 * Drops the XObject entries whose uses were all removed or replaced, so pruning can delete the
 * objects. Entries that were never touched stay: nested forms or Type 3 glyphs may still resolve
 * names through the page's resources even though the page content itself does not draw them.
 */
function dropReplacedXObjects(resources: PDFDict, touched: Set<string>, used: Set<string>, context: PDFContext): void {
  const xobjs = subDict(resources, 'XObject', context);
  if (!xobjs) return;
  for (const [key] of xobjs.entries()) {
    const name = key.decodeText();
    if (touched.has(name) && !used.has(name)) xobjs.delete(key);
  }
}

async function processContent(ctx: Ctx, job: Job): Promise<ProcessResult> {
  const { context } = ctx;
  const ops = tokenizeContent(job.bytes);
  const out = new ContentWriter();
  const fontCache = new Map<string, FontInfo>();
  const touchedMcids = new Set<number>();
  const usedXObjects = new Set<string>();
  const touchedXObjects = new Set<string>();

  let gs: GState = { ctm: job.ctm, font: null, fontDict: null, fontRef: null, size: 0, charSpacing: 0, wordSpacing: 0, hscale: 1, leading: 0, rise: 0, lineWidth: 1 };
  const stack: GState[] = [];
  let tm: Matrix = IDENTITY;
  let tlm: Matrix = IDENTITY;

  // Path under construction: device-space points, and the ops that built it.
  let pathPoints: Array<[number, number]> = [];
  let pathOps: ContentOp[] = [];
  let pathHasClip = false;
  let builder = new PathBuilder(gs.ctm);

  // Marked-content nesting, for ActualText stripping.
  const mcStack: Array<{ op: ContentOp; handle: number; touched: boolean }> = [];

  const fontDicts = new Map<string, { dict: PDFDict | null; ref: PDFRef | null }>();
  const fontFor = (name: string): FontInfo => {
    const hit = fontCache.get(name);
    if (hit) return hit;
    const fonts = subDict(job.resources, 'Font', context);
    const raw = fonts?.get(PDFName.of(name));
    const dict = fonts ? dictOf(raw, context) : null;
    fontDicts.set(name, { dict, ref: raw instanceof PDFRef ? raw : null });
    // A missing or broken font dict must not leave text in place: fall back to coarse, unmeasurable metrics.
    let info = UNKNOWN_FONT;
    if (dict) {
      try {
        info = loadFontInfo(dict, context);
      } catch {
        info = UNKNOWN_FONT;
      }
    }
    fontCache.set(name, info);
    return info;
  };

  const n = (o: Operand | undefined): number => (o?.kind === 'number' ? o.value : 0);
  const userPt = (x: number, y: number): [number, number] => apply(gs.ctm, x, y);

  const resetPath = () => {
    pathPoints = [];
    pathOps = [];
    pathHasClip = false;
    builder = new PathBuilder(gs.ctm);
  };

  const flushPath = (paintOp: ContentOp) => {
    let box = pathPoints.length ? boxOf(pathPoints) : null;
    const paints = paintOp.op !== 'n';
    if (box && /^[sSbB]/.test(paintOp.op)) {
      // Strokes extend half the line width beyond their centreline (at least a hairline).
      const scale = Math.sqrt(Math.abs(gs.ctm[0] * gs.ctm[3] - gs.ctm[1] * gs.ctm[2])) || 1;
      const half = Math.max(0.5, (gs.lineWidth * scale) / 2);
      box = { x0: box.x0 - half, y0: box.y0 - half, x1: box.x1 + half, y1: box.y1 + half };
    }
    const remove = box !== null && paints && insideAny(job.rects, box);
    if (remove) {
      if (ctx.stats) ctx.stats.pathsRemoved++;
      if (pathHasClip) {
        for (const p of pathOps) out.raw(job.bytes, p.start, p.end);
        out.text('n\n'); // keep the clip, skip the paint
      }
      resetPath();
      return;
    }
    if (box !== null && paints && hitAny(job.rects, box)) {
      // Partly inside a box: cut the covered part out of the geometry itself.
      if (clipPath(paintOp)) {
        resetPath();
        return;
      }
      if (ctx.stats) ctx.stats.pathsKept++;
      warn(ctx, 'pathPartiallyCovered', job.pageNumber);
    }
    for (const p of pathOps) out.raw(job.bytes, p.start, p.end);
    out.raw(job.bytes, paintOp.start, paintOp.end);
    resetPath();
  };

  /**
   * Re-emits the current path with the box regions removed from its fill and/or stroke geometry
   * (flattened to polylines, in the current user space). Returns false when that is not possible.
   */
  const clipPath = (paintOp: ContentOp): boolean => {
    const inv = invertMatrix(gs.ctm);
    if (!inv) return false;
    const op = paintOp.op;
    const fills = /^[fFbB]/.test(op);
    const strokes = /^[sSbB]/.test(op);
    const evenOdd = op.endsWith('*');
    if (op === 's' || op === 'b' || op === 'b*') for (const sp of builder.subpaths) sp.closed = true;
    // Decide the fill before anything is written: an inexact fill rule keeps the path whole.
    const polys = fills ? subtractFromFill(builder.subpaths, job.rects, evenOdd) : [];
    if (!polys) return false;
    const pieces: string[] = [];
    if (pathHasClip) {
      // The clip must keep using the original geometry: it can only hide, never reveal.
      for (const p of pathOps) out.raw(job.bytes, p.start, p.end);
      out.text('n\n');
    }
    if (polys.length) pieces.push(emitPolygons(polys, inv) + (evenOdd ? 'f*\n' : 'f\n'));
    if (strokes) {
      // Grow boxes by half the device-space line width so the stroke's body does not reach in.
      const scale = Math.sqrt(Math.abs(gs.ctm[0] * gs.ctm[3] - gs.ctm[1] * gs.ctm[2])) || 1;
      const lines = subtractFromStroke(builder.subpaths, job.rects, (gs.lineWidth * scale) / 2);
      if (lines.length) pieces.push(emitPolylines(lines, inv) + 'S\n');
    }
    for (const piece of pieces) out.text(piece);
    if (ctx.stats) ctx.stats.pathsClipped++;
    return true;
  };

  /** Text-showing: writes the op verbatim, rewritten as TJ with glyphs removed, or drops it. */
  const showText = (op: ContentOp, strings: Operand[]): void => {
    const font = gs.font ?? UNKNOWN_FONT;
    if (gs.size === 0) {
      // Zero-size text is a classic way to hide text; it has no extent, so go by its origin.
      const [ox, oy] = apply(mul(tm, gs.ctm), 0, 0);
      if (job.rects.some((r) => ox >= r.x0 && ox <= r.x1 && oy >= r.y0 && oy <= r.y1)) {
        markTouched();
        return;
      }
      out.raw(job.bytes, op.start, op.end);
      return;
    }
    const trmBase = (): Matrix => mul(mul([gs.size * gs.hscale, 0, 0, gs.size, 0, gs.rise], tm), gs.ctm);
    if (!font.measurable || font.vertical) {
      // Only the start point is reliable: remove the whole string if a generous band around its
      // estimated extent (the code split may be off by a factor of two) meets a rectangle.
      const trm = trmBase();
      let est = 0;
      for (const operand of strings) if (operand.kind === 'string') for (const g of font.decode(operand.bytes)) est += Math.max(g.width, 500) / 1000;
      est = Math.max(est, 1);
      const x0 = -0.5 - 0.25 * est, x1 = 2.5 * est + 0.5;
      const y0 = Math.min(font.descent, -500) / 1000, y1 = Math.max(font.ascent, 1200) / 1000;
      const band = boxOf([apply(trm, x0, y0), apply(trm, x1, y0), apply(trm, x0, y1), apply(trm, x1, y1)]);
      if (hitAny(job.rects, band) || (font.vertical && hitAny(job.rects, boxOf([apply(trm, x0, -x1), apply(trm, x1, -x1), apply(trm, x0, y1), apply(trm, x1, y1)])))) {
        markTouched();
        warn(ctx, 'unmeasurableText', job.pageNumber);
        if (ctx.stats) ctx.stats.textRuns++;
        return; // dropped; position of later text may shift, which is acceptable for a conservative fallback
      }
      out.raw(job.bytes, op.start, op.end);
      return;
    }

    const items: Operand[] = []; // rewritten TJ array
    let chunk: number[] = [];
    let pendingAdj = 0;
    let removedAny = false;
    const flushChunk = () => {
      if (pendingAdj !== 0) {
        items.push({ kind: 'number', value: pendingAdj });
        pendingAdj = 0;
      }
      if (chunk.length) {
        items.push({ kind: 'string', bytes: Uint8Array.from(chunk) });
        chunk = [];
      }
    };
    const pushAdj = (adj: number) => {
      if (chunk.length) {
        items.push({ kind: 'string', bytes: Uint8Array.from(chunk) });
        chunk = [];
      }
      pendingAdj += adj;
    };

    for (const operand of strings) {
      if (operand.kind === 'number') {
        const tx = (-operand.value / 1000) * gs.size * gs.hscale;
        tm = mul([1, 0, 0, 1, tx, 0], tm);
        pushAdj(operand.value);
        continue;
      }
      if (operand.kind !== 'string') continue;
      const glyphs = font.decode(operand.bytes);
      let byteOffset = 0;
      for (const g of glyphs) {
        const trm = trmBase();
        const w = g.width / 1000;
        // Zero-width glyphs (combining marks) draw over the preceding glyph: give them a box to its left.
        const [bx0, bx1] = w > 0 ? [0, w] : [-0.3, 0];
        const box = boxOf([apply(trm, bx0, font.descent / 1000), apply(trm, bx1, font.descent / 1000), apply(trm, bx0, font.ascent / 1000), apply(trm, bx1, font.ascent / 1000)]);
        const spacing = gs.charSpacing + (g.isSpaceByte ? gs.wordSpacing : 0);
        const tx = (w * gs.size + spacing) * gs.hscale;
        const codeBytes = Array.from(operand.bytes.subarray(byteOffset, byteOffset + g.length));
        byteOffset += g.length;
        const hitIndex = glyphHit(job.rects, box);
        if (hitIndex >= 0) {
          removedAny = true;
          if (ctx.stats) ctx.stats.glyphs++;
          if (gs.fontDict) {
            const uses = job.fontUse[hitIndex]!;
            const use = uses.get(gs.fontDict) ?? { dict: gs.fontDict, ref: gs.fontRef, glyphs: 0, size: 0 };
            use.glyphs++;
            use.size += Math.hypot(trm[2], trm[3]); // accumulated; averaged by the caller
            uses.set(gs.fontDict, use);
          }
          // Kerning adjustment that reproduces the advance the glyph would have had (incl. Tc/Tw).
          pushAdj(-(g.width + (spacing * 1000) / gs.size));
        } else {
          // A pending adjustment belongs before the glyphs that follow it.
          if (pendingAdj !== 0) {
            items.push({ kind: 'number', value: pendingAdj });
            pendingAdj = 0;
          }
          chunk.push(...codeBytes);
        }
        tm = mul([1, 0, 0, 1, tx, 0], tm);
      }
    }
    flushChunk();

    if (!removedAny) {
      out.raw(job.bytes, op.start, op.end);
      return;
    }
    markTouched();
    if (ctx.stats) ctx.stats.textRuns++;
    if (op.op === "'") out.text('T*\n');
    if (op.op === '"') out.text(`${formatNumber(n(op.operands[0]))} Tw ${formatNumber(n(op.operands[1]))} Tc T*\n`);
    const merged = mergeNumbers(items);
    if (merged.length) out.op([{ kind: 'array', items: merged }], 'TJ');
  };

  const markTouched = () => {
    for (const mc of mcStack) mc.touched = true;
  };


  const nextLine = (tx: number, ty: number) => {
    tlm = mul([1, 0, 0, 1, tx, ty], tlm);
    tm = tlm;
  };

  for (const op of ops) {
    const o = op.operands;
    if (pathOps.length && !PATH_OPS.has(op.op)) {
      // Malformed stream: something other than path ops between construction and painting. Keep order.
      for (const p of pathOps) out.raw(job.bytes, p.start, p.end);
      resetPath();
    }
    switch (op.op) {
      // ----- graphics state
      case 'q':
        stack.push({ ...gs });
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'Q':
        gs = stack.pop() ?? gs;
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'cm':
        gs.ctm = mul([n(o[0]), n(o[1]), n(o[2]), n(o[3]), n(o[4]), n(o[5])], gs.ctm);
        out.raw(job.bytes, op.start, op.end);
        break;

      // ----- path construction
      case 'm':
        if (!pathOps.length) builder = new PathBuilder(gs.ctm);
        pathPoints.push(userPt(n(o[0]), n(o[1])));
        builder.moveTo(n(o[0]), n(o[1]));
        pathOps.push(op);
        break;
      case 'l':
        pathPoints.push(userPt(n(o[0]), n(o[1])));
        builder.ensureOpen();
        builder.lineTo(n(o[0]), n(o[1]));
        pathOps.push(op);
        break;
      case 'c':
        pathPoints.push(userPt(n(o[0]), n(o[1])), userPt(n(o[2]), n(o[3])), userPt(n(o[4]), n(o[5])));
        builder.ensureOpen();
        builder.curveTo(n(o[0]), n(o[1]), n(o[2]), n(o[3]), n(o[4]), n(o[5]));
        pathOps.push(op);
        break;
      case 'v':
        pathPoints.push(userPt(n(o[0]), n(o[1])), userPt(n(o[2]), n(o[3])));
        builder.ensureOpen();
        builder.curveToV(n(o[0]), n(o[1]), n(o[2]), n(o[3]));
        pathOps.push(op);
        break;
      case 'y':
        pathPoints.push(userPt(n(o[0]), n(o[1])), userPt(n(o[2]), n(o[3])));
        builder.ensureOpen();
        builder.curveToY(n(o[0]), n(o[1]), n(o[2]), n(o[3]));
        pathOps.push(op);
        break;
      case 're': {
        if (!pathOps.length) builder = new PathBuilder(gs.ctm);
        const x = n(o[0]), y = n(o[1]), w = n(o[2]), h = n(o[3]);
        pathPoints.push(userPt(x, y), userPt(x + w, y), userPt(x + w, y + h), userPt(x, y + h));
        builder.rect(x, y, w, h);
        pathOps.push(op);
        break;
      }
      case 'h':
        builder.close();
        pathOps.push(op);
        break;
      case 'w':
        gs.lineWidth = n(o[0]);
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'W':
      case 'W*':
        pathHasClip = true;
        pathOps.push(op);
        break;
      case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': case 'n':
        flushPath(op);
        break;

      // ----- text state
      case 'BT':
        tm = IDENTITY;
        tlm = IDENTITY;
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'ET':
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'Tf':
        gs.font = o[0]?.kind === 'name' ? fontFor(o[0].value) : UNKNOWN_FONT;
        const entry = o[0]?.kind === 'name' ? fontDicts.get(o[0].value) : undefined;
        gs.fontDict = entry?.dict ?? null;
        gs.fontRef = entry?.ref ?? null;
        gs.size = n(o[1]);
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'Td':
        nextLine(n(o[0]), n(o[1]));
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'TD':
        gs.leading = -n(o[1]);
        nextLine(n(o[0]), n(o[1]));
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'Tm':
        tlm = [n(o[0]), n(o[1]), n(o[2]), n(o[3]), n(o[4]), n(o[5])];
        tm = tlm;
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'T*':
        nextLine(0, -gs.leading);
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'TL':
        gs.leading = n(o[0]);
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'Tc':
        gs.charSpacing = n(o[0]);
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'Tw':
        gs.wordSpacing = n(o[0]);
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'Tz':
        gs.hscale = n(o[0]) / 100;
        out.raw(job.bytes, op.start, op.end);
        break;
      case 'Ts':
        gs.rise = n(o[0]);
        out.raw(job.bytes, op.start, op.end);
        break;

      // ----- text showing
      case 'Tj':
        showText(op, o[0] ? [o[0]] : []);
        break;
      case "'":
        nextLine(0, -gs.leading);
        showText(op, o[0] ? [o[0]] : []);
        break;
      case '"':
        gs.wordSpacing = n(o[0]);
        gs.charSpacing = n(o[1]);
        nextLine(0, -gs.leading);
        showText(op, o[2] ? [o[2]] : []);
        break;
      case 'TJ':
        showText(op, o[0]?.kind === 'array' ? o[0].items : []);
        break;

      // ----- XObjects and inline images
      case 'Do': {
        const original = o[0]?.kind === 'name' ? o[0].value : null;
        const used = await drawXObject(ctx, job, op, gs.ctm, out, (name) => {
          const xobjs = subDict(job.resources, 'XObject', context);
          return xobjs ? (context.lookup(xobjs.get(PDFName.of(name))) ?? null) : null;
        }, markTouched);
        if (used) usedXObjects.add(used);
        if (original && used !== original) touchedXObjects.add(original);
        break;
      }
      case 'BI': {
        const box = unitSquareBox(gs.ctm);
        if (insideAny(job.rects, box)) {
          markTouched();
          if (ctx.stats) ctx.stats.imagesRemoved++;
        } else if (hitAny(job.rects, box)) {
          markTouched();
          if (ctx.stats) ctx.stats.imagesRemoved++;
          warn(ctx, 'inlineImageRemoved', job.pageNumber);
        } else out.raw(job.bytes, op.start, op.end);
        break;
      }

      // ----- marked content
      case 'BDC':
      case 'BMC':
        mcStack.push({ op, handle: out.raw(job.bytes, op.start, op.end), touched: false });
        break;
      case 'EMC': {
        const mc = mcStack.pop();
        if (mc?.touched && mc.op.op === 'BDC') {
          const mcid = bdcMcid(mc.op, job.resources, context);
          if (mcid !== undefined) touchedMcids.add(mcid);
          stripActualText(ctx, job, mc.op, mc.handle, out);
        }
        out.raw(job.bytes, op.start, op.end);
        break;
      }

      default:
        out.raw(job.bytes, op.start, op.end);
    }
  }
  // Unterminated path at end of stream: keep it.
  for (const p of pathOps) out.raw(job.bytes, p.start, p.end);
  dropReplacedXObjects(job.resources, touchedXObjects, usedXObjects, context);
  return { bytes: out.toBytes(), touchedMcids };
}

function mergeNumbers(items: Operand[]): Operand[] {
  const out: Operand[] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (it.kind === 'number' && last?.kind === 'number') last.value += it.value;
    else if (it.kind === 'number' && Math.abs(it.value) < 1e-6) continue;
    else out.push(it.kind === 'number' ? { kind: 'number', value: it.value } : it);
  }
  return out.filter((it) => !(it.kind === 'number' && Math.abs(it.value) < 1e-6));
}

// ---------------------------------------------------------------------------
// Marked content / structure
// ---------------------------------------------------------------------------

function bdcMcid(op: ContentOp, resources: PDFDict, context: PDFContext): number | undefined {
  const prop = op.operands[1];
  if (prop?.kind === 'dict') {
    const m = prop.entries.get('MCID');
    return m?.kind === 'number' ? m.value : undefined;
  }
  if (prop?.kind === 'name') {
    const props = subDict(resources, 'Properties', context);
    const d = props ? dictOf(props.get(PDFName.of(prop.value)), context) : null;
    return numOf(d?.lookup(PDFName.of('MCID')));
  }
  return undefined;
}

/** Drops /ActualText from a BDC whose marked content lost glyphs: it would otherwise still spell the text out. */
function stripActualText(ctx: Ctx, job: Job, op: ContentOp, handle: number, out: ContentWriter): void {
  const prop = op.operands[1];
  const { context } = ctx;
  if (prop?.kind === 'dict' && prop.entries.has('ActualText')) {
    const entries = new Map(prop.entries);
    entries.delete('ActualText');
    out.replace(handle, [op.operands[0]!, { ...prop, entries }], 'BDC');
  } else if (prop?.kind === 'name') {
    const props = subDict(job.resources, 'Properties', context);
    const d = props ? dictOf(props.get(PDFName.of(prop.value)), context) : null;
    if (d?.has(PDFName.of('ActualText'))) {
      const clone = context.obj({});
      for (const [k, v] of d.entries()) if (k.decodeText() !== 'ActualText') clone.set(k, v);
      props!.set(PDFName.of(prop.value), clone);
    }
  }
}

/** Removes /ActualText and /Alt from structure elements that owned redacted marked content. */
function stripStructureText(ctx: Ctx, pageNode: PDFDict, mcids: Set<number>): void {
  if (!mcids.size) return;
  const { context } = ctx;
  const parentsKey = numOf(pageNode.lookup(PDFName.of('StructParents')));
  if (parentsKey === undefined) return;
  const root = dictOf(ctx.doc.catalog.get(PDFName.of('StructTreeRoot')), context);
  const parentTree = root ? dictOf(root.get(PDFName.of('ParentTree')), context) : null;
  if (!parentTree) return;
  const entry = numberTreeLookup(parentTree, parentsKey, context);
  const elems = arrayOf(entry, context);
  if (!elems) return;
  for (const mcid of mcids) {
    const elem = dictOf(elems.get(mcid), context);
    if (!elem) continue;
    elem.delete(PDFName.of('ActualText'));
    elem.delete(PDFName.of('Alt'));
    elem.delete(PDFName.of('E'));
  }
}

function numberTreeLookup(node: PDFDict, key: number, context: PDFContext, depth = 0): PDFObject | undefined {
  if (depth > 32) return undefined;
  const nums = arrayOf(node.get(PDFName.of('Nums')), context);
  if (nums) {
    for (let i = 0; i + 1 < nums.size(); i += 2) if (numOf(context.lookup(nums.get(i))) === key) return nums.get(i + 1);
  }
  const kids = arrayOf(node.get(PDFName.of('Kids')), context);
  if (kids) {
    for (let i = 0; i < kids.size(); i++) {
      const kid = dictOf(kids.get(i), context);
      if (!kid) continue;
      const limits = numbersOf(kid.get(PDFName.of('Limits')), context);
      if (limits && (key < limits[0]! || key > limits[1]!)) continue;
      const hit = numberTreeLookup(kid, key, context, depth + 1);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// XObjects
// ---------------------------------------------------------------------------

async function drawXObject(
  ctx: Ctx,
  job: Job,
  op: ContentOp,
  ctm: Matrix,
  out: ContentWriter,
  lookup: (name: string) => PDFObject | null,
  markTouched: () => void,
): Promise<string | null> {
  const { context } = ctx;
  const nameOp = op.operands[0];
  const name = nameOp?.kind === 'name' ? nameOp.value : null;
  const xobj = name ? lookup(name) : null;
  if (!name || !(xobj instanceof PDFStream)) {
    out.raw(job.bytes, op.start, op.end);
    return name;
  }
  const subtype = nameOf(xobj.dict.lookup(PDFName.of('Subtype')));

  if (subtype === 'Image') {
    const box = unitSquareBox(ctm);
    if (insideAny(job.rects, box)) {
      markTouched();
      if (ctx.stats) ctx.stats.imagesRemoved++;
      return null; // fully covered: drop
    }
    if (!hitAny(job.rects, box)) {
      out.raw(job.bytes, op.start, op.end);
      return name;
    }
    markTouched();
    const regions = imageRegions(ctm, job.rects, xobj.dict, context);
    const replacement = await redactImage(ctx, xobj, regions);
    if (!replacement) {
      warn(ctx, 'imageRemoved', job.pageNumber);
      if (ctx.stats) ctx.stats.imagesRemoved++;
      return null;
    }
    if (ctx.stats) ctx.stats.imagesEdited++;
    const xobjs = subDict(job.resources, 'XObject', context)!;
    const newName = freshName(ctx, xobjs, 'RdImg');
    xobjs.set(newName, replacement);
    out.op([{ kind: 'name', value: newName.decodeText() }], 'Do');
    return newName.decodeText();
  }

  if (subtype === 'Form') {
    const matrix = (numbersOf(xobj.dict.lookup(PDFName.of('Matrix')), context) as Matrix | null) ?? IDENTITY;
    const bbox = numbersOf(xobj.dict.lookup(PDFName.of('BBox')), context);
    const formCtm = mul(matrix, ctm);
    if (bbox && bbox.length === 4) {
      const b = boxOf([apply(formCtm, bbox[0]!, bbox[1]!), apply(formCtm, bbox[2]!, bbox[1]!), apply(formCtm, bbox[0]!, bbox[3]!), apply(formCtm, bbox[2]!, bbox[3]!)]);
      if (!hitAny(job.rects, b)) {
        out.raw(job.bytes, op.start, op.end);
        return name;
      }
    }
    if (job.depth >= MAX_FORM_DEPTH) {
      markTouched();
      return null; // pathological nesting: drop rather than risk leaving content
    }
    markTouched();
    // Clone the form so other uses (other pages, other positions) stay intact.
    const cloneDict = context.obj({});
    for (const [k, v] of xobj.dict.entries()) if (!['Length', 'Filter', 'DecodeParms'].includes(k.decodeText())) cloneDict.set(k, v);
    const formResources = ownResources(ctx, cloneDict, dictOf(xobj.dict.get(PDFName.of('Resources')), context) ?? job.resources);
    const inner = await processContent(ctx, { bytes: decodeStream(xobj), resources: formResources, ctm: formCtm, rects: job.rects, pageNumber: job.pageNumber, depth: job.depth + 1, fontUse: job.fontUse });
    const stream = context.flateStream(inner.bytes);
    for (const [k, v] of cloneDict.entries()) stream.dict.set(k, v);
    const ref = context.register(stream);
    const xobjs = subDict(job.resources, 'XObject', context)!;
    const newName = freshName(ctx, xobjs, 'RdFm');
    xobjs.set(newName, ref);
    out.op([{ kind: 'name', value: newName.decodeText() }], 'Do');
    return newName.decodeText();
  }

  out.raw(job.bytes, op.start, op.end);
  return name;
}

/** Covered areas in image pixel coordinates (row 0 = top). */
function imageRegions(ctm: Matrix, rects: Box[], dict: PDFDict, context: PDFContext): ImageRegion[] {
  const w = numOf(context.lookup(dict.get(PDFName.of('Width')))) ?? 0;
  const h = numOf(context.lookup(dict.get(PDFName.of('Height')))) ?? 0;
  const inv = invert(ctm);
  if (!inv || !w || !h) return [{ x0: 0, y0: 0, x1: w, y1: h }];
  const regions: ImageRegion[] = [];
  for (const r of rects) {
    const corners = [apply(inv, r.x0, r.y0), apply(inv, r.x1, r.y0), apply(inv, r.x0, r.y1), apply(inv, r.x1, r.y1)];
    const u = boxOf(corners);
    const x0 = Math.max(0, Math.floor(u.x0 * w));
    const x1 = Math.min(w, Math.ceil(u.x1 * w));
    const y0 = Math.max(0, Math.floor((1 - u.y1) * h));
    const y1 = Math.min(h, Math.ceil((1 - u.y0) * h));
    if (x1 > x0 && y1 > y0) regions.push({ x0, y0, x1, y1 });
  }
  return regions;
}

const IMAGE_FILTERS = new Set(['DCTDecode', 'DCT', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode', 'CCF']);

/** Returns a new image stream ref with the regions blanked, or null when the image cannot be processed. */
async function redactImage(ctx: Ctx, image: PDFStream, regions: ImageRegion[], asSoftMask = false): Promise<PDFRef | null> {
  const { context } = ctx;
  const dict = image.dict;
  const filters = filterNames(dict, context);
  const imageFilter = filters.find((f) => IMAGE_FILTERS.has(f));
  const maskFlag = context.lookup(dict.get(PDFName.of('ImageMask')));
  const isMask = maskFlag instanceof PDFBool && maskFlag.asBoolean();
  const width = numOf(context.lookup(dict.get(PDFName.of('Width')))) ?? 0;
  const height = numOf(context.lookup(dict.get(PDFName.of('Height')))) ?? 0;
  if (!width || !height) return null;

  const newDict = context.obj({});
  for (const [k, v] of dict.entries()) if (!['Length', 'Filter', 'DecodeParms', 'F', 'DP'].includes(k.decodeText())) newDict.set(k, v);

  let stream: PDFRawStream;
  if (!imageFilter) {
    let raw: Uint8Array;
    try {
      raw = image instanceof PDFRawStream ? decodePDFRawStream(image).decode() : decodeStream(image);
    } catch {
      return null;
    }
    const bpc = isMask ? 1 : (numOf(context.lookup(dict.get(PDFName.of('BitsPerComponent')))) ?? 8);
    const ncomp = isMask ? 1 : componentCount(dict.get(PDFName.of('ColorSpace')), context);
    if (!ncomp) return null;
    const parms = dictOf(dict.get(PDFName.of('DecodeParms')), context) ?? (arrayOf(dict.get(PDFName.of('DecodeParms')), context) ? lastDict(arrayOf(dict.get(PDFName.of('DecodeParms')), context)!, context) : null);
    // Stencil masks paint where the sample is 0 (default Decode), so clear them with 1-bits instead.
    const decode = numbersOf(dict.get(PDFName.of('Decode')), context);
    const fillOnes = isMask && !(decode && decode[0] === 1);
    const blanked = blankImageRegion(raw, { width, height, bpc, components: ncomp, predictor: parms ? predictorOf(parms, context) : null, fillOnes }, regions);
    if (!blanked) return null;
    stream = context.flateStream(blanked, {});
  } else if ((imageFilter === 'DCTDecode' || imageFilter === 'DCT') && ctx.options.decodeJpeg) {
    let jpeg: Uint8Array;
    try {
      // Undo any standard filters that wrap the JPEG data (e.g. ASCII85).
      jpeg = filters.length > 1 ? decodeWrapping(image, context) : image.getContents();
    } catch {
      return null;
    }
    let pixels: DecodedPixels;
    try {
      pixels = await ctx.options.decodeJpeg(jpeg);
    } catch {
      return null;
    }
    const sx = pixels.width / width, sy = pixels.height / height;
    for (const r of regions) {
      const x0 = Math.max(0, Math.floor(r.x0 * sx)), x1 = Math.min(pixels.width, Math.ceil(r.x1 * sx));
      const y0 = Math.max(0, Math.floor(r.y0 * sy)), y1 = Math.min(pixels.height, Math.ceil(r.y1 * sy));
      for (let y = y0; y < y1; y++) pixels.data.fill(0, (y * pixels.width + x0) * 4, (y * pixels.width + x1) * 4);
    }
    newDict.set(PDFName.of('Width'), PDFNumber.of(pixels.width));
    newDict.set(PDFName.of('Height'), PDFNumber.of(pixels.height));
    newDict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
    newDict.delete(PDFName.of('Decode'));
    // Soft masks must stay single-channel (DeviceGray); the browser decoded them to RGB.
    const gray = asSoftMask || componentCount(dict.get(PDFName.of('ColorSpace')), context) === 1;
    newDict.set(PDFName.of('ColorSpace'), PDFName.of(gray ? 'DeviceGray' : 'DeviceRGB'));
    if (gray) {
      const g = new Uint8Array(pixels.width * pixels.height);
      for (let i = 0, j = 0; i < pixels.data.length; i += 4, j++) g[j] = pixels.data[i]!;
      stream = context.flateStream(g, {});
    } else if (ctx.options.encodeJpeg) {
      stream = context.stream(await ctx.options.encodeJpeg(pixels), { Filter: 'DCTDecode' });
    } else {
      const rgb = new Uint8Array(pixels.width * pixels.height * 3);
      for (let i = 0, j = 0; i < pixels.data.length; i += 4, j += 3) {
        rgb[j] = pixels.data[i]!;
        rgb[j + 1] = pixels.data[i + 1]!;
        rgb[j + 2] = pixels.data[i + 2]!;
      }
      stream = context.flateStream(rgb, {});
    }
  } else {
    return null; // JPX / JBIG2 / CCITT: cannot edit pixels
  }

  for (const [k, v] of newDict.entries()) if (!stream.dict.has(k)) stream.dict.set(k, v);
  // Soft masks / stencil masks carry shape information: blank them too, or drop them if we can't.
  for (const key of ['SMask', 'Mask']) {
    const maskObj = context.lookup(dict.get(PDFName.of(key)));
    if (maskObj instanceof PDFStream) {
      const mw = numOf(context.lookup(maskObj.dict.get(PDFName.of('Width')))) ?? width;
      const mh = numOf(context.lookup(maskObj.dict.get(PDFName.of('Height')))) ?? height;
      const scaled = regions.map((r) => ({ x0: Math.floor((r.x0 / width) * mw), x1: Math.ceil((r.x1 / width) * mw), y0: Math.floor((r.y0 / height) * mh), y1: Math.ceil((r.y1 / height) * mh) }));
      const maskRef = await redactImage(ctx, maskObj, scaled, key === 'SMask');
      if (maskRef) stream.dict.set(PDFName.of(key), maskRef);
      else stream.dict.delete(PDFName.of(key));
    }
  }
  return context.register(stream);
}

function filterNames(dict: PDFDict, context: PDFContext): string[] {
  const f = context.lookup(dict.get(PDFName.of('Filter')));
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) {
    const out: string[] = [];
    for (let i = 0; i < f.size(); i++) {
      const n = nameOf(context.lookup(f.get(i)));
      if (n) out.push(n);
    }
    return out;
  }
  return [];
}

/** Decodes all standard filters preceding the image filter (e.g. ASCII85 around a JPEG). */
function decodeWrapping(image: PDFStream, context: PDFContext): Uint8Array {
  const filters = filterNames(image.dict, context);
  const idx = filters.findIndex((f) => IMAGE_FILTERS.has(f));
  const dict = context.obj({});
  const keep = filters.slice(0, idx);
  if (!keep.length) return image.getContents();
  dict.set(PDFName.of('Filter'), context.obj(keep.map((f) => PDFName.of(f))));
  const parms = context.lookup(image.dict.get(PDFName.of('DecodeParms')));
  if (parms instanceof PDFArray) dict.set(PDFName.of('DecodeParms'), context.obj(parms.asArray().slice(0, idx)));
  return decodePDFRawStream(PDFRawStream.of(dict, image.getContents())).decode();
}

function lastDict(arr: PDFArray, context: PDFContext): PDFDict | null {
  for (let i = arr.size() - 1; i >= 0; i--) {
    const d = dictOf(arr.get(i), context);
    if (d) return d;
  }
  return null;
}

function predictorOf(parms: PDFDict, context: PDFContext): { predictor: number; colors: number; bpc: number; columns: number } | null {
  const predictor = numOf(context.lookup(parms.get(PDFName.of('Predictor')))) ?? 1;
  if (predictor <= 1) return null;
  return {
    predictor,
    colors: numOf(context.lookup(parms.get(PDFName.of('Colors')))) ?? 1,
    bpc: numOf(context.lookup(parms.get(PDFName.of('BitsPerComponent')))) ?? 8,
    columns: numOf(context.lookup(parms.get(PDFName.of('Columns')))) ?? 1,
  };
}

function componentCount(cs: PDFObject | undefined, context: PDFContext): number | null {
  const obj = context.lookup(cs as never);
  if (obj instanceof PDFName) {
    switch (obj.decodeText()) {
      case 'DeviceGray': case 'G': case 'CalGray': case 'Indexed': case 'I': case 'Separation': case 'Pattern':
        return 1;
      case 'DeviceRGB': case 'RGB': case 'CalRGB': case 'Lab':
        return 3;
      case 'DeviceCMYK': case 'CMYK':
        return 4;
      default:
        return null;
    }
  }
  if (obj instanceof PDFArray && obj.size()) {
    const family = nameOf(context.lookup(obj.get(0)));
    switch (family) {
      case 'ICCBased': {
        const s = context.lookup(obj.get(1));
        return s instanceof PDFStream ? (numOf(context.lookup(s.dict.get(PDFName.of('N')))) ?? null) : null;
      }
      case 'Indexed': case 'I': case 'Separation': case 'CalGray':
        return 1;
      case 'CalRGB': case 'Lab':
        return 3;
      case 'DeviceN': {
        const names = arrayOf(obj.get(1), context);
        return names ? names.size() : null;
      }
      default:
        return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Annotations
// ---------------------------------------------------------------------------

function removeAnnotations(ctx: Ctx, page: PDFPage, rects: Box[]): void {
  const { context, doc } = ctx;
  const annots = page.node.Annots();
  if (!annots) return;
  const removed: PDFDict[] = [];
  for (let i = annots.size() - 1; i >= 0; i--) {
    const ref = annots.get(i);
    const annot = dictOf(ref, context);
    if (!annot) continue;
    const rect = numbersOf(annot.get(PDFName.of('Rect')), context);
    if (!rect || rect.length !== 4) continue;
    const box: Box = { x0: Math.min(rect[0]!, rect[2]!), y0: Math.min(rect[1]!, rect[3]!), x1: Math.max(rect[0]!, rect[2]!), y1: Math.max(rect[1]!, rect[3]!) };
    const subtype = nameOf(annot.lookup(PDFName.of('Subtype')));
    if (subtype === 'Popup') continue; // handled with its parent
    if (!hitAny(rects, box)) continue;
    annots.remove(i);
    removed.push(annot);
    if (ctx.stats) ctx.stats.annotations++;
    const popup = annot.get(PDFName.of('Popup'));
    if (popup) {
      const idx = annots.asArray().findIndex((a) => a === popup || context.lookup(a as never) === context.lookup(popup as never));
      if (idx >= 0) annots.remove(idx);
    }
  }
  if (!removed.length) return;
  // Drop the AcroForm fields behind removed widgets so their values go too.
  let form: ReturnType<PDFDocument['getForm']> | null = null;
  try {
    form = doc.getForm();
  } catch {
    form = null;
  }
  if (!form) return;
  for (const field of form.getFields()) {
    const widgets = field.acroField.getWidgets();
    if (widgets.some((w) => removed.includes(w.dict))) {
      try {
        form.removeField(field);
        if (ctx.stats) ctx.stats.fields++;
      } catch {
        // Field already gone or malformed; the widget itself has been removed from the page.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Hidden information
// ---------------------------------------------------------------------------

export interface HiddenInfoReport {
  metadata: boolean;
  bookmarks: boolean;
  attachments: number;
  scripts: number;
}

/**
 * Removes document-level data that commonly leaks what a redaction was meant to
 * hide: Info dictionary and XMP metadata, bookmarks, embedded files and file
 * attachment annotations, JavaScript and other actions, and private application
 * data. Form fields, annotations and the structure tree are kept.
 */
export function stripHiddenInfo(doc: PDFDocument): HiddenInfoReport {
  const { context, catalog } = doc;
  const report: HiddenInfoReport = { metadata: false, bookmarks: false, attachments: 0, scripts: 0 };

  const info = context.lookup(context.trailerInfo.Info);
  if (info instanceof PDFDict && info.entries().length) {
    for (const [k] of info.entries()) info.delete(k);
    report.metadata = true;
  }
  if (catalog.has(PDFName.of('Metadata'))) {
    catalog.delete(PDFName.of('Metadata'));
    report.metadata = true;
  }
  catalog.delete(PDFName.of('PieceInfo'));
  if (catalog.has(PDFName.of('Outlines'))) {
    catalog.delete(PDFName.of('Outlines'));
    report.bookmarks = true;
  }
  const names = dictOf(catalog.get(PDFName.of('Names')), context);
  if (names) {
    const embedded = dictOf(names.get(PDFName.of('EmbeddedFiles')), context);
    if (embedded) {
      report.attachments += countNameTree(embedded, context);
      names.delete(PDFName.of('EmbeddedFiles'));
    }
    if (names.has(PDFName.of('JavaScript'))) {
      report.scripts += countNameTree(dictOf(names.get(PDFName.of('JavaScript')), context), context) || 1;
      names.delete(PDFName.of('JavaScript'));
    }
  }
  for (const key of ['OpenAction', 'AA']) {
    const action = catalog.get(PDFName.of(key));
    if (!action) continue;
    const d = dictOf(action, context);
    // OpenAction may be a plain destination array; only actions (dicts) are dropped.
    if (d) {
      catalog.delete(PDFName.of(key));
      report.scripts++;
    }
  }
  // Associated files (PDF 2.0 / PDF/A-3) are attachments too.
  const af = arrayOf(catalog.get(PDFName.of('AF')), context);
  if (af) {
    report.attachments += af.size();
    catalog.delete(PDFName.of('AF'));
  }
  const acro = dictOf(catalog.get(PDFName.of('AcroForm')), context);
  if (acro?.has(PDFName.of('XFA'))) acro.delete(PDFName.of('XFA'));

  for (const page of doc.getPages()) {
    const node = page.node;
    for (const key of ['AA', 'PieceInfo', 'Metadata']) {
      if (!node.has(PDFName.of(key))) continue;
      node.delete(PDFName.of(key));
      if (key === 'AA') report.scripts++;
    }
    const annots = node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const annot = dictOf(annots.get(i), context);
      if (!annot) continue;
      const subtype = nameOf(annot.lookup(PDFName.of('Subtype')));
      if (subtype === 'FileAttachment' || subtype === 'RichMedia' || subtype === 'Movie' || subtype === 'Sound' || subtype === '3D') {
        annots.remove(i);
        report.attachments++;
        continue;
      }
      if (annot.has(PDFName.of('AA'))) {
        annot.delete(PDFName.of('AA'));
        report.scripts++;
      }
      const action = dictOf(annot.get(PDFName.of('A')), context);
      if (action && nameOf(action.lookup(PDFName.of('S'))) === 'JavaScript') {
        annot.delete(PDFName.of('A'));
        report.scripts++;
      }
    }
  }
  return report;
}

function countNameTree(node: PDFDict | null, context: PDFContext, depth = 0): number {
  if (!node || depth > 32) return 0;
  let n = 0;
  const names = arrayOf(node.get(PDFName.of('Names')), context);
  if (names) n += Math.floor(names.size() / 2);
  const kids = arrayOf(node.get(PDFName.of('Kids')), context);
  if (kids) for (let i = 0; i < kids.size(); i++) n += countNameTree(dictOf(kids.get(i), context), context, depth + 1);
  return n;
}

// ---------------------------------------------------------------------------
// Garbage collection
// ---------------------------------------------------------------------------

/** Deletes every indirect object not reachable from the trailer, so removed content cannot linger. */
export function pruneUnreachable(doc: PDFDocument): number {
  const { context } = doc;
  const reachable = new Set<string>();
  const queue: PDFObject[] = [];
  const info = context.trailerInfo;
  for (const v of [info.Root, info.Info, info.Encrypt, info.ID]) if (v) queue.push(v);
  // pdf-lib caches its q/Q wrapper streams on the context; keep them so later drawing can't dangle.
  const cached = context as unknown as { pushGraphicsStateContentStreamRef?: PDFRef; popGraphicsStateContentStreamRef?: PDFRef };
  for (const v of [cached.pushGraphicsStateContentStreamRef, cached.popGraphicsStateContentStreamRef]) if (v) queue.push(v);
  while (queue.length) {
    const obj = queue.pop()!;
    if (obj instanceof PDFRef) {
      if (reachable.has(obj.tag)) continue;
      reachable.add(obj.tag);
      const target = context.lookup(obj);
      if (target) queue.push(target);
    } else if (obj instanceof PDFDict) {
      for (const [, v] of obj.entries()) queue.push(v);
    } else if (obj instanceof PDFArray) {
      for (const v of obj.asArray()) queue.push(v);
    } else if (obj instanceof PDFStream) {
      queue.push(obj.dict);
    }
  }
  let removed = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reachable.has(ref.tag)) {
      context.delete(ref);
      removed++;
    }
  }
  return removed;
}

