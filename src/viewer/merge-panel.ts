import { mergePdfs, pdfPageCount, type MergeSource } from '../pdf/edit';
import { el } from '../shared/dom';
import { t } from '../shared/i18n';
import { putHandoff } from '../shared/handoff';
import { sendToBackground } from '../shared/messages';
import { stripPdfExtension } from '../shared/url';
import type { SidePanel } from './summary-panel';
import { fetchTabPdf, findOpenPdfTabs, type TabPdf } from './tab-sources';
import { downloadBytes, openDialog, readFileBytes, toast } from './ui';

interface MergeItem {
  id: number;
  name: string;
  bytes: Uint8Array;
  pages: number;
  range: string;
}

/** Parses "1-3, 5, 8-" style ranges into 1-based page numbers. */
export function parsePageRange(input: string, total: number): number[] | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const out: number[] = [];
  for (const part of trimmed.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d*)-(\d*)$/.exec(part);
    if (m) {
      const a = m[1] ? Number(m[1]) : 1;
      const b = m[2] ? Number(m[2]) : total;
      if (a < 1 || b > total || a > b) return null;
      for (let i = a; i <= b; i++) out.push(i);
    } else if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (n < 1 || n > total) return null;
      out.push(n);
    } else {
      return null;
    }
  }
  return out;
}

export interface MergePanelOptions {
  /** The currently open document, offered as the first item. */
  current?: { name: string; bytes: () => Promise<Uint8Array> };
  pickFiles: () => Promise<File[]>;
  /** Files to pre-populate the list with (e.g. dropped onto the viewer). */
  initialFiles?: File[];
}

/** Lists PDFs open in other tabs and resolves with the ones the user ticked. */
async function pickOpenTabs(tabs: TabPdf[]): Promise<TabPdf[]> {
  const h = openDialog<TabPdf[]>(t('mergeTabsTitle'), { width: '480px' });
  const boxes: Array<{ box: HTMLInputElement; tab: TabPdf }> = [];
  const addBtn = el('button', { class: 'primary', text: t('mergeTabsAdd') });
  const update = () => (addBtn.disabled = !boxes.some((b) => b.box.checked));
  const list = el('ul', { class: 'tab-pick-list' });
  for (const tab of tabs) {
    const box = el('input', { type: 'checkbox', checked: tabs.length === 1 });
    box.addEventListener('change', update);
    boxes.push({ box, tab });
    const detail = tab.kind === 'viewer' ? t('mergePages', tab.pages) : t('mergeTabsNative');
    list.append(
      el('li', {}, [
        el('label', {}, [
          box,
          el('span', { class: 'name', text: tab.name, title: tab.name }),
          el('span', { class: 'muted', text: tab.host ? `${detail} · ${tab.host}` : detail }),
        ]),
      ]),
    );
  }
  h.body.append(el('p', { class: 'muted', text: t('mergeTabsInfo') }), list);
  addBtn.addEventListener('click', () => h.close(boxes.filter((b) => b.box.checked).map((b) => b.tab)));
  h.footer.append(el('button', { text: t('cancel'), onclick: () => h.close() }), addBtn);
  update();
  return (await h.result) ?? [];
}

