/**
 * Extracts the target PDF URL from the viewer's query string. The redirect rule
 * appends the original URL verbatim after `file=`, so everything after that
 * marker is the file URL (it may itself contain `?` and `&`).
 */
export function parseFileParam(search: string): string | null {
  const idx = search.indexOf('file=');
  if (idx === -1) return null;
  let raw = search.slice(idx + 'file='.length);
  if (!raw) return null;
  if (/^(https?|file|blob)%3A/i.test(raw)) {
    try {
      raw = decodeURIComponent(raw);
    } catch {
      /* keep raw */
    }
  }
  return raw;
}

export function buildViewerUrl(viewerBase: string, fileUrl: string): string {
  return `${viewerBase}?file=${fileUrl}`;
}

/** Best-effort file name from a URL, defaulting to document.pdf. */
export function fileNameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
    if (last && /\.pdf$/i.test(last)) return last;
    if (last) return `${last}.pdf`;
  } catch {
    /* ignore */
  }
  return 'document.pdf';
}

export function looksLikePdfUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /\.pdf$/i.test(u.pathname);
  } catch {
    return false;
  }
}

export function stripPdfExtension(name: string): string {
  return name.replace(/\.pdf$/i, '');
}
