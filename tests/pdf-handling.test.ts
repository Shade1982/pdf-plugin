import { describe, expect, it } from 'vitest';
import {
  buildInterceptRules,
  exclusionRegex,
  isExcludedUrl,
  normalizeExclusion,
  PRIORITY_EXCLUSION,
  PRIORITY_REDIRECT,
  RULE_ID_HEADER_REDIRECT,
  RULE_ID_URL_REDIRECT,
} from '../src/shared/pdf-handling';
import { migrateSettings } from '../src/shared/storage';
import { DEFAULT_SETTINGS } from '../src/shared/types';

const ctx = { viewerPath: 'chrome-extension://abc/viewer.html', extensionId: 'abc' };

describe('normalizeExclusion', () => {
  it('accepts host names, wildcard prefixes and pasted URLs', () => {
    expect(normalizeExclusion('insidebusiness.ing.com')).toEqual({ host: 'insidebusiness.ing.com', includeSubdomains: false });
    expect(normalizeExclusion('  *.ING.com ')).toEqual({ host: 'ing.com', includeSubdomains: true });
    expect(normalizeExclusion('https://user.example.com:8443/statements?x=1', true)).toEqual({ host: 'user.example.com', includeSubdomains: true });
    expect(normalizeExclusion('intranet')).toEqual({ host: 'intranet', includeSubdomains: false });
    expect(normalizeExclusion('münchen.de')).toEqual({ host: 'xn--mnchen-3ya.de', includeSubdomains: false });
  });
  it('treats IP literals as exact hosts', () => {
    expect(normalizeExclusion('10.0.0.5', true)).toEqual({ host: '10.0.0.5', includeSubdomains: false });
    expect(normalizeExclusion('[::1]', true)).toEqual({ host: '[::1]', includeSubdomains: false });
  });
  it('rejects invalid input', () => {
    for (const bad of ['', '   ', 'exa mple.com', 'ftp://example.com', 'https://u:p@example.com', '.example.com', 'example.com.', 'a..b', '-x.com', 'ex_ample.com']) {
      expect(normalizeExclusion(bad), bad).toBeNull();
    }
  });
});

describe('exclusionRegex / isExcludedUrl', () => {
  const exact = { host: 'example.com', includeSubdomains: false };
  const wild = { host: 'example.com', includeSubdomains: true };

  it('matches the exact host only, including ports and any path', () => {
    for (const url of ['https://example.com/', 'http://example.com', 'https://EXAMPLE.com:8443/a/b.pdf?x=1', 'https://example.com?download=1']) {
      expect(isExcludedUrl(url, [exact]), url).toBe(true);
    }
    for (const url of ['https://www.example.com/x.pdf', 'https://example.com.evil.net/x.pdf', 'https://notexample.com/x.pdf', 'https://example.community/x.pdf']) {
      expect(isExcludedUrl(url, [exact]), url).toBe(false);
    }
  });
  it('optionally covers subdomains', () => {
    expect(isExcludedUrl('https://www.example.com/x.pdf', [wild])).toBe(true);
    expect(isExcludedUrl('https://a.b.example.com:81/x', [wild])).toBe(true);
    expect(isExcludedUrl('https://example.com/x', [wild])).toBe(true);
    expect(isExcludedUrl('https://evil.net/?u=https://www.example.com/x.pdf', [wild])).toBe(false);
    expect(isExcludedUrl('https://fakeexample.com/x', [wild])).toBe(false);
  });
  it('is applied to the original request URL, never the viewer URL that embeds it', () => {
    expect(isExcludedUrl('chrome-extension://abc/viewer.html?file=https://example.com/x.pdf', [exact, wild])).toBe(false);
    expect(isExcludedUrl('blob:https://example.com/9f2c', [exact, wild])).toBe(false);
  });
  it('escapes regex metacharacters in hosts', () => {
    expect(exclusionRegex({ host: 'a.b-c.com', includeSubdomains: false })).toContain('a\\.b-c\\.com');
    expect(isExcludedUrl('https://axb-c.com/', [{ host: 'a.b-c.com', includeSubdomains: false }])).toBe(false);
  });
});

