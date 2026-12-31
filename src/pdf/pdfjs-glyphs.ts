/**
 * Glyph-exact text positions from pdf.js' operator list. pdf.js' own font
 * programs supply the advance widths, so this is independent of the redaction
 * engine's measuring and doubles as the verifier for it; it is also the most
 * precise way to turn a search match into a rectangle.
 *
 * Mirrors the positioning in pdf.js' CanvasGraphics (showText and the text
 * state operators) without painting anything.
 */
import type { PDFPageProxy } from 'pdfjs-dist';
import type { Box } from './redact';

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const FONT_IDENTITY: Matrix = [0.001, 0, 0, 0.001, 0, 0];

function mul(m: Matrix, n: Matrix): Matrix {
  // Apply m then n (n ∘ m), like ctx.transform sequences in reverse order.
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}
/** pdf.js passes matrices either as six numbers or as one (typed) array of six. */
function matrixArg(a: unknown[]): Matrix | null {
  const src = a.length >= 6 ? a : (a[0] as ArrayLike<number> | null | undefined);
  if (!src || (src as ArrayLike<number>).length < 6) return null;
  const m = Array.from(src as ArrayLike<number>, Number).slice(0, 6) as Matrix;
  return m.every((v) => Number.isFinite(v)) ? m : null;
}

function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export interface GlyphPos {
  /** Unicode text of the glyph ('' for glyphs without a mapping). */
  unicode: string;
  /** User-space bounding box (baseline-descent .. ascent). */
  box: Box;
  fontName: string;
  /** True for the space glyph or a word gap. */
  isSpace: boolean;
  /** Index of the text-showing operator and position within it, to tell runs apart. */
  run: number;
}

interface FontLike {
  fontMatrix?: number[] | null;
  isType3Font?: boolean;
  vertical?: boolean;
  ascent?: number;
  descent?: number;
  loadedName?: string;
  bbox?: number[] | null;
}

interface GlyphLike {
  width: number;
  unicode?: string;
  isSpace?: boolean;
  isInFont?: boolean;
}

interface OpList {
  fnArray: number[];
  argsArray: unknown[][];
}

/** Numeric op codes (pdfjs OPS) that matter here; looked up by name so builds stay in sync. */
function ops(pdfjs: { OPS: Record<string, number> }) {
  const O = pdfjs.OPS;
  return {
    save: O['save']!, restore: O['restore']!, transform: O['transform']!,
    beginText: O['beginText']!, endText: O['endText']!, setFont: O['setFont']!, setTextMatrix: O['setTextMatrix']!,
    moveText: O['moveText']!, setLeadingMoveText: O['setLeadingMoveText']!, setLeading: O['setLeading']!, nextLine: O['nextLine']!,
    setCharSpacing: O['setCharSpacing']!, setWordSpacing: O['setWordSpacing']!, setHScale: O['setHScale']!, setTextRise: O['setTextRise']!,
    showText: O['showText']!, showSpacedText: O['showSpacedText']!, nextLineShowText: O['nextLineShowText']!, nextLineSetSpacingShowText: O['nextLineSetSpacingShowText']!,
    paintFormXObjectBegin: O['paintFormXObjectBegin']!, paintFormXObjectEnd: O['paintFormXObjectEnd']!,
    beginAnnotation: O['beginAnnotation']!, endAnnotation: O['endAnnotation']!,
    setTextRenderingMode: O['setTextRenderingMode']!,
  };
}

interface State {
  ctm: Matrix;
  textMatrix: Matrix | null;
  x: number;
  y: number;
  lineX: number;
  lineY: number;
  leading: number;
  font: FontLike | null;
  fontName: string;
  fontSize: number;
  fontMatrix: Matrix;
  fontDirection: number;
  charSpacing: number;
  wordSpacing: number;
  hscale: number;
  rise: number;
  renderMode: number;
}

/**
 * All glyphs on the page with their user-space boxes. Requires the pdf.js
 * module (for OPS) and loads the page's operator list, which also loads fonts.
 */
