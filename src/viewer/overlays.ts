import type { PDFViewer } from './pdfjs';
import { clampRectToPage, displayedSize, type PageBox, type Rect } from '../pdf/geometry';
import { t } from '../shared/i18n';
import { uid } from '../shared/storage';
import type { Overlay } from '../shared/types';
import { el } from './ui';

type Listener = () => void;

/** Holds every element the user added on top of the document and renders them per page. */
export class OverlayManager {
  private overlays = new Map<string, Overlay>();
  private listeners = new Set<Listener>();
  private selectedId: string | null = null;
  /** Text overlay whose editor should grab focus once its node is (re)created. */
  private pendingFocusId: string | null = null;
  private viewer: PDFViewer | null = null;

  attach(viewer: PDFViewer): void {
    this.viewer = viewer;
    viewer.eventBus.on('pagerendered', (evt: { pageNumber: number; isDetailView?: boolean }) => {
      if (evt.isDetailView) return;
      this.renderPage(evt.pageNumber);
    });
    document.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      if (!t.closest('.overlay')) this.select(null);
    });
    document.addEventListener('keydown', (e) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) {
        const active = document.activeElement;
        if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) return;
        e.preventDefault();
        this.remove(this.selectedId);
      }
    });
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  all(): Overlay[] {
    return [...this.overlays.values()];
  }

  get count(): number {
    return this.overlays.size;
  }

  clear(): void {
    this.overlays.clear();
    this.selectedId = null;
    document.querySelectorAll('.overlayLayer').forEach((l) => (l.innerHTML = ''));
    this.emit();
  }

  pageBox(pageNumber: number): PageBox | null {
    const pv = this.viewer?.getPageView(pageNumber - 1);
    if (!pv?.viewport) return null;
    const vb = pv.viewport.viewBox as number[];
    return {
      width: (vb[2]! - vb[0]!),
      height: (vb[3]! - vb[1]!),
      rotation: pv.viewport.rotation,
    };
  }

  /** CSS pixels per displayed PDF point for the given page. */
  cssPerPoint(pageNumber: number): number {
    const pv = this.viewer?.getPageView(pageNumber - 1);
    if (!pv?.viewport) return 96 / 72;
    return pv.viewport.scale * (pv.viewport.userUnit ?? 1);
  }

  /** Converts a client (mouse) position to displayed points on the page under it. */
  pointFromClient(clientX: number, clientY: number): { page: number; x: number; y: number } | null {
    const target = document.elementFromPoint(clientX, clientY)?.closest('.page') as HTMLElement | null;
    if (!target) return null;
    const page = Number(target.dataset['pageNumber']);
    if (!page) return null;
    const r = target.getBoundingClientRect();
    const k = this.cssPerPoint(page);
    return { page, x: (clientX - r.left) / k, y: (clientY - r.top) / k };
  }

  add(partial: Omit<Overlay, 'id'>, opts: { focus?: boolean } = {}): Overlay {
    const box = this.pageBox(partial.page);
    const rect = box ? clampRectToPage(partial, box) : partial;
    const ov: Overlay = { ...partial, ...rect, id: uid() };
    this.overlays.set(ov.id, ov);
    this.select(ov.id);
    if (opts.focus && ov.kind === 'text') this.pendingFocusId = ov.id;
    this.renderPage(ov.page);
    this.emit();
    return ov;
  }

  update(id: string, patch: Partial<Overlay>): void {
    const ov = this.overlays.get(id);
    if (!ov) return;
    Object.assign(ov, patch);
    const node = this.nodeFor(id);
    if (node) this.applyGeometry(node, ov);
    this.emit();
  }

  remove(id: string): void {
    const ov = this.overlays.get(id);
    if (!ov) return;
    this.overlays.delete(id);
    this.nodeFor(id)?.remove();
    if (this.selectedId === id) this.selectedId = null;
    this.emit();
  }

  select(id: string | null): void {
    if (this.selectedId === id) return;
    if (this.selectedId) this.nodeFor(this.selectedId)?.classList.remove('selected');
    this.selectedId = id;
    if (id) this.nodeFor(id)?.classList.add('selected');
  }

  private nodeFor(id: string): HTMLElement | null {
    return document.querySelector(`.overlay[data-id="${id}"]`);
  }

  /** Ensures the layer exists on the page div and (re)renders this page's overlays. */
  renderPage(pageNumber: number): void {
    const pv = this.viewer?.getPageView(pageNumber - 1);
    const pageDiv: HTMLElement | undefined = pv?.div;
    if (!pageDiv) return;
    let layer = pageDiv.querySelector<HTMLElement>(':scope > .overlayLayer');
    if (!layer) {
      layer = el('div', { class: 'overlayLayer' });
      pageDiv.append(layer);
    }
    const existing = new Set([...layer.querySelectorAll<HTMLElement>('.overlay')].map((n) => n.dataset['id']));
    for (const ov of this.overlays.values()) {
      if (ov.page !== pageNumber) continue;
      if (existing.has(ov.id)) continue;
      const node = this.createNode(ov);
      layer.append(node);
      if (this.pendingFocusId === ov.id) {
        const ta = node.querySelector('textarea');
        if (ta) {
          // Keep focusing until the editor really has it (page layers can be re-created around us).
          ta.focus();
          requestAnimationFrame(() => {
            if (document.activeElement !== ta) ta.focus();
            if (document.activeElement === ta) this.pendingFocusId = null;
          });
        }
      }
    }
  }

  private applyGeometry(node: HTMLElement, ov: Overlay) {
    const s = 'var(--total-scale-factor)';
    node.style.left = `calc(${s} * ${ov.x}px)`;
    node.style.top = `calc(${s} * ${ov.y}px)`;
    node.style.width = `calc(${s} * ${ov.w}px)`;
    node.style.height = `calc(${s} * ${ov.h}px)`;
    if (ov.kind === 'text') {
      const ta = node.querySelector('textarea');
      if (ta) ta.style.fontSize = `calc(${s} * ${ov.fontSize ?? 12}px)`;
      node.style.color = ov.color ?? '#000';
    }
    if (ov.kind === 'check') node.style.color = ov.color ?? '#000';
  }

  private createNode(ov: Overlay): HTMLElement {
    const node = el('div', { class: `overlay ${ov.kind}`, 'data-id': ov.id });
    if (ov.kind === 'image' && ov.dataUrl) {
      node.append(el('img', { src: ov.dataUrl, alt: '', draggable: false }));
    } else if (ov.kind === 'check') {
      node.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5.5 5.5L20 6"/></svg>';
    } else if (ov.kind === 'text') {
      const ta = el('textarea', { spellcheck: 'false', placeholder: t('ovTypeHere') });
      ta.value = ov.text ?? '';
      ta.addEventListener('input', () => {
        ov.text = ta.value;
        this.autoSizeText(ov, ta);
        this.emit();
      });
      ta.addEventListener('pointerdown', (e) => e.stopPropagation());
      ta.addEventListener('focus', () => {
        this.select(ov.id);
        if (this.pendingFocusId === ov.id) this.pendingFocusId = null;
      });
      node.append(ta);
      const sizer = el('div', { class: 'fontsize' }, [
        el('button', { text: 'A−', title: t('ovSmaller'), onclick: () => this.bumpFont(ov, -1) }),
        el('button', { text: 'A+', title: t('ovLarger'), onclick: () => this.bumpFont(ov, +1) }),
      ]);
      sizer.addEventListener('pointerdown', (e) => e.stopPropagation());
      node.append(sizer);
    }
    const del = el('button', { class: 'delete', title: t('remove'), text: '✕' });
    del.addEventListener('pointerdown', (e) => e.stopPropagation());
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      this.remove(ov.id);
    });
    node.append(del);
    if (ov.kind !== 'text') {
      const handle = el('div', { class: 'handle', title: t('ovResize') });
      this.bindResize(handle, ov);
      node.append(handle);
    }
    this.bindDrag(node, ov);
    this.applyGeometry(node, ov);
    if (this.selectedId === ov.id) node.classList.add('selected');
    return node;
  }

  private bumpFont(ov: Overlay, dir: number) {
    const next = Math.max(6, Math.min(72, (ov.fontSize ?? 12) + dir * 2));
    ov.fontSize = next;
    const node = this.nodeFor(ov.id);
    const ta = node?.querySelector('textarea');
    if (node) this.applyGeometry(node, ov);
    if (ta) this.autoSizeText(ov, ta);
    this.emit();
  }

  /** Grows the text box to fit its content (measured in points). */
  private autoSizeText(ov: Overlay, ta: HTMLTextAreaElement) {
    const size = ov.fontSize ?? 12;
    const lines = (ov.text ?? '').split('\n');
    const canvas = document.createElement('canvas').getContext('2d')!;
    canvas.font = `${size}px Helvetica, Arial, sans-serif`;
    const widest = Math.max(40, ...lines.map((l) => canvas.measureText(l || ' ').width)) + 8;
    const h = Math.max(1, lines.length) * size * 1.2 + 4;
    const box = this.pageBox(ov.page);
    const maxW = box ? displayedSize(box).width - ov.x : Infinity;
    ov.w = Math.min(widest, maxW);
    ov.h = h;
    const node = ta.closest<HTMLElement>('.overlay');
    if (node) this.applyGeometry(node, ov);
  }

  private bindDrag(node: HTMLElement, ov: Overlay) {
    node.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      this.select(ov.id);
      const k = this.cssPerPoint(ov.page);
      const startX = e.clientX, startY = e.clientY;
      const origin = { x: ov.x, y: ov.y };
      const box = this.pageBox(ov.page);
      let moved = false;
      const move = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / k;
        const dy = (ev.clientY - startY) / k;
        if (!moved && Math.hypot(dx, dy) < 1) return;
        moved = true;
        let rect: Rect = { x: origin.x + dx, y: origin.y + dy, w: ov.w, h: ov.h };
        if (box) rect = clampRectToPage(rect, box);
        ov.x = rect.x;
        ov.y = rect.y;
        this.applyGeometry(node, ov);
      };
      const up = () => {
        node.removeEventListener('pointermove', move);
        node.removeEventListener('pointerup', up);
        node.removeEventListener('pointercancel', up);
        try { node.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        if (moved) this.emit();
        else if (ov.kind === 'text') node.querySelector('textarea')?.focus();
      };
      node.setPointerCapture(e.pointerId);
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', up);
      node.addEventListener('pointercancel', up);
    });
  }

  private bindResize(handle: HTMLElement, ov: Overlay) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const k = this.cssPerPoint(ov.page);
      const startX = e.clientX, startY = e.clientY;
      const origin = { w: ov.w, h: ov.h };
      const aspect = ov.w / ov.h;
      const box = this.pageBox(ov.page);
      const node = handle.closest<HTMLElement>('.overlay')!;
      const move = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / k;
        const dy = (ev.clientY - startY) / k;
        let w = Math.max(8, origin.w + dx);
        let h = Math.max(8, origin.h + dy);
        if (ov.lockAspect !== false && ov.kind !== 'text') {
          if (Math.abs(dx) >= Math.abs(dy)) h = w / aspect;
          else w = h * aspect;
        }
        if (box) {
          const size = displayedSize(box);
          const fit = Math.min(1, (size.width - ov.x) / w, (size.height - ov.y) / h);
          w *= fit;
          h *= fit;
        }
        ov.w = w;
        ov.h = h;
        this.applyGeometry(node, ov);
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        try { handle.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        this.emit();
      };
      handle.setPointerCapture(e.pointerId);
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }
}
