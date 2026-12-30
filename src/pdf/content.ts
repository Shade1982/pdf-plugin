/**
 * Tokenizer for PDF content streams (ISO 32000-1 §7.8.2).
 *
 * Every operator is returned together with its operands and the byte range it
 * occupies in the source, so untouched operators can be copied back verbatim
 * (binary-safe) while modified ones are re-serialised.
 */

export type Operand =
  | { kind: 'number'; value: number }
  | { kind: 'name'; value: string }
  | { kind: 'string'; bytes: Uint8Array }
  | { kind: 'array'; items: Operand[] }
  | { kind: 'dict'; entries: Map<string, Operand>; ranges: Map<string, [start: number, end: number]>; start: number; end: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'null' };

export interface InlineImage {
  dict: Map<string, Operand>;
  dataStart: number;
  dataEnd: number;
}

export interface ContentOp {
  op: string;
  operands: Operand[];
  /** Byte range in the source covering operands and operator (and inline image data). */
  start: number;
  end: number;
  inlineImage?: InlineImage;
}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
const isRegular = (b: number) => !WS.has(b) && !DELIM.has(b);
const isDigitish = (b: number) => (b >= 0x30 && b <= 0x39) || b === 0x2b || b === 0x2d || b === 0x2e;

type Token = { type: 'operand'; value: Operand; start: number; end: number } | { type: 'operator'; value: string; start: number; end: number } | { type: 'eof' };

class Lexer {
  pos = 0;
  constructor(private readonly src: Uint8Array) {}

  skipWs(): void {
    const s = this.src;
    while (this.pos < s.length) {
      const b = s[this.pos]!;
      if (WS.has(b)) this.pos++;
      else if (b === 0x25) {
        while (this.pos < s.length && s[this.pos] !== 0x0a && s[this.pos] !== 0x0d) this.pos++;
      } else break;
    }
  }

  next(): Token {
    this.skipWs();
    const s = this.src;
    if (this.pos >= s.length) return { type: 'eof' };
    const start = this.pos;
    const b = s[this.pos]!;
    if (isDigitish(b)) {
      while (this.pos < s.length && isRegular(s[this.pos]!)) this.pos++;
      const text = ascii(s, start, this.pos);
      const value = parseFloat(text);
      if (!Number.isNaN(value)) return { type: 'operand', value: { kind: 'number', value }, start, end: this.pos };
      return { type: 'operator', value: text, start, end: this.pos };
    }
    if (b === 0x2f) return { type: 'operand', value: { kind: 'name', value: this.readName() }, start, end: this.pos };
    if (b === 0x28) return { type: 'operand', value: { kind: 'string', bytes: this.readLiteralString() }, start, end: this.pos };
    if (b === 0x3c) {
      if (s[this.pos + 1] === 0x3c) return { type: 'operand', value: this.readDict(), start, end: this.pos };
      return { type: 'operand', value: { kind: 'string', bytes: this.readHexString() }, start, end: this.pos };
    }
    if (b === 0x5b) return { type: 'operand', value: this.readArray(), start, end: this.pos };
    if (b === 0x5d || b === 0x3e || b === 0x29 || b === 0x7b || b === 0x7d) {
      // Stray delimiter: swallow it as a no-op operator so parsing can continue.
      this.pos++;
      return { type: 'operator', value: String.fromCharCode(b), start, end: this.pos };
    }
    while (this.pos < s.length && isRegular(s[this.pos]!)) this.pos++;
    const word = ascii(s, start, this.pos);
    if (word === 'true' || word === 'false') return { type: 'operand', value: { kind: 'bool', value: word === 'true' }, start, end: this.pos };
    if (word === 'null') return { type: 'operand', value: { kind: 'null' }, start, end: this.pos };
    return { type: 'operator', value: word, start, end: this.pos };
  }

  private readName(): string {
    const s = this.src;
    this.pos++; // '/'
    let out = '';
    while (this.pos < s.length && isRegular(s[this.pos]!)) {
      const b = s[this.pos]!;
      if (b === 0x23 && this.pos + 2 < s.length) {
        const hex = parseInt(ascii(s, this.pos + 1, this.pos + 3), 16);
        if (!Number.isNaN(hex)) {
          out += String.fromCharCode(hex);
          this.pos += 3;
          continue;
        }
      }
      out += String.fromCharCode(b);
      this.pos++;
    }
    return out;
  }

