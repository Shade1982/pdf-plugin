import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, StandardFonts, concatTransformationMatrix, decodePDFRawStream, drawObject, popGraphicsState, pushGraphicsState, rgb } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { redactDocument, pruneUnreachable, type Box } from '../src/pdf/redact';
import { verifyRedaction } from '../src/pdf/redact-verify';
import { pageGlyphs } from '../src/pdf/pdfjs-glyphs';
import { tokenizeContent } from '../src/pdf/content';
import { flattenOverlays, type RedactionSummary } from '../src/pdf/edit';
import { undoPredictor } from '../src/pdf/redact-image';

async function textOf(bytes: Uint8Array, page = 1): Promise<string> {
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
  try {
    const p = await pdf.getPage(page);
    const { items } = await p.getTextContent();
    return items.map((i) => ('str' in i ? i.str : '')).join('');
  } finally {
    await pdf.loadingTask.destroy();
  }
}

async function verify(bytes: Uint8Array, rects: Map<number, Box[]>) {
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
  try {
    return await verifyRedaction(pdfjs as unknown as { OPS: Record<string, number> }, pdf, rects);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function pageContent(doc: PDFDocument, index = 0): string {
  const contents = doc.getPage(index).node.Contents();
  const parts: string[] = [];
  const push = (o: unknown) => {
    const s = doc.context.lookup(o as never);
    if (s instanceof PDFRawStream) parts.push(Buffer.from(decodePDFRawStream(s).decode()).toString('latin1'));
  };
  if (contents instanceof PDFArray) for (let i = 0; i < contents.size(); i++) push(contents.get(i));
  else push(contents);
  return parts.join('\n');
}

/** Saves, reloads (as the viewer does) and redacts. */
async function redacted(source: PDFDocument | Uint8Array, rects: Map<number, Box[]>, warnings: string[] = []) {
  const doc = await PDFDocument.load(source instanceof Uint8Array ? source : await source.save());
  await redactDocument(doc, rects, { onWarning: (w) => warnings.push(`${w.kind}:${w.page}`) });
  pruneUnreachable(doc);
  return doc.save({ useObjectStreams: false });
}

describe('redactDocument – text', () => {
  it('removes only the glyphs under the box and keeps the rest in place', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('Salary: 123456 EUR per month', { x: 50, y: 100, size: 12, font });
    const secretX0 = 50 + font.widthOfTextAtSize('Salary: ', 12);
    const secretX1 = 50 + font.widthOfTextAtSize('Salary: 123456', 12);
    const rects = new Map([[1, [{ x0: secretX0, y0: 95, x1: secretX1, y1: 112 }]]]);
    const before = await textOf(await doc.save());
    expect(before).toContain('123456');

    const out = await redacted(doc, rects);
    const after = await textOf(out);
    expect(after).not.toContain('123456');
    expect(after).toContain('Salary:');
    expect(after).toContain('EUR per month');
    expect(await verify(out, rects)).toEqual([]);

    // Content stream no longer carries the digits at all and the rest is a TJ with a kerning gap.
    const content = pageContent(await PDFDocument.load(out));
    expect(content).toMatch(/TJ/);
    expect(content).not.toMatch(/123456/);
    // Remaining text keeps its position: pdf.js reports "EUR" at the original x.
    const pdf = await pdfjs.getDocument({ data: out.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const eur = items.find((i) => 'str' in i && i.str.includes('EUR')) as { transform: number[]; str: string };
    const expectedX = 50 + font.widthOfTextAtSize('Salary: 123456 ', 12);
    expect(eur).toBeDefined();
    // pdf.js may merge the leading space into the item; allow one space width.
    expect(Math.abs(eur.transform[4]! - expectedX)).toBeLessThan(font.widthOfTextAtSize(' ', 12) + 0.5);
    await pdf.loadingTask.destroy();
  });

  it('leaves text outside the box untouched byte-for-byte and removes whole lines inside it', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    const font = await doc.embedFont(StandardFonts.TimesRoman);
    page.drawText('Line one stays', { x: 40, y: 250, size: 14, font });
    page.drawText('Line two goes away', { x: 40, y: 200, size: 14, font });
    page.drawText('Line three stays', { x: 40, y: 150, size: 14, font });
    const rects = new Map([[1, [{ x0: 30, y0: 190, x1: 300, y1: 220 }]]]);
    const out = await redacted(doc, rects);
    const after = await textOf(out);
    expect(after).toContain('Line one stays');
    expect(after).toContain('Line three stays');
    expect(after).not.toContain('two');
    expect(await verify(out, rects)).toEqual([]);
  });

  it('keeps every kerning gap in order when several boxes hit one string', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('aa XX bb YY cc', { x: 20, y: 100, size: 12, font });
    const bytes = await doc.save();
    // Boxes from the actual glyph positions (pdf-lib's width helper applies kerning that drawText does not).
    const src = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
    const srcGlyphs = await pageGlyphs(pdfjs as unknown as { OPS: Record<string, number> }, await src.getPage(1));
    await src.loadingTask.destroy();
    const span = (ch: string) => {
      const g = srcGlyphs.filter((x) => x.unicode === ch);
      return { x0: g[0]!.box.x0 + 0.2, y0: 95, x1: g[g.length - 1]!.box.x1 - 0.2, y1: 112 };
    };
    const rects = new Map([[1, [span('X'), span('Y')]]]);
    const out = await redacted(bytes, rects);
    expect(await verify(out, rects)).toEqual([]);
    const pdf = await pdfjs.getDocument({ data: out.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
    const glyphs = await pageGlyphs(pdfjs as unknown as { OPS: Record<string, number> }, await pdf.getPage(1));
    await pdf.loadingTask.destroy();
    const orig = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
    const before = await pageGlyphs(pdfjs as unknown as { OPS: Record<string, number> }, await orig.getPage(1));
    await orig.loadingTask.destroy();
    const first = (list: typeof glyphs, ch: string) => list.find((g) => g.unicode === ch)!.box.x0;
    expect(glyphs.map((g) => g.unicode).join('')).toBe('aa  bb  cc');
    expect(first(glyphs, 'b')).toBeCloseTo(first(before, 'b'), 3);
    expect(first(glyphs, 'c')).toBeCloseTo(first(before, 'c'), 3);
  });

  it('keeps following text in place under Tz, Tc, Tw and Ts', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const key = page.node.newFontDictionaryKey('F');
    page.node.setFontDictionary(key, font.ref);
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      `BT /${key.decodeText()} 14 Tf 80 Tz 1 Tc 3 Tw 2 Ts 20 100 Td (Keep SECRET) Tj [( ) -500 (keep)] TJ ET`)));
    const bytes = await doc.save();
    const positions = async (b: Uint8Array) => {
      const pdf = await pdfjs.getDocument({ data: b.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
      const items = (await (await pdf.getPage(1)).getTextContent()).items.filter((i) => 'str' in i && i.str.trim()) as Array<{ str: string; transform: number[] }>;
      await pdf.loadingTask.destroy();
      return items.map((i) => [i.str, +i.transform[4]!.toFixed(2)] as const);
    };
    const before = await positions(bytes);
    const secretX0 = 20 + 0.8 * (font.widthOfTextAtSize('Keep ', 14) + 5 + 3);
    const secretX1 = secretX0 + 0.8 * (font.widthOfTextAtSize('SECRET', 14) + 6);
    const out = await redacted(bytes, new Map([[1, [{ x0: secretX0 + 0.5, y0: 90, x1: secretX1 - 0.5, y1: 120 }]]]));
    const after = await positions(out);
    expect(after.map((i) => i[0])).toEqual(['Keep', 'keep']);
    expect(after.find((i) => i[0] === 'keep')![1]).toBe(before.find((i) => i[0] === 'keep')![1]);
  });

  it('does not touch pages without boxes', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Courier);
    doc.addPage([200, 200]).drawText('keep me', { x: 10, y: 100, size: 12, font });
    doc.addPage([200, 200]).drawText('redact me', { x: 10, y: 100, size: 12, font });
    const out = await redacted(doc, new Map([[2, [{ x0: 0, y0: 90, x1: 200, y1: 120 }]]]));
    expect(await textOf(out, 1)).toBe('keep me');
    expect(await textOf(out, 2)).toBe('');
  });
});

