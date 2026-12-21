/**
 * PDF interception policy, expressed as declarativeNetRequest rules.
 *
 * Everything here is pure (no chrome.* calls) so the rule set can be unit
 * tested; the background service worker applies the result.
 */

export type PdfHandlingMode = 'smart' | 'always' | 'download';

export interface SiteExclusion {
  /** Lower-case, punycode host name (no scheme, port or path). */
  host: string;
  /** Also exclude every sub-domain of `host`. */
  includeSubdomains: boolean;
}

export const PDF_HANDLING_MODES: readonly PdfHandlingMode[] = ['smart', 'always', 'download'];

export function isPdfHandlingMode(v: unknown): v is PdfHandlingMode {
  return typeof v === 'string' && (PDF_HANDLING_MODES as readonly string[]).includes(v);
}

// Rule IDs inside the dynamic ruleset.
export const RULE_ID_URL_REDIRECT = 1;
export const RULE_ID_HEADER_REDIRECT = 2;
export const RULE_ID_EXCLUSION_BASE = 100;

export const PRIORITY_REDIRECT = 1;
export const PRIORITY_EXCLUSION = 5;
/** Used by the one-shot "open in browser viewer" session rule in the background. */
export const PRIORITY_BYPASS = 10;

const PDF_URL_REGEX = '^https?://.+\\.pdf([?#].*)?$';
const ANY_HTTP_URL_REGEX = '^https?://.*$';
const PDF_CONTENT_TYPES = ['application/pdf*', 'application/x-pdf*'];

type Rule = chrome.declarativeNetRequest.Rule;

/**
 * Normalises user input into a {@link SiteExclusion}. Accepts a bare host
 * (`example.com`), a wildcard prefix (`*.example.com`) or a full URL whose host
 * is taken. Returns null when the input is not a valid host name.
 */
export function normalizeExclusion(input: string, includeSubdomains = false): SiteExclusion | null {
  let s = input.trim();
  if (!s) return null;
  if (s.startsWith('*.')) {
    includeSubdomains = true;
    s = s.slice(2);
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let host: string;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    host = u.hostname;
  } catch {
    return null;
  }
  if (!host) return null;
  if (host.startsWith('[')) return { host, includeSubdomains: false }; // IPv6 literal
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (/^\d+(\.\d+){3}$/.test(host)) return { host, includeSubdomains: false };
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..') || host.startsWith('-')) return null;
  return { host, includeSubdomains };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * RE2-compatible regular expression (also valid in JavaScript) matching every
 * http(s) URL on the excluded host. Anchored on the authority so a host that
 * merely appears in a query string (e.g. the viewer's `?file=` parameter) does
 * not match.
 */
export function exclusionRegex(x: SiteExclusion): string {
  const host = escapeRegex(x.host);
  const sub = x.includeSubdomains ? '([^/?#]*\\.)?' : '';
  return `^https?://${sub}${host}(:\\d+)?([/?#]|$)`;
}

export function isExcludedUrl(url: string, exclusions: readonly SiteExclusion[]): boolean {
  return exclusions.some((x) => new RegExp(exclusionRegex(x), 'i').test(url));
}

export function sameExclusion(a: SiteExclusion, b: SiteExclusion): boolean {
  return a.host === b.host && a.includeSubdomains === b.includeSubdomains;
}

export interface RuleContext {
  /** chrome.runtime.getURL('viewer.html') */
  viewerPath: string;
  /** chrome.runtime.id – navigations started by the extension itself are never intercepted. */
  extensionId: string;
  /**
   * Smart mode only: also redirect PDFs loaded into frames (`<iframe>`). Off by
   * default because a frame may be invisible – web apps use hidden frames to
   * print or hand off PDFs, and the extension cannot tell those apart from
   * visible embeds. "Always" mode intercepts frames regardless.
   */
  interceptFrames?: boolean;
}

/**
 * Builds the dynamic rule set for a handling mode.
 *
 * - `smart`: a single rule evaluated once response headers are known. It
 *   redirects `application/pdf` responses to the viewer unless the server sent
 *   `Content-Disposition: attachment`, in which case the browser downloads the
 *   file as the site intended. Only GET navigations are redirected because the
 *   viewer cannot replay a POST body, and only top-level navigations unless
 *   `ctx.interceptFrames` is set.
 * - `always`: the historic URL-based rule (fires before the request is sent,
 *   so it cannot see headers) plus a header rule without the attachment
 *   exclusion – every PDF opens in the viewer, overriding site downloads.
 * - `download`: no rules; the browser handles PDFs.
 *
 * Exclusions become higher-priority `allow` rules so matching requests are
 * left untouched at every stage.
 */
export function buildInterceptRules(mode: PdfHandlingMode, exclusions: readonly SiteExclusion[], ctx: RuleContext): Rule[] {
  if (mode === 'download') return [];

  const redirect: Rule['action'] = {
    type: 'redirect',
    redirect: { regexSubstitution: `${ctx.viewerPath}?file=\\0` },
  };
  const frames = ['main_frame', 'sub_frame'] as const;
  const redirectFrames = mode === 'always' || ctx.interceptFrames ? [...frames] : ['main_frame' as const];
  const rules: Rule[] = [];

  if (mode === 'always') {
    rules.push({
      id: RULE_ID_URL_REDIRECT,
      priority: PRIORITY_REDIRECT,
      action: redirect,
      condition: {
        regexFilter: PDF_URL_REGEX,
        isUrlFilterCaseSensitive: false,
        resourceTypes: [...frames],
        excludedInitiatorDomains: [ctx.extensionId],
      },
    });
  }

  rules.push({
    id: RULE_ID_HEADER_REDIRECT,
    priority: PRIORITY_REDIRECT,
    action: redirect,
    condition: {
      regexFilter: ANY_HTTP_URL_REGEX,
      resourceTypes: redirectFrames,
      excludedInitiatorDomains: [ctx.extensionId],
      responseHeaders: [{ header: 'content-type', values: PDF_CONTENT_TYPES }],
      ...(mode === 'smart'
        ? {
            requestMethods: ['get'],
            excludedResponseHeaders: [{ header: 'content-disposition', values: ['attachment*'] }],
          }
        : {}),
    },
  });

  exclusions.forEach((x, i) => {
    rules.push({
      id: RULE_ID_EXCLUSION_BASE + i,
      priority: PRIORITY_EXCLUSION,
      action: { type: 'allow' },
      condition: { regexFilter: exclusionRegex(x), resourceTypes: [...frames] },
    });
  });

  return rules;
}
