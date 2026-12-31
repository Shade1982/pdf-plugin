/**
 * Just enough font knowledge to measure glyph advances in a content stream:
 * how a string splits into character codes, each code's width, and the
 * vertical extent of the line box. Used by the redaction engine.
 */
import { Encodings, Font, type IFontNames } from '@pdf-lib/standard-fonts';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFStream, decodePDFRawStream, type PDFContext } from 'pdf-lib';
import { tokenizeContent } from './content';

export interface GlyphCode {
  code: number;
  /** Number of string bytes this code occupied. */
  length: number;
  /** Width in text-space units × 1000 (already through the Type 3 matrix where applicable). */
  width: number;
  /** Word spacing applies to the single-byte code 32 only. */
  isSpaceByte: boolean;
}

export interface FontInfo {
  decode(bytes: Uint8Array): GlyphCode[];
  /** Line box in text-space units × 1000. */
  ascent: number;
  descent: number;
  vertical: boolean;
  /**
   * False when the code structure is unknown (predefined non-Identity CMaps):
   * positions of individual glyphs can't be computed, only the start point.
   */
  measurable: boolean;
}

const DEFAULT_ASCENT = 900;
const DEFAULT_DESCENT = -220;
const FALLBACK_WIDTH = 500;

export function loadFontInfo(dict: PDFDict, context: PDFContext): FontInfo {
  const subtype = nameOf(dict.lookup(PDFName.of('Subtype')));
  if (subtype === 'Type0') return loadType0(dict, context);
  if (subtype === 'Type3') return loadType3(dict, context);
  return loadSimple(dict, context);
}

// ---------------------------------------------------------------------------
// Simple fonts (Type1, TrueType, MMType1)
// ---------------------------------------------------------------------------

function loadSimple(dict: PDFDict, context: PDFContext): FontInfo {
  const descriptor = dictOf(dict.lookup(PDFName.of('FontDescriptor')), context);
  const { ascent, descent } = lineBox(descriptor);
  const widths = simpleWidths(dict, context);
  let lookup: (code: number) => number;
  if (widths) {
    const missing = numOf(descriptor?.lookup(PDFName.of('MissingWidth')));
    lookup = (code) => widths.get(code) ?? missing ?? FALLBACK_WIDTH;
  } else {
    const afm = standardFontFor(nameOf(dict.lookup(PDFName.of('BaseFont'))) ?? '', descriptor);
    const glyphNames = encodingTable(dict, context, afm.builtin);
    const font = Font.load(afm.name);
    lookup = (code) => {
      const name = glyphNames[code];
      const w = name ? font.getWidthOfGlyph(name) : undefined;
      return typeof w === 'number' ? w : FALLBACK_WIDTH;
    };
    if (!descriptor) {
      return {
        decode: singleByte(lookup),
        ascent: Math.max(700, font.Ascender || font.FontBBox[3] || DEFAULT_ASCENT),
        descent: Math.min(-150, font.Descender || font.FontBBox[1] || DEFAULT_DESCENT),
        vertical: false,
        measurable: true,
      };
    }
  }
  return { decode: singleByte(lookup), ascent, descent, vertical: false, measurable: true };
}

function singleByte(width: (code: number) => number): FontInfo['decode'] {
  return (bytes) => Array.from(bytes, (code) => ({ code, length: 1, width: width(code), isSpaceByte: code === 32 }));
}

function simpleWidths(dict: PDFDict, context: PDFContext): Map<number, number> | null {
  const arr = arrayOf(dict.lookup(PDFName.of('Widths')), context);
  if (!arr || arr.size() === 0) return null;
  const first = numOf(dict.lookup(PDFName.of('FirstChar'))) ?? 0;
  const map = new Map<number, number>();
  for (let i = 0; i < arr.size(); i++) {
    const w = numOf(context.lookup(arr.get(i)));
    if (w !== undefined) map.set(first + i, w);
  }
  return map;
}