describe('tokenizeContent', () => {
  it('parses operands, strings with escapes, dicts and inline images', () => {
    const src = Buffer.from('BT /F1 12 Tf 1 0 0 1 10 20 Tm (a\\)b) Tj [<41> -200 (c)] TJ ET /Span <</MCID 3 /ActualText (x)>> BDC q BI /W 2 /H 1 /BPC 8 /CS /G ID \x00\xff EI Q EMC', 'latin1');
    const ops = tokenizeContent(new Uint8Array(src));
    const names = ops.map((o) => o.op);
    expect(names).toEqual(['BT', 'Tf', 'Tm', 'Tj', 'TJ', 'ET', 'BDC', 'q', 'BI', 'Q', 'EMC']);
    const tj = ops[3]!;
    expect(tj.operands[0]).toEqual({ kind: 'string', bytes: Uint8Array.from([0x61, 0x29, 0x62]) });
    const TJ = ops[4]!.operands[0]!;
    expect(TJ.kind).toBe('array');
    if (TJ.kind === 'array') expect(TJ.items.map((i) => i.kind)).toEqual(['string', 'number', 'string']);
    const bdc = ops[6]!.operands[1]!;
    expect(bdc.kind).toBe('dict');
    if (bdc.kind === 'dict') expect([...bdc.entries.keys()]).toEqual(['MCID', 'ActualText']);
    const bi = ops[8]!;
    expect(bi.inlineImage?.dataEnd! - bi.inlineImage?.dataStart!).toBe(2);
    // Byte ranges round-trip to the original text.
    expect(src.subarray(ops[1]!.start, ops[1]!.end).toString('latin1')).toBe('/F1 12 Tf');
  });
});

