import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { applyPageOps, extractPages, flattenOverlays, insertPages, mergePdfs, pdfPageCount, standardFontFor } from '../src/pdf/edit';

// 1x1 transparent PNG
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function makePdf(pages: Array<{ w: number; h: number; rotate?: number }>, label = 'doc') {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  pages.forEach((p, i) => {
    const page = doc.addPage([p.w, p.h]);
    if (p.rotate) page.setRotation({ type: 'degrees', angle: p.rotate } as never);
    page.drawText(`${label} ${i + 1}`, { x: 20, y: 20, font, size: 12 });
  });
  return doc.save();
}

describe('mergePdfs', () => {
  it('concatenates documents and supports page selection', async () => {
    const a = await makePdf([{ w: 100, h: 200 }, { w: 100, h: 200 }], 'a');
    const b = await makePdf([{ w: 300, h: 300 }, { w: 300, h: 300 }, { w: 300, h: 300 }], 'b');
    const merged = await mergePdfs([
      { name: 'a.pdf', bytes: a },
      { name: 'b.pdf', bytes: b, pages: [3, 1, 99] },
    ]);
    expect(await pdfPageCount(merged)).toBe(4);
    const doc = await PDFDocument.load(merged);
    expect(doc.getPage(0).getSize()).toEqual({ width: 100, height: 200 });
    expect(doc.getPage(2).getSize()).toEqual({ width: 300, height: 300 });
  });
});

describe('flattenOverlays', () => {
  it('returns input unchanged when there is nothing to flatten', async () => {
    const a = await makePdf([{ w: 100, h: 200 }]);
    expect(await flattenOverlays(a, [])).toBe(a);
  });

  it('embeds images, text and check marks on the right pages, including rotated ones', async () => {
    const src = await makePdf([{ w: 612, h: 792 }, { w: 612, h: 792, rotate: 90 }]);
    const out = await flattenOverlays(src, [
      { id: '1', page: 1, kind: 'image', x: 10, y: 10, w: 100, h: 40, dataUrl: PNG },
      { id: '2', page: 2, kind: 'text', x: 10, y: 10, w: 200, h: 20, text: 'Hello\nWorld', fontSize: 12, color: '#ff0000' },
      { id: '3', page: 2, kind: 'check', x: 50, y: 50, w: 16, h: 16, color: '#000000' },
      { id: '4', page: 9, kind: 'check', x: 0, y: 0, w: 16, h: 16 },
    ]);
    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(2);
    const xobjects1 = doc.getPage(0).node.Resources()?.lookup(doc.context.obj('XObject') as never);
    expect(String(xobjects1)).toContain('Image');
    const stream2 = doc.getPage(1).node.Contents();
    const content = String(stream2);
    expect(content.length).toBeGreaterThan(0);
  });

  it('uses the raster fallback for text the standard fonts cannot encode', async () => {
    const src = await makePdf([{ w: 612, h: 792 }]);
    let called = 0;
    const out = await flattenOverlays(
      src,
      [{ id: '1', page: 1, kind: 'text', x: 10, y: 10, w: 100, h: 20, text: '日本語' }],
      { rasterizeText: async () => (called++, PNG) },
    );
    expect(called).toBe(1);
    expect((await PDFDocument.load(out)).getPageCount()).toBe(1);
  });

  it('picks the standard font matching family, bold and italic', async () => {
    const src = await makePdf([{ w: 300, h: 300 }]);
    const out = await flattenOverlays(src, [
      { id: '1', page: 1, kind: 'text', x: 10, y: 10, w: 200, h: 20, text: 'a', fontFamily: 'times', bold: true },
      { id: '2', page: 1, kind: 'text', x: 10, y: 40, w: 200, h: 20, text: 'b', fontFamily: 'courier', italic: true },
      { id: '3', page: 1, kind: 'text', x: 10, y: 70, w: 200, h: 20, text: 'c', bold: true, italic: true },
      { id: '4', page: 1, kind: 'text', x: 10, y: 100, w: 200, h: 20, text: 'd' },
    ]);
    const doc = await PDFDocument.load(out);
    const fonts = doc.context
      .enumerateIndirectObjects()
      .map(([, obj]) => obj)
      .filter((obj): obj is PDFDict => obj instanceof PDFDict && obj.has(PDFName.of('BaseFont')))
      .map((d) => String(d.get(PDFName.of('BaseFont'))));
    expect(fonts).toEqual(expect.arrayContaining(['/Times-Bold', '/Courier-Oblique', '/Helvetica-BoldOblique', '/Helvetica']));
    expect(standardFontFor({})).toBe(StandardFonts.Helvetica);
    expect(standardFontFor({ fontFamily: 'times', italic: true })).toBe(StandardFonts.TimesRomanItalic);
  });

  it('aligns lines inside the box and draws underline/strikethrough rules', async () => {
    const src = await makePdf([{ w: 300, h: 300 }]);
    const box = { page: 1, kind: 'text' as const, x: 10, y: 10, w: 200, h: 20, text: 'Hi', fontSize: 12 };
    const out = await flattenOverlays(src, [
      { id: 'l', ...box, align: 'left' },
      { id: 'c', ...box, y: 40, align: 'center' },
      { id: 'r', ...box, y: 70, align: 'right', underline: true, strike: true },
    ]);
    const doc = await PDFDocument.load(out);
    const content = pageContent(doc, 0);
    // The first Tm belongs to the page label drawn by makePdf.
    const xs = [...content.matchAll(/1 0 0 1 ([\d.]+) [\d.]+ Tm/g)].map((m) => Number(m[1])).slice(1);
    expect(xs).toHaveLength(3);
    const [left, center, right] = xs as [number, number, number];
    const textWidth = 210 - 2 - right;
    expect(left).toBe(12);
    expect(center).toBeCloseTo(10 + (200 - textWidth) / 2, 3);
    expect(right).toBeLessThan(210 - 2);
    // Two rules (underline + strikethrough) spanning the right-aligned text.
    const rules = [...content.matchAll(/([\d.]+) ([\d.]+) m\n\1 \2 m\n([\d.]+) [\d.]+ l\nS/g)];
    expect(rules).toHaveLength(2);
    for (const r of rules) {
      expect(Number(r[1])).toBeCloseTo(right, 3);
      expect(Number(r[3])).toBeCloseTo(208, 3);
    }
  });
});

