import { describe, expect, it } from 'vitest';
import { formatDateTime } from '../src/shared/datetime';
import { markdownToHtml } from '../src/shared/markdown';
import { BUILTIN_STAMPS, resolveStampContent } from '../src/shared/stamps';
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
    const approved = BUILTIN_STAMPS.find((s) => s.id === 'approved')!;
    const c = resolveStampContent({ template: approved, settings, now: d });
    expect(c.label).toBe('APPROVED');
    expect(c.meta).toEqual(['Ada Lovelace', '2026-12-17 15:07']);
  });
  it('omits name when not set and omits meta for static stamps', () => {
    const rejected = BUILTIN_STAMPS.find((s) => s.id === 'rejected')!;
    expect(resolveStampContent({ template: rejected, settings: { ...settings, userName: ' ' }, now: d, comment: ' Missing signature ' }))
      .toEqual({ label: 'REJECTED', meta: ['2026-12-17 15:07'], comment: 'Missing signature' });
    const draft = BUILTIN_STAMPS.find((s) => s.id === 'draft')!;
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