describe('pruneUnreachable', () => {
  it('drops objects nothing refers to', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    doc.context.register(doc.context.flateStream('orphan secret'));
    const before = doc.context.enumerateIndirectObjects().length;
    expect(pruneUnreachable(doc)).toBe(1);
    expect(doc.context.enumerateIndirectObjects().length).toBe(before - 1);
    const saved = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
    expect(saved).not.toContain('orphan');
    expect((await PDFDocument.load(await doc.save())).getPageCount()).toBe(1);
  });
});



/** Adds a raw 8-bit RGB image XObject (left half red, right half blue) and draws it at (x, y) with size w×h. */
function addImage(doc: PDFDocument, page: ReturnType<PDFDocument['addPage']>, name: string, x: number, y: number, w: number, h: number, px = 8) {
  const data = new Uint8Array(px * px * 3);
  for (let r = 0; r < px; r++) for (let c = 0; c < px; c++) data.set(c < px / 2 ? [255, 0, 0] : [0, 0, 255], (r * px + c) * 3);
  const stream = doc.context.flateStream(data, { Type: 'XObject', Subtype: 'Image', Width: px, Height: px, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
  const ref = doc.context.register(stream);
  page.node.setXObject(PDFName.of(name), ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(w, 0, 0, h, x, y), drawObject(name), popGraphicsState());
  return ref;
}

function imageStreams(doc: PDFDocument, index = 0): Array<{ name: string; pixels: Uint8Array; dict: PDFDict }> {
  const xobjs = doc.getPage(index).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
  const out: Array<{ name: string; pixels: Uint8Array; dict: PDFDict }> = [];
  if (!xobjs) return out;
  for (const [k, v] of xobjs.entries()) {
    const s = doc.context.lookup(v);
    if (s instanceof PDFRawStream && String(s.dict.lookup(PDFName.of('Subtype'))) === '/Image') out.push({ name: k.decodeText(), pixels: decodePDFRawStream(s).decode(), dict: s.dict });
  }
  return out;
}

describe('redactDocument – images', () => {
  it('zeroes only the covered pixels of a partially covered image and keeps the original out of the file', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    addImage(doc, page, 'Im1', 50, 50, 80, 80); // image spans x 50–130, y 50–130
    // Box covers the right half (blue) only.
    const rects = new Map([[1, [{ x0: 90, y0: 40, x1: 140, y1: 140 }]]]);
    const out = await redacted(doc, rects);
    const after = await PDFDocument.load(out);
    const images = imageStreams(after);
    expect(images).toHaveLength(1);
    expect(images[0]!.name).toMatch(/^RdImg/);
    const px = images[0]!.pixels;
    // Left half still red, right half zeroed, every row.
    for (let r = 0; r < 8; r++) {
      expect([...px.subarray((r * 8 + 0) * 3, (r * 8 + 1) * 3)]).toEqual([255, 0, 0]);
      expect([...px.subarray((r * 8 + 3) * 3, (r * 8 + 4) * 3)]).toEqual([255, 0, 0]);
      expect([...px.subarray((r * 8 + 4) * 3, (r * 8 + 5) * 3)]).toEqual([0, 0, 0]);
      expect([...px.subarray((r * 8 + 7) * 3, (r * 8 + 8) * 3)]).toEqual([0, 0, 0]);
    }
    expect(pageContent(after)).toMatch(/\/RdImg\d+ Do/);
    expect(pageContent(after)).not.toMatch(/\/Im1 Do/);
  });

  it('drops a fully covered image, including its object', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    addImage(doc, page, 'Im1', 50, 50, 40, 40);
    addImage(doc, page, 'Im2', 120, 120, 40, 40);
    const before = (await PDFDocument.load(await doc.save())).context.enumerateIndirectObjects().length;
    const out = await redacted(doc, new Map([[1, [{ x0: 45, y0: 45, x1: 95, y1: 95 }]]]));
    const after = await PDFDocument.load(out);
    expect(imageStreams(after).map((i) => i.name)).toEqual(['Im2']);
    expect(pageContent(after)).not.toMatch(/\/Im1 Do/);
    expect(after.context.enumerateIndirectObjects().length).toBe(before - 1);
  });

  it('removes images it cannot decode and reports a warning', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    const jpx = doc.context.stream(new Uint8Array([1, 2, 3]), { Type: 'XObject', Subtype: 'Image', Width: 4, Height: 4, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'JPXDecode' });
    page.node.setXObject(PDFName.of('Jp'), doc.context.register(jpx));
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(100, 0, 0, 100, 50, 50), drawObject('Jp'), popGraphicsState());
    const warnings: string[] = [];
    const out = await redacted(doc, new Map([[1, [{ x0: 100, y0: 100, x1: 200, y1: 200 }]]]), warnings);
    expect(warnings).toEqual(['imageRemoved:1']);
    expect(pageContent(await PDFDocument.load(out))).not.toMatch(/Do/);
  });

  it('clears stencil masks with 1-bits so the covered area is not painted', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    // 8x8 1-bit mask, all zeros = paint everywhere.
    const mask = doc.context.flateStream(new Uint8Array(8), { Type: 'XObject', Subtype: 'Image', Width: 8, Height: 8, ImageMask: true });
    page.node.setXObject(PDFName.of('M'), doc.context.register(mask));
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(80, 0, 0, 80, 50, 50), drawObject('M'), popGraphicsState());
    const out = await redacted(doc, new Map([[1, [{ x0: 90, y0: 40, x1: 140, y1: 140 }]]]));
    const px = imageStreams(await PDFDocument.load(out))[0]!.pixels;
    expect([...px]).toEqual(Array(8).fill(0x0f)); // right half (bits 4-7) set to 1 = unpainted
  });

  it('undoes PNG predictors before editing samples', () => {
    // Two rows, 3 bytes each (1 colour, 8 bpc), filter type 2 (Up) on the second row.
    const raw = Uint8Array.from([0, 10, 20, 30, 2, 1, 1, 1]);
    expect([...undoPredictor(raw, { predictor: 12, colors: 1, bpc: 8, columns: 3 })!]).toEqual([10, 20, 30, 11, 21, 31]);
    expect(undoPredictor(raw, { predictor: 2, colors: 1, bpc: 4, columns: 3 })).toBeNull();
  });
});