export async function showMergePanel(panel: SidePanel, opts: MergePanelOptions): Promise<void> {
  const { body, footer } = panel.open(t('mergeTitle'));
  const items: MergeItem[] = [];
  let nextId = 1;
  const list = el('ul', { class: 'merge-list' });
  const info = el('p', { class: 'muted', text: t('mergeInfo') });
  body.append(info, list);

  const addBytes = async (name: string, bytes: Uint8Array) => {
    try {
      const pages = await pdfPageCount(bytes);
      items.push({ id: nextId++, name, bytes, pages, range: '' });
    } catch {
      toast(t('mergeInvalidPdf', name), 'error');
    }
  };

  const render = () => {
    list.innerHTML = '';
    items.forEach((item, index) => {
      const range = el('input', { class: 'range', type: 'text', placeholder: `1-${item.pages}`, title: t('mergePageRange') });
      range.value = item.range;
      range.addEventListener('input', () => {
        item.range = range.value;
        range.style.borderColor = !range.value || parsePageRange(range.value, item.pages) ? '' : 'var(--danger)';
      });
      const up = el('button', { text: '▲', title: t('mergeMoveUp') });
      up.disabled = index === 0;
      up.addEventListener('click', () => {
        [items[index - 1], items[index]] = [items[index]!, items[index - 1]!];
        render();
      });
      const down = el('button', { text: '▼', title: t('mergeMoveDown') });
      down.disabled = index === items.length - 1;
      down.addEventListener('click', () => {
        [items[index + 1], items[index]] = [items[index]!, items[index + 1]!];
        render();
      });
      const rm = el('button', { text: '✕', title: t('remove'), class: 'danger' });
      rm.addEventListener('click', () => {
        items.splice(index, 1);
        render();
      });
      const li = el('li', { draggable: 'true', 'data-id': item.id }, [
        el('span', { text: '☰', class: 'muted', title: t('mergeDrag') }),
        el('span', { class: 'name', text: item.name, title: item.name }),
        el('span', { class: 'pages', text: t('mergePages', item.pages) }),
        range,
        up,
        down,
        rm,
      ]);
      li.addEventListener('dragstart', (e) => {
        e.dataTransfer?.setData('text/plain', String(item.id));
        li.classList.add('dragging');
      });
      li.addEventListener('dragend', () => li.classList.remove('dragging'));
      li.addEventListener('dragover', (e) => e.preventDefault());
      li.addEventListener('drop', (e) => {
        e.preventDefault();
        const fromId = Number(e.dataTransfer?.getData('text/plain'));
        const from = items.findIndex((i) => i.id === fromId);
        const to = index;
        if (from < 0 || from === to) return;
        const [moved] = items.splice(from, 1);
        items.splice(to, 0, moved!);
        render();
      });
      list.append(li);
    });
    mergeBtn.disabled = items.length < 1;
    const total = items.reduce((n, i) => n + ((i.range && parsePageRange(i.range, i.pages)?.length) || i.pages), 0);
    summary.textContent = items.length ? t('mergeSummary', items.length, total) : '';
  };

  const addBtn = el('button', { text: t('mergeAddFiles') });
  addBtn.addEventListener('click', async () => {
    const files = await opts.pickFiles();
    for (const f of files) await addBytes(f.name, await readFileBytes(f));
    render();
  });
  const tabsBtn = el('button', { text: t('mergeAddFromTabs'), title: t('mergeAddFromTabsHint') });
  tabsBtn.addEventListener('click', async () => {
    tabsBtn.disabled = true;
    try {
      const open = await findOpenPdfTabs();
      if (!open.length) return toast(t('mergeTabsNone'));
      for (const tab of await pickOpenTabs(open)) {
        try {
          const { name, bytes } = await fetchTabPdf(tab);
          await addBytes(name, bytes);
        } catch (e) {
          toast(t('mergeTabsFailed', tab.name, (e as Error).message), 'error');
        }
      }
      render();
    } finally {
      tabsBtn.disabled = false;
    }
  });
  const summary = el('span', { class: 'muted', style: 'flex:1; font-size:12px' });
  const mergeBtn = el('button', { class: 'primary', text: t('mergeButton') });
  const openAfter = el('input', { type: 'checkbox', checked: true });
  const nameInput = el('input', { type: 'text', style: 'width:100%', placeholder: 'combined.pdf' });
  body.append(
    el('div', { class: 'row', style: 'margin-top:10px; flex-wrap:wrap' }, [addBtn, tabsBtn, summary]),
    el('div', { class: 'field', style: 'margin-top:16px' }, [el('label', { text: t('mergeOutputName') }), nameInput]),
    el('label', { class: 'row' }, [openAfter, t('mergeOpenAfter')]),
  );

  mergeBtn.addEventListener('click', async () => {
    const sources: MergeSource[] = [];
    for (const item of items) {
      let pages: number[] | undefined;
      if (item.range.trim()) {
        const parsed = parsePageRange(item.range, item.pages);
        if (!parsed) return toast(t('mergeInvalidRange', item.name), 'error');
        pages = parsed;
      }
      sources.push({ name: item.name, bytes: item.bytes, pages });
    }
    mergeBtn.disabled = true;
    mergeBtn.textContent = t('mergeWorking');
    try {
      const merged = await mergePdfs(sources);
      const name = (nameInput.value.trim() || `${stripPdfExtension(items[0]!.name)}-${t('mergeSuffix')}`).replace(/\.pdf$/i, '') + '.pdf';
      if (openAfter.checked) {
        const id = await putHandoff(name, merged);
        const res = await sendToBackground({ type: 'open-viewer', docId: id });
        if (!res.ok) downloadBytes(merged, name);
      } else {
        downloadBytes(merged, name);
      }
      toast(t('mergeDone', sources.length));
    } catch (e) {
      toast(t('mergeFailed', (e as Error).message), 'error');
    } finally {
      mergeBtn.disabled = false;
      mergeBtn.textContent = t('mergeButton');
    }
  });
  footer.append(mergeBtn);

  if (opts.current) {
    await addBytes(opts.current.name, await opts.current.bytes());
  }
  for (const f of opts.initialFiles ?? []) await addBytes(f.name, await readFileBytes(f));
  render();
}