  private readLiteralString(): Uint8Array {
    const s = this.src;
    this.pos++; // '('
    const out: number[] = [];
    let depth = 1;
    while (this.pos < s.length) {
      let b = s[this.pos++]!;
      if (b === 0x5c) {
        if (this.pos >= s.length) break;
        b = s[this.pos++]!;
        switch (b) {
          case 0x6e: out.push(0x0a); break; // n
          case 0x72: out.push(0x0d); break; // r
          case 0x74: out.push(0x09); break; // t
          case 0x62: out.push(0x08); break; // b
          case 0x66: out.push(0x0c); break; // f
          case 0x0d: if (s[this.pos] === 0x0a) this.pos++; break; // line continuation
          case 0x0a: break;
          default:
            if (b >= 0x30 && b <= 0x37) {
              let code = b - 0x30;
              for (let i = 0; i < 2 && this.pos < s.length && s[this.pos]! >= 0x30 && s[this.pos]! <= 0x37; i++) code = code * 8 + (s[this.pos++]! - 0x30);
              out.push(code & 0xff);
            } else out.push(b);
        }
      } else if (b === 0x28) {
        depth++;
        out.push(b);
      } else if (b === 0x29) {
        if (--depth === 0) break;
        out.push(b);
      } else out.push(b);
    }
    return Uint8Array.from(out);
  }

  private readHexString(): Uint8Array {
    const s = this.src;
    this.pos++; // '<'
    const out: number[] = [];
    let digits = '';
    while (this.pos < s.length) {
      const b = s[this.pos++]!;
      if (b === 0x3e) break;
      if (WS.has(b)) continue;
      digits += String.fromCharCode(b);
      if (digits.length === 2) {
        out.push(parseInt(digits, 16) & 0xff);
        digits = '';
      }
    }
    if (digits.length === 1) out.push(parseInt(digits + '0', 16) & 0xff);
    return Uint8Array.from(out);
  }

  private readArray(): Operand {
    this.pos++; // '['
    const items: Operand[] = [];
    for (;;) {
      this.skipWs();
      if (this.pos >= this.src.length) break;
      if (this.src[this.pos] === 0x5d) {
        this.pos++;
        break;
      }
      const t = this.next();
      if (t.type === 'eof') break;
      if (t.type === 'operand') items.push(t.value);
      // Operators inside arrays (e.g. `R`) are ignored.
    }
    return { kind: 'array', items };
  }

  private readDict(): Operand {
    const start = this.pos;
    this.pos += 2; // '<<'
    const entries = new Map<string, Operand>();
    const ranges = new Map<string, [number, number]>();
    for (;;) {
      this.skipWs();
      if (this.pos >= this.src.length) break;
      if (this.src[this.pos] === 0x3e && this.src[this.pos + 1] === 0x3e) {
        this.pos += 2;
        break;
      }
      const keyTok = this.next();
      if (keyTok.type === 'eof') break;
      if (keyTok.type !== 'operand' || keyTok.value.kind !== 'name') continue;
      const valTok = this.next();
      if (valTok.type === 'eof') break;
      if (valTok.type !== 'operand') continue;
      entries.set(keyTok.value.value, valTok.value);
      ranges.set(keyTok.value.value, [keyTok.start, valTok.end]);
    }
    return { kind: 'dict', entries, ranges, start, end: this.pos };
  }
}

function ascii(s: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(s[i]!);
  return out;
}

const INLINE_COMPONENTS: Record<string, number> = { G: 1, DeviceGray: 1, CalGray: 1, RGB: 3, DeviceRGB: 3, CalRGB: 3, CMYK: 4, DeviceCMYK: 4, I: 1, Indexed: 1 };

/** Splits a content stream into operators with their operands. Lenient: malformed input never throws. */
export function tokenizeContent(src: Uint8Array): ContentOp[] {
  const lexer = new Lexer(src);
  const ops: ContentOp[] = [];
  let operands: Operand[] = [];
  let start = -1;
  for (;;) {
    const t = lexer.next();
    if (t.type === 'eof') break;
    if (start < 0) start = t.start;
    if (t.type === 'operand') {
      operands.push(t.value);
      continue;
    }
    if (t.value === 'BI') {
      const image = readInlineImage(lexer, src);
      ops.push({ op: 'BI', operands: [], start, end: lexer.pos, inlineImage: image });
    } else {
      ops.push({ op: t.value, operands, start, end: t.end });
    }
    operands = [];
    start = -1;
  }
  return ops;
}

