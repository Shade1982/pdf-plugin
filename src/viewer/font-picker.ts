/**
 * Picker for fonts installed on this computer (Local Font Access). Lists
 * families with their styles, previewed in the font itself, filtered as you type.
 */
import { el } from '../shared/dom';
import { classifyFontName, type DocFontInfo } from '../shared/fonts';
import { t } from '../shared/i18n';
import type { InstalledFontChoice } from './editing';
import { listInstalledFonts, type InstalledFace } from './local-fonts';
import { openDialog } from './ui';

export async function openFontPicker(): Promise<InstalledFontChoice | null> {
  const h = openDialog<InstalledFontChoice | null>(t('fontPickerTitle'), { width: '520px' });
  const filter = el('input', { type: 'search', placeholder: t('fontPickerFilter'), style: 'width:100%' });
  const list = el('div', { class: 'font-list' });
  h.body.append(filter, list);
  list.textContent = t('fontPickerLoading');
  const faces = await listInstalledFonts();
  if (!faces.length) {
    list.textContent = t('fontPickerNone');
    h.footer.append(el('button', { text: t('close'), onclick: () => h.close(null) }));
    return (await h.result) ?? null;
  }
  const families = new Map<string, InstalledFace[]>();
  for (const f of faces) {
    const arr = families.get(f.family) ?? [];
    arr.push(f);
    families.set(f.family, arr);
  }
  const sorted = [...families.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const styleOrder = (s: string) => (/^(regular|normal|book|roman)$/i.test(s) ? 0 : /^bold$/i.test(s) ? 2 : /italic|oblique/i.test(s) && /bold/i.test(s) ? 3 : /italic|oblique/i.test(s) ? 1 : 4);

  const render = () => {
    const q = filter.value.trim().toLowerCase();
    list.textContent = '';
    let shown = 0;
    for (const [family, fs] of sorted) {
      if (q && !family.toLowerCase().includes(q)) continue;
      if (++shown > 400) break;
      const row = el('div', { class: 'font-row' });
      row.append(el('span', { class: 'font-name', text: family, style: `font-family: "${family}"` }));
      const styles = el('span', { class: 'font-styles' });
      for (const face of fs.sort((a, b) => styleOrder(a.style) - styleOrder(b.style) || a.style.localeCompare(b.style))) {
        const cls = classifyFontName(face.postscriptName);
        const bold = /bold|black|heavy|semibold|demibold/i.test(face.style) || cls.bold;
        const italic = /italic|oblique/i.test(face.style) || cls.italic;
        styles.append(
          el('button', {
            type: 'button',
            class: 'font-style',
            text: face.style,
            style: `font-family: "${family}"; font-weight: ${bold ? 'bold' : 'normal'}; font-style: ${italic ? 'italic' : 'normal'}`,
            onclick: () => {
              const docFont: DocFontInfo = { source: 'installed', name: face.fullName || face.postscriptName, installed: face.postscriptName, css: `"${family}"`, twin: cls.twin, standard: cls.standard, bold, italic };
              h.close({ docFont, bold, italic, label: face.fullName || `${family} ${face.style}` });
            },
          }),
        );
      }
      row.append(styles);
      list.append(row);
    }
    if (!shown) list.append(el('p', { class: 'muted', text: t('findNoMatches') }));
  };
  filter.addEventListener('input', render);
  render();
  filter.focus();
  h.footer.append(el('button', { text: t('cancel'), onclick: () => h.close(null) }));
  return (await h.result) ?? null;
}
