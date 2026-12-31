import { readFile } from 'node:fs/promises';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { loadDocFont, parseToUnicode } from '../src/pdf/doc-font';
import { flattenOverlays, type FlattenOptions, type TextFallback } from '../src/pdf/edit';
import { bundledFontPath, classifyFontName } from '../src/shared/fonts';
import type { Overlay } from '../src/shared/types';

async function textOf(bytes: Uint8Array): Promise<string> {
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
  try {
    const { items } = await (await pdf.getPage(1)).getTextContent();
    return items.map((i) => ('str' in i ? i.str : '')).join('');
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function pageContent(doc: PDFDocument): string {
  const contents = doc.getPage(0).node.Contents();
  const parts: string[] = [];
  const push = (o: unknown) => {
    const s = doc.context.lookup(o as never);
    if (s instanceof PDFRawStream) parts.push(Buffer.from(decodePDFRawStream(s).decode()).toString('latin1'));
  };
  if (contents instanceof PDFArray) for (let i = 0; i < contents.size(); i++) push(contents.get(i));
  else push(contents);
  return parts.join('\n');
}

function fontDicts(doc: PDFDocument): Array<[string, PDFDict]> {
  const fonts = doc.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
  return [...fonts.entries()].map(([k, v]) => [k.decodeText(), doc.context.lookup(v) as PDFDict]);
}

const loadFont: FlattenOptions['loadFont'] = async (family, bold, italic) => new Uint8Array(await readFile(`public/${bundledFontPath(family, bold, italic)}`));

/** A page using a hand-made Type0 font whose ToUnicode covers only `chars` (codes 1..n); optionally a sibling subset. */
async function type0Doc(chars: string, text: string, sibling?: { chars: string; firstCode: number }) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 100]);
  const makeFont = (available: string, firstCode: number) => {
    const bfchars = [...available].map((c, i) => `<${(firstCode + i).toString(16).padStart(4, '0')}> <${c.charCodeAt(0).toString(16).padStart(4, '0')}>`).join('\n');
    const toUnicode = doc.context.flateStream(`begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange ${available.length} beginbfchar\n${bfchars}\nendbfchar endcmap`);
    const cid = doc.context.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'ABCDEF+FakeSans', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      DW: 600, FontDescriptor: { Type: 'FontDescriptor', FontName: 'ABCDEF+FakeSans', Flags: 32, FontBBox: [0, -200, 1000, 900], Ascent: 900, Descent: -200, ItalicAngle: 0, CapHeight: 700, StemV: 80 },
    });
    return doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'ABCDEF+FakeSans', Encoding: 'Identity-H', DescendantFonts: [doc.context.register(cid)], ToUnicode: doc.context.register(toUnicode) }));
  };
  page.node.setFontDictionary(PDFName.of('F0'), makeFont(chars, 1));
  if (sibling) page.node.setFontDictionary(PDFName.of('F1'), makeFont(sibling.chars, sibling.firstCode));
  const codes = [...text].map((c) => (chars.indexOf(c) + 1).toString(16).padStart(4, '0')).join('');
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(`BT /F0 20 Tf 10 40 Td <${codes}> Tj ET`)));
  return doc.save();
}

const whiteout = (text: string, extra: Partial<Overlay> = {}): Overlay => ({
  id: 'w', page: 1, kind: 'text', x: 5, y: 100 - 40 - 20, w: 200, h: 26, text, fontSize: 20, fill: '#ffffff', redact: true, fontFamily: 'document',
  docFont: { standard: 'helvetica', twin: 'liberation-sans', bold: false, italic: false },
  ...extra,
});

describe('parseToUnicode', () => {
  it('handles bfchar, bfrange with a base and bfrange with an array', () => {
    const cmap = Buffer.from('1 beginbfchar <01> <0041> endbfchar 2 beginbfrange <0010> <0012> <0061> <0020> <0021> [<00E9> <0066006C>] endbfrange');
    const map = parseToUnicode(new Uint8Array(cmap));
    expect([...map.get('A')!]).toEqual([0x01]);
    expect([...map.get('a')!]).toEqual([0x00, 0x10]);
    expect([...map.get('c')!]).toEqual([0x00, 0x12]);
    expect([...map.get('é')!]).toEqual([0x00, 0x20]);
    expect([...map.get('fl')!]).toEqual([0x00, 0x21]);
    expect(map.has('d')).toBe(false);
  });
});

describe('loadDocFont', () => {
  it("maps characters through a simple font's encoding when there is no ToUnicode", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.TimesRomanBold);
    doc.addPage().drawText('x', { font });
    const reloaded = await PDFDocument.load(await doc.save());
    const dict = fontDicts(reloaded)[0]![1];
    const df = loadDocFont(dict, null, reloaded.context)!;
    expect(df.baseFont).toBe('Times-Bold');
    expect([...df.encode('A')!]).toEqual([65]);
    expect([...df.encode('é')!]).toEqual([233]); // WinAnsi
    expect(df.encode('Ω')).toBeNull();
    expect(df.widthOf(df.encode('A')!)).toBe(722);
  });
});