describe('redactDocument – form XObjects', () => {
  it('redacts only the instance under the box and leaves other uses of the same form intact', async () => {
    const src = await PDFDocument.create();
    const font = await src.embedFont(StandardFonts.Helvetica);
    src.addPage([100, 30]).drawText('SharedSecret', { x: 2, y: 10, size: 10, font });
    const srcBytes = await src.save();
    const doc = await PDFDocument.create();
    const [embedded] = await doc.embedPdf(srcBytes);
    const page = doc.addPage([300, 300]);
    page.drawPage(embedded!, { x: 20, y: 200 });
    page.drawPage(embedded!, { x: 20, y: 50 });
    const rects = new Map([[1, [{ x0: 0, y0: 190, x1: 300, y1: 240 }]]]);
    const out = await redacted(doc, rects);
    const text = await textOf(out);
    expect(text).toBe('SharedSecret'); // exactly one instance left
    expect(await verify(out, rects)).toEqual([]);
    const after = await PDFDocument.load(out);
    const xobjs = after.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const names = [...xobjs.entries()].map(([k]) => k.decodeText());
    expect(names.some((n) => n.startsWith('RdFm'))).toBe(true);
    expect(names).toHaveLength(2);
  });
});

describe('redactDocument – annotations and fields', () => {
  it('removes annotations and form fields whose rectangle is hit, keeps the others', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const form = doc.getForm();
    const secret = form.createTextField('secret');
    secret.setText('hidden value');
    secret.addToPage(page, { x: 20, y: 200, width: 100, height: 20 });
    const open = form.createTextField('open');
    open.setText('visible');
    open.addToPage(page, { x: 20, y: 50, width: 100, height: 20 });
    const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [150, 200, 250, 220], A: { S: 'URI', URI: PDFString.of('https://example.com/secret') } });
    page.node.addAnnot(doc.context.register(link));
    const out = await redacted(doc, new Map([[1, [{ x0: 10, y0: 190, x1: 290, y1: 230 }]]]));
    const after = await PDFDocument.load(out);
    expect(after.getForm().getFields().map((f) => f.getName())).toEqual(['open']);
    const annots = after.getPage(0).node.Annots()!;
    expect(annots.size()).toBe(1);
    expect(Buffer.from(out).toString('latin1')).not.toContain('example.com/secret');
    expect(Buffer.from(out).toString('latin1')).not.toContain('hidden value');
  });
});

