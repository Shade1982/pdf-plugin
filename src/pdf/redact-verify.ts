/**
 * Independent check of a redaction result: pdf.js computes glyph positions with
 * its own font machinery, so if it still finds a glyph inside a redaction box,
 * our interpreter mis-measured something and the file must not be saved as
 * redacted. Glyph-level, so text runs that merely straddle a box do not count.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { glyphsInside, pageGlyphs } from './pdfjs-glyphs';
import type { Box } from './redact';

export interface VerifyFailure {
  page: number;
  /** The text pdf.js still sees inside a box (for diagnostics). */
  text: string;
}

export async function verifyRedaction(pdfjs: { OPS: Record<string, number> }, pdf: PDFDocumentProxy, rectsByPage: Map<number, Box[]>): Promise<VerifyFailure[]> {
  const failures: VerifyFailure[] = [];
  for (const [pageNumber, rects] of rectsByPage) {
    if (!rects.length || pageNumber < 1 || pageNumber > pdf.numPages) continue;
    const page = await pdf.getPage(pageNumber);
    const glyphs = await pageGlyphs(pdfjs, page);
    const leaked = glyphsInside(glyphs, rects);
    if (leaked.length) failures.push({ page: pageNumber, text: leaked.map((g) => g.unicode).join('') });
  }
  return failures;
}
