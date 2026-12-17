import en from '../locales/en.json';
import nl from '../locales/nl.json';
import { getSettings } from './storage';

export type Lang = 'en' | 'nl';
export const SUPPORTED_LANGS: Lang[] = ['en', 'nl'];

type Bundle = Record<string, { message: string; description?: string }>;
const BUNDLES: Record<Lang, Bundle> = { en, nl };

let current: Lang = 'en';

/** Language of the browser UI (which follows the OS by default), narrowed to a supported one. */
export function detectLanguage(): Lang {
  const ui = (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.()) || navigator.language || 'en';
  const short = ui.toLowerCase().split(/[-_]/)[0] as Lang;
  return SUPPORTED_LANGS.includes(short) ? short : 'en';
}

export function setLanguage(lang: Lang): void {
  current = lang;
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}

export function currentLang(): Lang {
  return current;
}

/** BCP‑47 tag for Intl APIs. */
export function currentLocale(): string {
  return current === 'nl' ? 'nl-NL' : 'en-GB';
}

/** Human-readable name of the current language, for AI prompts. */
export function currentLanguageName(): string {
  return current === 'nl' ? 'Dutch' : 'English';
}

/** Resolves the language from settings ('auto' → browser language). Call once per page before rendering. */
export async function initI18n(): Promise<Lang> {
  const { language } = await getSettings();
  setLanguage(language === 'auto' ? detectLanguage() : language);
  return current;
}

/**
 * Looks up a message, substituting `$1`, `$2`… positionally. Falls back to
 * English, then to the key itself so missing strings are visible, not fatal.
 */
export function t(key: string, ...subs: Array<string | number>): string {
  const msg = BUNDLES[current][key]?.message ?? BUNDLES.en[key]?.message ?? key;
  return subs.length ? msg.replace(/\$(\d+)/g, (_, n: string) => String(subs[Number(n) - 1] ?? '')) : msg;
}

/**
 * Translates static markup: `data-i18n` sets textContent, `data-i18n-title`,
 * `data-i18n-placeholder` and `data-i18n-html` set the respective attributes.
 */
export function localizeDom(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((n) => (n.textContent = t(n.dataset['i18n']!)));
  root.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((n) => (n.innerHTML = t(n.dataset['i18nHtml']!)));
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((n) => (n.title = t(n.dataset['i18nTitle']!)));
  root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((n) => (n.placeholder = t(n.dataset['i18nPlaceholder']!)));
  const title = document.querySelector<HTMLElement>('title[data-i18n]');
  if (title) document.title = t(title.dataset['i18n']!);
}
