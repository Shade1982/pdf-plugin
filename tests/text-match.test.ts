import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { pageGlyphs } from '../src/pdf/pdfjs-glyphs';
import { findLiteral, findRegex, glyphText, rectsForMatch } from '../src/pdf/text-match';
import { PATTERNS, validateBsn, validateIban, validateLuhn } from '../src/shared/patterns';

describe('findLiteral / findRegex', () => {
  const idx = { text: 'Name: Ada Lovelace,\nada@example.org' };
  it('is case-insensitive by default and supports whole words', () => {
    expect(findLiteral(idx, 'ada').map((r) => r.start)).toEqual([6, 20]);
    expect(findLiteral(idx, 'ada', { caseSensitive: true }).map((r) => r.start)).toEqual([20]);
    expect(findLiteral(idx, 'love', { wholeWord: true })).toEqual([]);
    expect(findLiteral(idx, 'Lovelace', { wholeWord: true })).toHaveLength(1);
  });
  it('runs regexes with validation', () => {
    expect(findRegex(idx, /[\w@.]+/g, (m) => m.length > 7).map((r) => idx.text.slice(r.start, r.end))).toEqual(['Lovelace', 'ada@example.org']);
  });
});

describe('glyph text and match rectangles', () => {
  it('rebuilds the page text with word gaps and line breaks, and boxes exactly the matched glyphs', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([400, 200]);
    page.drawText('Account 12345678 end', { x: 10, y: 150, size: 10, font });
    page.drawText('second line', { x: 10, y: 100, size: 10, font });
    const pdf = await pdfjs.getDocument({ data: (await doc.save()).slice(), useWorkerFetch: false, verbosity: 0 }).promise;
    const glyphs = await pageGlyphs(pdfjs as unknown as { OPS: Record<string, number> }, await pdf.getPage(1));
    const { text, glyphAt } = glyphText(glyphs);
    expect(text).toBe('Account 12345678 end\nsecond line');
    const [range] = findLiteral({ text }, 'nt 1234');
    const entry = { text, glyphAt, toDisplayed: (x: number, y: number): [number, number] => [x, 200 - y] };
    const rects = rectsForMatch(entry, range!);
    expect(rects).toHaveLength(1);
    const x0 = 10 + font.widthOfTextAtSize('Accou', 10), x1 = 10 + font.widthOfTextAtSize('Account 1234', 10);
    expect(rects[0]!.x).toBeCloseTo(x0, 3);
    expect(rects[0]!.x + rects[0]!.w).toBeCloseTo(x1, 3);
    await pdf.loadingTask.destroy();
  });
});

describe('patterns', () => {
  it('validates IBAN, BSN and card numbers', () => {
    expect(validateIban('NL91 ABNA 0417 1643 00')).toBe(true);
    expect(validateIban('NL91 ABNA 0417 1643 01')).toBe(false);
    expect(validateIban('DE89370400440532013000')).toBe(true);
    expect(validateBsn('111222333')).toBe(true);
    expect(validateBsn('123456789')).toBe(false);
    expect(validateLuhn('4111 1111 1111 1111')).toBe(true);
    expect(validateLuhn('4111 1111 1111 1112')).toBe(false);
  });
  it('finds the right things in a page', () => {
    const text = 'Contact ada@example.org or +31 6 1234 5678. IBAN NL91 ABNA 0417 1643 00, BSN 111222333, born 12-03-1985, card 4111 1111 1111 1111, order 20261231.';
    const found: Record<string, string[]> = {};
    for (const p of PATTERNS) found[p.id] = findRegex({ text }, p.regex(), p.validate).map((r) => text.slice(r.start, r.end));
    expect(found['email']).toEqual(['ada@example.org']);
    expect(found['iban']).toEqual(['NL91 ABNA 0417 1643 00']);
    expect(found['bsn']).toEqual(['111222333']);
    expect(found['card']).toEqual(['4111 1111 1111 1111']);
    expect(found['date']).toEqual(['12-03-1985']);
    expect(found['phone']).toContain('+31 6 1234 5678');
    expect(found['phone']!.some((m) => m.includes('20261231'))).toBe(false);
  });
});
