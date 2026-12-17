let toastTimer: number | undefined;

export function toast(message: string, kind: 'info' | 'error' = 'info', ms = 3500): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${kind === 'error' ? 'error' : ''}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.add('hidden'), ms);
}

export { el, $ } from '../shared/dom';
import { t } from '../shared/i18n';
import { el } from '../shared/dom';

export interface DialogHandle<T> {
  dialog: HTMLDialogElement;
  body: HTMLElement;
  footer: HTMLElement;
  close: (result?: T) => void;
  result: Promise<T | undefined>;
}

/** Creates and shows a modal dialog; resolves when closed. */
export function openDialog<T = void>(title: string, opts: { width?: string } = {}): DialogHandle<T> {
  const host = document.getElementById('dialogHost') ?? document.body;
  let resolve!: (v: T | undefined) => void;
  const result = new Promise<T | undefined>((r) => (resolve = r));
  const body = el('div', { class: 'dlg-body' });
  const footer = el('div', { class: 'dlg-footer' });
  const closeBtn = el('button', { class: 'tb icon', title: t('close'), text: '✕' });
  const dialog = el('dialog', { class: 'dlg' }, [
    el('div', { class: 'dlg-header' }, [el('span', { text: title }), closeBtn]),
    body,
    footer,
  ]);
  if (opts.width) dialog.style.width = opts.width;
  let done = false;
  const close = (value?: T) => {
    if (done) return;
    done = true;
    resolve(value);
    dialog.close();
    dialog.remove();
  };
  closeBtn.addEventListener('click', () => close());
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  host.append(dialog);
  dialog.showModal();
  return { dialog, body, footer, close, result };
}

export async function confirmDialog(title: string, message: string, okLabel = t('ok')): Promise<boolean> {
  const h = openDialog<boolean>(title, { width: '420px' });
  h.body.append(el('p', { text: message }));
  h.footer.append(
    el('button', { text: t('cancel'), onclick: () => h.close(false) }),
    el('button', { class: 'primary', text: okLabel, onclick: () => h.close(true)}),
  );
  return (await h.result) ?? false;
}

export async function promptDialog(title: string, label: string, initial = '', multiline = false): Promise<string | null> {
  const h = openDialog<string>(title, { width: '460px' });
  const input: HTMLTextAreaElement | HTMLInputElement = multiline
    ? el('textarea', { rows: 4, style: 'width:100%' })
    : el('input', { type: 'text', style: 'width:100%' });
  input.value = initial;
  h.body.append(el('div', { class: 'field' }, [el('label', { text: label }), input]));
  const ok = el('button', { class: 'primary', text: t('ok') });
  ok.addEventListener('click', () => h.close(input.value));
  h.footer.append(el('button', { text: t('cancel'), onclick: () => h.close() }), ok);
  input.addEventListener('keydown', (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === 'Enter' && (!multiline || ke.ctrlKey)) {
      ke.preventDefault();
      h.close(input.value);
    }
  });
  setTimeout(() => input.focus(), 0);
  const r = await h.result;
  return r ?? null;
}

export function downloadBytes(bytes: Uint8Array, filename: string, type = 'application/pdf'): void {
  const blob = new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function readFileBytes(file: Blob): Promise<Uint8Array> {
  return file.arrayBuffer().then((b) => new Uint8Array(b));
}
