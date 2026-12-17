import { mergePdfs, pdfPageCount, type MergeSource } from '../pdf/edit';
import { el } from '../shared/dom';
import { putHandoff } from '../shared/handoff';
import { sendToBackground } from '../shared/messages';
import { stripPdfExtension } from '../shared/url';
import type { SidePanel } from './summary-panel';
import { downloadBytes, readFileBytes, toast } from './ui';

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

export async function showMergePanel(panel: SidePanel, opts: MergePanelOptions): Promise<void> {
  const { body, footer } = panel.open('Combine PDFs');
  const items: MergeItem[] = [];
  let nextId = 1;
  const list = el('ul', { class: 'merge-list' });
  const info = el('p', { class: 'muted', text: 'Add files, drag to reorder, optionally choose page ranges (e.g. 1-3, 5).' });
  body.append(info, list);

  const addBytes = async (name: string, bytes: Uint8Array) => {
    try {
      const pages = await pdfPageCount(bytes);
      items.push({ id: nextId++, name, bytes, pages, range: '' });
    } catch {
      toast(`${name} is not a valid PDF`, 'error');
    }
  };

  const render = () => {
    list.innerHTML = '';
    items.forEach((item, index) => {
      const range = el('input', { class: 'range', type: 'text', placeholder: `1-${item.pages}`, title: 'Page range' });
      range.value = item.range;
      range.addEventListener('input', () => {
        item.range = range.value;
        range.style.borderColor = !range.value || parsePageRange(range.value, item.pages) ? '' : 'var(--danger)';
      });
      const up = el('button', { text: '▲', title: 'Move up' });
      up.disabled = index === 0;
      up.addEventListener('click', () => {
        [items[index - 1], items[index]] = [items[index]!, items[index - 1]!];
        render();
      });
      const down = el('button', { text: '▼', title: 'Move down' });
      down.disabled = index === items.length - 1;
      down.addEventListener('click', () => {
        [items[index + 1], items[index]] = [items[index]!, items[index + 1]!];
        render();
      });
      const rm = el('button', { text: '✕', title: 'Remove', class: 'danger' });
      rm.addEventListener('click', () => {
        items.splice(index, 1);
        render();
      });
      const li = el('li', { draggable: 'true', 'data-id': item.id }, [
        el('span', { text: '☰', class: 'muted', title: 'Drag to reorder' }),
        el('span', { class: 'name', text: item.name, title: item.name }),
        el('span', { class: 'pages', text: `${item.pages} p.` }),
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
    summary.textContent = items.length ? `${items.length} file${items.length === 1 ? '' : 's'}, ${total} pages` : '';
  };

  const addBtn = el('button', { text: '+ Add files' });
  addBtn.addEventListener('click', async () => {
    const files = await opts.pickFiles();
    for (const f of files) await addBytes(f.name, await readFileBytes(f));
    render();
  });
  const summary = el('span', { class: 'muted', style: 'flex:1; font-size:12px' });
  const mergeBtn = el('button', { class: 'primary', text: 'Combine' });
  const openAfter = el('input', { type: 'checkbox', checked: true });
  const nameInput = el('input', { type: 'text', style: 'width:100%', placeholder: 'combined.pdf' });
  body.append(
    el('div', { class: 'row', style: 'margin-top:10px' }, [addBtn, summary]),
    el('div', { class: 'field', style: 'margin-top:16px' }, [el('label', { text: 'Output file name' }), nameInput]),
    el('label', { class: 'row' }, [openAfter, 'Open result in a new tab (otherwise download)']),
  );

  mergeBtn.addEventListener('click', async () => {
    const sources: MergeSource[] = [];
    for (const item of items) {
      let pages: number[] | undefined;
      if (item.range.trim()) {
        const parsed = parsePageRange(item.range, item.pages);
        if (!parsed) return toast(`Invalid page range for ${item.name}`, 'error');
        pages = parsed;
      }
      sources.push({ name: item.name, bytes: item.bytes, pages });
    }
    mergeBtn.disabled = true;
    mergeBtn.textContent = 'Combining…';
    try {
      const merged = await mergePdfs(sources);
      const name = (nameInput.value.trim() || `${stripPdfExtension(items[0]!.name)}-combined`).replace(/\.pdf$/i, '') + '.pdf';
      if (openAfter.checked) {
        const id = await putHandoff(name, merged);
        const res = await sendToBackground({ type: 'open-viewer', docId: id });
        if (!res.ok) downloadBytes(merged, name);
      } else {
        downloadBytes(merged, name);
      }
      toast(`Combined ${sources.length} file${sources.length === 1 ? '' : 's'}`);
    } catch (e) {
      toast(`Combine failed: ${(e as Error).message}`, 'error');
    } finally {
      mergeBtn.disabled = false;
      mergeBtn.textContent = 'Combine';
    }
  });
  footer.append(mergeBtn);

  if (opts.current) {
    await addBytes(opts.current.name, await opts.current.bytes());
  }
  for (const f of opts.initialFiles ?? []) await addBytes(f.name, await readFileBytes(f));
  render();
}
