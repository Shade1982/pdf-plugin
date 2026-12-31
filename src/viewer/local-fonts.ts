/**
 * Fonts installed on this computer, via the Local Font Access API (Chromium).
 * Used so replacement text can be set in the *real* font a document names
 * (e.g. Calibri) when the embedded subset lacks a glyph. Font data is only
 * kept in memory for the session and only embedded when its licence allows.
 */
import { embeddingPermission, extractFace } from '../shared/sfnt';

interface FontData {
  postscriptName: string;
  fullName: string;
  family: string;
  style: string;
  blob(): Promise<Blob>;
}

declare global {
  interface Window {
    queryLocalFonts?: (options?: { postscriptNames?: string[] }) => Promise<FontData[]>;
  }
}

export interface InstalledFont {
  postscriptName: string;
  bytes: Uint8Array;
  /** False when the font's licence forbids subsetting (it is then embedded whole). */
  subsetAllowed: boolean;
}

const cache = new Map<string, InstalledFont | null>();
let denied = false;

export function localFontsSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.queryLocalFonts === 'function';
}

/**
 * Looks up installed fonts by PostScript name, first match wins. May show the
 * browser's permission prompt (needs a user gesture the first time); returns
 * null when unsupported, denied, not installed or not embeddable.
 */
export async function findInstalledFont(postscriptNames: string[]): Promise<InstalledFont | null> {
  if (!localFontsSupported() || denied) return null;
  const names = postscriptNames.filter(Boolean);
  for (const n of names) {
    const hit = cache.get(n);
    if (hit) return hit;
  }
  if (names.every((n) => cache.has(n))) return null;
  let found: FontData[];
  try {
    found = await window.queryLocalFonts!({ postscriptNames: names });
  } catch {
    // Declined, or called without a user gesture. Only stop asking when the user actually said no.
    try {
      const status = await navigator.permissions.query({ name: 'local-fonts' as PermissionName });
      if (status.state === 'denied') denied = true;
    } catch {
      // Permission name unknown: treat as a one-off failure.
    }
    return null;
  }
  for (const n of names) {
    const fd = found.find((f) => f.postscriptName === n);
    if (!fd) {
      cache.set(n, null);
      continue;
    }
    const font = await load(fd);
    cache.set(n, font);
    if (font) return font;
  }
  return null;
}

async function load(fd: FontData): Promise<InstalledFont | null> {
  try {
    const raw = new Uint8Array(await (await fd.blob()).arrayBuffer());
    const bytes = extractFace(raw, fd.postscriptName) ?? extractFace(raw, null);
    if (!bytes) return null;
    const perm = embeddingPermission(bytes);
    if (!perm || perm.permission === 'restricted' || perm.permission === 'bitmap-only') return null;
    return { postscriptName: fd.postscriptName, bytes, subsetAllowed: perm.subsetAllowed };
  } catch {
    return null;
  }
}

const faces = new Map<string, string>();

/** Registers the font with the page for previews; returns the CSS family name to use. */
export function previewFamily(font: InstalledFont): string | null {
  const hit = faces.get(font.postscriptName);
  if (hit) return hit;
  try {
    const family = `PDF Studio Local ${font.postscriptName}`;
    const face = new FontFace(family, font.bytes as BufferSource);
    document.fonts.add(face);
    void face.load().catch(() => document.fonts.delete(face));
    faces.set(font.postscriptName, family);
    return family;
  } catch {
    return null;
  }
}

export interface InstalledFace {
  postscriptName: string;
  family: string;
  style: string;
  fullName: string;
}

/** All installed faces (asks for permission the first time); empty when unsupported or declined. */
export async function listInstalledFonts(): Promise<InstalledFace[]> {
  if (!localFontsSupported() || denied) return [];
  try {
    const all = await window.queryLocalFonts!();
    return all.map((f) => ({ postscriptName: f.postscriptName, family: f.family, style: f.style, fullName: f.fullName }));
  } catch {
    try {
      const status = await navigator.permissions.query({ name: 'local-fonts' as PermissionName });
      if (status.state === 'denied') denied = true;
    } catch {
      // ignore
    }
    return [];
  }
}

/** PostScript names worth trying for a PDF font name (subset prefix already stripped). */
export function candidateNames(pdfFontName: string, bold: boolean, italic: boolean): string[] {
  const names = new Set<string>();
  const base = pdfFontName.trim();
  if (!base) return [];
  names.add(base);
  // "Arial,Bold" (PDF style suffix) → "Arial-Bold"; plain family name + detected style.
  names.add(base.replace(/,(BoldItalic|Bold|Italic)$/i, '-$1'));
  const family = base.replace(/[-,](BoldItalic|Bold|Italic|Regular|Oblique|BoldOblique)$/i, '').replace(/(PS)?MT$/, '');
  const style = bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : '';
  if (style) {
    names.add(`${family}-${style}`);
    names.add(`${family}${style}`);
    names.add(`${family}-${style}MT`);
    names.add(`${family}PS-${style}MT`);
  } else {
    names.add(family);
    names.add(`${family}MT`);
    names.add(`${family}PSMT`);
  }
  return [...names];
}