/** Maps an arbitrary BaseFont name onto one of the standard 14 (for metrics only). */
function standardFontFor(baseFont: string, descriptor: PDFDict | null): { name: IFontNames; builtin: 'Standard' | 'Symbol' | 'ZapfDingbats' } {
  const name = baseFont.replace(/^[A-Z]{6}\+/, '');
  const lower = name.toLowerCase();
  const flags = numOf(descriptor?.lookup(PDFName.of('Flags'))) ?? 0;
  const weight = numOf(descriptor?.lookup(PDFName.of('FontWeight'))) ?? 0;
  const bold = /bold|black|heavy|semibold|demibold/.test(lower) || weight >= 600 || Boolean(flags & (1 << 18));
  const italic = /italic|oblique/.test(lower) || Boolean(flags & (1 << 6));
  if (lower.startsWith('symbol')) return { name: 'Symbol', builtin: 'Symbol' };
  if (lower.includes('zapf') || lower.includes('dingbat')) return { name: 'ZapfDingbats', builtin: 'ZapfDingbats' };
  const serifFlag = Boolean(flags & 2);
  const fixed = lower.includes('courier') || lower.includes('mono') || Boolean(flags & 1);
  const times = lower.includes('times') || lower.includes('georgia') || lower.includes('garamond') || lower.includes('book') || (serifFlag && !lower.includes('arial') && !lower.includes('helvetica'));
  if (fixed) return { name: pick('Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique', bold, italic), builtin: 'Standard' };
  if (times) return { name: pick('Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic', bold, italic), builtin: 'Standard' };
  return { name: pick('Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique', bold, italic), builtin: 'Standard' };
}

function pick(r: IFontNames, b: IFontNames, i: IFontNames, bi: IFontNames, bold: boolean, italic: boolean): IFontNames {
  return bold && italic ? bi : bold ? b : italic ? i : r;
}

// ---------------------------------------------------------------------------
// Encodings → glyph names
// ---------------------------------------------------------------------------

const tableCache = new Map<string, string[]>();

function invertEncoding(enc: { supportedCodePoints: number[]; encodeUnicodeCodePoint(cp: number): { code: number; name: string } }): string[] {
  const out: string[] = [];
  for (const cp of enc.supportedCodePoints) {
    const { code, name } = enc.encodeUnicodeCodePoint(cp);
    out[code] = name;
  }
  return out;
}

function viaTextDecoder(label: string): string[] {
  const out: string[] = [];
  let decoder: TextDecoder | null = null;
  try {
    decoder = new TextDecoder(label);
  } catch {
    return out;
  }
  const win = Encodings.WinAnsi;
  for (let code = 32; code < 256; code++) {
    const cp = decoder.decode(Uint8Array.of(code)).codePointAt(0);
    if (cp !== undefined && win.canEncodeUnicodeCodePoint(cp)) out[code] = win.encodeUnicodeCodePoint(cp).name;
  }
  return out;
}

// StandardEncoding codes above ASCII (ISO 32000-1 Annex D).
const STANDARD_HIGH: Record<number, string> = {
  161: 'exclamdown', 162: 'cent', 163: 'sterling', 164: 'fraction', 165: 'yen', 166: 'florin', 167: 'section', 168: 'currency',
  169: 'quotesingle', 170: 'quotedblleft', 171: 'guillemotleft', 172: 'guilsinglleft', 173: 'guilsinglright', 174: 'fi', 175: 'fl',
  177: 'endash', 178: 'dagger', 179: 'daggerdbl', 180: 'periodcentered', 182: 'paragraph', 183: 'bullet', 184: 'quotesinglbase',
  185: 'quotedblbase', 186: 'quotedblright', 187: 'guillemotright', 188: 'ellipsis', 189: 'perthousand', 191: 'questiondown',
  193: 'grave', 194: 'acute', 195: 'circumflex', 196: 'tilde', 197: 'macron', 198: 'breve', 199: 'dotaccent', 200: 'dieresis',
  202: 'ring', 203: 'cedilla', 205: 'hungarumlaut', 206: 'ogonek', 207: 'caron', 208: 'emdash', 225: 'AE', 227: 'ordfeminine',
  232: 'Lslash', 233: 'Oslash', 234: 'OE', 235: 'ordmasculine', 241: 'ae', 245: 'dotlessi', 248: 'lslash', 249: 'oslash', 250: 'oe', 251: 'germandbls',
};