export async function pageGlyphs(pdfjs: { OPS: Record<string, number> }, page: PDFPageProxy): Promise<GlyphPos[]> {
  const list = (await page.getOperatorList()) as unknown as OpList;
  const O = ops(pdfjs);
  const commonObjs = page.commonObjs as unknown as { has(id: string): boolean; get(id: string): unknown };
  const out: GlyphPos[] = [];
  const initial = (): State => ({ ctm: IDENTITY, textMatrix: null, x: 0, y: 0, lineX: 0, lineY: 0, leading: 0, font: null, fontName: '', fontSize: 0, fontMatrix: FONT_IDENTITY, fontDirection: 1, charSpacing: 0, wordSpacing: 0, hscale: 1, rise: 0, renderMode: 0 });
  let st: State = initial();
  const stack: State[] = [];
  let run = 0;

  const moveText = (x: number, y: number) => {
    st.x = st.lineX += x;
    st.y = st.lineY += y;
  };
  const show = (glyphs: Array<GlyphLike | number>) => {
    const font = st.font;
    const fontSize = st.fontSize;
    run++;
    if (!font || fontSize === 0 || font.vertical) {
      // Vertical text: positions are not tracked; advance roughly so later text stays plausible.
      return;
    }
    const widthAdvanceScale = fontSize * st.fontMatrix[0];
    const textHScale = st.hscale * st.fontDirection;
    // Glyph space → user space: ctm · textMatrix · translate(x, y+rise) · scale(hscale, 1)
    const base = st.textMatrix ? mul(st.textMatrix, st.ctm) : st.ctm;
    const ascent = typeof font.ascent === 'number' && font.ascent > 0 ? font.ascent : 0.9;
    const descent = typeof font.descent === 'number' && font.descent < 0 ? font.descent : -0.2;
    let x = 0;
    for (const g of glyphs) {
      if (typeof g === 'number') {
        x += (-g * fontSize) / 1000;
        continue;
      }
      const spacing = (g.isSpace ? st.wordSpacing : 0) + st.charSpacing;
      const w = g.width * widthAdvanceScale;
      const m = mul([textHScale, 0, 0, 1, st.x + x * textHScale, st.y + st.rise], base);
      // m maps (glyph-space x in points, y in points) → user space; width w and ascent/descent in points.
      const corners = [apply(m, 0, descent * fontSize), apply(m, w, descent * fontSize), apply(m, 0, ascent * fontSize), apply(m, w, ascent * fontSize)];
      const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
      out.push({
        unicode: g.unicode ?? '',
        box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
        fontName: st.fontName,
        isSpace: !!g.isSpace || g.unicode === ' ',
        run,
      });
      x += w + spacing * st.fontDirection;
    }
    st.x += x * textHScale;
  };

  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i]!;
    const a = list.argsArray[i] as unknown[];
    switch (fn) {
      case O.save:
        stack.push({ ...st });
        break;
      case O.restore:
        st = stack.pop() ?? st;
        break;
      case O.transform: {
        const m = matrixArg(a);
        if (m) st.ctm = mul(m, st.ctm);
        break;
      }
      case O.beginText:
        st.textMatrix = null;
        st.x = st.y = st.lineX = st.lineY = 0;
        break;
      case O.setFont: {
        const name = String(a[0]);
        const font = commonObjs.has(name) ? (commonObjs.get(name) as FontLike) : null;
        st.font = font;
        st.fontName = name;
        st.fontSize = Number(a[1]);
        const fm = (font?.fontMatrix as Matrix | null | undefined) ?? FONT_IDENTITY;
        st.fontMatrix = fm[0] === 0 || fm[3] === 0 ? FONT_IDENTITY : fm;
        st.fontDirection = st.fontSize < 0 ? -1 : 1;
        if (st.fontSize < 0) st.fontSize = -st.fontSize;
        break;
      }
      case O.setTextMatrix:
        st.textMatrix = matrixArg(a) ?? IDENTITY;
        st.x = st.lineX = 0;
        st.y = st.lineY = 0;
        break;
      case O.moveText:
        moveText(Number(a[0]), Number(a[1]));
        break;
      case O.setLeadingMoveText:
        // pdf.js: setLeading(-y) → leading = y (already the T* step, which moveText adds as-is).
        st.leading = Number(a[1]);
        moveText(Number(a[0]), Number(a[1]));
        break;
      case O.setLeading:
        st.leading = -Number(a[0]);
        break;
      case O.nextLine:
        moveText(0, st.leading);
        break;
      case O.setCharSpacing:
        st.charSpacing = Number(a[0]);
        break;
      case O.setWordSpacing:
        st.wordSpacing = Number(a[0]);
        break;
      case O.setHScale:
        st.hscale = Number(a[0]) / 100;
        break;
      case O.setTextRise:
        st.rise = Number(a[0]);
        break;
      case O.setTextRenderingMode:
        st.renderMode = Number(a[0]);
        break;
      case O.showText:
      case O.showSpacedText:
        show(a[0] as Array<GlyphLike | number>);
        break;
      case O.nextLineShowText:
        moveText(0, st.leading);
        show(a[0] as Array<GlyphLike | number>);
        break;
      case O.nextLineSetSpacingShowText:
        st.wordSpacing = Number(a[0]);
        st.charSpacing = Number(a[1]);
        moveText(0, st.leading);
        show(a[2] as Array<GlyphLike | number>);
        break;
      case O.paintFormXObjectBegin: {
        stack.push({ ...st });
        const m = a[0] ? matrixArg([a[0]]) : null;
        if (m) st.ctm = mul(m, st.ctm);
        break;
      }
      case O.paintFormXObjectEnd:
        st = stack.pop() ?? st;
        break;
      case O.beginAnnotation: {
        // Appearance streams: pdf.js starts from the page's base state, then applies the
        // Rect/BBox transform and the appearance /Matrix (args: id, rect, transform, matrix).
        stack.push({ ...st });
        st = initial();
        for (const arg of [a[2], a[3]]) {
          const m = arg ? matrixArg([arg]) : null;
          if (m) st.ctm = mul(m, st.ctm);
        }
        break;
      }
      case O.endAnnotation:
        st = stack.pop() ?? st;
        break;
      default:
        break;
    }
  }
  return out;
}

/** Non-space glyphs whose box is substantially (≥ half its width and height) inside one of the rects. */
export function glyphsInside(glyphs: GlyphPos[], rects: Box[]): GlyphPos[] {
  return glyphs.filter((g) => {
    if (g.isSpace || !g.unicode.trim()) return false;
    const w = g.box.x1 - g.box.x0, h = g.box.y1 - g.box.y0;
    if (w <= 0 || h <= 0) return false;
    return rects.some((r) => Math.min(g.box.x1, r.x1) - Math.max(g.box.x0, r.x0) >= w * 0.5 && Math.min(g.box.y1, r.y1) - Math.max(g.box.y0, r.y0) >= h * 0.5);
  });
}