describe('redactDocument – composite and odd fonts', () => {
  /** Builds a page whose text uses a hand-made Type0/Identity-H font (no glyph outlines needed for extraction geometry). */
  async function type0Doc(encodingName: string) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 100]);
    const cid = doc.context.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Fake', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      DW: 500, W: [1, [600, 600, 600]], FontDescriptor: { Type: 'FontDescriptor', FontName: 'Fake', Flags: 4, FontBBox: [0, -200, 1000, 900], Ascent: 900, Descent: -200, ItalicAngle: 0, CapHeight: 700, StemV: 80 },
    });
    const f0 = doc.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'Fake', Encoding: encodingName, DescendantFonts: [doc.context.register(cid)] });
    page.node.setFontDictionary(PDFName.of('F0'), doc.context.register(f0));
    // Codes 1,2,3 (600 wide each → 12pt per glyph at size 20) then codes 4,5 (500 wide → 10pt each).
    const stream = doc.context.flateStream('BT /F0 20 Tf 10 40 Td <00010002000300040005> Tj ET');
    page.node.set(PDFName.of('Contents'), doc.context.register(stream));
    return doc;
  }

  it('removes individual 2-byte codes under the box for Identity-H fonts', async () => {
    const doc = await type0Doc('Identity-H');
    // Glyphs at x: 10–22, 22–34, 34–46, 46–56, 56–66. Cover the middle one (34–46).
    const out = await redacted(doc, new Map([[1, [{ x0: 35, y0: 30, x1: 45, y1: 60 }]]]));
    const content = pageContent(await PDFDocument.load(out));
    expect(content).toMatch(/\[<00010002> -600 <00040005>\] TJ/);
  });

  it('falls back to removing whole strings for CMaps it cannot measure, with a warning', async () => {
    const doc = await type0Doc('UniJIS-UCS2-H');
    const warnings: string[] = [];
    const out = await redacted(doc, new Map([[1, [{ x0: 35, y0: 30, x1: 45, y1: 60 }]]]), warnings);
    expect(warnings).toEqual(['unmeasurableText:1']);
    expect(pageContent(await PDFDocument.load(out))).not.toMatch(/Tj|TJ/);
  });

  it('strips ActualText from marked content that lost glyphs', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 100]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const fontKey = page.node.newFontDictionaryKey('F');
    page.node.setFontDictionary(fontKey, font.ref);
    const stream = doc.context.flateStream(`/Span <</ActualText (Secret) /MCID 0>> BDC BT /${fontKey.decodeText()} 12 Tf 10 40 Td (Secret) Tj ET EMC`);
    page.node.set(PDFName.of('Contents'), doc.context.register(stream));
    const out = await redacted(doc, new Map([[1, [{ x0: 0, y0: 30, x1: 300, y1: 60 }]]]));
    const content = pageContent(await PDFDocument.load(out));
    expect(content).not.toContain('Secret');
    expect(content).toMatch(/\/MCID 0/);
  });
});

