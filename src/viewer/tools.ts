import { defaultMarkupColor } from '../pdf/edit';
import type { Rect } from '../pdf/geometry';
import { DEFAULT_FONT_FAMILY, type TextStyle } from '../shared/fonts';
import type { Overlay, OverlayKind, Point } from '../shared/types';
import type { OverlayManager } from './overlays';
import { el } from './ui';

export type Tool =
  | 'select'
  | 'text'
  | 'check'
  | 'place'
  | 'whiteout'
  | 'blackout'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'ink'
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'note'
  | 'crop';

export interface PlacePayload {
  dataUrl: string;
  /** Size in points. */
  width: number;
  height: number;
  /** Saved signature the image comes from, if any. */
  sourceId?: string;
}

/** Appearance used for the next shape/markup created with a tool. */
export interface ToolStyle extends Required<Omit<TextStyle, 'docFont'>> {
  color: string;
  fill: string | null;
  strokeWidth: number;
  opacity: number;
}

/** Only the typography part of the style, for seeding a text overlay. */
export function textStyleOf(style: ToolStyle): Required<Omit<TextStyle, 'fontSize' | 'docFont'>> {
  const { fontFamily, bold, italic, underline, strike, align } = style;
  return { fontFamily, bold, italic, underline, strike, align };
}

const DRAG_TOOLS: ReadonlySet<Tool> = new Set(['whiteout', 'blackout', 'rect', 'ellipse', 'line', 'arrow', 'ink', 'crop']);
const MARKUP_TOOLS: ReadonlySet<Tool> = new Set(['highlight', 'underline', 'strikeout']);

/** Manages the active tool and converts pointer gestures on pages into overlays. */
export class ToolController {
  private tool: Tool = 'select';
  private payload: PlacePayload | null = null;
  private ghost: HTMLElement | null = null;
  private onToolChange: (tool: Tool) => void;
  style: ToolStyle = {
    color: '#d93025',
    fill: null,
    strokeWidth: 2,
    opacity: 1,
    fontSize: 12,
    fontFamily: DEFAULT_FONT_FAMILY,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    align: 'left',
  };
  author = '';
  /** Called with the displayed-frame rect when the crop tool finishes a drag. */
  onCrop?: (page: number, rect: { x: number; y: number; w: number; h: number }) => void;
  /**
   * Inspects the page text under a whiteout box (font, size, baseline, colour) so the
   * replacement text can match it. Returns overlay fields to merge, or null if no text was found.
   * Slower refinements (e.g. finding the font on this computer) may arrive later via `update`.
   */
  detectText?: (page: number, rect: Rect, update: (patch: Partial<Overlay>) => void) => Promise<Partial<Overlay> | null>;

