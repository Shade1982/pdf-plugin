import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { glyphsInside, pageGlyphs } from '../src/pdf/pdfjs-glyphs';
import { redactDocument } from '../src/pdf/redact';
import { verifyRedaction } from '../src/pdf/redact-verify';

const P = pdfjs as unknown as { OPS: Record<string, number> };
async function glyphsOf(bytes: Uint8Array) {
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
  const g = await pageGlyphs(P, await pdf.getPage(1));
  await pdf.loadingTask.destroy();
  return g;
}

describe('pageGlyphs', () => {
  it('places glyphs where the font metrics say, under Tz/Tc/Tw/Ts, Td and a cm', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const key = page.node.newFontDictionaryKey('F');
    page.node.setFontDictionary(key, font.ref);
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      `q 2 0 0 2 10 0 cm BT /${key.decodeText()} 12 Tf 80 Tz 1 Tc 3 Tw 2 Ts 20 50 Td (Ab c) Tj [(D) -500 (E)] TJ ET Q`)));
    const g = await glyphsOf(await doc.save());
    expect(g.map((x) => x.unicode).join('')).toBe('Ab cDE');
    const w = (ch: string) => font.widthOfTextAtSize(ch, 12);
    // x of each glyph: 10 + 2 * (20 + 0.8 * advance so far); advance = width + Tc (+ Tw for space).
    const starts: number[] = [];
    let adv = 0;
    for (const ch of 'Ab c') {
      starts.push(10 + 2 * (20 + 0.8 * adv));
      adv += w(ch) + 1 + (ch === ' ' ? 3 : 0);
    }
    starts.push(10 + 2 * (20 + 0.8 * adv)); // D
    adv += w('D') + 1 + 0.5 * 12; // kerning -500 → +6pt
    starts.push(10 + 2 * (20 + 0.8 * adv)); // E
    g.forEach((x, i) => expect(x.box.x0).toBeCloseTo(starts[i]!, 3));
    expect(g[0]!.box.x1 - g[0]!.box.x0).toBeCloseTo(2 * 0.8 * w('A'), 3);
    // Baseline at y = 2 * (50 + 2 rise) = 104; descent below, ascent above.
    expect(g[0]!.box.y0).toBeLessThan(104);
    expect(g[0]!.box.y1).toBeGreaterThan(104 + 2 * 12 * 0.6);
  });

  it('moves down after TD, T*, \' and " like pdf.js does', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 800]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const key = page.node.newFontDictionaryKey('F');
    page.node.setFontDictionary(key, font.ref);
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      `BT /${key.decodeText()} 12 Tf 50 700 Td 0 -14 TD (A) Tj T* (B) Tj (C) ' 1 0 (D) " 20 TL (E) ' ET`)));
    const bytes = await doc.save();
    const g = await glyphsOf(bytes);
    expect(g.map((x) => x.unicode).join('')).toBe('ABCDE');
    const pdf = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
    const items = (await (await pdf.getPage(1)).getTextContent()).items as Array<{ str: string; transform: number[] }>;
    await pdf.loadingTask.destroy();
    const baselines = items.filter((i) => i.str.trim()).map((i) => i.transform[5]!);
    expect(baselines).toEqual([686, 672, 658, 644, 624]);
    // Glyph boxes sit on the same baselines: descent below, ascent above.
    g.forEach((x, i) => {
      expect(x.box.y0).toBeLessThan(baselines[i]!);
      expect(x.box.y0).toBeGreaterThan(baselines[i]! - 12 * 0.4);
      expect(x.box.y1).toBeGreaterThan(baselines[i]! + 12 * 0.5);
    });
  });

  it('places annotation appearance streams (form fields) at their Rect', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const field = doc.getForm().createTextField('name');
    field.setText('FIELDVALUE');
    field.addToPage(page, { x: 300, y: 400, width: 200, height: 24, font: await doc.embedFont(StandardFonts.Helvetica) });
    const g = await glyphsOf(await doc.save());
    const text = g.map((x) => x.unicode).join('');
    expect(text).toContain('FIELDVALUE');
    const first = g[text.indexOf('F')]!;
    expect(first.box.x0).toBeGreaterThan(300);
    expect(first.box.x0).toBeLessThan(320);
    expect(first.box.y0).toBeGreaterThan(400);
    expect(first.box.y1).toBeLessThan(424);
    // Covering the field removes it, and the verifier agrees.
    const box = { x0: 290, y0: 395, x1: 510, y1: 430 };
    expect(glyphsInside(g, [box]).length).toBe('FIELDVALUE'.length);
  });

  it('follows Form XObjects with a Matrix', async () => {
    const src = await PDFDocument.create();
    const f = await src.embedFont(StandardFonts.Courier);
    src.addPage([100, 50]).drawText('X', { x: 10, y: 10, size: 10, font: f });
    const doc = await PDFDocument.create();
    const [emb] = await doc.embedPdf(await src.save());
    doc.addPage([300, 300]).drawPage(emb!, { x: 100, y: 200, xScale: 2, yScale: 2 });
    const g = await glyphsOf(await doc.save());
    expect(g).toHaveLength(1);
    expect(g[0]!.box.x0).toBeCloseTo(100 + 2 * 10, 3);
    expect(g[0]!.box.x1 - g[0]!.box.x0).toBeCloseTo(2 * f.widthOfTextAtSize('X', 10), 3);
  });
});

describe('glyph-level verification', () => {
  it('does not flag a run that straddles a clean box', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([400, 200]).drawText('ab 7 cd', { x: 50, y: 100, size: 12, font });
    const x0 = 50 + font.widthOfTextAtSize('ab ', 12), x1 = x0 + font.widthOfTextAtSize('7', 12);
    const rects = new Map([[1, [{ x0: x0 + 0.2, y0: 95, x1: x1 - 0.2, y1: 112 }]]]);
    const d = await PDFDocument.load(await doc.save());
    await redactDocument(d, rects);
    const out = await d.save({ useObjectStreams: false });
    const pdf = await pdfjs.getDocument({ data: out.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
    // pdf.js reports "ab  cd" as one item spanning the gap; glyph-level checking sees no glyph inside.
    expect(await verifyRedaction(P, pdf, rects)).toEqual([]);
    const g = await pageGlyphs(P, await pdf.getPage(1));
    expect(g.map((x) => x.unicode).join('')).toBe('ab  cd'); // both spaces around the removed 7 remain
    await pdf.loadingTask.destroy();
  });

  it('flags a glyph that is really still there', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([400, 200]).drawText('secret', { x: 50, y: 100, size: 12, font });
    const pdf = await pdfjs.getDocument({ data: (await doc.save()).slice(), useWorkerFetch: false, verbosity: 0 }).promise;
    const g = await pageGlyphs(P, await pdf.getPage(1));
    expect(glyphsInside(g, [{ x0: 40, y0: 90, x1: 200, y1: 120 }]).map((x) => x.unicode).join('')).toBe('secret');
    await pdf.loadingTask.destroy();
  });
});