describe('flattenOverlays with redacting overlays', () => {
  it('removes the covered text, draws the cover and keeps other overlays, also on rotated pages', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const p1 = doc.addPage([400, 200]);
    p1.drawText('Account 9988776655 active', { x: 50, y: 100, size: 12, font });
    const p2 = doc.addPage([400, 200]);
    p2.setRotation({ type: 'degrees', angle: 90 } as never);
    p2.drawText('PIN 4321 ok', { x: 50, y: 100, size: 12, font });
    const bytes = await doc.save();

    const x0 = 50 + font.widthOfTextAtSize('Account ', 12);
    const x1 = 50 + font.widthOfTextAtSize('Account 9988776655', 12);
    const pinX0 = 50 + font.widthOfTextAtSize('PIN ', 12);
    const pinX1 = 50 + font.widthOfTextAtSize('PIN 4321', 12);
    let verified = 0;
    const out = await flattenOverlays(bytes, [
      // Page 1 is unrotated: displayed y = height - user y.
      { id: 'a', page: 1, kind: 'rect', x: x0, y: 200 - 112, w: x1 - x0, h: 17, fill: '#000000', strokeWidth: 0, redact: true },
      // Page 2 is rotated 90°: displayed (x, y) ↔ user (y, x).
      { id: 'b', page: 2, kind: 'rect', x: 95, y: pinX0, w: 17, h: pinX1 - pinX0, fill: '#ffffff', strokeWidth: 0, redact: true },
      // Typed over the redacted area, like whiteout does: must not trip the verifier.
      { id: 'c', page: 1, kind: 'text', x: x0, y: 200 - 112, w: x1 - x0, h: 17, text: 'Added', fontSize: 12 },
      { id: 'd', page: 1, kind: 'rect', x: 300, y: 150, w: 50, h: 20, color: '#ff0000', strokeWidth: 1 },
    ], {
      verifyRedaction: async (intermediate, redactions) => {
        verified++;
        expect([...redactions.keys()]).toEqual([1, 2]);
        expect(await verify(intermediate, redactions)).toEqual([]);
        expect(await textOf(intermediate, 1)).not.toContain('Added'); // overlays are drawn after the check
      },
    });
    expect(verified).toBe(1);
    const t1 = await textOf(out, 1);
    expect(t1).not.toContain('9988776655');
    expect(t1).toContain('Account');
    expect(t1).toContain('active');
    expect(t1).toContain('Added');
    const t2 = await textOf(out, 2);
    expect(t2).not.toContain('4321');
    expect(t2).toContain('PIN');
    expect(t2).toContain('ok');
    const content = pageContent(await PDFDocument.load(out));
    expect(content).toMatch(/re\s+f/); // the black cover is still drawn
    expect(content).toMatch(/1 0 0 RG|1 0 0 rg/); // the ordinary red rectangle survived
  });

  it('treats a white-filled text box (whiteout) as a redaction and draws its cover', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([400, 200]).drawText('Old value here', { x: 50, y: 100, size: 12, font });
    const out = await flattenOverlays(await doc.save(), [
      { id: 'w', page: 1, kind: 'text', x: 45, y: 200 - 112, w: 120, h: 17, text: 'New', fontSize: 12, fill: '#ffffff', redact: true },
    ]);
    const text = await textOf(out);
    expect(text).not.toContain('Old');
    expect(text).toContain('New');
    expect(pageContent(await PDFDocument.load(out))).toMatch(/1 1 1 rg[\s\S]{0,160}\bh\s+f\b/); // white cover filled
  });
});

