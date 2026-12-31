import type { PageOp } from '../pdf/edit';
import { displayedSize, type PageBox, type Rect } from '../pdf/geometry';
import { $, el } from '../shared/dom';
import { isFontFamily, type DocFontInfo, type TextAlign } from '../shared/fonts';
import { t } from '../shared/i18n';
import { updateSignature } from '../shared/storage';
import type { Overlay, Point } from '../shared/types';
import type { OverlayManager } from './overlays';
import type { Tool, ToolController, ToolStyle } from './tools';
import { toast } from './ui';

const PALETTE = ['#d93025', '#1a73e8', '#1e8e3e', '#f9ab00', '#8430ce', '#000000', '#ffffff'];

interface OptionVisibility {
  color?: boolean;
  fill?: boolean;
  stroke?: boolean;
  opacity?: boolean;
  /** Font size input. */
  font?: boolean;
  /** Font family, bold/italic/underline/strikethrough and alignment. */
  typography?: boolean;
  /** "Use this size by default" for a placed saved signature. */
  sigSize?: boolean;
  hint?: string;
  /** The "Document font" family choice applies (whiteout over detected text). */
  docFont?: boolean;
}

const TOOL_OPTIONS: Partial<Record<Tool, OptionVisibility>> = {
  text: { color: true, font: true, typography: true, hint: 'hintText' },
  check: { color: true, hint: 'hintCheck' },
  rect: { color: true, fill: true, stroke: true, opacity: true, hint: 'hintDrag' },
  ellipse: { color: true, fill: true, stroke: true, opacity: true, hint: 'hintDrag' },
  line: { color: true, stroke: true, opacity: true, hint: 'hintDrag' },
  arrow: { color: true, stroke: true, opacity: true, hint: 'hintDrag' },
  ink: { color: true, stroke: true, opacity: true, hint: 'hintInk' },
  // Size is derived from the covered area, so only colour and typography apply.
  whiteout: { color: true, typography: true, hint: 'hintWhiteout' },
  blackout: { hint: 'hintBlackout' },
  highlight: { color: true, opacity: true, hint: 'hintMarkup' },
  underline: { color: true, hint: 'hintMarkup' },
  strikeout: { color: true, hint: 'hintMarkup' },
  note: { hint: 'hintNote' },
  crop: { hint: 'hintCrop' },
  place: { opacity: true, hint: 'hintPlace' },
};

const MARKUP_DEFAULT_COLOR: Partial<Record<Tool, string>> = { highlight: '#ffeb3b', underline: '#d93025', strikeout: '#d93025', whiteout: '#000000' };

type StyleToggle = 'bold' | 'italic' | 'underline' | 'strike';
const STYLE_TOGGLES: Record<StyleToggle, string> = { bold: 'optBold', italic: 'optItalic', underline: 'optUnderline', strike: 'optStrike' };

/**
 * The secondary bar under the toolbar: shows colour/fill/thickness/opacity/size
 * for the active tool, and edits the selected overlay when one is selected.
 */
export interface InstalledFontChoice {
  docFont: DocFontInfo;
  bold: boolean;
  italic: boolean;
  label: string;
}

export class ToolOptionsBar {
  /** Opens the installed-font picker; set by the viewer when the browser supports it. */
  pickInstalledFont: (() => Promise<InstalledFontChoice | null>) | null = null;
  private installedChoice: InstalledFontChoice | null = null;
  private root = $('toolOptions');
  private colors = $('optColors');
  private custom = $<HTMLInputElement>('optColorCustom');
  private fill = $<HTMLSelectElement>('optFill');
  private stroke = $<HTMLInputElement>('optStroke');
  private strokeOut = $('optStrokeOut');
  private opacity = $<HTMLInputElement>('optOpacity');
  private opacityOut = $('optOpacityOut');
  private font = $<HTMLInputElement>('optFontSize');
  private family = $<HTMLSelectElement>('optFontFamily');
  private toggles = Object.fromEntries(
    (Object.keys(STYLE_TOGGLES) as StyleToggle[]).map((k) => [k, $<HTMLButtonElement>(STYLE_TOGGLES[k])]),
  ) as Record<StyleToggle, HTMLButtonElement>;
  private aligns = [...this.root.querySelectorAll<HTMLButtonElement>('.opt-align [data-align]')];
  private sigSize = $<HTMLButtonElement>('optSigSize');
  private label = $('toolOptionsLabel');
  private hint = $('toolOptionsHint');
  private editing: Overlay | null = null;
  private tool: Tool = 'select';