describe('whiteout text in the document font', () => {
  it("reuses the page's own font resource for a standard font", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([300, 100]).drawText('Old 123', { x: 10, y: 40, size: 20, font });
    const out = await flattenOverlays(await doc.save(), [whiteout('New 456')]);
    const after = await PDFDocument.load(out);
    expect(fontDicts(after)).toHaveLength(1); // no second font added
    expect(await textOf(out)).toBe('New 456');
    expect(pageContent(after)).toMatch(/\/Helvetica-\d+ 20 Tf\s+<4e657720343536>\s*Tj/i);
  });

  it('encodes through ToUnicode for an embedded subset and falls back per glyph, reporting it', async () => {
    const src = await type0Doc('ABCDE', 'ABC');
    const fallbacks: TextFallback[] = [];
    const out = await flattenOverlays(src, [whiteout('BADZE')], { loadFont, onTextFallback: (f) => fallbacks.push(f) });
    const after = await PDFDocument.load(out);
    const content = pageContent(after);
    // B A D in the document font (codes 2 1 4), Z in the twin, E back in the document font (code 5).
    expect(content).toMatch(/\/F0 20 Tf\s+<000200010004>\s*Tj\s+\/F[-\w]+ 20 Tf\s+<[0-9a-f]+>\s*Tj\s+\/F0 20 Tf\s+<0005>\s*Tj/i);
    expect(fallbacks).toEqual([{ page: 1, chars: 'Z', usedFont: 'Liberation Sans' }]);
    const fonts = fontDicts(after);
    expect(fonts.map(([n]) => n)).toContain('F0');
    const twin = fonts.filter(([n]) => n !== 'F0');
    expect(twin).toHaveLength(1);
    expect(String(twin[0]![1].lookup(PDFName.of('BaseFont')))).toContain('LiberationSans');
  });

  it('borrows a glyph from another subset of the same font before using a stand-in', async () => {
    const src = await type0Doc('ABC', 'ABC', { chars: 'XYZ', firstCode: 0x30 });
    const fallbacks: TextFallback[] = [];
    const out = await flattenOverlays(src, [whiteout('AZ')], { loadFont, onTextFallback: (f) => fallbacks.push(f) });
    const content = pageContent(await PDFDocument.load(out));
    expect(content).toMatch(/\/F0 20 Tf\s+<0001>\s*Tj\s+\/F1 20 Tf\s+<0032>\s*Tj/);
    expect(fallbacks).toEqual([]); // same font program: nothing visible to report
  });

  it('falls back to the standard font when no document font is known', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 100]);
    const out = await flattenOverlays(await doc.save(), [whiteout('Plain')]);
    expect(await textOf(out)).toBe('Plain');
    expect(fontDicts(await PDFDocument.load(out))).toHaveLength(1);
  });
});

describe('bundled fonts', () => {
  it('embeds a subset of the bundled twin when chosen explicitly', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 100]);
    const out = await flattenOverlays(
      await doc.save(),
      [{ id: 't', page: 1, kind: 'text', x: 10, y: 10, w: 200, h: 30, text: 'Calibri-like €', fontSize: 14, fontFamily: 'carlito', bold: true }],
      { loadFont },
    );
    const after = await PDFDocument.load(out);
    const bases = fontDicts(after).map(([, d]) => String(d.lookup(PDFName.of('BaseFont'))));
    expect(bases.some((n) => /Carlito-Bold/.test(n))).toBe(true);
    expect(await textOf(out)).toBe('Calibri-like €');
    expect(out.length).toBeLessThan(60_000); // subsetted, not the whole 87 kB face
  });

  it('classifies PDF font names', () => {
    expect(classifyFontName('ABCDEF+Calibri-Bold')).toMatchObject({ twin: 'carlito', standard: 'helvetica', bold: true, italic: false });
    expect(classifyFontName('TimesNewRomanPS-ItalicMT')).toMatchObject({ twin: 'liberation-serif', standard: 'times', italic: true });
    expect(classifyFontName('ArialNarrow')).toMatchObject({ twin: null, standard: 'helvetica' });
    expect(classifyFontName('Garamond', 2)).toMatchObject({ twin: null, standard: 'times' });
    expect(classifyFontName('Consolas')).toMatchObject({ standard: 'courier' });
  });
});

describe('review regressions', () => {
  it('treats characters a bundled font lacks as missing (falls through, never .notdef)', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 100]);
    let rasterized = false;
    const out = await flattenOverlays(
      await doc.save(),
      [{ id: 't', page: 1, kind: 'text', x: 10, y: 10, w: 200, h: 30, text: 'abc 山', fontSize: 14, fontFamily: 'carlito' }],
      { loadFont, rasterizeText: async () => { rasterized = true; return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='; } },
    );
    expect(rasterized).toBe(true);
    expect(await textOf(out)).not.toContain('abc');
  });

  it('normalises 2-byte ToUnicode codes of simple fonts to one byte', async () => {
    const doc = await PDFDocument.create();
    const toUnicode = doc.context.flateStream('1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0041> <0041> <0042> <0042> endbfchar');
    const dict = doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding', ToUnicode: doc.context.register(toUnicode) });
    const df = loadDocFont(dict, null, doc.context)!;
    expect([...df.encode('A')!]).toEqual([0x41]);
    expect([...df.encode('B')!]).toEqual([0x42]);
  });
});
