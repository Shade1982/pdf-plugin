import { readFileSync } from 'node:fs';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { embeddingPermission, extractFace, postscriptName } from '../src/shared/sfnt';
import { candidateNames } from '../src/viewer/local-fonts';
import { flattenOverlays, type TextFallback } from '../src/pdf/edit';
import type { Overlay } from '../src/shared/types';

const carlitoBold = new Uint8Array(readFileSync('public/fonts/Carlito-Bold.ttf'));
const carlito = new Uint8Array(readFileSync('public/fonts/Carlito-Regular.ttf'));

/** Builds a TrueType collection from stand-alone fonts (tables copied, not shared). */
function makeCollection(fonts: Uint8Array[]): Uint8Array {
  const dirs = fonts.map((f) => {
    const n = new DataView(f.buffer, f.byteOffset).getUint16(4);
    return { numTables: n, header: f.subarray(0, 12 + n * 16) };
  });
  const headerSize = 12 + fonts.length * 4;
  let size = headerSize + dirs.reduce((s, d) => s + d.header.length, 0);
  const tableData: Array<{ font: number; table: number; bytes: Uint8Array; newOffset: number }> = [];
  fonts.forEach((f, fi) => {
    const v = new DataView(f.buffer, f.byteOffset);
    for (let t = 0; t < dirs[fi]!.numTables; t++) {
      const off = v.getUint32(12 + t * 16 + 8), len = v.getUint32(12 + t * 16 + 12);
      tableData.push({ font: fi, table: t, bytes: f.subarray(off, off + len), newOffset: size });
      size += (len + 3) & ~3;
    }
  });
  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);
  out.set([0x74, 0x74, 0x63, 0x66, 0, 1, 0, 0]);
  ov.setUint32(8, fonts.length);
  let cursor = headerSize;
  dirs.forEach((d, fi) => {
    ov.setUint32(12 + fi * 4, cursor);
    out.set(d.header, cursor);
    for (const td of tableData.filter((x) => x.font === fi)) {
      ov.setUint32(cursor + 12 + td.table * 16 + 8, td.newOffset);
      out.set(td.bytes, td.newOffset);
    }
    cursor += d.header.length;
  });
  return out;
}

describe('sfnt', () => {
  it('reads PostScript names and embedding permissions', () => {
    expect(postscriptName(carlitoBold)).toBe('Carlito-Bold');
    expect(embeddingPermission(carlitoBold)).toEqual({ permission: 'installable', subsetAllowed: true });
    // Forge a restricted-licence flag.
    const restricted = carlito.slice();
    const v = new DataView(restricted.buffer);
    const n = v.getUint16(4);
    for (let t = 0; t < n; t++) {
      const o = 12 + t * 16;
      if (String.fromCharCode(...restricted.subarray(o, o + 4)) === 'OS/2') v.setUint16(v.getUint32(o + 8) + 8, 0x0002);
    }
    expect(embeddingPermission(restricted)?.permission).toBe('restricted');
  });

  it('extracts the requested face from a collection', () => {
    const ttc = makeCollection([carlito, carlitoBold]);
    expect(postscriptName(extractFace(ttc, 'Carlito-Bold')!)).toBe('Carlito-Bold');
    expect(postscriptName(extractFace(ttc, null)!)).toBe('Carlito-Regular');
    expect(extractFace(ttc, 'Nope')).toBeNull();
    expect(extractFace(carlito, 'Carlito-Regular')).toBe(carlito); // plain font passes through
    expect(extractFace(carlito, 'Carlito-Bold')).toBeNull();
  });

  it('proposes PostScript names for PDF font names', () => {
    expect(candidateNames('Calibri-Bold', true, false)).toContain('Calibri-Bold');
    expect(candidateNames('Arial,Bold', true, false)).toEqual(expect.arrayContaining(['Arial-Bold', 'Arial-BoldMT']));
    expect(candidateNames('TimesNewRomanPSMT', false, true)).toContain('TimesNewRomanPS-ItalicMT');
    expect(candidateNames('', false, false)).toEqual([]);
  });
});

describe('installed fonts in the whiteout chain', () => {
  it('uses the installed copy of the document font for missing glyphs, before any twin, without reporting it', async () => {
    // A page whose only "document font" is unusable (no ToUnicode, Type0): the chain starts at installed.
    const doc = await PDFDocument.create();
    doc.addPage([300, 100]);
    const fallbacks: TextFallback[] = [];
    let asked: string | undefined;
    const ov: Overlay = {
      id: 'w', page: 1, kind: 'text', x: 5, y: 40, w: 200, h: 26, text: 'Calibri 9', fontSize: 20, fill: '#ffffff', redact: true, fontFamily: 'document',
      docFont: { name: 'Calibri-Bold', installed: 'Calibri-Bold', standard: 'helvetica', twin: 'liberation-sans', bold: true, italic: false },
    };
    const out = await flattenOverlays(await doc.save(), [ov], {
      loadInstalledFont: async (f) => {
        asked = f.installed;
        return { bytes: carlitoBold, subsetAllowed: true, name: 'Carlito-Bold' }; // stands in for the real Calibri here
      },
      loadFont: async () => {
        throw new Error('twin must not be needed');
      },
      onTextFallback: (f) => fallbacks.push(f),
    });
    expect(asked).toBe('Calibri-Bold');
    const after = await PDFDocument.load(out);
    const fonts = after.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    const bases = [...fonts.entries()].map(([, v]) => String((after.context.lookup(v) as PDFDict).lookup(PDFName.of('BaseFont'))));
    expect(bases.some((b) => /Carlito-Bold/.test(b))).toBe(true);
    expect(fallbacks).toEqual([]);
  });
});
