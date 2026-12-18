import type { PDFDocumentProxy } from 'pdfjs-dist';
import { displayedSize } from '../pdf/geometry';
import { formatDateTime } from '../shared/datetime';
import { el } from '../shared/dom';
import { t } from '../shared/i18n';
import type { Overlay, Settings } from '../shared/types';
import type { OverlayManager } from './overlays';
import { openDialog } from './ui';

export const HEADER_GROUP = 'header-footer';
export const WATERMARK_GROUP = 'watermark';

type Slot = 'left' | 'center' | 'right';

interface HeaderFooterSpec {
  header: Record<Slot, string>;
  footer: Record<Slot, string>;
  fontSize: number;
  color: string;
  margin: number;
  /** 1-based page to start numbering from. */
  firstPage: number;
}

let lastHeaderSpec: HeaderFooterSpec | null = null;

const DEFAULT_SPEC: HeaderFooterSpec = {
  header: { left: '', center: '', right: '' },
  footer: { left: '', center: '{page} / {pages}', right: '' },
  fontSize: 10,
  color: '#5f6368',
  margin: 28,
  firstPage: 1,
};

function expand(template: string, page: number, pages: number, name: string, settings: Settings): string {
  return template
    .replace(/\{page\}/gi, String(page))
    .replace(/\{pages\}/gi, String(pages))
    .replace(/\{date\}/gi, formatDateTime(new Date(), settings.dateFormat, false))
    .replace(/\{datetime\}/gi, formatDateTime(new Date(), settings.dateFormat, true))
    .replace(/\{file\}/gi, name.replace(/\.pdf$/i, ''))
    .replace(/\{name\}/gi, settings.userName);
}

function measure(text: string, size: number): number {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = `${size}px Helvetica, Arial, sans-serif`;
  return ctx.measureText(text).width + 4;
}

/** Dialog for headers, footers and page numbers; creates locked text overlays on every page. */
export async function openHeaderFooterDialog(overlays: OverlayManager, pdf: PDFDocumentProxy, name: string, settings: Settings): Promise<void> {
  const spec: HeaderFooterSpec = structuredClone(lastHeaderSpec ?? DEFAULT_SPEC);
  const h = openDialog<boolean>(t('headerFooterTitle'), { width: '620px' });

  const slotInput = (row: 'header' | 'footer', slot: Slot) => {
    const input = el('input', { type: 'text', placeholder: slot === 'center' ? '{page} / {pages}' : '', style: 'width:100%' });
    input.value = spec[row][slot];
    input.addEventListener('input', () => (spec[row][slot] = input.value));
    return input;
  };
  const grid = (row: 'header' | 'footer') =>
    el('div', { class: 'field' }, [
      el('label', { text: t(row === 'header' ? 'hfHeader' : 'hfFooter') }),
      el('div', { class: 'row', style: 'gap:6px' }, [slotInput(row, 'left'), slotInput(row, 'center'), slotInput(row, 'right')]),
      el('div', { class: 'row muted', style: 'font-size:11px;gap:6px;justify-content:space-between' }, [
        el('span', { text: t('hfLeft') }),
        el('span', { text: t('hfCenter') }),
        el('span', { text: t('hfRight') }),
      ]),
    ]);

  const size = el('input', { type: 'number', min: 6, max: 24, value: spec.fontSize, style: 'width:70px' });
  size.addEventListener('input', () => (spec.fontSize = Number(size.value) || 10));
  const color = el('input', { type: 'color' });
  color.value = spec.color;
  color.addEventListener('input', () => (spec.color = color.value));
  const first = el('input', { type: 'number', min: 1, max: pdf.numPages, value: 1, style: 'width:70px' });
  first.addEventListener('input', () => (spec.firstPage = Math.max(1, Number(first.value) || 1)));

  h.body.append(
    el('p', { class: 'muted', style: 'margin-top:0', html: t('hfHelp') }),
    grid('header'),
    grid('footer'),
    el('div', { class: 'row', style: 'gap:18px' }, [
      el('label', { class: 'row' }, [t('optFontSize'), size]),
      el('label', { class: 'row' }, [t('colour'), color]),
      el('label', { class: 'row' }, [t('hfFirstPage'), first]),
    ]),
  );
  const apply = el('button', { class: 'primary', text: t('apply') });
  apply.addEventListener('click', () => h.close(true));
  h.footer.append(el('button', { text: t('cancel'), onclick: () => h.close() }), apply);
  if (!(await h.result)) return;
  lastHeaderSpec = structuredClone(spec);
  await applyHeaderFooter(overlays, pdf, name, settings, spec);
}