/** Decoded, concatenated content stream(s) of a page. */
function pageContent(doc: PDFDocument, pageIndex: number): string {
  const contents = doc.getPage(pageIndex).node.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  return refs
    .map((ref) => doc.context.lookup(ref) as PDFRawStream)
    .map((s) => new TextDecoder().decode(decodePDFRawStream(s).decode()))
    .join('\n');
}

describe('shapes and annotations', () => {
  it('burns shapes into the content stream and writes markup/notes as annotations', async () => {
    const src = await makePdf([{ w: 612, h: 792 }, { w: 612, h: 792, rotate: 90 }]);
    const out = await flattenOverlays(src, [
      { id: 'w', page: 1, kind: 'rect', x: 50, y: 50, w: 200, h: 20, fill: '#ffffff' },
      { id: 'b', page: 1, kind: 'rect', x: 50, y: 80, w: 200, h: 20, fill: '#000000', opacity: 0.5 },
      { id: 'e', page: 1, kind: 'ellipse', x: 50, y: 120, w: 100, h: 60, color: '#d93025', strokeWidth: 3 },
      { id: 'a', page: 2, kind: 'arrow', x: 10, y: 10, w: 100, h: 50, color: '#1a73e8', points: [{ x: 0, y: 0 }, { x: 100, y: 50 }] },
      { id: 'i', page: 2, kind: 'ink', x: 10, y: 100, w: 50, h: 50, color: '#000000', points: [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 50, y: 50 }] },
      { id: 'h', page: 1, kind: 'highlight', x: 50, y: 300, w: 200, h: 14, quads: [{ x: 50, y: 300, w: 200, h: 14 }, { x: 50, y: 316, w: 120, h: 14 }], author: 'Ada' },
      { id: 'u', page: 1, kind: 'underline', x: 50, y: 340, w: 200, h: 14 },
      { id: 's', page: 2, kind: 'strikeout', x: 50, y: 340, w: 200, h: 14 },
      { id: 'n', page: 1, kind: 'note', x: 400, y: 100, w: 20, h: 20, text: 'Please check', author: 'Ada', createdAt: Date.UTC(2026, 11, 18, 10, 0, 0) },
    ]);
    const doc = await PDFDocument.load(out);
    const p1 = doc.getPage(0);
    const annots1 = p1.node.Annots()!;
    // highlight + underline + note + popup
    expect(annots1.size()).toBe(4);
    const subtypes = annots1.asArray().map((ref) => String((doc.context.lookup(ref) as PDFDict).get(PDFName.of('Subtype'))));
    expect(subtypes).toEqual(['/Highlight', '/Underline', '/Text', '/Popup']);
    const highlight = doc.context.lookup(annots1.get(0)) as PDFDict;
    expect(String(highlight.get(PDFName.of('QuadPoints')))).toMatch(/^\[ .* \]$/);
    expect((highlight.get(PDFName.of('QuadPoints')) as PDFArray).size()).toBe(16);
    expect(highlight.has(PDFName.of('AP'))).toBe(true);
    const note = doc.context.lookup(annots1.get(2)) as PDFDict;
    expect((note.get(PDFName.of('Contents')) as PDFHexString).decodeText()).toBe('Please check');
    expect(String(note.get(PDFName.of('M')))).toContain('D:20261218');

    const p2 = doc.getPage(1);
    expect(p2.node.Annots()!.size()).toBe(1);
    expect(String((doc.context.lookup(p2.node.Annots()!.get(0)) as PDFDict).get(PDFName.of('Subtype')))).toBe('/StrikeOut');
  });

  it('burns markup when annotations are disabled', async () => {
    const src = await makePdf([{ w: 612, h: 792 }]);
    const out = await flattenOverlays(src, [
      { id: 'h', page: 1, kind: 'highlight', x: 50, y: 300, w: 200, h: 14 },
      { id: 'n', page: 1, kind: 'note', x: 400, y: 100, w: 20, h: 20, text: 'x' },
    ], { annotations: false });
    const doc = await PDFDocument.load(out);
    expect(doc.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
  });
});

