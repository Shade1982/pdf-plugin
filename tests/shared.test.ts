import { describe, expect, it } from 'vitest';
import { formatDateTime } from '../src/shared/datetime';
import { markdownToHtml } from '../src/shared/markdown';
import { currentLocale, setLanguage, t } from '../src/shared/i18n';
import en from '../src/locales/en.json';
import nl from '../src/locales/nl.json';
import { getBuiltinStamps, resolveStampContent } from '../src/shared/stamps';
import { bytesToDataUrl, canEmbedVerbatim, inspectJpeg, MAX_EMBED_SIDE } from '../src/shared/image';
import { hasPdfHeader } from '../src/shared/pdf-sniff';
import { MAX_PLACE_WIDTH, MIN_PLACE_WIDTH, placeSize } from '../src/shared/signature';
import { fileNameFromUrl, looksLikePdfUrl, parseFileParam } from '../src/shared/url';

const d = new Date(2026, 11, 17, 15, 7); // 17 Dec 2026 15:07 local

describe('formatDateTime', () => {
  it('formats iso / us / eu with and without time', () => {
    expect(formatDateTime(d, 'iso')).toBe('2026-12-17 15:07');
    expect(formatDateTime(d, 'iso', false)).toBe('2026-12-17');
    expect(formatDateTime(d, 'us')).toBe('12/17/2026 3:07 PM');
    expect(formatDateTime(d, 'eu')).toBe('17-12-2026 15:07');
  });
  it('handles midnight in 12h format', () => {
    expect(formatDateTime(new Date(2026, 0, 1, 0, 5), 'us')).toBe('01/01/2026 12:05 AM');
  });
});

describe('resolveStampContent', () => {
  const settings = { userName: 'Ada Lovelace', dateFormat: 'iso' as const, includeTime: true };
  it('includes name and date for approval stamps', () => {
    const approved = getBuiltinStamps().find((s) => s.id === 'approved')!;
    const c = resolveStampContent({ template: approved, settings, now: d });
    expect(c.label).toBe('APPROVED');
    expect(c.meta).toEqual(['Ada Lovelace', '2026-12-17 15:07']);
  });
  it('omits name when not set and omits meta for static stamps', () => {
    const rejected = getBuiltinStamps().find((s) => s.id === 'rejected')!;
    expect(resolveStampContent({ template: rejected, settings: { ...settings, userName: ' ' }, now: d, comment: ' Missing signature ' }))
      .toEqual({ label: 'REJECTED', meta: ['2026-12-17 15:07'], comment: 'Missing signature' });
    const draft = getBuiltinStamps().find((s) => s.id === 'draft')!;
    expect(resolveStampContent({ template: draft, settings, now: d }).meta).toEqual([]);
  });
});

describe('url helpers', () => {
  it('parses the file param without mangling nested query strings', () => {
    expect(parseFileParam('?file=https://a.b/x.pdf?token=1&y=2#p')).toBe('https://a.b/x.pdf?token=1&y=2#p');
    expect(parseFileParam('?file=https%3A%2F%2Fa.b%2Fx.pdf')).toBe('https://a.b/x.pdf');
    expect(parseFileParam('?other=1')).toBeNull();
    expect(parseFileParam('?file=')).toBeNull();
  });
  it('derives file names', () => {
    expect(fileNameFromUrl('https://a.b/docs/Report%202026.pdf?x=1')).toBe('Report 2026.pdf');
    expect(fileNameFromUrl('https://a.b/download')).toBe('download.pdf');
    expect(fileNameFromUrl('nonsense')).toBe('document.pdf');
    expect(looksLikePdfUrl('https://a.b/x.PDF')).toBe(true);
    expect(looksLikePdfUrl('https://a.b/x.pdf.html')).toBe(false);
  });
});

describe('hasPdfHeader', () => {
  const enc = new TextEncoder();
  it('accepts a header at the start or within the first 1 KiB', () => {
    expect(hasPdfHeader(enc.encode('%PDF-1.7\n%âãÏÓ'))).toBe(true);
    expect(hasPdfHeader(new Uint8Array([...new Uint8Array(1000), ...enc.encode('%PDF-1.4')]))).toBe(true);
  });
  it('rejects sign-in pages, truncated signatures and late headers', () => {
    expect(hasPdfHeader(enc.encode('<!DOCTYPE html><html><body>Sign in to OneDrive</body></html>'))).toBe(false);
    expect(hasPdfHeader(enc.encode('%PDF'))).toBe(false);
    expect(hasPdfHeader(new Uint8Array(0))).toBe(false);
    expect(hasPdfHeader(new Uint8Array([...new Uint8Array(1024), ...enc.encode('%PDF-1.4')]))).toBe(false);
  });
});

describe('markdownToHtml', () => {
  it('renders headings, lists and inline marks safely', () => {
    const html = markdownToHtml('# Title\n\n- **bold** item <script>\n- second\n\nPara *em* `code`\n\n1. one\n2. two');
    expect(html).toContain('<h3>Title</h3>');
    expect(html).toContain('<ul>\n<li><strong>bold</strong> item &lt;script&gt;</li>\n<li>second</li>\n</ul>');
    expect(html).toContain('<p>Para <em>em</em> <code>code</code></p>');
    expect(html).toContain('<ol>\n<li>one</li>\n<li>two</li>\n</ol>');
  });
});

