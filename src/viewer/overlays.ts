import type { PDFViewer } from './pdfjs';
import { clampRectToPage, displayedSize, type PageBox, type Rect } from '../pdf/geometry';
import { defaultMarkupColor } from '../pdf/edit';
import { cssFont, cssFontFamily, cssTextDecoration, effectiveWeight } from '../shared/fonts';
import { t } from '../shared/i18n';
import { uid } from '../shared/storage';
import type { Overlay, OverlayKind } from '../shared/types';
import { el } from './ui';

type Listener = () => void;

interface HistoryEntry {
  before: Overlay[];
  after: Overlay[];
}

const MAX_HISTORY = 100;

/** Overlay fields that change how typed text is laid out (box must be re-measured). */
const TEXT_LAYOUT_KEYS: ReadonlyArray<keyof Overlay> = ['fontSize', 'fontFamily', 'bold', 'italic'];

/** Ctrl/Cmd shortcuts available while typing in a text overlay. */
const TEXT_SHORTCUTS: Record<string, 'bold' | 'italic' | 'underline'> = { b: 'bold', i: 'italic', u: 'underline' };

/** Holds every element the user added on top of the document and renders them per page. */
export class OverlayManager {
  private overlays = new Map<string, Overlay>();
  private listeners = new Set<Listener>();
  private selectedId: string | null = null;
  /** Text overlay whose editor should grab focus once its node is (re)created. */
  private pendingFocusId: string | null = null;
  private viewer: PDFViewer | null = null;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  /** Snapshot taken at the start of a drag/resize so the whole gesture is one undo step. */
  private gestureBefore: Overlay | null = null;
  onSelect?: (overlay: Overlay | null) => void;