describe('page operations', () => {
  it('reorders, drops, rotates and crops pages', async () => {
    const src = await makePdf([{ w: 100, h: 200 }, { w: 300, h: 300 }, { w: 400, h: 500 }]);
    const out = await applyPageOps(src, [
      { source: 3, rotate: 90 },
      { source: 1, crop: { x: 10, y: 20, w: 50, h: 100 } },
    ]);
    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getPage(0).getSize()).toEqual({ width: 400, height: 500 });
    expect(doc.getPage(0).getRotation().angle).toBe(90);
    const crop = doc.getPage(1).getCropBox();
    expect(crop).toEqual({ x: 10, y: 200 - 20 - 100, width: 50, height: 100 });
  });

  it('inserts and extracts pages', async () => {
    const a = await makePdf([{ w: 100, h: 100 }, { w: 100, h: 100 }], 'a');
    const b = await makePdf([{ w: 200, h: 200 }], 'b');
    const inserted = await insertPages(a, b, 1);
    const doc = await PDFDocument.load(inserted);
    expect(doc.getPageCount()).toBe(3);
    expect(doc.getPage(1).getSize()).toEqual({ width: 200, height: 200 });
    const extracted = await PDFDocument.load(await extractPages(inserted, [2]));
    expect(extracted.getPageCount()).toBe(1);
    expect(extracted.getPage(0).getSize()).toEqual({ width: 200, height: 200 });
  });
});
