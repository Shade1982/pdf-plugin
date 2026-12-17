import type { Overlay } from '../shared/types';
import type { OverlayManager } from './overlays';
import { el } from './ui';

export type Tool = 'select' | 'text' | 'check' | 'place';

export interface PlacePayload {
  dataUrl: string;
  /** Size in points. */
  width: number;
  height: number;
}

/** Manages the active tool and converts clicks on pages into overlays. */
export class ToolController {
  private tool: Tool = 'select';
  private payload: PlacePayload | null = null;
  private ghost: HTMLElement | null = null;
  private onToolChange: (tool: Tool) => void;

  constructor(private overlays: OverlayManager, private container: HTMLElement, onToolChange: (tool: Tool) => void) {
    this.onToolChange = onToolChange;
    container.addEventListener('pointerdown', (e) => this.handlePointerDown(e), true);
    container.addEventListener('pointermove', (e) => this.moveGhost(e));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.tool !== 'select') this.setTool('select');
    });
  }

  get current(): Tool {
    return this.tool;
  }

  setTool(tool: Tool, payload: PlacePayload | null = null): void {
    this.tool = tool;
    this.payload = tool === 'place' ? payload : null;
    document.body.classList.remove('tool-select', 'tool-text', 'tool-check', 'tool-place');
    document.body.classList.add(`tool-${tool}`);
    this.ghost?.remove();
    this.ghost = null;
    if (tool === 'place' && payload) {
      this.ghost = el('div', { class: 'placeGhost' }, [el('img', { src: payload.dataUrl, alt: '' })]);
      document.body.append(this.ghost);
    }
    this.onToolChange(tool);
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

  private handlePointerDown(e: PointerEvent) {
    if (this.tool === 'select' || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.overlay')) return;
    const hit = this.overlays.pointFromClient(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();

    let ov: Omit<Overlay, 'id'>;
    switch (this.tool) {
      case 'text': {
        const fontSize = 12;
        ov = { page: hit.page, kind: 'text', x: hit.x, y: hit.y - fontSize * 0.7, w: 120, h: fontSize * 1.2 + 4, text: '', fontSize, color: '#000000' };
        this.overlays.add(ov, { focus: true });
        return;
      }
      case 'check': {
        const s = 14;
        ov = { page: hit.page, kind: 'check', x: hit.x - s / 2, y: hit.y - s / 2, w: s, h: s, color: '#000000' };
        this.overlays.add(ov);
        return;
      }
      case 'place': {
        if (!this.payload) return;
        const { width, height, dataUrl } = this.payload;
        ov = { page: hit.page, kind: 'image', x: hit.x - width / 2, y: hit.y - height / 2, w: width, h: height, dataUrl, lockAspect: true };
        this.overlays.add(ov);
        this.setTool('select');
        return;
      }
      default:
        return;
    }
  }
}