describe('parsePageRange', () => {
  it('parses ranges, open ends and rejects out-of-bounds input', async () => {
    const { parsePageRange } = await import('../src/viewer/merge-panel');
    expect(parsePageRange('1-3, 5', 10)).toEqual([1, 2, 3, 5]);
    expect(parsePageRange('8-', 10)).toEqual([8, 9, 10]);
    expect(parsePageRange('-2', 10)).toEqual([1, 2]);
    expect(parsePageRange('0', 10)).toBeNull();
    expect(parsePageRange('11', 10)).toBeNull();
    expect(parsePageRange('3-1', 10)).toBeNull();
    expect(parsePageRange('abc', 10)).toBeNull();
    expect(parsePageRange('  ', 10)).toBeNull();
  });
});

describe('i18n', () => {
  it('translates with positional substitutions and falls back to English, then the key', () => {
    setLanguage('nl');
    expect(t('findCount', 3, 10)).toBe('3 van 10');
    expect(t('cancel')).toBe('Annuleren');
    expect(t('definitely-missing-key')).toBe('definitely-missing-key');
    setLanguage('en');
    expect(t('findCount', 3, 10)).toBe('3 of 10');
  });

  it('keeps the English and Dutch bundles in sync', () => {
    const a = Object.keys(en).sort();
    const b = Object.keys(nl).sort();
    expect(b).toEqual(a);
    for (const k of a) expect((nl as Record<string, { message: string }>)[k]!.message.trim()).not.toBe('');
  });

  it('localises built-in stamp labels and date formatting', () => {
    setLanguage('nl');
    expect(getBuiltinStamps().map((s) => s.label)).toContain('GOEDGEKEURD');
    expect(currentLocale()).toBe('nl-NL');
    const text = formatDateTime(d, 'locale', false);
    expect(text).toMatch(/dec/i);
    setLanguage('en');
    expect(getBuiltinStamps().find((s) => s.id === 'approved')!.label).toBe('APPROVED');
  });
});

describe('placeSize', () => {
  it('caps unsized signatures at 200pt wide and keeps the aspect ratio', () => {
    expect(placeSize({ width: 400, height: 100 })).toEqual({ width: 200, height: 50 });
    expect(placeSize({ width: 120, height: 60 })).toEqual({ width: 120, height: 60 });
  });

  it('honours a saved width within the allowed range', () => {
    expect(placeSize({ width: 400, height: 100, placeWidth: 300 })).toEqual({ width: 300, height: 75 });
    expect(placeSize({ width: 400, height: 100, placeWidth: 1 }).width).toBe(MIN_PLACE_WIDTH);
    expect(placeSize({ width: 400, height: 100, placeWidth: 9999 }).width).toBe(MAX_PLACE_WIDTH);
  });
});

describe('image embedding', () => {
  // Minimal JPEG skeleton: SOI, optional APP1/Exif, SOF0 with the given component count, SOS.
  const jpeg = (components: number, orientation?: number): Uint8Array => {
    const parts: number[] = [0xff, 0xd8];
    if (orientation !== undefined) {
      // Big-endian TIFF header with a single IFD entry (0x0112 Orientation, SHORT, count 1).
      const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
      const body = [...'Exif\0\0'].map((c) => c.charCodeAt(0)).concat(tiff);
      parts.push(0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body);
    }
    parts.push(0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x20, components, 0x01, 0x11, 0x00);
    parts.push(0xff, 0xda, 0x00, 0x02);
    return Uint8Array.from(parts);
  };
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

  it('reads orientation and component count from JPEG markers', () => {
    expect(inspectJpeg(jpeg(3))).toEqual({ orientation: 1, components: 3 });
    expect(inspectJpeg(jpeg(3, 6))).toEqual({ orientation: 6, components: 3 });
    expect(inspectJpeg(jpeg(4))).toEqual({ orientation: 1, components: 4 });
    expect(inspectJpeg(png)).toBeNull();
  });

  it('only embeds verbatim what pdf-lib renders faithfully', () => {
    expect(canEmbedVerbatim(jpeg(3), 100, 100)).toBe('image/jpeg');
    expect(canEmbedVerbatim(jpeg(1), 100, 100)).toBe('image/jpeg');
    expect(canEmbedVerbatim(png, 100, 100)).toBe('image/png');
    expect(canEmbedVerbatim(jpeg(3, 6), 100, 100)).toBeNull(); // needs rotating
    expect(canEmbedVerbatim(jpeg(4), 100, 100)).toBeNull(); // CMYK
    expect(canEmbedVerbatim(png, MAX_EMBED_SIDE + 1, 100)).toBeNull(); // too big
    expect(canEmbedVerbatim(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0]), 10, 10)).toBeNull(); // GIF
  });

  it('builds a data URL from raw bytes', () => {
    expect(bytesToDataUrl(Uint8Array.from([0xff, 0xd8, 0xff]), 'image/jpeg')).toBe('data:image/jpeg;base64,/9j/');
  });
});
