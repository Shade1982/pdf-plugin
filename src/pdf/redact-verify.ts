/**
 * Independent check of a redaction result: pdf.js computes glyph positions with
 * its own font machinery, so if it still finds text inside a redaction box, our
 * interpreter mis-measured something and the file must not be saved as redacted.
 */
import type { Box } from './redact';

export interface VerifyFailure {
  page: number;
  /** The text pdf.js still sees inside a box (for diagnostics). */
  text: string;
}

interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

interface PageLike {
  getTextContent(params?: { disableNormalization?: boolean }): Promise<{ items: unknown[] }>;
}

interface DocumentLike {
  numPages: number;
  getPage(n: number): Promise<PageLike>;
}

// Looser than the engine: pdf.js item widths include trailing character/word spacing, and the
// engine deliberately keeps glyphs whose line box is covered by less than 30%, so only flag text
// that is substantially (≥ 50% of its height) inside a box. A leaked whole glyph is always caught.
const TOLERANCE_X = 1.5;
const TOLERANCE_Y = 1.0;
const HEIGHT_FRACTION = 0.5;

export async function verifyRedaction(pdf: DocumentLike, rectsByPage: Map<number, Box[]>): Promise<VerifyFailure[]> {
  const failures: VerifyFailure[] = [];
  for (const [pageNumber, rects] of rectsByPage) {
    if (!rects.length || pageNumber < 1 || pageNumber > pdf.numPages) continue;
    const page = await pdf.getPage(pageNumber);
    const { items } = await page.getTextContent({ disableNormalization: true });
    const leaked: string[] = [];
    for (const raw of items) {
      const item = raw as Partial<TextItemLike>;
      if (typeof item.str !== 'string' || !item.transform || !item.str.trim() || !(item.width! > 0)) continue;
      const box = itemBox(item as TextItemLike);
      if (rects.some((r) => overlapAmount(box, r) > 0)) leaked.push(item.str);
    }
    if (leaked.length) failures.push({ page: pageNumber, text: leaked.join(' ') });
  }
  return failures;
}

function itemBox(item: TextItemLike): Box {
  const [a, b, c, d, e, f] = item.transform as [number, number, number, number, number, number];
  // Baseline direction (a, b), up direction (c, d); width/height are already in user-space units.
  const bl = Math.hypot(a, b) || 1;
  const ul = Math.hypot(c, d) || 1;
  const ux = (a / bl) * item.width, uy = (b / bl) * item.width;
  const vx = (c / ul) * item.height, vy = (d / ul) * item.height;
  const xs = [e, e + ux, e + vx, e + ux + vx];
  const ys = [f, f + uy, f + vy, f + uy + vy];
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** Positive when the boxes overlap by more than a sliver in both directions. */
function overlapAmount(a: Box, b: Box): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  const tolW = Math.min(TOLERANCE_X, 0.3 * (a.x1 - a.x0));
  const tolH = Math.max(Math.min(TOLERANCE_Y, 0.3 * (a.y1 - a.y0)), HEIGHT_FRACTION * (a.y1 - a.y0));
  return w > tolW && h > tolH ? w * h : 0;
}