  attach(viewer: PDFViewer): void {
    this.viewer = viewer;
    viewer.eventBus.on('pagerendered', (evt: { pageNumber: number; isDetailView?: boolean }) => {
      if (evt.isDetailView) return;
      this.renderPage(evt.pageNumber);
    });
    document.addEventListener('pointerdown', (e) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.overlay') && !target.closest('.toolOptions') && !target.closest('.notePopup')) this.select(null);
    });
    document.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      const typing = active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.tagName === 'SELECT');
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId && !typing) {
        e.preventDefault();
        this.remove(this.selectedId);
      }
      if ((e.ctrlKey || e.metaKey) && !typing) {
        if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          this.undo();
        } else if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) {
          e.preventDefault();
          this.redo();
        }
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

  get(id: string): Overlay | undefined {
    return this.overlays.get(id);
  }

  get count(): number {
    return this.overlays.size;
  }

  get selected(): Overlay | null {
    return this.selectedId ? (this.overlays.get(this.selectedId) ?? null) : null;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  // ---------- history ----------

  /** Records an externally-made change (e.g. a slider drag) as one undo step. */
  recordChange(before: Overlay, after: Overlay): void {
    this.record([before], [after]);
  }

  private record(before: Overlay[], after: Overlay[]) {
    this.undoStack.push({ before: before.map(clone), after: after.map(clone) });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
  }

  private applyState(remove: Overlay[], restore: Overlay[]) {
    const pages = new Set<number>();
    for (const ov of remove) {
      this.overlays.delete(ov.id);
      this.nodeFor(ov.id)?.remove();
      pages.add(ov.page);
    }
    for (const ov of restore) {
      this.overlays.set(ov.id, clone(ov));
      this.nodeFor(ov.id)?.remove();
      pages.add(ov.page);
    }
    for (const p of pages) this.renderPage(p);
    if (this.selectedId && !this.overlays.has(this.selectedId)) this.select(null);
    this.emit();
  }

  undo(): void {
    const entry = this.undoStack.pop();
    if (!entry) return;
    this.redoStack.push(entry);
    this.applyState(entry.after, entry.before);
  }

  redo(): void {
    const entry = this.redoStack.pop();
    if (!entry) return;
    this.undoStack.push(entry);
    this.applyState(entry.before, entry.after);
  }

  // ---------- geometry helpers ----------

  clear(): void {
    const before = this.all();
    this.overlays.clear();
    this.selectedId = null;
    document.querySelectorAll('.overlayLayer').forEach((l) => (l.innerHTML = ''));
    if (before.length) this.record(before, []);
    this.emit();
  }

  /** Replaces all overlays without touching history (used after page operations). */
  replaceAll(next: Overlay[]): void {
    this.overlays = new Map(next.map((o) => [o.id, clone(o)]));
    this.selectedId = null;
    this.undoStack = [];
    this.redoStack = [];
    document.querySelectorAll('.overlayLayer').forEach((l) => (l.innerHTML = ''));
    this.emit();
  }

  pageBox(pageNumber: number): PageBox | null {
    const pv = this.viewer?.getPageView(pageNumber - 1);
    if (!pv?.viewport) return null;
    const vb = pv.viewport.viewBox as number[];
    return { width: vb[2]! - vb[0]!, height: vb[3]! - vb[1]!, rotation: pv.viewport.rotation };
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
    return this.pointOnPage(page, clientX, clientY);
  }

  /** Converts a client position to displayed points on a specific page (may be outside its bounds). */
  pointOnPage(page: number, clientX: number, clientY: number): { page: number; x: number; y: number } | null {
    const pageDiv = this.viewer?.getPageView(page - 1)?.div as HTMLElement | undefined;
    if (!pageDiv) return null;
    // The overlay layer is positioned inside the page's border, so measure from the padding box.
    const r = pageDiv.getBoundingClientRect();
    const left = r.left + pageDiv.clientLeft;
    const top = r.top + pageDiv.clientTop;
    const k = this.cssPerPoint(page);
    return { page, x: (clientX - left) / k, y: (clientY - top) / k };
  }

  // ---------- CRUD ----------

  add(partial: Omit<Overlay, 'id'>, opts: { focus?: boolean; select?: boolean } = {}): Overlay {
    const box = this.pageBox(partial.page);
    const rect = box && !partial.quads ? clampRectToPage(partial, box) : partial;
    const ov: Overlay = { ...partial, ...rect, id: uid(), createdAt: partial.createdAt ?? Date.now() };
    this.overlays.set(ov.id, ov);
    if (opts.select !== false) this.select(ov.id);
    if (opts.focus && ov.kind === 'text') this.pendingFocusId = ov.id;
    if (ov.kind === 'note') this.pendingFocusId = ov.id;
    this.renderPage(ov.page);
    this.record([], [ov]);
    this.emit();
    return ov;
  }

  /** Adds several overlays as one undo step (e.g. headers on every page). */
  addMany(items: Array<Omit<Overlay, 'id'>>): Overlay[] {
    const created: Overlay[] = [];
    for (const partial of items) {
      const ov: Overlay = { ...partial, id: uid(), createdAt: Date.now() };
      this.overlays.set(ov.id, ov);
      created.push(ov);
    }
    for (const p of new Set(created.map((o) => o.page))) this.renderPage(p);
    this.record([], created);
    this.emit();
    return created;
  }

  update(id: string, patch: Partial<Overlay>, opts: { history?: boolean } = {}): void {
    const ov = this.overlays.get(id);
    if (!ov) return;
    const before = clone(ov);
    Object.assign(ov, patch);
    const node = this.nodeFor(id);
    if (node) {
      if ('color' in patch || 'fill' in patch || 'strokeWidth' in patch || 'opacity' in patch || 'points' in patch || 'text' in patch) {
        node.replaceWith(this.createNode(ov));
      } else this.applyGeometry(node, ov);
      const ta = this.nodeFor(id)?.querySelector('textarea');
      if (ov.kind === 'text' && ta && TEXT_LAYOUT_KEYS.some((k) => k in patch)) this.autoSizeText(ov, ta);
    }
    if (opts.history !== false) this.record([before], [ov]);
    this.emit();
  }

  remove(id: string): void {
    const ov = this.overlays.get(id);
    if (!ov) return;
    this.overlays.delete(id);
    this.nodeFor(id)?.remove();
    if (this.selectedId === id) this.select(null);
    this.record([ov], []);
    this.emit();
  }

  removeGroup(group: string): number {
    const victims = this.all().filter((o) => o.group === group);
    for (const ov of victims) {
      this.overlays.delete(ov.id);
      this.nodeFor(ov.id)?.remove();
    }
    if (this.selectedId && !this.overlays.has(this.selectedId)) this.select(null);
    if (victims.length) this.record(victims, []);
    this.emit();
    return victims.length;
  }

  hasGroup(group: string): boolean {
    return this.all().some((o) => o.group === group);
  }

  select(id: string | null): void {
    if (this.selectedId === id) return;
    if (this.selectedId) this.nodeFor(this.selectedId)?.classList.remove('selected');
    this.selectedId = id;
    if (id) this.nodeFor(id)?.classList.add('selected');
    this.onSelect?.(this.selected);
  }

  private nodeFor(id: string): HTMLElement | null {
    return document.querySelector(`.overlay[data-id="${id}"]`);
  }

  // ---------- rendering ----------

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
      if (ov.page !== pageNumber || existing.has(ov.id)) continue;
      const node = this.createNode(ov);
      layer.append(node);
      if (this.pendingFocusId === ov.id) {
        const ta = node.querySelector('textarea');
        if (ta) {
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
    node.style.opacity = String(ov.opacity ?? 1);
    node.style.transform = ov.rotation ? `rotate(${ov.rotation}deg)` : '';
    if (ov.kind === 'text') {
      node.style.background = ov.fill ?? '';
      const ta = node.querySelector('textarea');
      if (ta) {
        const { bold, italic } = effectiveWeight(ov);
        ta.style.fontSize = `calc(${s} * ${ov.fontSize ?? 12}px)`;
        ta.style.fontFamily = cssFontFamily(ov.fontFamily, ov.docFont);
        ta.style.fontWeight = bold ? 'bold' : 'normal';
        ta.style.fontStyle = italic ? 'italic' : 'normal';
        ta.style.lineHeight = String(ov.lineHeight ?? 1.2);
        // Line up with the text being replaced (whiteout): extra space above and to the left.
        const padTop = ov.padTop ?? 0;
        ta.style.paddingTop = padTop > 0 ? `calc(${s} * ${padTop}px)` : '0';
        ta.style.marginTop = padTop < 0 ? `calc(${s} * ${padTop}px)` : '0';
        ta.style.height = padTop < 0 ? `calc(100% - ${s} * ${padTop}px)` : '100%';
        ta.style.paddingLeft = `calc(${s} * ${2 + (ov.padLeft ?? 0)}px)`;
        ta.style.textDecoration = cssTextDecoration(ov);
        ta.style.textAlign = ov.align ?? 'left';
      }
      node.style.color = ov.color ?? '#000';
    }
    if (ov.kind === 'check') node.style.color = ov.color ?? '#000';
  }

  private createNode(ov: Overlay): HTMLElement {
    const node = el('div', { class: `overlay ${ov.kind}${ov.locked ? ' locked' : ''}${ov.redact ? ' redact-pending' : ''}`, 'data-id': ov.id });
    if (ov.redact) node.title = t('redactPendingTitle');
    switch (ov.kind) {
      case 'image':
        if (ov.dataUrl) node.append(el('img', { src: ov.dataUrl, alt: '', draggable: false }));
        break;
      case 'check':
        node.innerHTML =
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5.5 5.5L20 6"/></svg>';
        break;
      case 'text':
        this.buildText(node, ov);
        break;
      case 'rect':
      case 'ellipse':
      case 'line':
      case 'arrow':
      case 'ink':
        node.append(this.shapeSvg(ov));
        break;
      case 'highlight':
      case 'underline':
      case 'strikeout':
        this.buildMarkup(node, ov);
        break;
      case 'note':
        this.buildNote(node, ov);
        break;
    }
    if (!ov.locked) {
      const del = el('button', { class: 'delete', title: t('remove'), text: '✕' });
      del.addEventListener('pointerdown', (e) => e.stopPropagation());
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        this.remove(ov.id);
      });
      node.append(del);
      // Text boxes auto-size, except filled ones (whiteout) whose box is the covered area.
      if ((ov.kind !== 'text' || ov.fill) && ov.kind !== 'note' && !ov.quads) {
        const handle = el('div', { class: 'handle', title: t('ovResize') });
        this.bindResize(handle, ov);
        node.append(handle);
      }
      if (!ov.quads) this.bindDrag(node, ov);
      else node.addEventListener('pointerdown', (e) => { e.stopPropagation(); this.select(ov.id); });
    } else {
      node.addEventListener('pointerdown', (e) => { e.stopPropagation(); this.select(ov.id); });
    }
    this.applyGeometry(node, ov);
    if (this.selectedId === ov.id) node.classList.add('selected');
    return node;
  }

  private buildText(node: HTMLElement, ov: Overlay) {
    const ta = el('textarea', { spellcheck: 'false', placeholder: t('ovTypeHere') });
    ta.value = ov.text ?? '';
    if (ov.locked) ta.readOnly = true;
    let before: Overlay | null = null;
    ta.addEventListener('focus', () => {
      before = clone(ov);
      this.select(ov.id);
      if (this.pendingFocusId === ov.id) this.pendingFocusId = null;
    });
    ta.addEventListener('input', () => {
      ov.text = ta.value;
      this.autoSizeText(ov, ta);
      this.emit();
    });
    ta.addEventListener('blur', () => {
      if (before && before.text !== ov.text) this.record([before], [ov]);
      before = null;
    });
    ta.addEventListener('keydown', (e) => {
      if (ov.locked) return;
      // Enter commits a single-line box (Shift+Enter for a new line); Escape on an empty box removes it.
      if (e.key === 'Enter' && !e.shiftKey && !ov.text?.includes('\n')) {
        e.preventDefault();
        ta.blur();
        this.select(null);
        return;
      }
      if (e.key === 'Escape' && !ta.value.trim()) {
        e.preventDefault();
        ta.blur();
        this.remove(ov.id);
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = TEXT_SHORTCUTS[e.key.toLowerCase()];
      if (!key) return;
      e.preventDefault();
      this.update(ov.id, { [key]: !ov[key] });
    });
    ta.addEventListener('pointerdown', (e) => e.stopPropagation());
    node.append(ta);
    if (!ov.locked) {
      // The textarea swallows pointer events, so the grip is the way to drag a text box.
      const grip = el('span', { class: 'grip', title: t('ovMove'), text: '⠿' });
      const sizer = el('div', { class: 'fontsize' }, [
        grip,
        el('button', { text: 'A−', title: t('ovSmaller'), onclick: () => this.bumpFont(ov, -1) }),
        el('button', { text: 'A+', title: t('ovLarger'), onclick: () => this.bumpFont(ov, +1) }),
      ]);
      sizer.addEventListener('pointerdown', (e) => {
        if (!(e.target as HTMLElement).closest('.grip')) e.stopPropagation(); // the grip bubbles to the drag handler
      });
      node.append(sizer);
    }
  }

  private shapeSvg(ov: Overlay): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${Math.max(ov.w, 0.01)} ${Math.max(ov.h, 0.01)}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const sw = ov.strokeWidth ?? 2;
    const stroke = ov.color ?? 'none';
    const fillC = ov.fill ?? 'none';
    const mk = (tag: string, attrs: Record<string, string | number>) => {
      const n = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
      return n;
    };
    // viewBox is in points, so strokes scale with the page like everything else.
    const common = { stroke, 'stroke-width': sw, fill: fillC, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    switch (ov.kind) {
      case 'rect':
        svg.append(mk('rect', { x: sw / 2, y: sw / 2, width: Math.max(0, ov.w - sw), height: Math.max(0, ov.h - sw), ...common }));
        break;
      case 'ellipse':
        svg.append(mk('ellipse', { cx: ov.w / 2, cy: ov.h / 2, rx: Math.max(0, ov.w / 2 - sw / 2), ry: Math.max(0, ov.h / 2 - sw / 2), ...common }));
        break;
      case 'line':
      case 'arrow': {
        const pts = ov.points ?? [{ x: 0, y: 0 }, { x: ov.w, y: ov.h }];
        const a = pts[0]!, b = pts[pts.length - 1]!;
        svg.setAttribute('overflow', 'visible');
        svg.append(mk('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...common, fill: 'none' }));
        if (ov.kind === 'arrow') {
          const size = Math.max(8, sw * 4);
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          const p1 = { x: b.x - size * Math.cos(ang - Math.PI / 7), y: b.y - size * Math.sin(ang - Math.PI / 7) };
          const p2 = { x: b.x - size * Math.cos(ang + Math.PI / 7), y: b.y - size * Math.sin(ang + Math.PI / 7) };
          svg.append(mk('polygon', { points: `${b.x},${b.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`, fill: stroke, stroke: 'none' }));
        }
        break;
      }
      case 'ink': {
        const pts = ov.points ?? [];
        svg.setAttribute('overflow', 'visible');
        svg.append(mk('polyline', { points: pts.map((p) => `${p.x},${p.y}`).join(' '), ...common, fill: 'none' }));
        break;
      }
    }
    return svg;
  }

  private buildMarkup(node: HTMLElement, ov: Overlay) {
    const color = ov.color ?? defaultMarkupColor(ov.kind);
    const s = 'var(--total-scale-factor)';
    for (const q of ov.quads ?? [ov]) {
      const piece = el('div', { class: `markup ${ov.kind}` });
      piece.style.left = `calc(${s} * ${q.x - ov.x}px)`;
      piece.style.top = `calc(${s} * ${q.y - ov.y}px)`;
      piece.style.width = `calc(${s} * ${q.w}px)`;
      piece.style.height = `calc(${s} * ${q.h}px)`;
      piece.style.setProperty('--markup-color', color);
      node.append(piece);
    }
  }

  private buildNote(node: HTMLElement, ov: Overlay) {
    node.style.setProperty('--note-color', ov.color ?? defaultMarkupColor('note'));
    node.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" fill="var(--note-color)" stroke="#5c4300" stroke-width="1.2"/><path d="M7 8h10M7 11.5h7" stroke="#5c4300" stroke-width="1.4" stroke-linecap="round"/></svg>';
    node.title = ov.text ?? '';
    let popup: HTMLElement | null = null;
    const openPopup = () => {
      if (popup) return;
      const ta = el('textarea', { placeholder: t('notePlaceholder'), rows: 4 });
      ta.value = ov.text ?? '';
      const before = clone(ov);
      ta.addEventListener('input', () => {
        ov.text = ta.value;
        node.title = ta.value;
        this.emit();
      });
      ta.addEventListener('pointerdown', (e) => e.stopPropagation());
      const close = el('button', { class: 'tb icon', text: '✕', title: t('close') });
      const meta = el('div', { class: 'notePopup-meta', text: ov.author || '' });
      popup = el('div', { class: 'notePopup' }, [el('div', { class: 'notePopup-head' }, [meta, close]), ta]);
      popup.addEventListener('pointerdown', (e) => e.stopPropagation());
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        if (before.text !== ov.text) this.record([before], [ov]);
        popup?.remove();
        popup = null;
      });
      node.append(popup);
      setTimeout(() => ta.focus(), 0);
    };
    node.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.notePopup, .delete')) return;
      openPopup();
    });
    if (this.pendingFocusId === ov.id) {
      this.pendingFocusId = null;
      setTimeout(openPopup, 0);
    }
  }

  private bumpFont(ov: Overlay, dir: number) {
    const before = clone(ov);
    ov.fontSize = Math.max(6, Math.min(72, (ov.fontSize ?? 12) + dir * 2));
    const node = this.nodeFor(ov.id);
    const ta = node?.querySelector('textarea');
    if (node) this.applyGeometry(node, ov);
    if (ta) this.autoSizeText(ov, ta);
    this.record([before], [ov]);
    this.emit();
  }

  /** Grows the text box to fit its content (measured in points). */
  private autoSizeText(ov: Overlay, ta: HTMLTextAreaElement) {
    const size = ov.fontSize ?? 12;
    const lines = (ov.text ?? '').split('\n');
    const canvas = document.createElement('canvas').getContext('2d')!;
    canvas.font = cssFont(ov);
    const widest = Math.max(40, ...lines.map((l) => canvas.measureText(l || ' ').width)) + 8 + (ov.padLeft ?? 0);
    const h = Math.max(1, lines.length) * size * (ov.lineHeight ?? 1.2) + 4 + (ov.padTop ?? 0);
    const box = this.pageBox(ov.page);
    const maxW = box ? displayedSize(box).width - ov.x : Infinity;
    // Never shrink below the size the box was created with (e.g. a whiteout area).
    ov.w = Math.max(ov.w, Math.min(widest, maxW));
    ov.h = Math.max(ov.h, h);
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
      this.gestureBefore = clone(ov);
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
        if (moved) {
          if (this.gestureBefore) this.record([this.gestureBefore], [ov]);
          this.emit();
        } else if (ov.kind === 'text') node.querySelector('textarea')?.focus();
        this.gestureBefore = null;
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
      const before = clone(ov);
      const keepAspect = ov.lockAspect === true || ov.kind === 'image' || ov.kind === 'check';
      const scalePoints = ov.points && (ov.kind === 'line' || ov.kind === 'arrow' || ov.kind === 'ink') ? ov.points.map((p) => ({ ...p })) : null;
      const move = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / k;
        const dy = (ev.clientY - startY) / k;
        let w = Math.max(4, origin.w + dx);
        let h = Math.max(4, origin.h + dy);
        if (keepAspect) {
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
        if (scalePoints) {
          const sx = origin.w ? w / origin.w : 1, sy = origin.h ? h / origin.h : 1;
          ov.points = scalePoints.map((p) => ({ x: p.x * sx, y: p.y * sy }));
          node.querySelector('svg')?.replaceWith(this.shapeSvg(ov));
        } else if (ov.kind === 'rect' || ov.kind === 'ellipse') {
          node.querySelector('svg')?.replaceWith(this.shapeSvg(ov));
        }
        this.applyGeometry(node, ov);
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        try { handle.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        this.record([before], [ov]);
        this.emit();
      };
      handle.setPointerCapture(e.pointerId);
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }
}

function clone(o: Overlay): Overlay {
  return { ...o, points: o.points?.map((p) => ({ ...p })), quads: o.quads?.map((q) => ({ ...q })) };
}

export function isShapeKind(kind: OverlayKind): boolean {
  return kind === 'rect' || kind === 'ellipse' || kind === 'line' || kind === 'arrow' || kind === 'ink';
}
