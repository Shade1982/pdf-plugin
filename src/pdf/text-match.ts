/**
 * Matching text in a page: builds the page string from glyph positions,
 * matches literally (case-insensitive, optional whole words) or by regular
 * expression with a validator, and maps matches back to glyph rectangles.
 */
import type { Rect } from './geometry';
import type { GlyphPos } from './pdfjs-glyphs';
import type { Box } from './redact';

export interface PageTextIndex {
  text: string;
}

export interface GlyphPage {
  /** Page text: glyph unicodes, with ' ' at word gaps and '\n' at line changes. */
  text: string;
  /** For each character of `text`: the glyph it came from, or null for inserted separators. */
  glyphAt: Array<GlyphPos | null>;
  toDisplayed: (x: number, y: number) => [number, number];
}

export interface MatchRange {
  start: number;
  end: number;
}

export function findLiteral(index: PageTextIndex, query: string, opts: { caseSensitive?: boolean; wholeWord?: boolean } = {}): MatchRange[] {
  if (!query) return [];
  const hay = opts.caseSensitive ? index.text : index.text.toLowerCase();
  const needle = opts.caseSensitive ? query : query.toLowerCase();
  const out: MatchRange[] = [];
  let from = 0;
  for (;;) {
    const at = hay.indexOf(needle, from);
    if (at < 0) break;
    const end = at + needle.length;
    if (!opts.wholeWord || (isBoundary(index.text, at - 1) && isBoundary(index.text, end))) out.push({ start: at, end });
    from = at + 1;
  }
  return out;
}

function isBoundary(text: string, i: number): boolean {
  if (i < 0 || i >= text.length) return true;
  return !/[\p{L}\p{N}]/u.test(text[i]!);
}

/** Regex search; the expression must have the global flag. */
export function findRegex(index: PageTextIndex, re: RegExp, validate?: (match: string) => boolean): MatchRange[] {
  const out: MatchRange[] = [];
  for (const m of index.text.matchAll(re)) {
    if (m.index === undefined || !m[0]) continue;
    if (validate && !validate(m[0])) continue;
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Builds the page string from glyphs, inserting separators where the layout has gaps. */
export function glyphText(glyphs: GlyphPos[]): { text: string; glyphAt: Array<GlyphPos | null> } {
  let text = '';
  const glyphAt: Array<GlyphPos | null> = [];
  let prev: GlyphPos | null = null;
  for (const g of glyphs) {
    if (prev) {
      const h = Math.max(prev.box.y1 - prev.box.y0, g.box.y1 - g.box.y0, 1);
      const sameLine = Math.abs((prev.box.y0 + prev.box.y1) / 2 - (g.box.y0 + g.box.y1) / 2) < h * 0.5;
      if (!sameLine) {
        text += '\n';
        glyphAt.push(null);
      } else if (!prev.isSpace && !g.isSpace && (g.box.x0 - prev.box.x1 > h * 0.25 || g.box.x0 < prev.box.x0)) {
        text += ' ';
        glyphAt.push(null);
      }
    }
    const u = g.unicode || '';
    if (!u) {
      prev = g;
      continue;
    }
    for (const ch of u) {
      text += ch;
      glyphAt.push(g);
    }
    prev = g;
  }
  return { text, glyphAt };
}

/** Rectangles (displayed frame) covering the glyphs of a match, one per line. */
export function rectsForMatch(entry: GlyphPage, range: MatchRange): Rect[] {
  const lines: Array<{ box: Box; n: number }> = [];
  for (let i = range.start; i < range.end; i++) {
    const g = entry.glyphAt[i];
    if (!g || g.isSpace || !g.unicode.trim()) continue;
    const last = lines[lines.length - 1];
    const h = g.box.y1 - g.box.y0;
    if (last && Math.abs((last.box.y0 + last.box.y1) / 2 - (g.box.y0 + g.box.y1) / 2) < h * 0.5) {
      last.box = { x0: Math.min(last.box.x0, g.box.x0), y0: Math.min(last.box.y0, g.box.y0), x1: Math.max(last.box.x1, g.box.x1), y1: Math.max(last.box.y1, g.box.y1) };
      last.n++;
    } else lines.push({ box: { ...g.box }, n: 1 });
  }
  return lines.map(({ box }) => {
    const corners = [entry.toDisplayed(box.x0, box.y0), entry.toDisplayed(box.x1, box.y0), entry.toDisplayed(box.x0, box.y1), entry.toDisplayed(box.x1, box.y1)];
    const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  });
}