/** Re-creates the header/footer overlays from the last applied spec (after page operations). */
export async function reapplyHeaderFooter(overlays: OverlayManager, pdf: PDFDocumentProxy, name: string, settings: Settings): Promise<boolean> {
  if (!lastHeaderSpec) return false;
  await applyHeaderFooter(overlays, pdf, name, settings, lastHeaderSpec);
  return true;
}

async function applyHeaderFooter(overlays: OverlayManager, pdf: PDFDocumentProxy, name: string, settings: Settings, spec: HeaderFooterSpec): Promise<void> {
  overlays.removeGroup(HEADER_GROUP);
  const items: Array<Omit<Overlay, 'id'>> = [];
  const total = pdf.numPages - spec.firstPage + 1;
  for (let page = spec.firstPage; page <= pdf.numPages; page++) {
    const box = overlays.pageBox(page) ?? (await pageBoxFromPdf(pdf, page));
    const { width, height } = displayedSize(box);
    const n = page - spec.firstPage + 1;
    for (const row of ['header', 'footer'] as const) {
      for (const slot of ['left', 'center', 'right'] as const) {
        const text = expand(spec[row][slot], n, total, name, settings).trim();
        if (!text) continue;
        const w = measure(text, spec.fontSize);
        const hgt = spec.fontSize * 1.2 + 2;
        const x = slot === 'left' ? spec.margin : slot === 'center' ? (width - w) / 2 : width - spec.margin - w;
        const y = row === 'header' ? spec.margin - hgt / 2 : height - spec.margin - hgt / 2;
        items.push({ page, kind: 'text', x, y, w, h: hgt, text, fontSize: spec.fontSize, color: spec.color, locked: true, group: HEADER_GROUP });
      }
    }
  }
  overlays.addMany(items);
}

/** Dialog for a diagonal (or horizontal) text watermark on every page. */
export async function openWatermarkDialog(overlays: OverlayManager, pdf: PDFDocumentProxy): Promise<void> {
  const h = openDialog<boolean>(t('watermarkTitle'), { width: '520px' });
  const text = el('input', { type: 'text', value: t('watermarkDefault'), style: 'width:100%', maxlength: 60 });
  const size = el('input', { type: 'number', min: 12, max: 200, value: 72, style: 'width:80px' });
  const color = el('input', { type: 'color' });
  color.value = '#d93025';
  const opacity = el('input', { type: 'range', min: 5, max: 80, value: 18 });
  const opacityOut = el('output', { text: '18%' });
  opacity.addEventListener('input', () => (opacityOut.textContent = `${opacity.value}%`));
  const diagonal = el('input', { type: 'checkbox' });
  diagonal.checked = true;
  h.body.append(
    el('div', { class: 'field' }, [el('label', { text: t('watermarkText') }), text]),
    el('div', { class: 'row', style: 'gap:18px;flex-wrap:wrap' }, [
      el('label', { class: 'row' }, [t('optFontSize'), size]),
      el('label', { class: 'row' }, [t('colour'), color]),
      el('label', { class: 'row' }, [t('optOpacity'), opacity, opacityOut]),
      el('label', { class: 'row' }, [diagonal, t('watermarkDiagonal')]),
    ]),
  );
  const apply = el('button', { class: 'primary', text: t('apply') });
  apply.addEventListener('click', () => h.close(true));
  h.footer.append(el('button', { text: t('cancel'), onclick: () => h.close() }), apply);
  setTimeout(() => text.select(), 0);
  if (!(await h.result) || !text.value.trim()) return;

  overlays.removeGroup(WATERMARK_GROUP);
  const fontSize = Number(size.value) || 72;
  const label = text.value.trim();
  const w = measure(label, fontSize);
  const hgt = fontSize * 1.2;
  const items: Array<Omit<Overlay, 'id'>> = [];
  for (let page = 1; page <= pdf.numPages; page++) {
    const box = overlays.pageBox(page) ?? (await pageBoxFromPdf(pdf, page));
    const { width, height } = displayedSize(box);
    items.push({
      page,
      kind: 'text',
      x: (width - w) / 2,
      y: (height - hgt) / 2,
      w,
      h: hgt,
      text: label,
      fontSize,
      color: color.value,
      opacity: Number(opacity.value) / 100,
      rotation: diagonal.checked ? -Math.round((Math.atan2(height, width) * 180) / Math.PI) : 0,
      locked: true,
      group: WATERMARK_GROUP,
    });
  }
  overlays.addMany(items);
}

async function pageBoxFromPdf(pdf: PDFDocumentProxy, page: number) {
  const p = await pdf.getPage(page);
  const vp = p.getViewport({ scale: 1 });
  const vb = vp.viewBox as number[];
  return { width: vb[2]! - vb[0]!, height: vb[3]! - vb[1]!, rotation: vp.rotation };
}
