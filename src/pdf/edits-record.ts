/**
 * Re-editable saves: the saved (flattened) PDF carries a private record with
 * the document as it was before the overlays were drawn and the overlays
 * themselves, so PDF Studio can reopen it with everything still editable.
 * Redactions are applied in the embedded base too – they stay final.
 *
 * Layout (all direct objects, uncompressed dictionary so it can be found by a
 * byte scan without parsing the whole file):
 *   catalog /PDFStudioEdits  →  << /Type /PDFStudioEdits /V 1
 *                                  /Overlays <flate stream, UTF-8 JSON>
 *                                  /Base <flate stream, the base PDF> >>
 */
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import { BUNDLED_FAMILIES, FONT_FAMILIES, STANDARD_FAMILIES, type DocFontInfo } from '../shared/fonts';
import type { Overlay, OverlayKind, Point } from '../shared/types';

export const EDITS_VERSION = 1;
const TYPE_NAME = 'PDFStudioEdits';

const KINDS: ReadonlySet<string> = new Set<OverlayKind>(['image', 'text', 'check', 'rect', 'ellipse', 'line', 'arrow', 'ink', 'highlight', 'underline', 'strikeout', 'note']);
const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/;
/** Quoted/unquoted family names only – no url(), expressions or other CSS. */
const CSS_FAMILIES = /^[\w\s"',.-]{0,400}$/;
const MAX_TEXT = 100_000;

const num = (v: unknown, lo = -1e7, hi = 1e7): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
const str = (v: unknown, max = 1000): string | undefined => (typeof v === 'string' && v.length <= max ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : undefined);
const points = (v: unknown, max = 20_000): Point[] | undefined => {
  if (!Array.isArray(v) || v.length > max) return undefined;
  const out: Point[] = [];
  for (const p of v) {
    const x = num(p?.x), y = num(p?.y);
    if (x === undefined || y === undefined) return undefined;
    out.push({ x, y });
  }
  return out;
};

/**
 * Rebuilds an overlay from untrusted JSON, keeping only known fields with safe values. The
 * record travels inside a PDF, so a crafted file must not be able to smuggle in a remote
 * image URL, CSS, or anything else the viewer would act on.
 */
export function sanitizeOverlay(raw: unknown): Overlay | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r['id'], 200), page = num(r['page'], 1, 1e6);
  const kind = typeof r['kind'] === 'string' && KINDS.has(r['kind']) ? (r['kind'] as OverlayKind) : undefined;
  const x = num(r['x']), y = num(r['y']), w = num(r['w'], 0), h = num(r['h'], 0);
  if (!id || page === undefined || !Number.isInteger(page) || !kind || x === undefined || y === undefined || w === undefined || h === undefined) return null;
  const ov: Overlay = { id, page, kind, x, y, w, h };
  const set = <K extends keyof Overlay>(key: K, value: Overlay[K] | undefined) => {
    if (value !== undefined) ov[key] = value;
  };
  const dataUrl = str(r['dataUrl'], 50_000_000);
  if (dataUrl && IMAGE_DATA_URL.test(dataUrl)) ov.dataUrl = dataUrl;
  set('text', str(r['text'], MAX_TEXT));
  set('fontSize', num(r['fontSize'], 0.1, 2000));
  set('fontFamily', oneOf(r['fontFamily'], FONT_FAMILIES));
  for (const key of ['bold', 'italic', 'underline', 'strike', 'lockAspect', 'locked'] as const) set(key, bool(r[key]));
  set('align', oneOf(r['align'], ['left', 'center', 'right'] as const));
  const df = r['docFont'];
  if (df && typeof df === 'object') {
    const d = df as Record<string, unknown>;
    const twin = d['twin'] === null ? null : oneOf(d['twin'], BUNDLED_FAMILIES);
    const standard = oneOf(d['standard'], STANDARD_FAMILIES);
    if (twin !== undefined && standard) {
      const info: DocFontInfo = { twin, standard, bold: bool(d['bold']) ?? false, italic: bool(d['italic']) ?? false };
      const source = oneOf(d['source'], ['document', 'installed'] as const);
      if (source) info.source = source;
      const name = str(d['name'], 200), css = str(d['css'], 400), installed = str(d['installed'], 200);
      if (name) info.name = name;
      if (css && CSS_FAMILIES.test(css)) info.css = css;
      if (installed && CSS_FAMILIES.test(installed)) info.installed = installed;
      ov.docFont = info;
    }
  }
  set('padTop', num(r['padTop'], -1000, 1000));
  set('padLeft', num(r['padLeft'], -1000, 1000));
  set('lineHeight', num(r['lineHeight'], 0.1, 20));
  const color = str(r['color'], 9), fill = str(r['fill'], 9);
  if (color && HEX_COLOR.test(color)) ov.color = color;
  if (fill && HEX_COLOR.test(fill)) ov.fill = fill;
  set('strokeWidth', num(r['strokeWidth'], 0, 1000));
  set('opacity', num(r['opacity'], 0, 1));
  set('rotation', num(r['rotation'], -360, 360));
  set('group', str(r['group'], 100));
  set('points', points(r['points']));
  const quads = r['quads'];
  if (Array.isArray(quads) && quads.length <= 20_000) {
    const out: NonNullable<Overlay['quads']> = [];
    let ok = true;
    for (const q of quads) {
      const qx = num(q?.x), qy = num(q?.y), qw = num(q?.w, 0), qh = num(q?.h, 0);
      if (qx === undefined || qy === undefined || qw === undefined || qh === undefined) {
        ok = false;
        break;
      }
      out.push({ x: qx, y: qy, w: qw, h: qh });
    }
    if (ok) ov.quads = out;
  }
  set('author', str(r['author'], 200));
  set('sourceId', str(r['sourceId'], 200));
  set('createdAt', num(r['createdAt'], 0, 1e14));
  if (kind === 'image' && !ov.dataUrl) return null;
  return ov;
}