function readInlineImage(lexer: Lexer, src: Uint8Array): InlineImage {
  const dict = new Map<string, Operand>();
  for (;;) {
    const k = lexer.next();
    if (k.type === 'eof') return { dict, dataStart: lexer.pos, dataEnd: lexer.pos };
    if (k.type === 'operator') {
      if (k.value === 'ID') break;
      continue;
    }
    if (k.value.kind !== 'name') continue;
    const v = lexer.next();
    if (v.type === 'eof') return { dict, dataStart: lexer.pos, dataEnd: lexer.pos };
    if (v.type === 'operand') dict.set(k.value.value, v.value);
  }
  const dataStart = Math.min(lexer.pos + 1, src.length); // single whitespace after ID
  let dataEnd = -1;
  const filtered = dict.has('F') || dict.has('Filter');
  if (!filtered) {
    const w = num(dict.get('W') ?? dict.get('Width'));
    const h = num(dict.get('H') ?? dict.get('Height'));
    const bpc = (dict.get('IM') ?? dict.get('ImageMask')) ? 1 : num(dict.get('BPC') ?? dict.get('BitsPerComponent')) || 8;
    const cs = dict.get('CS') ?? dict.get('ColorSpace');
    const ncomp = (dict.get('IM') ?? dict.get('ImageMask')) ? 1 : cs?.kind === 'name' ? INLINE_COMPONENTS[cs.value] : cs?.kind === 'array' ? 1 : undefined;
    if (w && h && ncomp !== undefined) dataEnd = dataStart + Math.ceil((w * bpc * ncomp) / 8) * h;
  }
  if (dataEnd < 0 || dataEnd > src.length) {
    // Scan for whitespace + "EI" + (whitespace | EOF).
    dataEnd = src.length;
    for (let i = dataStart; i + 1 < src.length; i++) {
      if (src[i] === 0x45 && src[i + 1] === 0x49 && (i === 0 || WS.has(src[i - 1]!)) && (i + 2 >= src.length || WS.has(src[i + 2]!))) {
        dataEnd = Math.max(dataStart, i - 1);
        break;
      }
    }
  }
  // Position the lexer after the EI operator.
  lexer.pos = dataEnd;
  lexer.skipWs();
  if (src[lexer.pos] === 0x45 && src[lexer.pos + 1] === 0x49) lexer.pos += 2;
  return { dict, dataStart, dataEnd };
}

function num(o: Operand | undefined): number {
  return o?.kind === 'number' ? o.value : 0;
}

// ---------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------

export function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  const s = n.toFixed(4).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

/** Serialises an operand; strings become hex strings so arbitrary bytes survive. */
export function serializeOperand(o: Operand): string {
  switch (o.kind) {
    case 'number':
      return formatNumber(o.value);
    case 'name':
      return '/' + o.value.replace(/[^\x21-\x7e]|[#()<>[\]{}/%]/g, (c) => '#' + c.charCodeAt(0).toString(16).padStart(2, '0'));
    case 'string':
      return '<' + Array.from(o.bytes, (b) => b.toString(16).padStart(2, '0')).join('') + '>';
    case 'array':
      return '[' + o.items.map(serializeOperand).join(' ') + ']';
    case 'dict':
      return '<<' + Array.from(o.entries, ([k, v]) => serializeOperand({ kind: 'name', value: k }) + ' ' + serializeOperand(v)).join(' ') + '>>';
    case 'bool':
      return String(o.value);
    case 'null':
      return 'null';
  }
}

/** Accumulates binary chunks for a rewritten content stream. */
export class ContentWriter {
  private readonly chunks: Uint8Array[] = [];

  /** Copies the source range verbatim; returns a handle that `replace` accepts. */
  raw(src: Uint8Array, start: number, end: number): number {
    const chunk = new Uint8Array(end - start + 1);
    chunk.set(src.subarray(start, end));
    chunk[chunk.length - 1] = 0x0a;
    return this.bytes(chunk);
  }

  text(s: string): number {
    return this.bytes(encodeLatin1(s));
  }

  op(operands: Operand[], op: string): number {
    return this.text(operands.map(serializeOperand).concat(op).join(' ') + '\n');
  }

  /** Replaces an earlier chunk (e.g. a BDC written before we knew its content would be redacted). */
  replace(handle: number, operands: Operand[], op: string): void {
    this.chunks[handle] = encodeLatin1(operands.map(serializeOperand).concat(op).join(' ') + '\n');
  }

  private bytes(b: Uint8Array): number {
    this.chunks.push(b);
    return this.chunks.length - 1;
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(this.chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}

function encodeLatin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}