function baseTable(name: string): string[] {
  const hit = tableCache.get(name);
  if (hit) return hit;
  let table: string[];
  switch (name) {
    case 'WinAnsiEncoding':
      table = invertEncoding(Encodings.WinAnsi);
      break;
    case 'MacRomanEncoding':
      table = viaTextDecoder('macintosh');
      break;
    case 'Symbol':
      table = invertEncoding(Encodings.Symbol);
      break;
    case 'ZapfDingbats':
      table = invertEncoding(Encodings.ZapfDingbats);
      break;
    default: {
      // StandardEncoding: ASCII as WinAnsi except the quotes, plus its own upper half.
      const win = invertEncoding(Encodings.WinAnsi);
      table = [];
      for (let c = 32; c < 127; c++) table[c] = win[c]!;
      table[39] = 'quoteright';
      table[96] = 'quoteleft';
      for (const [c, n] of Object.entries(STANDARD_HIGH)) table[Number(c)] = n;
    }
  }
  tableCache.set(name, table);
  return table;
}

function encodingTable(dict: PDFDict, context: PDFContext, builtin: 'Standard' | 'Symbol' | 'ZapfDingbats'): string[] {
  const enc = context.lookup(dict.get(PDFName.of('Encoding')));
  let table = baseTable(builtin === 'Standard' ? 'StandardEncoding' : builtin).slice();
  if (enc instanceof PDFName) {
    table = baseTable(enc.decodeText()).slice();
  } else if (enc instanceof PDFDict) {
    const base = nameOf(enc.lookup(PDFName.of('BaseEncoding')));
    if (base) table = baseTable(base).slice();
    const diffs = arrayOf(enc.lookup(PDFName.of('Differences')), context);
    if (diffs) {
      let code = 0;
      for (let i = 0; i < diffs.size(); i++) {
        const item = context.lookup(diffs.get(i));
        if (item instanceof PDFNumber) code = item.asNumber();
        else if (item instanceof PDFName) table[code++] = item.decodeText();
      }
    }
  }
  return table;
}

// ---------------------------------------------------------------------------
// Type 3
// ---------------------------------------------------------------------------

function loadType3(dict: PDFDict, context: PDFContext): FontInfo {
  const matrix = numbersOf(dict.lookup(PDFName.of('FontMatrix')), context) ?? [0.001, 0, 0, 0.001, 0, 0];
  const sx = Math.hypot(matrix[0] ?? 0.001, matrix[1] ?? 0);
  const sy = Math.hypot(matrix[2] ?? 0, matrix[3] ?? 0.001);
  const widths = simpleWidths(dict, context);
  const bbox = numbersOf(dict.lookup(PDFName.of('FontBBox')), context);
  const ascent = bbox && bbox[3] ? bbox[3] * sy * 1000 : DEFAULT_ASCENT;
  const descent = bbox && bbox[1] ? bbox[1] * sy * 1000 : DEFAULT_DESCENT;
  return {
    decode: singleByte((code) => ((widths?.get(code) ?? 0) * sx * 1000) || FALLBACK_WIDTH),
    ascent: Math.max(ascent, 300),
    descent: Math.min(descent, 0),
    vertical: false,
    measurable: true,
  };
}

// ---------------------------------------------------------------------------
// Type 0 (composite)
// ---------------------------------------------------------------------------

interface CodespaceRange {
  bytes: number;
  low: number;
  high: number;
}

interface CMap {
  ranges: CodespaceRange[];
  /** code → CID; identity when empty. */
  single: Map<number, number>;
  cidRanges: Array<{ lo: number; hi: number; cid: number; bytes: number }>;
  vertical: boolean;
}