export interface EditsRecord {
  version: number;
  overlays: Overlay[];
  base: Uint8Array;
}

/** Overlays as they should come back: redaction already happened in the base, covers stay. */
export function overlaysForRecord(overlays: Overlay[]): Overlay[] {
  return overlays.map((o) => {
    const copy: Overlay = { ...o };
    if (copy.redact) {
      delete copy.redact;
      // A whiteout keeps its cover; a plain black-out box becomes an ordinary filled rectangle.
    }
    // pdf.js font ids (g_d0_f3) are only valid in the session that detected them.
    if (copy.docFont?.css) copy.docFont = { ...copy.docFont, css: copy.docFont.css.replace(/^"g_d\d+_f\d+",\s*/, '') || undefined };
    return copy;
  });
}

/** Attaches the record to `doc` (call after the base bytes were produced and before the final save). */
export function attachEdits(doc: PDFDocument, base: Uint8Array, overlays: Overlay[]): void {
  const { context } = doc;
  removeEdits(doc);
  const json = new TextEncoder().encode(JSON.stringify(overlays));
  const overlaysRef = context.register(context.flateStream(json));
  const baseRef = context.register(context.flateStream(base));
  const record = context.obj({ Type: TYPE_NAME, V: EDITS_VERSION, Overlays: overlaysRef, Base: baseRef });
  doc.catalog.set(PDFName.of(TYPE_NAME), context.register(record));
}

/** Deletes a previous record (and its streams) so re-saving a file never accumulates copies. */
export function removeEdits(doc: PDFDocument): boolean {
  const { context, catalog } = doc;
  const ref = catalog.get(PDFName.of(TYPE_NAME));
  if (!ref) return false;
  const record = context.lookup(ref);
  if (record instanceof PDFDict) {
    for (const key of ['Overlays', 'Base']) {
      const r = record.get(PDFName.of(key));
      if (r instanceof PDFRef) context.delete(r);
    }
  }
  if (ref instanceof PDFRef) context.delete(ref);
  catalog.delete(PDFName.of(TYPE_NAME));
  return true;
}

const MARKER = new TextEncoder().encode(`/Type /${TYPE_NAME}`);

/** Cheap check whether a file carries a record (byte scan of the tail, where pdf-lib writes new objects). */
export function hasEdits(bytes: Uint8Array): boolean {
  return indexOfBytes(bytes, MARKER, Math.max(0, bytes.length - 4_000_000)) >= 0 || indexOfBytes(bytes, MARKER, 0) >= 0;
}

/** Reads the record, or null when absent or unreadable. Uses pdf-lib, so only call when `hasEdits` says so. */
export async function readEdits(bytes: Uint8Array): Promise<EditsRecord | null> {
  if (!hasEdits(bytes)) return null;
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const record = doc.context.lookup(doc.catalog.get(PDFName.of(TYPE_NAME)));
    if (!record || !('lookup' in record)) return null;
    const dict = record as unknown as { lookup(k: PDFName): unknown; get(k: PDFName): unknown };
    const versionObj = dict.lookup(PDFName.of('V')) as { asNumber?: () => number } | undefined;
    const version = versionObj?.asNumber?.() ?? 0;
    if (version !== EDITS_VERSION) return null;
    const overlaysStream = doc.context.lookup(dict.get(PDFName.of('Overlays')) as never);
    const baseStream = doc.context.lookup(dict.get(PDFName.of('Base')) as never);
    if (!(overlaysStream instanceof PDFRawStream) || !(baseStream instanceof PDFRawStream)) return null;
    const overlays = JSON.parse(new TextDecoder().decode(decodePDFRawStream(overlaysStream).decode())) as unknown;
    const base = decodePDFRawStream(baseStream).decode();
    if (!Array.isArray(overlays) || base.length < 8) return null;
    return { version, overlays: overlays.map(sanitizeOverlay).filter((o): o is Overlay => o !== null), base };
  } catch {
    return null;
  }
}

function indexOfBytes(hay: Uint8Array, needle: Uint8Array, from: number): number {
  const first = needle[0]!;
  for (let i = from; i <= hay.length - needle.length; i++) {
    if (hay[i] !== first) continue;
    let k = 1;
    while (k < needle.length && hay[i + k] === needle[k]) k++;
    if (k === needle.length) return i;
  }
  return -1;
}
