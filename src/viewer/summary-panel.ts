import type { PDFDocumentProxy } from 'pdfjs-dist';
import { pickProvider } from '../ai/providers';
import { extractText } from '../pdf/text';
import { el } from '../shared/dom';
import { t } from '../shared/i18n';
import { markdownToHtml } from '../shared/markdown';
import { getSettings } from '../shared/storage';
import { toast } from './ui';

export class SidePanel {
  constructor(private host: HTMLElement, private main: HTMLElement) {}

  open(title: string): { body: HTMLElement; footer: HTMLElement } {
    this.host.innerHTML = '';
    const body = el('div', { class: 'panel-body' });
    const footer = el('div', { class: 'panel-footer' });
    const close = el('button', { class: 'tb icon', text: '✕', title: t('closePanel') });
    close.addEventListener('click', () => this.close());
    this.host.append(el('header', {}, [el('span', { text: title }), close]), body, footer);
    this.host.classList.remove('hidden');
    this.main.classList.add('with-panel');
    return { body, footer };
  }

  close(): void {
    this.host.classList.add('hidden');
    this.host.innerHTML = '';
    this.main.classList.remove('with-panel');
    this.onClose?.();
    this.onClose = undefined;
  }

  onClose?: () => void;
}

/** Runs the AI summary flow into the side panel. */
export async function showSummaryPanel(panel: SidePanel, pdf: PDFDocumentProxy, title: string): Promise<void> {
  const { body, footer } = panel.open(t('summaryTitle'));
  const settings = await getSettings();
  const status = el('div', { class: 'summary-meta' }, [el('span', { class: 'spinner' }), t('summaryExtracting')]);
  const out = el('div', { class: 'summary' });
  body.append(status, out);

  const controller = new AbortController();
  panel.onClose = () => controller.abort();
  const cancel = el('button', { text: t('cancel') });
  cancel.addEventListener('click', () => controller.abort());
  footer.append(cancel);

  try {
    const provider = await pickProvider(settings);
    if (!provider) {
      status.innerHTML = '';
      out.append(
        el('p', { text: t('summaryNoProvider') }),
        el('p', { class: 'muted' }, [
          t('summaryNoProviderHelpBefore'),
          el('a', { href: '#', text: t('settings'), onclick: (e: Event) => { e.preventDefault(); chrome.runtime.openOptionsPage(); } }),
          t('summaryNoProviderHelpAfter'),
        ]),
      );
      footer.innerHTML = '';
      return;
    }
    const extracted = await extractText(pdf);
    if (!extracted.text.trim()) {
      status.innerHTML = '';
      out.append(el('p', { text: t('summaryNoText') }));
      footer.innerHTML = '';
      return;
    }
    status.innerHTML = '';
    status.append(el('span', { class: 'spinner' }), t('summaryWorking', extracted.pages, t(provider.labelKey)));

    const result = await provider.summarize(
      {
        text: extracted.text,
        title,
        signal: controller.signal,
        onChunk: (partial) => {
          out.innerHTML = markdownToHtml(partial);
        },
      },
      settings,
    );
    out.innerHTML = markdownToHtml(result.markdown || t('summaryEmpty'));
    status.textContent = `${result.provider}${extracted.truncated ? ` · ${t('summaryTruncated')}` : ''}`;
    footer.innerHTML = '';
    const copy = el('button', { text: t('copy') });
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(result.markdown);
      toast(t('summaryCopied'));
    });
    const again = el('button', { text: t('summaryRegenerate') });
    again.addEventListener('click', () => void showSummaryPanel(panel, pdf, title));
    footer.append(copy, again);
  } catch (e) {
    if (controller.signal.aborted) {
      status.textContent = t('summaryCancelled');
    } else {
      status.textContent = '';
      out.append(el('p', { class: 'danger', text: t('summaryFailed', (e as Error).message) }));
    }
    footer.innerHTML = '';
  }
}
