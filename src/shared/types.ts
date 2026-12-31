import type { DocFontInfo, FontFamily, TextAlign } from './fonts';
import type { PdfHandlingMode, SiteExclusion } from './pdf-handling';

export type AiProviderPreference = 'auto' | 'builtin' | 'custom';

export type DateFormat = 'locale' | 'iso' | 'us' | 'eu';

export type LanguageSetting = 'auto' | 'en' | 'nl';

export interface Settings {
  language: LanguageSetting;
  userName: string;
  dateFormat: DateFormat;
  includeTime: boolean;
  /** How PDFs encountered while browsing are handled; see pdf-handling.ts. */
  pdfMode: PdfHandlingMode;
  /** Sites whose PDFs are never intercepted. */
  excludedSites: SiteExclusion[];
  /** Smart mode: also open PDFs embedded in frames in the viewer (default: browser handles them). */
  interceptFrames: boolean;
  aiProvider: AiProviderPreference;
  aiEndpoint: string;
  aiApiKey: string;
  aiModel: string;
  defaultZoom: 'auto' | 'page-fit' | 'page-width' | '100';
  /** When saving a document with redactions, also strip metadata, bookmarks, attachments and scripts. */
  stripHiddenInfo: boolean;
  /** Embed the edits in saved files so they can be reopened and changed (larger files). */
  keepEditable: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'auto',
  userName: '',
  dateFormat: 'locale',
  includeTime: true,
  pdfMode: 'smart',
  excludedSites: [],
  interceptFrames: false,
  aiProvider: 'auto',
  aiEndpoint: 'https://api.openai.com/v1',
  aiApiKey: '',
  aiModel: 'gpt-4o-mini',
  defaultZoom: 'auto',
  stripHiddenInfo: true,
  keepEditable: true,
};

export type SignatureKind = 'signature' | 'initials';

export interface SavedSignature {
  id: string;
  kind: SignatureKind;
  name: string;
  /** PNG data URL with transparent background. */
  dataUrl: string;
  width: number;
  height: number;
  /** Preferred width in points when placed on a page; see placeSize() in signature.ts. */
  placeWidth?: number;
  createdAt: number;
}

export type StampShape = 'rounded' | 'rect' | 'none';

export interface StampTemplate {
  id: string;
  label: string;
  /** CSS hex colour, e.g. #1e8e3e */
  color: string;
  shape: StampShape;
  showName: boolean;
  showDateTime: boolean;
  /** Prompt the user for a free-text comment/reason when applying. */
  askComment: boolean;
  builtin?: boolean;
}

export type OverlayKind =
  | 'image'
  | 'text'
  | 'check'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'ink'
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'note';

/** Kinds that are written as real PDF annotations (editable in other viewers) rather than burnt in. */
export const ANNOTATION_KINDS: ReadonlySet<OverlayKind> = new Set(['highlight', 'underline', 'strikeout', 'note']);

export interface Point {
  x: number;
  y: number;
}

/**
 * An element placed on top of a page. Coordinates are in PDF points inside the
 * page's *displayed* frame (top-left origin, page rotation already applied).
 */
export interface Overlay {
  id: string;
  page: number;
  kind: OverlayKind;
  x: number;
  y: number;
  w: number;
  h: number;
  dataUrl?: string;
  text?: string;
  fontSize?: number;
  /** Typed text: standard-14 family (default Helvetica) and styling. */
  fontFamily?: FontFamily;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  align?: TextAlign;
  /** For fontFamily 'document': what is known about the font of the replaced text. */
  docFont?: DocFontInfo;
  /** Typed text: extra space (points) above the first line / before the text, to line up with replaced text. */
  padTop?: number;
  padLeft?: number;
  /** Typed text: line pitch as a multiple of the font size (default 1.2). */
  lineHeight?: number;
  /** Text / stroke colour (CSS hex). */
  color?: string;
  /** Fill colour for shapes (CSS hex); undefined = no fill. */
  fill?: string;
  strokeWidth?: number;
  /** 0–1, default 1. */
  opacity?: number;
  /** Extra rotation in degrees (clockwise on screen), used for watermarks. */
  rotation?: number;
  /** Keep aspect ratio when resizing (images). */
  lockAspect?: boolean;
  /** Not draggable/resizable (headers, footers, watermark). */
  locked?: boolean;
  /** Groups related overlays so they can be removed together, e.g. "header". */
  group?: string;
  /** Rect that also removes the page content underneath when saving (whiteout / black-out). */
  redact?: boolean;
  /** Polyline points for ink/line/arrow, relative to (x, y) of the box. */
  points?: Point[];
  /** Text-markup rectangles (one per line fragment), in page coordinates. */
  quads?: Array<{ x: number; y: number; w: number; h: number }>;
  /** Author for annotations (sticky notes). */
  author?: string;
  /** Saved signature this image was placed from, so its size can be remembered. */
  sourceId?: string;
  createdAt?: number;
}

export const SHAPE_KINDS: ReadonlySet<OverlayKind> = new Set(['rect', 'ellipse', 'line', 'arrow', 'ink']);
