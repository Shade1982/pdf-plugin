import { formatDateTime } from './datetime';
import { t } from './i18n';
import type { Settings, StampTemplate } from './types';

/** Built-in templates; `label` is resolved per language via getBuiltinStamps(). */
const BUILTIN_TEMPLATES: Omit<StampTemplate, 'label'>[] = [
  { id: 'approved', color: '#1e8e3e', shape: 'rounded', showName: true, showDateTime: true, askComment: false, builtin: true },
  { id: 'rejected', color: '#d93025', shape: 'rounded', showName: true, showDateTime: true, askComment: true, builtin: true },
  { id: 'reviewed', color: '#1a73e8', shape: 'rounded', showName: true, showDateTime: true, askComment: false, builtin: true },
  { id: 'received', color: '#1a73e8', shape: 'rounded', showName: false, showDateTime: true, askComment: false, builtin: true },
  { id: 'draft', color: '#5f6368', shape: 'rect', showName: false, showDateTime: false, askComment: false, builtin: true },
  { id: 'final', color: '#1e8e3e', shape: 'rect', showName: false, showDateTime: false, askComment: false, builtin: true },
  { id: 'confidential', color: '#d93025', shape: 'rect', showName: false, showDateTime: false, askComment: false, builtin: true },
  { id: 'void', color: '#d93025', shape: 'rect', showName: false, showDateTime: false, askComment: false, builtin: true },
  { id: 'signed', color: '#8430ce', shape: 'rounded', showName: true, showDateTime: true, askComment: false, builtin: true },
];

/** Built-in stamps with their labels translated into the current language. */
export function getBuiltinStamps(): StampTemplate[] {
  return BUILTIN_TEMPLATES.map((tpl) => ({ ...tpl, label: t(`stamp_${tpl.id}`) }));
}

export const BUILTIN_STAMP_IDS = BUILTIN_TEMPLATES.map((s) => s.id);

export interface StampInput {
  template: StampTemplate;
  settings: Pick<Settings, 'userName' | 'dateFormat' | 'includeTime'>;
  comment?: string;
  now?: Date;
}

export interface StampContent {
  label: string;
  meta: string[];
  comment: string;
}

/** Resolves the dynamic text lines of a stamp at the moment it is applied. */
export function resolveStampContent({ template, settings, comment, now }: StampInput): StampContent {
  const meta: string[] = [];
  if (template.showName && settings.userName.trim()) meta.push(settings.userName.trim());
  if (template.showDateTime) meta.push(formatDateTime(now ?? new Date(), settings.dateFormat, settings.includeTime));
  return { label: template.label.trim() || 'STAMP', meta, comment: (comment ?? '').trim() };
}

export interface RenderedStamp {
  dataUrl: string;
  /** Size in PDF points. */
  width: number;
  height: number;
}

const PAD = 10;
const LABEL_SIZE = 26;
const META_SIZE = 9;
const COMMENT_SIZE = 9;
const MIN_WIDTH = 150;
const MAX_WIDTH = 320;
const BORDER = 3;

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 4);
}

/** Rasterises a stamp to a transparent PNG at high resolution. Browser only. */
export function renderStamp(input: StampInput, scale = 4): RenderedStamp {
  const content = resolveStampContent(input);
  const { color, shape } = input.template;
  const measure = document.createElement('canvas').getContext('2d')!;

  measure.font = `bold ${LABEL_SIZE}px "Segoe UI", Arial, sans-serif`;
  const labelWidth = measure.measureText(content.label).width + content.label.length * 1.5;
  measure.font = `${META_SIZE}px "Segoe UI", Arial, sans-serif`;
  const metaLine = content.meta.join('  •  ');
  const metaWidth = metaLine ? measure.measureText(metaLine).width : 0;

  let width = Math.max(MIN_WIDTH, labelWidth + PAD * 2, metaWidth + PAD * 2);
  width = Math.min(width, MAX_WIDTH);

  measure.font = `italic ${COMMENT_SIZE}px "Segoe UI", Arial, sans-serif`;
  const commentLines = content.comment ? wrap(measure, content.comment, width - PAD * 2) : [];

  let height = PAD + LABEL_SIZE * 1.05;
  if (metaLine) height += META_SIZE * 1.5;
  if (commentLines.length) height += commentLines.length * COMMENT_SIZE * 1.35 + 2;
  height += PAD;

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.strokeStyle = color;

  if (shape !== 'none') {
    ctx.lineWidth = BORDER;
    const r = shape === 'rounded' ? 8 : 0;
    const inset = BORDER / 2;
    roundRect(ctx, inset, inset, width - BORDER, height - BORDER, r);
    ctx.stroke();
  }

  let y = PAD + LABEL_SIZE * 0.85;
  ctx.font = `bold ${LABEL_SIZE}px "Segoe UI", Arial, sans-serif`;
  ctx.textAlign = 'center';
  if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '1.5px';
  ctx.fillText(content.label, width / 2, y, width - PAD * 2);

  if (metaLine) {
    y += META_SIZE * 1.6;
    ctx.font = `${META_SIZE}px "Segoe UI", Arial, sans-serif`;
    if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '0px';
    ctx.fillText(metaLine, width / 2, y, width - PAD * 2);
  }

  if (commentLines.length) {
    ctx.font = `italic ${COMMENT_SIZE}px "Segoe UI", Arial, sans-serif`;
    y += 4;
    for (const line of commentLines) {
      y += COMMENT_SIZE * 1.35;
      ctx.fillText(line, width / 2, y, width - PAD * 2);
    }
  }

  return { dataUrl: canvas.toDataURL('image/png'), width, height };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
