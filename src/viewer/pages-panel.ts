import type { PDFDocumentProxy } from 'pdfjs-dist';
import { el } from '../shared/dom';
import { t } from '../shared/i18n';
import type { PageOp } from '../pdf/edit';
import { confirmDialog, toast } from './ui';

export interface PagesPanelHost {
  pdf: () => PDFDocumentProxy | null;
  currentPage: () => number;
  goTo: (page: number) => void;
  /** Applies page operations (reorder/delete/rotate) and reloads the document. */
  applyOps: (ops: PageOp[]) => Promise<void>;
  /** Inserts the chosen PDFs so they start at 0-based index `at`. */
  insertFiles: (at: number) => Promise<void>;
  extract: (pages: number[]) => Promise<void>;
}

const THUMB_WIDTH = 160;

/** Left-hand page organiser: thumbnails with drag-to-reorder, rotate, delete, insert and extract. */
export class PagesPanel {
  private open = false;
  private selected = new Set<number>();
  private thumbs: HTMLElement;
  private renderToken = 0;

  constructor(private root: HTMLElement, private main: HTMLElement, private host: PagesPanelHost) {
    this.thumbs = el('div', { class: 'thumbs' });
  }

  get isOpen(): boolean {
    return this.open;
  }

  toggle(force?: boolean): void {
    this.open = force ?? !this.open;
    this.root.classList.toggle('hidden', !this.open);
    this.main.classList.toggle('with-pages', this.open);
    if (this.open) void this.refresh();
  }

  /** Re-renders thumbnails (call after the document changed). */
  async refresh(): Promise<void> {
    if (!this.open) return;
    const pdf = this.host.pdf();
    this.root.innerHTML = '';
    this.selected.clear();
    const close = el('button', { class: 'tb icon', text: '✕', title: t('close') });
    close.addEventListener('click', () => this.toggle(false));
    this.root.append(el('header', {}, [el('span', { text: t('pagesPanelTitle') }), close]));
    if (!pdf) {
      this.root.append(el('p', { class: 'muted', style: 'padding:12px', text: t('openPdfFirst') }));
      return;
    }
    const actions = el('div', { class: 'panel-actions' });
    const insertBtn = el('button', { text: t('pagesInsert'), title: t('pagesInsertTitle') });
    insertBtn.addEventListener('click', () => {
      const at = this.selected.size ? Math.max(...this.selected) : pdf.numPages;
      void this.host.insertFiles(at);
    });
    const rotateCcwBtn = el('button', { text: '↺ ' + t('pagesRotate'), title: t('pagesRotateCcwTitle') });
    rotateCcwBtn.addEventListener('click', () => this.rotateSelected(pdf, -90));
    const rotateBtn = el('button', { text: '↻ ' + t('pagesRotate'), title: t('pagesRotateTitle') });
    rotateBtn.addEventListener('click', () => this.rotateSelected(pdf, 90));
    const deleteBtn = el('button', { text: t('delete'), class: 'danger' });
    deleteBtn.addEventListener('click', () => void this.deleteSelected(pdf));
    const extractBtn = el('button', { text: t('pagesExtract'), title: t('pagesExtractTitle') });
    extractBtn.addEventListener('click', () => {
      const pages = this.selected.size ? [...this.selected].sort((a, b) => a - b) : [this.host.currentPage()];
      void this.host.extract(pages);
    });
    const selectAll = el('button', { text: t('pagesSelectAll') });
    selectAll.addEventListener('click', () => {
      const all = this.selected.size === pdf.numPages;
      this.selected.clear();
      if (!all) for (let i = 1; i <= pdf.numPages; i++) this.selected.add(i);
      this.thumbs.querySelectorAll<HTMLElement>('.thumb').forEach((n) => {
        const p = Number(n.dataset['page']);
        n.classList.toggle('selected', this.selected.has(p));
        n.querySelector('input')!.checked = this.selected.has(p);
      });
    });
    actions.append(insertBtn, rotateCcwBtn, rotateBtn, deleteBtn, extractBtn, selectAll);
    this.root.append(actions, el('p', { class: 'muted', style: 'font-size:11px;padding:0 10px;margin:6px 0 0', text: t('pagesHint') }));
    this.thumbs = el('div', { class: 'thumbs' });
    this.root.append(this.thumbs);

    const token = ++this.renderToken;
    const order = Array.from({ length: pdf.numPages }, (_, i) => i + 1);
    for (const page of order) {
      this.thumbs.append(this.thumbNode(page, pdf));
    }
    this.markCurrent(this.host.currentPage());
    // Render lazily in order; abort if the panel was refreshed in the meantime.
    for (const page of order) {
      if (token !== this.renderToken) return;
      await this.renderThumb(page, pdf);
    }
  }