function loadType0(dict: PDFDict, context: PDFContext): FontInfo {
  const descendants = arrayOf(dict.lookup(PDFName.of('DescendantFonts')), context);
  const cidFont = descendants ? dictOf(context.lookup(descendants.get(0)), context) : null;
  const descriptor = cidFont ? dictOf(cidFont.lookup(PDFName.of('FontDescriptor')), context) : null;
  const { ascent, descent } = lineBox(descriptor);
  const dw = numOf(cidFont?.lookup(PDFName.of('DW'))) ?? 1000;
  const widths = cidWidths(cidFont ? arrayOf(cidFont.lookup(PDFName.of('W')), context) : null, context);
  const widthOf = (cid: number) => widths.get(cid) ?? dw;

  const encoding = context.lookup(dict.get(PDFName.of('Encoding')));
  let cmap: CMap | null = null;
  if (encoding instanceof PDFName) {
    const n = encoding.decodeText();
    if (n === 'Identity-H' || n === 'Identity-V') cmap = { ranges: [{ bytes: 2, low: 0, high: 0xffff }], single: new Map(), cidRanges: [], vertical: n.endsWith('-V') };
  } else if (encoding instanceof PDFStream) {
    cmap = parseEmbeddedCMap(encoding, context);
  }
  if (!cmap) {
    // Predefined CMap we don't ship: treat as 2-byte so the start point is right, but flag as unmeasurable.
    return { decode: (bytes) => splitFixed(bytes, 2).map((code) => ({ code, length: 2, width: widthOf(code), isSpaceByte: false })), ascent, descent, vertical: false, measurable: false };
  }
  const map = cmap;
  return {
    decode: (bytes) => {
      const out: GlyphCode[] = [];
      let i = 0;
      while (i < bytes.length) {
        const { code, length } = nextCode(bytes, i, map.ranges);
        out.push({ code, length, width: widthOf(cidFor(code, length, map)), isSpaceByte: length === 1 && code === 32 });
        i += length;
      }
      return out;
    },
    ascent,
    descent,
    vertical: map.vertical,
    measurable: true,
  };
}

function splitFixed(bytes: Uint8Array, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i += n) {
    let code = 0;
    for (let k = 0; k < n; k++) code = (code << 8) | (bytes[i + k] ?? 0);
    out.push(code);
  }
  return out;
}

function nextCode(bytes: Uint8Array, at: number, ranges: CodespaceRange[]): { code: number; length: number } {
  // Try byte lengths 1..4 and pick the first codespace range that contains the code.
  for (let len = 1; len <= 4; len++) {
    if (at + len > bytes.length) break;
    let code = 0;
    for (let k = 0; k < len; k++) code = (code << 8) | bytes[at + k]!;
    if (ranges.some((r) => r.bytes === len && code >= r.low && code <= r.high)) return { code, length: len };
  }
  // No match: use the shortest codespace length (or 1) so we at least keep moving.
  const len = Math.min(ranges.length ? Math.min(...ranges.map((r) => r.bytes)) : 1, bytes.length - at);
  let code = 0;
  for (let k = 0; k < len; k++) code = (code << 8) | bytes[at + k]!;
  return { code, length: Math.max(1, len) };
}

function cidFor(code: number, bytes: number, cmap: CMap): number {
  const s = cmap.single.get(code);
  if (s !== undefined) return s;
  for (const r of cmap.cidRanges) if (r.bytes === bytes && code >= r.lo && code <= r.hi) return r.cid + (code - r.lo);
  return cmap.cidRanges.length || cmap.single.size ? 0 : code;
}