  constructor(private tools: ToolController, private overlays: OverlayManager) {
    this.renderColors();
    this.custom.addEventListener('input', () => this.setColor(this.custom.value));
    this.fill.addEventListener('change', () => {
      const v = this.fill.value;
      const fill = v === '' ? null : v === 'same' ? this.tools.style.color : v;
      this.tools.style.fill = fill;
      this.apply({ fill: fill ?? undefined });
    });
    // Sliders: live preview without history on every tick, one undo entry when released.
    this.bindSlider(this.stroke, this.strokeOut, (v) => String(v), (v) => {
      this.tools.style.strokeWidth = v;
      return { strokeWidth: v };
    });
    this.bindSlider(this.opacity, this.opacityOut, (v) => `${v}%`, (v) => {
      this.tools.style.opacity = v / 100;
      return { opacity: v / 100 };
    });
    this.font.addEventListener('change', () => {
      const v = Math.max(6, Math.min(96, Number(this.font.value) || 12));
      this.font.value = String(v);
      this.tools.style.fontSize = v;
      this.apply({ fontSize: v });
    });
    this.family.addEventListener('change', async () => {
      const v = this.family.value;
      if (v === 'installed') {
        const picked = await this.pickInstalledFont?.();
        if (picked) {
          this.installedChoice = picked;
          this.tools.style.fontFamily = 'document';
          this.tools.style.bold = picked.bold;
          this.tools.style.italic = picked.italic;
          this.apply({ fontFamily: 'document', docFont: picked.docFont, bold: picked.bold, italic: picked.italic });
        }
        this.refreshFamilySelect();
        this.refocusEditor();
        return;
      }
      if (!isFontFamily(v)) return;
      if (v !== 'document') this.tools.style.fontFamily = v; // only meaningful for the selected whiteout
      this.apply({ fontFamily: v });
      this.refocusEditor();
    });
    for (const key of Object.keys(this.toggles) as StyleToggle[]) {
      const btn = this.toggles[key];
      // Keep the text editor focused so the user can carry on typing.
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        const on = !(this.editing ? this.editing[key] : this.tools.style[key]);
        this.tools.style[key] = on;
        btn.setAttribute('aria-pressed', String(on));
        this.apply({ [key]: on });
      });
    }
    for (const btn of this.aligns) {
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        const align = btn.dataset['align'] as TextAlign;
        this.tools.style.align = align;
        this.aligns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        this.apply({ align });
      });
    }
    this.sigSize.addEventListener('click', () => void this.rememberSignatureSize());
    overlays.onSelect = (ov) => this.showForOverlay(ov);
    // Keyboard shortcuts (Ctrl+B etc.) change the overlay directly; mirror them in the bar.
    overlays.onChange(() => {
      const live = this.editing && this.overlays.get(this.editing.id);
      if (live) this.showForOverlay(live);
    });
  }

  /** Stores the selected signature's current width as its default placement size. */
  private async rememberSignatureSize() {
    const ov = this.editing;
    if (!ov?.sourceId) return;
    const ok = await updateSignature(ov.sourceId, { placeWidth: Math.round(ov.w) });
    toast(ok ? t('sigSizeSaved') : t('sigSizeGone'), ok ? 'info' : 'error');
  }

  private refocusEditor() {
    if (!this.editing) return;
    document.querySelector<HTMLTextAreaElement>(`.overlay[data-id="${this.editing.id}"] textarea`)?.focus();
  }

  private renderColors() {
    this.colors.innerHTML = '';
    for (const c of PALETTE) {
      const b = el('button', { type: 'button', style: `background:${c}`, title: c, class: c === this.tools.style.color ? 'active' : '' });
      if (c === '#ffffff') b.style.border = '1px solid var(--border)';
      b.addEventListener('click', () => this.setColor(c));
      this.colors.append(b);
    }
  }

  private setColor(c: string) {
    this.tools.style.color = c;
    this.colors.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.title === c));
    if (this.fill.value === 'same') this.tools.style.fill = c;
    this.apply({ color: c, ...(this.fill.value === 'same' ? { fill: c } : {}) });
  }

  private apply(patch: Partial<Overlay>, history = true) {
    if (this.editing) this.overlays.update(this.editing.id, patch, { history });
  }

  private bindSlider(input: HTMLInputElement, out: HTMLElement, format: (v: number) => string, toPatch: (v: number) => Partial<Overlay>) {
    let startValue: Overlay | null = null;
    input.addEventListener('pointerdown', () => {
      startValue = this.editing ? { ...this.editing } : null;
    });
    input.addEventListener('input', () => {
      const v = Number(input.value);
      out.textContent = format(v);
      this.apply(toPatch(v), false);
    });
    input.addEventListener('change', () => {
      const v = Number(input.value);
      out.textContent = format(v);
      if (this.editing && startValue) this.overlays.recordChange(startValue, this.editing);
      startValue = null;
    });
  }

  showForTool(tool: Tool): void {
    this.tool = tool;
    this.editing = null;
    // Switching back to Select (e.g. right after placing an image) keeps the selected item editable.
    const selected = this.overlays.selected;
    if (tool === 'select' && selected && !selected.locked) return this.showForOverlay(selected);
    const vis = TOOL_OPTIONS[tool];
    if (!vis) return this.root.classList.add('hidden');
    const dflt = MARKUP_DEFAULT_COLOR[tool];
    if (dflt) {
      this.tools.style.color = dflt;
      this.colors.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.title === dflt));
    }
    if (tool === 'highlight') this.tools.style.opacity = Math.min(this.tools.style.opacity, 0.5);
    this.label.textContent = t(`tool_${tool}`);
    this.render(vis, this.tools.style);
  }

  private showForOverlay(ov: Overlay | null) {
    if (!ov) {
      if (this.editing) this.showForTool(this.tool);
      return;
    }
    if (ov.locked) return;
    this.editing = ov;
    const vis: OptionVisibility =
      ov.kind === 'text'
        ? { color: true, font: true, typography: true, opacity: true, docFont: !!ov.docFont }
        : ov.kind === 'rect' || ov.kind === 'ellipse'
          ? { color: true, fill: true, stroke: true, opacity: true }
          : ov.kind === 'line' || ov.kind === 'arrow' || ov.kind === 'ink'
            ? { color: true, stroke: true, opacity: true }
            : ov.kind === 'highlight'
              ? { color: true, opacity: true }
              : ov.kind === 'underline' || ov.kind === 'strikeout' || ov.kind === 'check'
                ? { color: true }
                : ov.kind === 'image'
                  ? { opacity: true, sigSize: !!ov.sourceId }
                  : {};
    this.label.textContent = t('selectedItem');
    this.render(vis, {
      color: ov.color ?? '#000000',
      fill: ov.fill ?? null,
      strokeWidth: ov.strokeWidth ?? 2,
      opacity: ov.opacity ?? 1,
      fontSize: ov.fontSize ?? 12,
      fontFamily: ov.fontFamily ?? 'helvetica',
      bold: ov.bold ?? false,
      italic: ov.italic ?? false,
      underline: ov.underline ?? false,
      strike: ov.strike ?? false,
      align: ov.align ?? 'left',
    });
  }

  /** Labels the "Document font" / "Installed font…" options for the current overlay or tool. */
  private refreshFamilySelect(docFontVisible?: boolean) {
    const docOption = this.family.querySelector<HTMLOptionElement>('#optFontDocument');
    const installedOption = this.family.querySelector<HTMLOptionElement>('#optFontInstalled');
    const df = this.editing?.docFont ?? (this.editing ? undefined : this.installedChoice?.docFont);
    if (docOption) {
      const visible = docFontVisible ?? (!!df && this.family.value === 'document');
      docOption.hidden = !visible && df?.source !== 'installed';
      const name = df?.name;
      docOption.textContent = df?.source === 'installed' ? t('fontInstalledChosen', name ?? '') : name ? `${t('fontDocument')} (${name})` : t('fontDocument');
    }
    if (installedOption) installedOption.hidden = !this.pickInstalledFont;
    if (this.family.value === 'installed') this.family.value = df ? 'document' : String(this.tools.style.fontFamily);
  }

  private render(vis: OptionVisibility, style: ToolStyle) {
    this.root.classList.remove('hidden');
    this.root.querySelector('.opt-color')!.classList.toggle('hidden', !vis.color);
    this.root.querySelector('.opt-fill')!.classList.toggle('hidden', !vis.fill);
    this.root.querySelector('.opt-stroke')!.classList.toggle('hidden', !vis.stroke);
    this.root.querySelector('.opt-opacity')!.classList.toggle('hidden', !vis.opacity);
    this.root.querySelector('.opt-font')!.classList.toggle('hidden', !vis.font);
    this.root.querySelectorAll('.opt-fontfamily, .opt-textstyle, .opt-align').forEach((n) => n.classList.toggle('hidden', !vis.typography));
    this.refreshFamilySelect(vis.docFont);
    this.sigSize.classList.toggle('hidden', !vis.sigSize);
    this.colors.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.title === style.color));
    this.custom.value = /^#[0-9a-f]{6}$/i.test(style.color) ? style.color : '#000000';
    this.fill.value = style.fill === null ? '' : [...this.fill.options].some((o) => o.value === style.fill) ? style.fill : 'same';
    this.stroke.value = String(style.strokeWidth);
    this.strokeOut.textContent = String(style.strokeWidth);
    this.opacity.value = String(Math.round(style.opacity * 100));
    this.opacityOut.textContent = `${Math.round(style.opacity * 100)}%`;
    this.font.value = String(style.fontSize);
    this.family.value = style.fontFamily;
    for (const key of Object.keys(this.toggles) as StyleToggle[]) this.toggles[key].setAttribute('aria-pressed', String(style[key]));
    // A document font already has its weight and slant; bold/italic only apply to stand-in fonts.
    const docFontActive = style.fontFamily === 'document' && !!this.editing?.docFont?.css;
    this.toggles.bold.disabled = docFontActive;
    this.toggles.italic.disabled = docFontActive;
    this.aligns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset['align'] === style.align)));
    this.hint.textContent = vis.hint ? t(vis.hint) : '';
    const anyVisible = vis.color || vis.fill || vis.stroke || vis.opacity || vis.font || vis.typography || vis.sigSize || vis.hint;
    this.root.classList.toggle('hidden', !anyVisible);
  }
}