  constructor(private overlays: OverlayManager, private container: HTMLElement, onToolChange: (tool: Tool) => void) {
    this.onToolChange = onToolChange;
    container.addEventListener('pointerdown', (e) => this.handlePointerDown(e), true);
    container.addEventListener('pointermove', (e) => this.moveGhost(e));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      // Escape leaves an overlay text editor first, then the active tool.
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest('.overlay')) {
        active.blur();
        this.overlays.select(null);
        return;
      }
      if (this.tool !== 'select') this.setTool('select');
    });
    document.addEventListener('selectionchange', () => this.onSelectionChange());
  }

  get current(): Tool {
    return this.tool;
  }

  setTool(tool: Tool, payload: PlacePayload | null = null): void {
    this.tool = tool;
    this.payload = tool === 'place' ? payload : null;
    document.body.className = document.body.className.replace(/\btool-[a-z]+\b/g, '').trim();
    document.body.classList.add(`tool-${tool}`);
    if (DRAG_TOOLS.has(tool) || tool === 'text' || tool === 'check' || tool === 'note') document.body.classList.add('tool-drawing');
    if (MARKUP_TOOLS.has(tool)) document.body.classList.add('tool-markup');
    this.ghost?.remove();
    this.ghost = null;
    if (tool === 'place' && payload) {
      this.ghost = el('div', { class: 'placeGhost' }, [el('img', { src: payload.dataUrl, alt: '' })]);
      document.body.append(this.ghost);
    }
    this.onToolChange(tool);
    if (MARKUP_TOOLS.has(tool)) this.applyMarkupToSelection();
  }

  /** Enters placement mode: next click on a page drops the image there. */
  place(payload: PlacePayload): void {
    this.setTool('place', payload);
  }

  private moveGhost(e: PointerEvent) {
    if (!this.ghost || !this.payload) return;
    const hit = this.overlays.pointFromClient(e.clientX, e.clientY);
    const k = hit ? this.overlays.cssPerPoint(hit.page) : 96 / 72;
    const w = this.payload.width * k;
    const h = this.payload.height * k;
    this.ghost.style.width = `${w}px`;
    this.ghost.style.height = `${h}px`;
    this.ghost.style.left = `${e.clientX - w / 2}px`;
    this.ghost.style.top = `${e.clientY - h / 2}px`;
  }

  // ---------- text markup from the browser selection ----------

  private onSelectionChange() {
    if (!MARKUP_TOOLS.has(this.tool)) return;
    // Apply on mouse-up rather than on every change.
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed) return;
    document.addEventListener(
      'pointerup',
      () => setTimeout(() => this.applyMarkupToSelection(), 0),
      { once: true },
    );
  }

  /** Page-space line rectangles of the current text selection inside the viewer, per page (merged per line). */
  selectionQuads(): Map<number, Rect[]> | null {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const anchor = range.commonAncestorContainer;
    const anchorEl = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement;
    if (!anchorEl?.closest('.pdfViewer')) return null;
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    if (!rects.length) return null;
    const byPage = new Map<number, Rect[]>();
    for (const r of rects) {
      const cx = r.left + 1, cy = r.top + r.height / 2;
      const hit = this.overlays.pointFromClient(cx, cy);
      if (!hit) continue;
      const k = this.overlays.cssPerPoint(hit.page);
      const tl = this.overlays.pointOnPage(hit.page, r.left, r.top)!;
      const quad = { x: tl.x, y: tl.y, w: r.width / k, h: r.height / k };
      const list = byPage.get(hit.page) ?? [];
      list.push(quad);
      byPage.set(hit.page, list);
    }
    if (!byPage.size) return null;
    for (const [page, quads] of byPage) byPage.set(page, mergeQuads(quads));
    return byPage;
  }

  /** Black-out boxes over the given page rectangles (redacted on save). */
  redactRects(page: number, rects: Rect[]): void {
    for (const r of rects) {
      if (r.w < 0.5 || r.h < 0.5) continue;
      this.overlays.add({ page, kind: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, fill: '#000000', strokeWidth: 0, redact: true }, { select: false });
    }
  }

  /** Whiteout boxes over the given rectangles, pre-filled with `text` (first one focused when no text). */
  async replaceRects(page: number, rects: Rect[], text?: string): Promise<void> {
    let first = true;
    for (const r of rects) {
      if (r.w < 0.5 || r.h < 0.5) continue;
      await this.createWhiteout(page, r, this.style.color, { text, focus: first && text === undefined });
      first = false;
    }
  }

  /** Converts the current text selection into highlight/underline/strikeout overlays (one per page). */
  applyMarkupToSelection(): boolean {
    if (!MARKUP_TOOLS.has(this.tool)) return false;
    const sel = document.getSelection();
    const byPage = this.selectionQuads();
    if (!sel || !byPage) return false;
    const kind = this.tool as OverlayKind;
    for (const [page, merged] of byPage) {
      const minX = Math.min(...merged.map((q) => q.x));
      const minY = Math.min(...merged.map((q) => q.y));
      const maxX = Math.max(...merged.map((q) => q.x + q.w));
      const maxY = Math.max(...merged.map((q) => q.y + q.h));
      this.overlays.add(
        {
          page,
          kind,
          x: minX,
          y: minY,
          w: maxX - minX,
          h: maxY - minY,
          quads: merged,
          color: this.style.color || defaultMarkupColor(kind),
          opacity: kind === 'highlight' ? this.style.opacity : 1,
          author: this.author,
          text: sel.toString().slice(0, 500),
        },
        { select: false },
      );
    }
    sel.removeAllRanges();
    return true;
  }

  // ---------- pointer gestures ----------

  private handlePointerDown(e: PointerEvent) {
    if (this.tool === 'select' || e.button !== 0 || MARKUP_TOOLS.has(this.tool)) return;
    const target = e.target as HTMLElement;
    if (target.closest('.overlay') && this.tool !== 'ink') return;
    const hit = this.overlays.pointFromClient(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();

    switch (this.tool) {
      case 'text': {
        const fontSize = this.style.fontSize;
        this.overlays.add(
          {
            page: hit.page,
            kind: 'text',
            x: hit.x,
            y: hit.y - fontSize * 0.7,
            w: 120,
            h: fontSize * 1.2 + 4,
            text: '',
            fontSize,
            color: this.style.color,
            ...textStyleOf(this.style),
          },
          { focus: true },
        );
        return;
      }
      case 'check': {
        const s = 14;
        this.overlays.add({ page: hit.page, kind: 'check', x: hit.x - s / 2, y: hit.y - s / 2, w: s, h: s, color: this.style.color });
        return;
      }
      case 'note': {
        const s = 20;
        this.overlays.add({ page: hit.page, kind: 'note', x: hit.x - s / 2, y: hit.y - s / 2, w: s, h: s, color: defaultMarkupColor('note'), text: '', author: this.author });
        this.setTool('select');
        return;
      }
      case 'place': {
        if (!this.payload) return;
        const { width, height, dataUrl, sourceId } = this.payload;
        this.overlays.add({ page: hit.page, kind: 'image', x: hit.x - width / 2, y: hit.y - height / 2, w: width, h: height, dataUrl, lockAspect: true, opacity: this.style.opacity, sourceId });
        this.setTool('select');
        return;
      }
      default:
        if (DRAG_TOOLS.has(this.tool)) this.startDrag(e, hit.page, hit);
    }
  }

  /** Rubber-band creation of rectangles/ellipses/lines/arrows/crop, or freehand ink. */
  private startDrag(e: PointerEvent, page: number, start: Point) {
    const tool = this.tool;
    const k = this.overlays.cssPerPoint(page);
    const points: Point[] = [{ x: 0, y: 0 }];
    const preview = el('div', { class: 'dragPreview' });
    const pageDiv = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement).closest('.page') as HTMLElement;
    pageDiv.append(preview);
    const s = 'var(--total-scale-factor)';
    const setRect = (r: { x: number; y: number; w: number; h: number }) => {
      preview.style.left = `calc(${s} * ${r.x}px)`;
      preview.style.top = `calc(${s} * ${r.y}px)`;
      preview.style.width = `calc(${s} * ${r.w}px)`;
      preview.style.height = `calc(${s} * ${r.h}px)`;
    };
    preview.className = `dragPreview ${tool}`;
    if (tool === 'ink') {
      preview.innerHTML = `<svg overflow="visible"><polyline fill="none" stroke="${this.style.color}" stroke-width="${this.style.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      setRect({ x: start.x, y: start.y, w: 1, h: 1 });
    }
    let last: Point = start;
    let moved = false;

    const move = (ev: PointerEvent) => {
      const p = this.overlays.pointOnPage(page, ev.clientX, ev.clientY);
      if (!p) return;
      last = p;
      moved = moved || Math.hypot(p.x - start.x, p.y - start.y) > 1;
      if (tool === 'ink') {
        points.push({ x: p.x - start.x, y: p.y - start.y });
        const poly = preview.querySelector('polyline')!;
        poly.setAttribute('points', points.map((q) => `${q.x * k},${q.y * k}`).join(' '));
        return;
      }
      const r = normRect(start, p);
      setRect(r);
      if (tool === 'line' || tool === 'arrow') {
        preview.style.left = `calc(${s} * ${start.x}px)`;
        preview.style.top = `calc(${s} * ${start.y}px)`;
        preview.style.width = '0';
        preview.style.height = '0';
        preview.innerHTML = `<svg overflow="visible"><line x1="0" y1="0" x2="${(p.x - start.x) * k}" y2="${(p.y - start.y) * k}" stroke="${this.style.color}" stroke-width="${this.style.strokeWidth}" stroke-linecap="round"/></svg>`;
      }
    };
    const finish = (ev: PointerEvent) => {
      this.container.removeEventListener('pointermove', move);
      this.container.removeEventListener('pointerup', finish);
      this.container.removeEventListener('pointercancel', finish);
      try { this.container.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
      preview.remove();
      if (!moved) return;
      this.createFromDrag(tool, page, start, last, points);
    };
    this.container.setPointerCapture(e.pointerId);
    this.container.addEventListener('pointermove', move);
    this.container.addEventListener('pointerup', finish);
    this.container.addEventListener('pointercancel', finish);
  }

  /**
   * "Replace text": a single white-filled text box sized to the covered area. One overlay, so it
   * can be moved, resized and removed as a unit. When the covered text can be inspected, the box
   * takes over its font, size, baseline and colour so the replacement is inconspicuous; otherwise
   * it uses the typography chosen in the options bar and a size derived from the box height.
   */
  async createWhiteout(page: number, r: Rect, color: string, opts: { text?: string; focus?: boolean } = {}): Promise<Overlay> {
    let id: string | null = null;
    const update = (patch: Partial<Overlay>) => {
      if (id) this.overlays.update(id, patch, { history: false });
    };
    const detected = (await this.detectText?.(page, r, update).catch(() => null)) ?? null;
    const fontSize = Math.max(6, Math.min(72, Math.round(r.h * 0.72)));
    const base: Omit<Overlay, 'id'> = { page, kind: 'text', x: r.x, y: r.y, w: r.w, h: r.h, text: opts.text ?? '', fontSize, color, fill: '#ffffff', redact: true, ...textStyleOf(this.style) };
    const ov = this.overlays.add(detected ? { ...base, ...detected, fontFamily: 'document' } : base, { focus: opts.focus ?? true, select: opts.focus ?? true });
    id = ov.id;
    return ov;
  }

  private createFromDrag(tool: Tool, page: number, start: Point, end: Point, inkPoints: Point[]) {
    const { color, fill, strokeWidth, opacity } = this.style;
    switch (tool) {
      case 'whiteout':
      case 'blackout': {
        const r = normRect(start, end);
        if (tool === 'blackout') {
          this.overlays.add({ page, kind: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, fill: '#000000', strokeWidth: 0, redact: true }, { select: false });
          break;
        }
        void this.createWhiteout(page, r, color);
        break;
      }
      case 'rect':
      case 'ellipse': {
        const r = normRect(start, end);
        this.overlays.add({ page, kind: tool, x: r.x, y: r.y, w: r.w, h: r.h, color, fill: fill ?? undefined, strokeWidth, opacity });
        break;
      }
      case 'line':
      case 'arrow': {
        const r = normRect(start, end);
        const pts: Point[] = [
          { x: start.x - r.x, y: start.y - r.y },
          { x: end.x - r.x, y: end.y - r.y },
        ];
        this.overlays.add({ page, kind: tool, x: r.x, y: r.y, w: Math.max(r.w, 1), h: Math.max(r.h, 1), color, strokeWidth, opacity, points: pts });
        break;
      }
      case 'ink': {
        const xs = inkPoints.map((p) => p.x), ys = inkPoints.map((p) => p.y);
        const minX = Math.min(...xs), minY = Math.min(...ys);
        const w = Math.max(1, Math.max(...xs) - minX), h = Math.max(1, Math.max(...ys) - minY);
        this.overlays.add({
          page,
          kind: 'ink',
          x: start.x + minX,
          y: start.y + minY,
          w,
          h,
          color,
          strokeWidth,
          opacity,
          points: simplify(inkPoints.map((p) => ({ x: p.x - minX, y: p.y - minY }))),
        }, { select: false });
        break;
      }
      case 'crop': {
        const r = normRect(start, end);
        if (r.w > 10 && r.h > 10) this.onCrop?.(page, r);
        this.setTool('select');
        break;
      }
      default:
        break;
    }
  }
}

function normRect(a: Point, b: Point) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** Drops points closer than 0.75pt to their predecessor to keep ink paths small. */
function simplify(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 0.75) out.push(p);
  }
  return out.length ? out : points.slice(0, 1);
}

/** Merges rects on the same line into one to avoid dozens of tiny highlight pieces. */
function mergeQuads(quads: Array<{ x: number; y: number; w: number; h: number }>) {
  const sorted = [...quads].sort((a, b) => a.y - b.y || a.x - b.x);
  const out: typeof quads = [];
  for (const q of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - q.y) < q.h * 0.5 && q.x <= last.x + last.w + q.h) {
      const right = Math.max(last.x + last.w, q.x + q.w);
      last.x = Math.min(last.x, q.x);
      last.w = right - last.x;
      last.y = Math.min(last.y, q.y);
      last.h = Math.max(last.h, q.h);
    } else out.push({ ...q });
  }
  return out;
}

export type { Overlay };
