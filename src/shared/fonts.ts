/**
 * Typography for typed text overlays. Families map onto the PDF standard-14
 * fonts, so they need no embedding and render identically in every viewer.
 */
export type FontFamily = 'helvetica' | 'times' | 'courier';

export type TextAlign = 'left' | 'center' | 'right';

export const FONT_FAMILIES: readonly FontFamily[] = ['helvetica', 'times', 'courier'];

export const DEFAULT_FONT_FAMILY: FontFamily = 'helvetica';

const CSS_FAMILY: Record<FontFamily, string> = {
  helvetica: 'Helvetica, Arial, sans-serif',
  times: '"Times New Roman", Times, serif',
  courier: '"Courier New", Courier, monospace',
};

export interface TextStyle {
  fontSize?: number;
  fontFamily?: FontFamily;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  align?: TextAlign;
}

export function isFontFamily(v: unknown): v is FontFamily {
  return typeof v === 'string' && (FONT_FAMILIES as readonly string[]).includes(v);
}

export function cssFontFamily(family: FontFamily | undefined): string {
  return CSS_FAMILY[family ?? DEFAULT_FONT_FAMILY];
}

/** CSS `font` shorthand (e.g. for canvas measuring/drawing) matching the style. */
export function cssFont(style: TextStyle): string {
  const size = style.fontSize ?? 12;
  return `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${size}px ${cssFontFamily(style.fontFamily)}`;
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