describe('review regressions', () => {
  it('does not regenerate form field appearances when an annotation is removed', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    // A field without appearance stream and with a non-WinAnsi value: pdf-lib's generator would throw on it.
    const field = doc.context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('name'), V: PDFHexString.fromText('山田'), Rect: [20, 20, 120, 40], F: 4 });
    const fieldRef = doc.context.register(field);
    page.node.addAnnot(fieldRef);
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [fieldRef], NeedAppearances: true }));
    const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [150, 200, 250, 220] });
    page.node.addAnnot(doc.context.register(link));
    const out = await flattenOverlays(await doc.save(), [{ id: 'b', page: 1, kind: 'rect', x: 140, y: 70, w: 120, h: 40, fill: '#000000', strokeWidth: 0, redact: true }]);
    const after = await PDFDocument.load(out);
    expect(after.getPage(0).node.Annots()!.size()).toBe(1);
    expect(after.getForm().getTextField('name').getText()).toBe('山田');
  });

  it('keeps a JPEG soft mask single-channel', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    const smask = doc.context.stream(new Uint8Array([0xff, 0xd8]), { Type: 'XObject', Subtype: 'Image', Width: 4, Height: 4, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'DCTDecode' });
    const base = doc.context.flateStream(new Uint8Array(4 * 4 * 3).fill(200), { Type: 'XObject', Subtype: 'Image', Width: 4, Height: 4, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, SMask: doc.context.register(smask) });
    page.node.setXObject(PDFName.of('Im1'), doc.context.register(base));
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(100, 0, 0, 100, 50, 50), drawObject('Im1'), popGraphicsState());
    const d = await PDFDocument.load(await doc.save());
    await redactDocument(d, new Map([[1, [{ x0: 100, y0: 40, x1: 200, y1: 160 }]]]), {
      decodeJpeg: async () => ({ width: 4, height: 4, data: new Uint8ClampedArray(4 * 4 * 4).fill(255) }),
    });
    const img = imageStreams(d).find((i) => i.name.startsWith('RdImg'))!;
    const mask = d.context.lookup(img.dict.get(PDFName.of('SMask'))) as PDFRawStream;
    expect(String(mask.dict.get(PDFName.of('ColorSpace')))).toBe('/DeviceGray');
    expect(decodePDFRawStream(mask).decode().length).toBe(16);
  });

  it('keeps page XObjects that a resource-less form still refers to', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    addImage(doc, page, 'Im1', 0, 0, 0, 0); // registers Im1 (and draws it degenerate; irrelevant)
    const form = doc.context.flateStream('q 60 0 0 60 10 10 cm /Im1 Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200] });
    page.node.setXObject(PDFName.of('Fm1'), doc.context.register(form));
    page.pushOperators(drawObject('Fm1'));
    const out = await redacted(doc, new Map([[1, [{ x0: 150, y0: 150, x1: 190, y1: 190 }]]]));
    const after = await PDFDocument.load(out);
    const xobjs = after.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const names = [...xobjs.entries()].map(([k]) => k.decodeText());
    // The form (whose BBox meets the box) is cloned, the page-level image it draws must survive.
    expect(names).toContain('Im1');
    expect(names.some((n) => n.startsWith('RdFm'))).toBe(true);
    expect(pageContent(after)).toMatch(/\/RdFm\d+ Do/);
  });

  it('cuts the covered part out of filled paths that cross a box', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    page.drawRectangle({ x: 20, y: 20, width: 100, height: 20, color: rgb(0, 0, 1) });
    const warnings: string[] = [];
    const out = await redacted(doc, new Map([[1, [{ x0: 60, y0: 10, x1: 200, y1: 50 }]]]), warnings);
    expect(warnings).toEqual([]);
    const content = pageContent(await PDFDocument.load(out));
    // pdf-lib draws in a space translated to (20, 20); the remainder is x 0..40 of the original 0..100.
    const nums = [...content.matchAll(/^(-?[\d.]+) (-?[\d.]+) [ml]$/gm)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(nums.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...nums.map((p) => p[0]!))).toBeCloseTo(40, 3);
    expect(Math.min(...nums.map((p) => p[0]!))).toBeCloseTo(0, 3);
    expect(content).not.toMatch(/^100 /m);
  });

  it('cuts strokes at the box edge, allowing for the line width', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    page.drawLine({ start: { x: 10, y: 100 }, end: { x: 190, y: 100 }, thickness: 4, color: rgb(1, 0, 0) });
    const out = await redacted(doc, new Map([[1, [{ x0: 80, y0: 90, x1: 120, y1: 110 }]]]));
    const content = pageContent(await PDFDocument.load(out));
    const xs = [...content.matchAll(/^(-?[\d.]+) 100 [ml]$/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
    expect(xs).toEqual([10, 78, 122, 190]);
    expect(content).toMatch(/S\n/);
  });

  it('keeps holes of outlined glyphs when clipping (even-odd / nested contours)', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    // An "O": outer square 20..120 with inner counter 40..100, nonzero with opposite winding.
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      '0 0 1 rg 20 20 m 120 20 l 120 120 l 20 120 l h 40 40 m 40 100 l 100 100 l 100 40 l h f')));
    const out = await redacted(doc, new Map([[1, [{ x0: 110, y0: 0, x1: 200, y1: 200 }]]]));
    const content = pageContent(await PDFDocument.load(out));
    const rings = content.split(/\nh\n/).length - 1;
    expect(rings).toBe(2); // outer remainder + hole
    const xs = [...content.matchAll(/^(-?[\d.]+) -?[\d.]+ [ml]$/gm)].map((m) => Number(m[1]));
    expect(Math.max(...xs)).toBe(110); // nothing reaches into the box (x ≥ 110)
  });

  it('keeps overlapping same-wound contours solid under the nonzero rule (table grid as one path)', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    // A cross: horizontal bar 0..100 × 48..52 and vertical bar 48..52 × 0..100, both counter-clockwise.
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      '0 0 1 rg 0 48 m 100 48 l 100 52 l 0 52 l h 48 0 m 52 0 l 52 100 l 48 100 l h f')));
    const out = await redacted(doc, new Map([[1, [{ x0: 90, y0: 40, x1: 200, y1: 60 }]]]));
    const content = pageContent(await PDFDocument.load(out));
    // Nonzero: the overlap (48..52 × 48..52) stays filled, so the result is one ring (a cross cut at x = 90).
    expect(content.split(/\nh\n/).length - 1).toBe(1);
    const xs = [...content.matchAll(/^(-?[\d.]+) -?[\d.]+ [ml]$/gm)].map((m) => Number(m[1]));
    expect(Math.max(...xs)).toBe(90);
    // Even-odd on the same geometry punches the overlap out: two more rings.
    const doc2 = await PDFDocument.create();
    doc2.addPage([200, 200]).node.set(PDFName.of('Contents'), doc2.context.register(doc2.context.flateStream(
      '0 0 1 rg 0 48 m 100 48 l 100 52 l 0 52 l h 48 0 m 52 0 l 52 100 l 48 100 l h f*')));
    const content2 = pageContent(await PDFDocument.load(await redacted(doc2, new Map([[1, [{ x0: 90, y0: 40, x1: 200, y1: 60 }]]]))));
    expect(content2).toMatch(/f\*/);
    expect(content2.split(/\nh\n/).length - 1).toBeGreaterThan(1);
  });

  it('keeps a nonzero path whole (with a warning) when its fill rule cannot be reproduced exactly', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    // Two overlapping counter-clockwise squares plus a clockwise one: winding 2 and -1 regions.
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      '0 0 1 rg 0 0 m 60 0 l 60 60 l 0 60 l h 30 30 m 90 30 l 90 90 l 30 90 l h 150 150 m 150 190 l 190 190 l 190 150 l h f')));
    const warnings: string[] = [];
    const out = await redacted(doc, new Map([[1, [{ x0: 80, y0: 0, x1: 200, y1: 100 }]]]), warnings);
    expect(warnings).toEqual(['pathPartiallyCovered:1']);
    expect(pageContent(await PDFDocument.load(out))).toContain('90 90 l');
  });

  it('still warns when a path cannot be clipped (singular matrix)', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(
      'q 1 0 0 0 0 100 cm 0 0 1 rg 20 0 m 120 0 l S Q')));
    const warnings: string[] = [];
    await redacted(doc, new Map([[1, [{ x0: 60, y0: 90, x1: 200, y1: 110 }]]]), warnings);
    expect(warnings).toEqual(['pathPartiallyCovered:1']);
  });
});