function parseEmbeddedCMap(stream: PDFStream, context: PDFContext): CMap | null {
  let bytes: Uint8Array;
  try {
    bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents();
  } catch {
    return null;
  }
  const cmap: CMap = { ranges: [], single: new Map(), cidRanges: [], vertical: false };
  const wmode = numOf(stream.dict.lookup(PDFName.of('WMode')));
  if (wmode === 1) cmap.vertical = true;
  const ops = tokenizeContent(bytes);
  for (const op of ops) {
    const o = op.operands;
    switch (op.op) {
      case 'endcodespacerange':
        for (let i = 0; i + 1 < o.length; i += 2) {
          const lo = o[i]!, hi = o[i + 1]!;
          if (lo.kind === 'string' && hi.kind === 'string') cmap.ranges.push({ bytes: lo.bytes.length, low: beInt(lo.bytes), high: beInt(hi.bytes) });
        }
        break;
      case 'endcidrange':
        for (let i = 0; i + 2 < o.length; i += 3) {
          const lo = o[i]!, hi = o[i + 1]!, cid = o[i + 2]!;
          if (lo.kind === 'string' && hi.kind === 'string' && cid.kind === 'number') cmap.cidRanges.push({ lo: beInt(lo.bytes), hi: beInt(hi.bytes), cid: cid.value, bytes: lo.bytes.length });
        }
        break;
      case 'endcidchar':
        for (let i = 0; i + 1 < o.length; i += 2) {
          const code = o[i]!, cid = o[i + 1]!;
          if (code.kind === 'string' && cid.kind === 'number') cmap.single.set(beInt(code.bytes), cid.value);
        }
        break;
      case 'def': {
        const key = o[o.length - 2];
        const val = o[o.length - 1];
        if (key?.kind === 'name' && key.value === 'WMode' && val?.kind === 'number' && val.value === 1) cmap.vertical = true;
        break;
      }
      case 'usecmap': {
        const name = o[o.length - 1];
        if (name?.kind === 'name' && name.value.startsWith('Identity')) cmap.ranges.push({ bytes: 2, low: 0, high: 0xffff });
        break;
      }
    }
  }
  if (!cmap.ranges.length) {
    // Infer from the mappings' byte lengths; default to 2 bytes.
    const lens = new Set<number>([...cmap.cidRanges.map((r) => r.bytes)]);
    if (!lens.size) lens.add(2);
    for (const b of lens) cmap.ranges.push({ bytes: b, low: 0, high: 2 ** (8 * b) - 1 });
  }
  return cmap;
}

function beInt(bytes: Uint8Array): number {
  let v = 0;
  for (const b of bytes) v = (v << 8) | b;
  return v >>> 0;
}

function cidWidths(w: PDFArray | null, context: PDFContext): Map<number, number> {
  const map = new Map<number, number>();
  if (!w) return map;
  let i = 0;
  while (i < w.size()) {
    const first = numOf(context.lookup(w.get(i)));
    if (first === undefined) break;
    const second = context.lookup(w.get(i + 1));
    if (second instanceof PDFArray) {
      for (let k = 0; k < second.size(); k++) {
        const width = numOf(context.lookup(second.get(k)));
        if (width !== undefined) map.set(first + k, width);
      }
      i += 2;
    } else {
      const last = numOf(second);
      const width = numOf(context.lookup(w.get(i + 2)));
      if (last !== undefined && width !== undefined && last - first < 65536) for (let c = first; c <= last; c++) map.set(c, width);
      i += 3;
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function lineBox(descriptor: PDFDict | null): { ascent: number; descent: number } {
  const bbox = descriptor ? numbersOf(descriptor.lookup(PDFName.of('FontBBox')), descriptor.context) : null;
  const a = numOf(descriptor?.lookup(PDFName.of('Ascent')));
  const d = numOf(descriptor?.lookup(PDFName.of('Descent')));
  let ascent = a && a > 0 ? a : bbox && bbox[3]! > 0 ? bbox[3]! : DEFAULT_ASCENT;
  let descent = d && d < 0 ? d : bbox && bbox[1]! < 0 ? bbox[1]! : DEFAULT_DESCENT;
  ascent = Math.min(1200, Math.max(600, ascent));
  descent = Math.max(-500, Math.min(-100, descent));
  return { ascent, descent };
}

function nameOf(o: unknown): string | undefined {
  return o instanceof PDFName ? o.decodeText() : undefined;
}

function numOf(o: unknown): number | undefined {
  return o instanceof PDFNumber ? o.asNumber() : undefined;
}

function dictOf(o: unknown, context: PDFContext): PDFDict | null {
  const v = context.lookup(o as never);
  return v instanceof PDFDict ? v : o instanceof PDFDict ? o : null;
}

function arrayOf(o: unknown, context: PDFContext): PDFArray | null {
  const v = context.lookup(o as never);
  return v instanceof PDFArray ? v : o instanceof PDFArray ? o : null;
}

function numbersOf(o: unknown, context: PDFContext): number[] | null {
  const arr = arrayOf(o, context);
  if (!arr) return null;
  const out: number[] = [];
  for (let i = 0; i < arr.size(); i++) out.push(numOf(context.lookup(arr.get(i))) ?? 0);
  return out;
}

export { nameOf, numOf, dictOf, arrayOf, numbersOf, encodingTable };
