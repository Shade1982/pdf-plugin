import { PDFDocument, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { hasEdits, readEdits, sanitizeOverlay } from '../src/pdf/edits-record';
import { flattenOverlays } from '../src/pdf/edit';
import type { Overlay } from '../src/shared/types';

async function textOf(bytes: Uint8Array): Promise<string> {
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
  try {
    const { items } = await (await pdf.getPage(1)).getTextContent();
    // Order-independent: replacement text is a separate text object.
    return items.map((i) => ('str' in i ? i.str.trim() : '')).filter(Boolean).sort().join(' ');
  } finally {
    await pdf.loadingTask.destroy();
  }
}

describe('re-editable saves', () => {
  it('round-trips overlays and a post-redaction base, and re-saving uses the document font again', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([400, 200]).drawText('Salary 123456 EUR', { x: 50, y: 100, size: 12, font });
    const src = await doc.save();
    const x0 = 50 + font.widthOfTextAtSize('Salary ', 12), x1 = 50 + font.widthOfTextAtSize('Salary 123456', 12);
    const overlays: Overlay[] = [
      { id: 'w', page: 1, kind: 'text', x: x0, y: 200 - 112, w: x1 - x0, h: 17, text: '999', fontSize: 12, fill: '#ffffff', redact: true, fontFamily: 'document', docFont: { name: 'Helvetica', css: '"g_d0_f1", sans-serif', twin: 'liberation-sans', standard: 'helvetica', bold: false, italic: false } },
      { id: 's', page: 1, kind: 'check', x: 10, y: 10, w: 12, h: 12, color: '#000000' },
    ];
    const saved = await flattenOverlays(src, overlays, { keepEditable: true });
    expect(hasEdits(saved)).toBe(true);
    expect(hasEdits(src)).toBe(false);
    expect(await textOf(saved)).toBe('999 EUR Salary'); // flattened view is complete

    const record = (await readEdits(saved))!;
    expect(record.overlays.map((o) => o.id)).toEqual(['w', 's']);
    expect(record.overlays[0]!.redact).toBeUndefined(); // redaction is final
    expect(record.overlays[0]!.fill).toBe('#ffffff'); // cover kept
    expect(record.overlays[0]!.docFont?.css).toBe('sans-serif'); // stale pdf.js id dropped
    expect(await textOf(record.base)).toBe('EUR Salary'); // base: redacted, nothing drawn

    // Edit and save again from the base: the whiteout text is still set in the document's Helvetica.
    const again = await flattenOverlays(record.base, record.overlays.map((o) => (o.id === 'w' ? { ...o, text: '777' } : o)), {
      loadFont: async () => {
        throw new Error('twin must not be needed');
      },
    });
    expect(await textOf(again)).toBe('777 EUR Salary');
    const fonts = (await PDFDocument.load(again)).getPage(0).node.Resources()!.toString();
    expect(fonts.match(/\/Font/g)?.length).toBe(1);
    expect(fonts).not.toMatch(/Liberation|F\d+ /);
  });

  it('ignores files without a record or with an unknown version', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const bytes = await doc.save();
    expect(await readEdits(bytes)).toBeNull();
  });

  it('never carries the redacted content inside the embedded base or a later plain save', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([400, 200]).drawText('SECRETWORD', { x: 50, y: 100, size: 12, font });
    doc.setTitle('SECRETTITLE');
    const src = await doc.save();
    const hexOf = (s: string) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
    const utf16HexOf = (s: string) => 'FEFF' + [...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('').toUpperCase();
    const needles = ['SECRETWORD', hexOf('SECRETWORD'), 'SECRETTITLE', hexOf('SECRETTITLE'), utf16HexOf('SECRETTITLE')];
    // Looks inside every object, with streams inflated, so compression cannot hide anything.
    const contains = async (bytes: Uint8Array) => {
      const d = await PDFDocument.load(bytes, { updateMetadata: false });
      const chunks: string[] = [];
      for (const [, obj] of d.context.enumerateIndirectObjects()) {
        chunks.push(obj.toString().toUpperCase());
        if (obj instanceof PDFRawStream) {
          try {
            chunks.push(Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1').toUpperCase());
          } catch {
            chunks.push(Buffer.from(obj.contents).toString('latin1').toUpperCase());
          }
        }
      }
      const all = chunks.join('\n');
      return needles.some((n) => all.includes(n));
    };
    expect(await contains(src)).toBe(true);
    const ov: Overlay[] = [{ id: 'b', page: 1, kind: 'rect', x: 40, y: 200 - 115, w: 200, h: 25, fill: '#000000', redact: true }];
    const saved = await flattenOverlays(src, ov, { keepEditable: true, stripHiddenInfo: true });
    expect(await contains(saved)).toBe(false);
    const record = (await readEdits(saved))!;
    expect(await contains(record.base)).toBe(false);
    const plain = await flattenOverlays(record.base, record.overlays, { keepEditable: false });
    expect(await contains(plain)).toBe(false);
  });

  it('only restores well-formed overlays from the (untrusted) record', async () => {
    const samples: unknown[] = [
      { id: 'ok', page: 1, kind: 'text', x: 1, y: 2, w: 30, h: 10, text: 'hi', fill: '#fff', color: '#123456', fontFamily: 'document', docFont: { twin: null, standard: 'times', bold: true, italic: false, css: '"Arial", sans-serif' } },
      { id: 'img', page: 1, kind: 'image', x: 0, y: 0, w: 1, h: 1, dataUrl: 'https://example.invalid/beacon.png' },
      { id: 'css', page: 1, kind: 'rect', x: 0, y: 0, w: 1, h: 1, fill: 'url(https://example.invalid/x)', color: 'red; background: url(x)' },
      { id: 'font', page: 1, kind: 'text', x: 0, y: 0, w: 1, h: 1, fontFamily: 'Comic Sans', docFont: { twin: 'nope', standard: 'helvetica', css: 'url(x)' }, opacity: 7, redact: true },
      { id: 'kind', page: 1, kind: 'script', x: 0, y: 0, w: 1, h: 1 },
      { id: 'nan', page: 1, kind: 'rect', x: 'NaN', y: 0, w: 1, h: 1 },
      'junk',
      null,
    ];
    const out = samples.map(sanitizeOverlay);
    expect(out[0]).toEqual(samples[0]);
    expect(out[1]).toBeNull(); // remote image dropped entirely
    expect(out[2]).toEqual({ id: 'css', page: 1, kind: 'rect', x: 0, y: 0, w: 1, h: 1 });
    expect(out[3]).toEqual({ id: 'font', page: 1, kind: 'text', x: 0, y: 0, w: 1, h: 1 }); // no family, no docFont, no opacity, no redact
    expect(out.slice(4)).toEqual([null, null, null, null]);
    expect(sanitizeOverlay({ id: 'i', page: 2, kind: 'image', x: 0, y: 0, w: 1, h: 1, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' })?.dataUrl).toMatch(/^data:image\/png/);
  });
});

describe('re-saving a file that already carries a record', () => {
  it('replaces the record instead of accumulating copies', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const ov: Overlay[] = [{ id: 'c', page: 1, kind: 'check', x: 10, y: 10, w: 12, h: 12 }];
    const first = await flattenOverlays(await doc.save(), ov, { keepEditable: true });
    // Saved again from the flattened file itself (as another tool, or an old version, would do).
    const second = await flattenOverlays(first, ov, { keepEditable: true });
    const third = await flattenOverlays(second, ov, { keepEditable: true });
    expect(third.length).toBeLessThan(second.length * 1.6); // one embedded base, not a chain of them
    const text = Buffer.from(third).toString('latin1');
    expect(text.match(/\/Type \/PDFStudioEdits/g)?.length).toBe(1);
    // And without keepEditable the old record is dropped entirely.
    const plain = await flattenOverlays(first, ov, { keepEditable: false });
    expect(hasEdits(plain)).toBe(false);
  });
});
