/**
 * Writing text with a font that is already in the document, so replacement
 * text looks like the text it replaces. A PDF font maps *codes* to glyphs; to
 * type a character we need the reverse mapping, which the font's ToUnicode
 * CMap (or, for simple fonts, its encoding) provides – and only for the glyphs
 * the (usually subsetted) font actually contains.
 */
import { Encodings } from '@pdf-lib/standard-fonts';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFContext } from 'pdf-lib';
import { tokenizeContent } from './content';
import { dictOf, encodingTable, loadFontInfo, nameOf, type FontInfo } from './redact-fonts';

export interface DocFont {
  dict: PDFDict;
  ref: PDFRef | null;
  /** BaseFont without a subset prefix. */
  baseFont: string;
  info: FontInfo;
  /** Code bytes for one character, or null when the font has no glyph for it. */
  encode(char: string): Uint8Array | null;
  /** Advance width (text space × 1000) of encoded bytes. */
  widthOf(bytes: Uint8Array): number;
}

export function stripSubsetPrefix(name: string): string {
  return name.replace(/^[A-Z]{6}\+/, '');
}

/** Loads a font dictionary for writing; null when it cannot be used (no way to map characters to codes). */
export function loadDocFont(dict: PDFDict, ref: PDFRef | null, context: PDFContext): DocFont | null {
  const subtype = nameOf(dict.lookup(PDFName.of('Subtype')));
  if (!subtype || subtype.startsWith('CIDFontType')) return null;
  let info: FontInfo;
  try {
    info = loadFontInfo(dict, context);
  } catch {
    return null;
  }
  if (info.vertical) return null;
  const baseFont = stripSubsetPrefix(nameOf(dict.lookup(PDFName.of('BaseFont'))) ?? '');

  let map: Map<string, Uint8Array> | null = null;
  const toUnicode = context.lookup(dict.get(PDFName.of('ToUnicode')));
  if (toUnicode instanceof PDFStream) {
    try {
      map = parseToUnicode(toUnicode instanceof PDFRawStream ? decodePDFRawStream(toUnicode).decode() : toUnicode.getContents());
    } catch {
      map = null;
    }
  }
  if (map?.size && subtype !== 'Type0') {
    // Simple fonts have 1-byte codes; some producers still write 2-byte codes in ToUnicode.
    const fixed = new Map<string, Uint8Array>();
    for (const [text, code] of map) {
      const value = beInt(code);
      if (value <= 0xff) fixed.set(text, Uint8Array.of(value));
    }
    map = fixed;
  }
  if (!map?.size && subtype !== 'Type0') map = simpleFontMap(dict, context, baseFont);
  if (!map?.size) return null;
  const table = map;
  return {
    dict,
    ref,
    baseFont,
    info,
    encode: (char) => table.get(char) ?? null,
    widthOf: (bytes) => info.decode(bytes).reduce((sum, g) => sum + g.width, 0),
  };
}

/** Parses a ToUnicode CMap into unicode string → code bytes (first code wins). */
export function parseToUnicode(bytes: Uint8Array): Map<string, Uint8Array> {
  const map = new Map<string, Uint8Array>();
  const put = (text: string, code: Uint8Array) => {
    if (text && !map.has(text)) map.set(text, code);
  };
  for (const op of tokenizeContent(bytes)) {
    const o = op.operands;
    if (op.op === 'endbfchar') {
      for (let i = 0; i + 1 < o.length; i += 2) {
        const src = o[i]!, dst = o[i + 1]!;
        if (src.kind === 'string' && dst.kind === 'string') put(utf16(dst.bytes), src.bytes);
        else if (src.kind === 'string' && dst.kind === 'name') put(glyphNameToUnicode(dst.value) ?? '', src.bytes);
      }
    } else if (op.op === 'endbfrange') {
      for (let i = 0; i + 2 < o.length; i += 3) {
        const lo = o[i]!, hi = o[i + 1]!, dst = o[i + 2]!;
        if (lo.kind !== 'string' || hi.kind !== 'string') continue;
        const start = beInt(lo.bytes), end = beInt(hi.bytes);
        if (end < start || end - start > 65535) continue;
        if (dst.kind === 'array') {
          dst.items.forEach((item, k) => {
            if (item.kind === 'string' && start + k <= end) put(utf16(item.bytes), intToBytes(start + k, lo.bytes.length));
          });
        } else if (dst.kind === 'string') {
          const base = utf16(dst.bytes);
          for (let c = start; c <= end; c++) {
            const text = base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - start));
            put(text, intToBytes(c, lo.bytes.length));
          }
        }
      }
    }
  }
  return map;
}