describe('buildInterceptRules', () => {
  it('smart: a single header-based redirect that respects Content-Disposition and only touches GET navigations', () => {
    const rules = buildInterceptRules('smart', [], ctx);
    expect(rules).toHaveLength(1);
    const [rule] = rules;
    expect(rule!.id).toBe(RULE_ID_HEADER_REDIRECT);
    expect(rule!.action).toEqual({ type: 'redirect', redirect: { regexSubstitution: 'chrome-extension://abc/viewer.html?file=\\0' } });
    expect(rule!.condition.resourceTypes).toEqual(['main_frame']);
    expect(rule!.condition.requestMethods).toEqual(['get']);
    expect(rule!.condition.excludedInitiatorDomains).toEqual(['abc']);
    expect(rule!.condition.responseHeaders).toEqual([{ header: 'content-type', values: ['application/pdf*', 'application/x-pdf*'] }]);
    expect(rule!.condition.excludedResponseHeaders).toEqual([{ header: 'content-disposition', values: ['attachment*'] }]);
    // No URL-based rule: a .pdf URL alone must not trigger a redirect before headers are known.
    expect(rules.some((r) => r.id === RULE_ID_URL_REDIRECT)).toBe(false);
    expect(new RegExp(rule!.condition.regexFilter!).test('https://bank.example/api/statement?id=1&token=abc')).toBe(true);
    expect(new RegExp(rule!.condition.regexFilter!).test('chrome-extension://abc/viewer.html?file=https://x/y.pdf')).toBe(false);
  });

  it('smart: frames are only intercepted when opted in', () => {
    const [rule] = buildInterceptRules('smart', [], { ...ctx, interceptFrames: true });
    expect(rule!.condition.resourceTypes).toEqual(['main_frame', 'sub_frame']);
    const [always] = buildInterceptRules('always', [], { ...ctx, interceptFrames: false });
    expect(always!.condition.resourceTypes).toEqual(['main_frame', 'sub_frame']);
  });

  it('always: keeps the historic URL rule and redirects PDF responses regardless of disposition', () => {
    const rules = buildInterceptRules('always', [], ctx);
    expect(rules.map((r) => r.id).sort()).toEqual([RULE_ID_URL_REDIRECT, RULE_ID_HEADER_REDIRECT]);
    const urlRule = rules.find((r) => r.id === RULE_ID_URL_REDIRECT)!;
    const re = new RegExp(urlRule.condition.regexFilter!, 'i');
    expect(re.test('https://a.b/x.PDF?token=1#p2')).toBe(true);
    expect(re.test('https://a.b/x.pdf.html')).toBe(false);
    const headerRule = rules.find((r) => r.id === RULE_ID_HEADER_REDIRECT)!;
    expect(headerRule.condition.excludedResponseHeaders).toBeUndefined();
    expect(headerRule.condition.requestMethods).toBeUndefined();
  });

  it('download: no rules at all', () => {
    expect(buildInterceptRules('download', [{ host: 'x.com', includeSubdomains: true }], ctx)).toEqual([]);
  });

  it('exclusions become allow rules that outrank the redirects', () => {
    const rules = buildInterceptRules('smart', [{ host: 'ing.com', includeSubdomains: true }, { host: 'intranet', includeSubdomains: false }], ctx);
    const allows = rules.filter((r) => r.action.type === 'allow');
    expect(allows).toHaveLength(2);
    for (const a of allows) {
      expect(a.priority).toBe(PRIORITY_EXCLUSION);
      expect(a.priority).toBeGreaterThan(PRIORITY_REDIRECT);
      expect(a.condition.resourceTypes).toEqual(['main_frame', 'sub_frame']);
    }
    expect(new Set(rules.map((r) => r.id)).size).toBe(rules.length);
    expect(new RegExp(allows[0]!.condition.regexFilter!, 'i').test('https://insidebusiness.ing.com/download/statement')).toBe(true);
    expect(new RegExp(allows[1]!.condition.regexFilter!, 'i').test('https://intranet/reports/q4')).toBe(true);
    expect(new RegExp(allows[1]!.condition.regexFilter!, 'i').test('https://intranet.example.com/reports/q4')).toBe(false);
  });
});

describe('migrateSettings', () => {
  it('defaults to smart mode with no exclusions', () => {
    expect(migrateSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(migrateSettings({ userName: 'Ada' }).pdfMode).toBe('smart');
  });
  it('upgrades the legacy interceptPdfs switch', () => {
    const off = migrateSettings({ interceptPdfs: false, userName: 'Ada' });
    expect(off.pdfMode).toBe('download');
    expect(off.userName).toBe('Ada');
    expect('interceptPdfs' in off).toBe(false);
    expect(migrateSettings({ interceptPdfs: true }).pdfMode).toBe('smart');
    expect(migrateSettings({ interceptPdfs: false, pdfMode: 'always' }).pdfMode).toBe('always');
    expect(migrateSettings({ interceptFrames: 'yes' }).interceptFrames).toBe(false);
    expect(migrateSettings({ interceptFrames: true }).interceptFrames).toBe(true);
  });
  it('drops unknown modes and invalid or duplicate exclusions', () => {
    const s = migrateSettings({
      pdfMode: 'bogus',
      excludedSites: ['ING.com', { host: 'ing.com' }, { host: 'bad host' }, { host: 'example.com', includeSubdomains: true }, 42, null],
    });
    expect(s.pdfMode).toBe('smart');
    expect(s.excludedSites).toEqual([
      { host: 'ing.com', includeSubdomains: false },
      { host: 'example.com', includeSubdomains: true },
    ]);
  });
});
