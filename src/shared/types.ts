export type AiProviderPreference = 'auto' | 'builtin' | 'custom';

export type DateFormat = 'locale' | 'iso' | 'us' | 'eu';

export type LanguageSetting = 'auto' | 'en' | 'nl';

export interface Settings {
  language: LanguageSetting;
  userName: string;
  dateFormat: DateFormat;
  includeTime: boolean;
  interceptPdfs: boolean;
  aiProvider: AiProviderPreference;
  aiEndpoint: string;
  aiApiKey: string;
  aiModel: string;
  defaultZoom: 'auto' | 'page-fit' | 'page-width' | '100';
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'auto',
  userName: '',
  dateFormat: 'locale',
  includeTime: true,
  interceptPdfs: true,
  aiProvider: 'auto',
  aiEndpoint: 'https://api.openai.com/v1',
  aiApiKey: '',
  aiModel: 'gpt-4o-mini',
  defaultZoom: 'auto',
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

export type OverlayKind = 'image' | 'text' | 'check';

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
  color?: string;
  /** Keep aspect ratio when resizing (images). */
  lockAspect?: boolean;
}
