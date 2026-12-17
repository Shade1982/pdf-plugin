import { el } from './dom';
import { t } from './i18n';
import { renderStamp } from './stamps';
import type { Settings, StampShape, StampTemplate } from './types';

const PALETTE = ['#1e8e3e', '#d93025', '#1a73e8', '#8430ce', '#e37400', '#5f6368', '#000000'];

export interface StampEditor {
  root: HTMLElement;
  value: () => StampTemplate;
  onChange: (fn: () => void) => void;
}

/** Form for creating/editing a stamp template with a live preview. */
export function createStampEditor(initial: StampTemplate, settings: Pick<Settings, 'userName' | 'dateFormat' | 'includeTime'>): StampEditor {
  const state: StampTemplate = { ...initial };
  const listeners: Array<() => void> = [];
  const notify = () => {
    update();
    listeners.forEach((f) => f());
  };

  const label = el('input', { type: 'text', maxlength: 24, placeholder: t('stampTextPlaceholder'), style: 'width:100%' });
  label.value = state.label;
  label.addEventListener('input', () => {
    state.label = label.value.toUpperCase();
    notify();
  });

  const colors = el('div', { class: 'color-row' });
  const renderColors = () => {
    colors.innerHTML = '';
    for (const c of PALETTE) {
      const b = el('button', { type: 'button', style: `background:${c}`, class: c === state.color ? 'active' : '', title: c });
      b.addEventListener('click', () => {
        state.color = c;
        renderColors();
        notify();
      });
      colors.append(b);
    }
    const custom = el('input', { type: 'color', title: t('stampCustomColour') });
    custom.value = state.color;
    custom.addEventListener('input', () => {
      state.color = custom.value;
      renderColors();
      notify();
    });
    colors.append(custom);
  };
  renderColors();

  const shape = el('select');
  for (const [v, text] of [['rounded', t('stampBorderRounded')], ['rect', t('stampBorderRect')], ['none', t('stampBorderNone')]] as Array<[StampShape, string]>) {
    shape.append(el('option', { value: v, text }));
  }
  shape.value = state.shape;
  shape.addEventListener('change', () => {
    state.shape = shape.value as StampShape;
    notify();
  });

  const check = (key: 'showName' | 'showDateTime' | 'askComment', text: string, help: string) => {
    const cb = el('input', { type: 'checkbox' });
    cb.checked = state[key];
    cb.addEventListener('change', () => {
      state[key] = cb.checked;
      notify();
    });
    return el('label', { class: 'row', style: 'margin-bottom:6px; align-items:flex-start' }, [
      cb,
      el('span', {}, [text, el('div', { class: 'help muted', text: help })]),
    ]);
  };

  const preview = el('img', { alt: 'Stamp preview', style: 'max-width:100%; max-height:120px' });
  const previewWrap = el('div', { class: 'sig-preview' }, [preview]);

  function update() {
    try {
      const r = renderStamp({ template: state, settings, comment: state.askComment ? t('stampCommentPreview') : '' }, 2);
      preview.src = r.dataUrl;
    } catch {
      /* ignore preview errors */
    }
  }

  const root = el('div', {}, [
    el('div', { class: 'field' }, [el('label', { text: t('stampText') }), label]),
    el('div', { class: 'row', style: 'gap:24px; align-items:flex-start' }, [
      el('div', { class: 'field' }, [el('label', { text: t('colour') }), colors]),
      el('div', { class: 'field' }, [el('label', { text: t('stampBorder') }), shape]),
    ]),
    el('div', { class: 'field' }, [
      el('label', { text: t('stampDynamicContent') }),
      check('showName', t('stampIncludeName'), t('stampIncludeNameHelp')),
      check('showDateTime', t('stampIncludeDate'), t('stampIncludeDateHelp')),
      check('askComment', t('stampAskComment'), t('stampAskCommentHelp')),
    ]),
    el('div', { class: 'field' }, [el('label', { text: t('preview') }), previewWrap]),
  ]);
  update();

  return { root, value: () => ({ ...state }), onChange: (fn) => listeners.push(fn) };
}