/** Single-key tool shortcuts (ignored while typing). */
export const TOOL_SHORTCUTS: Record<string, Tool> = {
  v: 'select',
  t: 'text',
  w: 'whiteout',
  b: 'blackout',
  r: 'rect',
  e: 'ellipse',
  l: 'line',
  a: 'arrow',
  p: 'ink',
  h: 'highlight',
  u: 'underline',
  s: 'strikeout',
  n: 'note',
};

// ---------------------------------------------------------------------------
// Overlay remapping after page operations
// ---------------------------------------------------------------------------

/** 90° clockwise within a page of displayed height `dispH`: (x, y) → (H − y − h, x); width/height swap. */
function rotateRectCW(r: Rect, dispH: number): Rect {
  return { x: dispH - r.y - r.h, y: r.x, w: r.h, h: r.w };
}

/** Point relative to a box of height `boxH` that is itself rotated 90° clockwise. */
function rotatePointCW(p: Point, boxH: number): Point {
  return { x: boxH - p.y, y: p.x };
}

/**
 * Moves overlays to their new pages after `ops` were applied, rotating their
 * geometry when the page was rotated and shifting it when the page was cropped.
 */
export function remapOverlays(overlays: Overlay[], ops: PageOp[], boxes: Map<number, PageBox>): Overlay[] {
  const out: Overlay[] = [];
  ops.forEach((op, index) => {
    const box = boxes.get(op.source);
    for (const ov of overlays) {
      if (ov.page !== op.source) continue;
      let next: Overlay = { ...ov, page: index + 1, points: ov.points?.map((p) => ({ ...p })), quads: ov.quads?.map((q) => ({ ...q })) };
      if (op.crop) {
        next.x -= op.crop.x;
        next.y -= op.crop.y;
        next.quads = next.quads?.map((q) => ({ ...q, x: q.x - op.crop!.x, y: q.y - op.crop!.y }));
      }
      if (op.rotate && box) {
        let { width, height } = op.crop ? { width: op.crop.w, height: op.crop.h } : displayedSize(box);
        const steps = ((op.rotate / 90) % 4 + 4) % 4;
        for (let i = 0; i < steps; i++) {
          next = rotateOverlayCW(next, width, height);
          [width, height] = [height, width];
        }
      }
      out.push(next);
    }
  });
  return out;
}

function rotateOverlayCW(ov: Overlay, _dispW: number, dispH: number): Overlay {
  const kind = ov.kind;
  if (kind === 'rect' || kind === 'ellipse' || kind === 'highlight' || kind === 'underline' || kind === 'strikeout') {
    const r = rotateRectCW(ov, dispH);
    return { ...ov, ...r, quads: ov.quads?.map((q) => rotateRectCW(q, dispH)) };
  }
  if (kind === 'line' || kind === 'arrow' || kind === 'ink') {
    const r = rotateRectCW(ov, dispH);
    return { ...ov, ...r, points: ov.points?.map((p) => rotatePointCW(p, ov.h)) };
  }
  // Text, images, checks and notes keep their size and spin around their centre.
  const cx = ov.x + ov.w / 2, cy = ov.y + ov.h / 2;
  const ncx = dispH - cy, ncy = cx;
  const rotation = kind === 'note' ? 0 : ((ov.rotation ?? 0) + 90) % 360;
  return { ...ov, x: ncx - ov.w / 2, y: ncy - ov.h / 2, rotation };
}