function utf16(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
  if (bytes.length === 1) s = String.fromCharCode(bytes[0]!);
  return s;
}

function beInt(bytes: Uint8Array): number {
  let v = 0;
  for (const b of bytes) v = v * 256 + b;
  return v;
}

function intToBytes(value: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = length - 1; i >= 0; i--) {
    out[i] = value & 0xff;
    value = Math.floor(value / 256);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Simple fonts without ToUnicode: encoding → glyph names → unicode
// ---------------------------------------------------------------------------

let nameToUnicode: Map<string, string> | null = null;

function glyphNameToUnicode(name: string): string | null {
  if (!nameToUnicode) {
    nameToUnicode = new Map();
    for (const enc of [Encodings.WinAnsi, Encodings.Symbol, Encodings.ZapfDingbats]) {
      for (const cp of enc.supportedCodePoints) {
        const n = enc.encodeUnicodeCodePoint(cp).name;
        if (!nameToUnicode.has(n)) nameToUnicode.set(n, String.fromCodePoint(cp));
      }
    }
    nameToUnicode.set('quoteright', '’');
    nameToUnicode.set('quoteleft', '‘');
    nameToUnicode.set('fi', 'ﬁ');
    nameToUnicode.set('fl', 'ﬂ');
  }
  const hit = nameToUnicode.get(name);
  if (hit) return hit;
  const m = /^uni([0-9A-Fa-f]{4})/.exec(name) ?? /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  return m ? String.fromCodePoint(parseInt(m[1]!, 16)) : null;
}

function simpleFontMap(dict: PDFDict, context: PDFContext, baseFont: string): Map<string, Uint8Array> {
  const lower = baseFont.toLowerCase();
  const builtin = lower.startsWith('symbol') ? 'Symbol' : lower.includes('dingbat') ? 'ZapfDingbats' : 'Standard';
  const table = encodingTable(dict, context, builtin);
  const map = new Map<string, Uint8Array>();
  table.forEach((glyph, code) => {
    const u = glyph ? glyphNameToUnicode(glyph) : null;
    if (u && !map.has(u)) map.set(u, Uint8Array.of(code));
  });
  return map;
}

// ---------------------------------------------------------------------------
// Other copies of the same font in the document
// ---------------------------------------------------------------------------

/**
 * Other font dictionaries for the same BaseFont (producers often embed one
 * subset per page or per style): a glyph missing from one subset may be in another.
 */
export function siblingFonts(doc: PDFDocument, baseFont: string, exclude: PDFDict): DocFont[] {
  const out: DocFont[] = [];
  if (!baseFont) return out;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj === exclude) continue;
    const type = nameOf(obj.lookup(PDFName.of('Type')));
    const subtype = nameOf(obj.lookup(PDFName.of('Subtype')));
    if (type !== 'Font' && !['Type1', 'TrueType', 'Type0', 'Type3', 'MMType1'].includes(subtype ?? '')) continue;
    if (subtype?.startsWith('CIDFontType')) continue;
    const name = nameOf(obj.lookup(PDFName.of('BaseFont')));
    if (!name || stripSubsetPrefix(name) !== baseFont) continue;
    const font = loadDocFont(obj, ref, doc.context);
    if (font) out.push(font);
  }
  return out;
}

