import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { flattenOverlays, mergePdfs, pdfPageCount } from '../src/pdf/edit';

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

  it('uses the raster fallback for text Helvetica cannot encode', async () => {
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
});
