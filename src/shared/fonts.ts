/**
 * Typography for typed text overlays.
 *
 * - The standard-14 families (Helvetica, Times, Courier) need no embedding and
 *   render identically in every viewer.
 * - The bundled families are open-source twins of common office fonts with the
 *   same metrics (Liberation ≈ Arial/Times New Roman/Courier New, Carlito ≈
 *   Calibri, Caladea ≈ Cambria, Gelasio ≈ Georgia); they are embedded on save.
 * - 'document' means "the font the replaced text used", available for whiteout
 *   boxes; glyphs it lacks fall back to the closest twin.
 */
export type StandardFamily = 'helvetica' | 'times' | 'courier';
export type BundledFamily = 'liberation-sans' | 'liberation-serif' | 'liberation-mono' | 'carlito' | 'caladea' | 'gelasio';
export type FontFamily = StandardFamily | BundledFamily | 'document';

export type TextAlign = 'left' | 'center' | 'right';

export const STANDARD_FAMILIES: readonly StandardFamily[] = ['helvetica', 'times', 'courier'];
export const BUNDLED_FAMILIES: readonly BundledFamily[] = ['liberation-sans', 'liberation-serif', 'liberation-mono', 'carlito', 'caladea', 'gelasio'];
export const FONT_FAMILIES: readonly FontFamily[] = [...STANDARD_FAMILIES, ...BUNDLED_FAMILIES, 'document'];

export const DEFAULT_FONT_FAMILY: FontFamily = 'helvetica';

interface BundledFont {
  /** File name prefix under public/fonts (e.g. LiberationSans-Bold.ttf). */
  file: string;
  /** Font family name declared by the @font-face rules. */
  css: string;
  /** Office font it stands in for. */
  twinOf: string;
  standard: StandardFamily;
}

export const BUNDLED_FONTS: Record<BundledFamily, BundledFont> = {
  'liberation-sans': { file: 'LiberationSans', css: 'Liberation Sans', twinOf: 'Arial', standard: 'helvetica' },
  'liberation-serif': { file: 'LiberationSerif', css: 'Liberation Serif', twinOf: 'Times New Roman', standard: 'times' },
  'liberation-mono': { file: 'LiberationMono', css: 'Liberation Mono', twinOf: 'Courier New', standard: 'courier' },
  carlito: { file: 'Carlito', css: 'Carlito', twinOf: 'Calibri', standard: 'helvetica' },
  caladea: { file: 'Caladea', css: 'Caladea', twinOf: 'Cambria', standard: 'times' },
  gelasio: { file: 'Gelasio', css: 'Gelasio', twinOf: 'Georgia', standard: 'times' },
};

/** Path (under the extension root) of a bundled font file. */
export function bundledFontPath(family: BundledFamily, bold: boolean, italic: boolean): string {
  const style = bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular';
  return `fonts/${BUNDLED_FONTS[family].file}-${style}.ttf`;
}

const CSS_FAMILY: Record<Exclude<FontFamily, 'document'>, string> = {
  helvetica: 'Helvetica, Arial, sans-serif',
  times: '"Times New Roman", Times, serif',
  courier: '"Courier New", Courier, monospace',
  'liberation-sans': '"Liberation Sans", Arial, sans-serif',
  'liberation-serif': '"Liberation Serif", "Times New Roman", serif',
  'liberation-mono': '"Liberation Mono", "Courier New", monospace',
  carlito: 'Carlito, Calibri, sans-serif',
  caladea: 'Caladea, Cambria, serif',
  gelasio: 'Gelasio, Georgia, serif',
};

/** What a whiteout box learnt about the text it replaces. */
export interface DocFontInfo {
  /** Where the font came from: detected under a whiteout (default) or picked from the computer's fonts. */
  source?: 'document' | 'installed';
  /** PDF font name (BaseFont, subset prefix stripped), when known. */
  name?: string;
  /** CSS family list for the on-screen preview (pdf.js' loaded face first); valid until the document reloads. */
  css?: string;
  /** PostScript name of the same font found installed on this computer, when the user allowed that. */
  installed?: string;
  /** Closest families when the document font itself cannot be used. */
  twin: BundledFamily | null;
  standard: StandardFamily;
  bold: boolean;
  italic: boolean;
}

export interface TextStyle {
  fontSize?: number;
  fontFamily?: FontFamily;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  align?: TextAlign;
  docFont?: DocFontInfo;
}

