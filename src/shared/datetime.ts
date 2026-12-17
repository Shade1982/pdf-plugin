import { currentLocale } from './i18n';
import type { DateFormat } from './types';

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Formats a date (and optionally time) for use in dynamic stamps. */
export function formatDateTime(date: Date, format: DateFormat, includeTime = true): string {
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const time24 = `${hh}:${mm}`;

  switch (format) {
    case 'iso':
      return includeTime ? `${y}-${m}-${d} ${time24}` : `${y}-${m}-${d}`;
    case 'us': {
      const h12 = date.getHours() % 12 || 12;
      const ampm = date.getHours() < 12 ? 'AM' : 'PM';
      return includeTime ? `${m}/${d}/${y} ${h12}:${mm} ${ampm}` : `${m}/${d}/${y}`;
    }
    case 'eu':
      return includeTime ? `${d}-${m}-${y} ${time24}` : `${d}-${m}-${y}`;
    case 'locale':
    default: {
      const opts: Intl.DateTimeFormatOptions = includeTime
        ? { dateStyle: 'medium', timeStyle: 'short' }
        : { dateStyle: 'medium' };
      return new Intl.DateTimeFormat(currentLocale(), opts).format(date);
    }
  }
}