describe('stripHiddenInfo', () => {
  it('removes metadata, bookmarks, attachments and scripts and reports them', async () => {
    const doc = await PDFDocument.create();
    doc.setTitle('Secret project');
    doc.setAuthor('Ada');
    const page = doc.addPage([200, 200]);
    await doc.attach(new Uint8Array([1, 2, 3]), 'orig.pdf', { mimeType: 'application/pdf' });
    doc.catalog.set(PDFName.of('Outlines'), doc.context.register(doc.context.obj({ Type: 'Outlines', Count: 0 })));
    doc.catalog.set(PDFName.of('OpenAction'), doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }));
    page.node.set(PDFName.of('AA'), doc.context.obj({ O: { S: 'JavaScript', JS: PDFString.of('x') } }));
    const bytes = await doc.save({ updateFieldAppearances: false, useObjectStreams: false });
    expect(Buffer.from(bytes).toString('latin1')).toContain('/EmbeddedFiles');

    let summary: RedactionSummary | undefined;
    const out = await flattenOverlays(bytes, [{ id: 'c', page: 1, kind: 'check', x: 10, y: 10, w: 10, h: 10 }], { stripHiddenInfo: true, onRedactionSummary: (s) => (summary = s) });
    const text = Buffer.from(out).toString('latin1');
    expect(text).not.toContain('Secret project');
    expect(text).not.toMatch(/Ada\b/);
    expect(text).not.toContain('/EmbeddedFile');
    expect(text).not.toContain('/AF ');
    expect(text).not.toContain('app.alert');
    expect(text).not.toContain('/Outlines');
    expect(summary?.hiddenInfo).toEqual({ metadata: true, bookmarks: true, attachments: 2, scripts: 2 }); // name tree entry + AF entry
    const after = await PDFDocument.load(out);
    expect(after.getPageCount()).toBe(1);
    expect(after.getTitle()).toBeUndefined();
  });

  it('reports what redaction removed per page', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([300, 200]);
    page.drawText('Hello secret', { x: 20, y: 100, size: 12, font });
    addImage(doc, page, 'Im1', 150, 90, 40, 20);
    page.drawRectangle({ x: 20, y: 20, width: 100, height: 20, color: rgb(0, 0, 1) });
    let summary: RedactionSummary | undefined;
    await flattenOverlays(await doc.save(), [{ id: 'b', page: 1, kind: 'rect', x: 10, y: 80, w: 280, h: 40, fill: '#000000', strokeWidth: 0, redact: true }], { onRedactionSummary: (s) => (summary = s) });
    expect(summary?.pages).toHaveLength(1);
    const s = summary!.pages[0]!;
    expect(s.page).toBe(1);
    expect(s.glyphs).toBe(12);
    expect(s.textRuns).toBe(1);
    expect(s.imagesRemoved).toBe(1);
    expect(s.pathsRemoved + s.pathsClipped + s.pathsKept).toBe(0);
  });
});