export function isFontFamily(v: unknown): v is FontFamily {
  return typeof v === 'string' && (FONT_FAMILIES as readonly string[]).includes(v);
}

export function isBundledFamily(v: unknown): v is BundledFamily {
  return typeof v === 'string' && (BUNDLED_FAMILIES as readonly string[]).includes(v);
}

/** Standard-14 family to use when `family` cannot be embedded. */
export function standardFamilyOf(style: TextStyle): StandardFamily {
  const f = style.fontFamily ?? DEFAULT_FONT_FAMILY;
  if (f === 'document') return style.docFont?.standard ?? 'helvetica';
  if (isBundledFamily(f)) return BUNDLED_FONTS[f].standard;
  return f;
}

/**
 * Guesses what a PDF font name is, for picking a stand-in: generic class,
 * weight/slant, and the bundled twin if the name is a common office font.
 */
export function classifyFontName(name: string, flags = 0): { standard: StandardFamily; twin: BundledFamily | null; bold: boolean; italic: boolean } {
  const n = name.replace(/^[A-Z]{6}\+/, '');
  const lower = n.toLowerCase();
  const bold = /bold|black|heavy|semibold|demibold/.test(lower) || Boolean(flags & (1 << 18));
  const italic = /italic|oblique/.test(lower) || Boolean(flags & (1 << 6));
  let twin: BundledFamily | null = null;
  if (/^arial(?!.*narrow)|^helvetica|liberationsans|arimo/.test(lower)) twin = 'liberation-sans';
  else if (/timesnewroman|^times|liberationserif|tinos/.test(lower)) twin = 'liberation-serif';
  else if (/couriernew|^courier|liberationmono|cousine/.test(lower)) twin = 'liberation-mono';
  else if (/calibri|carlito/.test(lower)) twin = 'carlito';
  else if (/cambria|caladea/.test(lower)) twin = 'caladea';
  else if (/georgia|gelasio/.test(lower)) twin = 'gelasio';
  const fixed = Boolean(flags & 1) || /courier|mono|consol/.test(lower);
  const serif = Boolean(flags & 2) || /times|georgia|cambria|garamond|book|serif|palatino|century|minion|caslon/.test(lower);
  const standard: StandardFamily = twin ? BUNDLED_FONTS[twin].standard : fixed ? 'courier' : serif && !/sans/.test(lower) ? 'times' : 'helvetica';
  return { standard, twin, bold, italic };
}

export function cssFontFamily(family: FontFamily | undefined, docFont?: DocFontInfo): string {
  const f = family ?? DEFAULT_FONT_FAMILY;
  if (f === 'document') {
    const fallback = docFont?.twin ? CSS_FAMILY[docFont.twin] : CSS_FAMILY[docFont?.standard ?? 'helvetica'];
    return docFont?.css ? `${docFont.css}, ${fallback}` : fallback;
  }
  return CSS_FAMILY[f];
}

/** Bold/italic as they should be rendered: a document font already carries its own weight and slant. */
export function effectiveWeight(style: TextStyle): { bold: boolean; italic: boolean } {
  // A font detected in the document already carries its weight and slant; a picked installed
  // family is referenced by family name, so weight/slant select the face.
  if (style.fontFamily === 'document' && style.docFont?.css && style.docFont.source !== 'installed') return { bold: false, italic: false };
  return { bold: !!style.bold, italic: !!style.italic };
}

export interface TextStyle {
  fontSize?: number;
  fontFamily?: FontFamily;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  align?: TextAlign;
}

/** CSS `font` shorthand (e.g. for canvas measuring/drawing) matching the style. */
export function cssFont(style: TextStyle): string {
  const size = style.fontSize ?? 12;
  const { bold, italic } = effectiveWeight(style);
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px ${cssFontFamily(style.fontFamily, style.docFont)}`;
}

/** CSS `text-decoration` value for the style ('none' when plain). */
export function cssTextDecoration(style: TextStyle): string {
  const parts = [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean);
  return parts.length ? parts.join(' ') : 'none';
}

/**
 * Horizontal offset of a line of width `lineWidth` inside a box of `boxWidth`,
 * with `pad` kept clear at the edges.
 */
export function alignOffset(align: TextAlign | undefined, boxWidth: number, lineWidth: number, pad: number): number {
  if (align === 'center') return (boxWidth - lineWidth) / 2;
  if (align === 'right') return boxWidth - pad - lineWidth;
  return pad;
}
