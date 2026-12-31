/**
 * Document-wide text search that yields redaction rectangles. Positions are
 * glyph-exact: they come from pdf.js' operator list (the same widths pdf.js
 * renders with), so a match inside a word gets a box that covers exactly its
 * glyphs and nothing else.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Rect } from '../pdf/geometry';
import { pageGlyphs } from '../pdf/pdfjs-glyphs';
import { findLiteral, findRegex, glyphText, rectsForMatch, type GlyphPage, type PageTextIndex } from '../pdf/text-match';
import { pdfjs } from './pdfjs';

export interface PageMatch {
  page: number;
  /** Displayed-frame rectangles (one per line the match spans). */
  rects: Rect[];
  text: string;
}

export type Matcher = { kind: 'literal'; query: string; caseSensitive?: boolean; wholeWord?: boolean } | { kind: 'regex'; regex: () => RegExp; validate?: (m: string) => boolean };

export class DocumentSearch {
  private readonly pages = new Map<number, Promise<GlyphPage>>();

  constructor(
    private readonly pdf: PDFDocumentProxy,
    private readonly rotationOf: (page: number) => number,
  ) {}

  private entry(page: number): Promise<GlyphPage> {
    let p = this.pages.get(page);
    if (!p) {
      p = (async () => {
        const pdfPage = await this.pdf.getPage(page);
        const vp = pdfPage.getViewport({ scale: 1, rotation: this.rotationOf(page) });
        const glyphs = await pageGlyphs(pdfjs as unknown as { OPS: Record<string, number> }, pdfPage);
        const { text, glyphAt } = glyphText(glyphs);
        return { text, glyphAt, toDisplayed: (x, y) => vp.convertToViewportPoint(x, y) as [number, number] };
      })();
      this.pages.set(page, p);
    }
    return p;
  }

  async find(matcher: Matcher, onProgress?: (page: number, total: number) => void): Promise<PageMatch[]> {
    const out: PageMatch[] = [];
    const total = this.pdf.numPages;
    for (let page = 1; page <= total; page++) {
      onProgress?.(page, total);
      const entry = await this.entry(page);
      const index: PageTextIndex = { text: entry.text };
      const ranges = matcher.kind === 'literal' ? findLiteral(index, matcher.query, matcher) : findRegex(index, matcher.regex(), matcher.validate);
      for (const range of ranges) {
        const rects = rectsForMatch(entry, range);
        if (rects.length) out.push({ page, rects, text: entry.text.slice(range.start, range.end) });
      }
    }
    return out;
  }
}