  markCurrent(page: number): void {
    this.thumbs.querySelectorAll<HTMLElement>('.thumb').forEach((n) => n.classList.toggle('current', Number(n.dataset['page']) === page));
  }

  private thumbNode(page: number, pdf: PDFDocumentProxy): HTMLElement {
    const check = el('input', { type: 'checkbox', title: t('pagesSelect') });
    const canvas = el('canvas', { width: THUMB_WIDTH, height: Math.round(THUMB_WIDTH * 1.3) });
    const node = el('div', { class: 'thumb', 'data-page': page, draggable: 'true' }, [
      check,
      canvas,
      el('div', { class: 'num', text: String(page) }),
    ]);
    const rotCcw = el('button', { text: '↺', title: t('pagesRotateCcwTitle') });
    rotCcw.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.host.applyOps(this.opsFor(pdf, (p) => (p === page ? { rotate: -90 } : {})));
    });
    const rot = el('button', { text: '↻', title: t('pagesRotateTitle') });
    rot.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.host.applyOps(this.opsFor(pdf, (p) => (p === page ? { rotate: 90 } : {})));
    });
    const del = el('button', { text: '✕', title: t('delete'), class: 'danger' });
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (pdf.numPages === 1) return toast(t('pagesCannotDeleteLast'), 'error');
      void this.host.applyOps(this.opsFor(pdf).filter((o) => o.source !== page));
    });
    node.append(el('div', { class: 'thumb-actions' }, [rotCcw, rot, del]));
    check.addEventListener('click', (e) => e.stopPropagation());
    check.addEventListener('change', () => {
      if (check.checked) this.selected.add(page);
      else this.selected.delete(page);
      node.classList.toggle('selected', check.checked);
    });
    node.addEventListener('click', () => this.host.goTo(page));
    node.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('text/plain', String(page));
      node.classList.add('dragging');
    });
    node.addEventListener('dragend', () => {
      node.classList.remove('dragging');
      this.thumbs.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
    });
    node.addEventListener('dragover', (e) => {
      e.preventDefault();
      const r = node.getBoundingClientRect();
      const before = e.clientY < r.top + r.height / 2;
      node.classList.toggle('drop-before', before);
      node.classList.toggle('drop-after', !before);
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-before', 'drop-after'));
    node.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = Number(e.dataTransfer?.getData('text/plain'));
      if (!from || from === page) return;
      const r = node.getBoundingClientRect();
      const before = e.clientY < r.top + r.height / 2;
      const order = Array.from({ length: pdf.numPages }, (_, i) => i + 1).filter((p) => p !== from);
      const idx = order.indexOf(page) + (before ? 0 : 1);
      order.splice(idx, 0, from);
      void this.host.applyOps(order.map((source) => ({ source })));
    });
    return node;
  }

  private async renderThumb(page: number, pdf: PDFDocumentProxy) {
    const node = this.thumbs.querySelector<HTMLElement>(`.thumb[data-page="${page}"]`);
    const canvas = node?.querySelector('canvas');
    if (!canvas) return;
    try {
      const p = await pdf.getPage(page);
      const vp0 = p.getViewport({ scale: 1 });
      const scale = THUMB_WIDTH / vp0.width;
      const vp = p.getViewport({ scale: scale * (window.devicePixelRatio || 1) });
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      canvas.style.width = `${THUMB_WIDTH}px`;
      canvas.style.height = `${Math.floor(vp.height / (window.devicePixelRatio || 1))}px`;
      const ctx = canvas.getContext('2d')!;
      await p.render({ canvasContext: ctx, canvas: null, viewport: vp }).promise;
    } catch {
      /* page may have been destroyed by a reload */
    }
  }

  private opsFor(pdf: PDFDocumentProxy, patch: (page: number) => Partial<PageOp> = () => ({})): PageOp[] {
    return Array.from({ length: pdf.numPages }, (_, i) => ({ source: i + 1, ...patch(i + 1) }));
  }

  private rotateSelected(pdf: PDFDocumentProxy, rotate: 90 | -90) {
    const targets = this.selected.size ? this.selected : new Set([this.host.currentPage()]);
    void this.host.applyOps(this.opsFor(pdf, (p) => (targets.has(p) ? { rotate } : {})));
  }

  private async deleteSelected(pdf: PDFDocumentProxy) {
    const targets = this.selected.size ? [...this.selected] : [this.host.currentPage()];
    if (targets.length >= pdf.numPages) return toast(t('pagesCannotDeleteLast'), 'error');
    if (targets.length > 1 && !(await confirmDialog(t('delete'), t('pagesDeleteConfirm', targets.length), t('delete')))) return;
    void this.host.applyOps(this.opsFor(pdf).filter((o) => !targets.includes(o.source)));
  }
}
