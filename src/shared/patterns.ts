/**
 * Patterns for "redact everything that looks like…": regular expressions over
 * page text plus validators that weed out false positives (check digits).
 */

export type PatternId = 'iban' | 'bsn' | 'email' | 'phone' | 'card' | 'date';

export interface PatternDef {
  id: PatternId;
  /** i18n key for the label. */
  label: string;
  regex: () => RegExp;
  validate?: (match: string) => boolean;
}

export function validateIban(s: string): boolean {
  const iban = s.replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' ? ch.charCodeAt(0) - 55 : Number(ch);
    // Fold digit by digit (two digits for letters) to stay within safe integer range.
    for (const d of String(v)) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

/** Dutch citizen service number: 9 digits passing the "elfproef" (weights 9..2, last digit −1). */
export function validateBsn(s: string): boolean {
  const digits = s.replace(/\D/g, '');
  if (digits.length !== 9 || /^0+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(digits[i]) * (9 - i);
  sum -= Number(digits[8]);
  return sum % 11 === 0;
}

export function validateLuhn(s: string): boolean {
  const digits = s.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Phone numbers: international or national formats with at least 9 digits, not part of a longer number. */
export function validatePhone(s: string): boolean {
  const digits = s.replace(/\D/g, '');
  return digits.length >= 9 && digits.length <= 15;
}

export const PATTERNS: readonly PatternDef[] = [
  {
    id: 'iban',
    label: 'patternIban',
    // Country code + 2 check digits + up to 30 alphanumerics, optionally grouped by spaces.
    regex: () => /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,4})?\b/g,
    validate: validateIban,
  },
  {
    id: 'bsn',
    label: 'patternBsn',
    regex: () => /(?<!\d)\d{4}[ .]?\d{2}[ .]?\d{3}(?!\d)/g,
    validate: validateBsn,
  },
  {
    id: 'email',
    label: 'patternEmail',
    regex: () => /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu,
  },
  {
    id: 'phone',
    label: 'patternPhone',
    regex: () => /(?<![\d\w])(?:\+|00)?\d{1,3}?[ -]?\(?0?\d{1,4}\)?(?:[ -]?\d{2,4}){2,4}(?![\d\w])/g,
    validate: validatePhone,
  },
  {
    id: 'card',
    label: 'patternCard',
    regex: () => /(?<!\d)(?:\d{4}[ -]?){3}\d{4}(?!\d)|(?<!\d)\d{4}[ -]?\d{6}[ -]?\d{5}(?!\d)/g,
    validate: validateLuhn,
  },
  {
    id: 'date',
    label: 'patternDate',
    regex: () => /\b(?:\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:jan|feb|mar|maart|apr|may|mei|jun|jul|aug|sep|oct|okt|nov|dec)[a-z]*\.?\s+\d{4})\b/gi,
  },
];
