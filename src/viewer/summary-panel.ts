import type { PDFDocumentProxy } from 'pdfjs-dist';
import { pickProvider } from '../ai/providers';
import { extractText } from '../pdf/text';
import { el } from '../shared/dom';
import { markdownToHtml } from '../shared/markdown';
import { getSettings } from '../shared/storage';
import { toast } from './ui';

export class SidePanel {
  constructor(private host: HTMLElement, private main: HTMLElement) {}

  open(title: string): { body: HTMLElement; footer: HTMLElement } {
    this.host.innerHTML = '';
    const body = el('div', { class: 'panel-body' });
    const footer = el('div', { class: 'panel-footer' });
    const close = el('button', { class: 'tb icon', text: '✕', title: 'Close panel' });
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
  const { body, footer } = panel.open('AI summary');
  const settings = await getSettings();
  const status = el('div', { class: 'summary-meta' }, [el('span', { class: 'spinner' }), 'Extracting text…']);
  const out = el('div', { class: 'summary' });
  body.append(status, out);

  const controller = new AbortController();
  panel.onClose = () => controller.abort();
  const cancel = el('button', { text: 'Cancel' });
  cancel.addEventListener('click', () => controller.abort());
  footer.append(cancel);

  try {
    const provider = await pickProvider(settings);
    if (!provider) {
      status.innerHTML = '';
      out.append(
        el('p', { text: 'No AI provider is available.' }),
        el('p', { class: 'muted' }, [
          'Your browser does not expose a built-in AI model (Edge/Chrome Prompt or Summarizer API). You can configure an OpenAI-compatible endpoint in ',
          el('a', { href: '#', text: 'Settings', onclick: (e: Event) => { e.preventDefault(); chrome.runtime.openOptionsPage(); } }),
          '.',
        ]),
      );
      footer.innerHTML = '';
      return;
    }
    const extracted = await extractText(pdf);
    if (!extracted.text.trim()) {
      status.innerHTML = '';
      out.append(el('p', { text: 'This PDF has no extractable text (it may be a scanned image).' }));
      footer.innerHTML = '';
      return;
    }
    status.innerHTML = '';
    status.append(el('span', { class: 'spinner' }), `Summarising ${extracted.pages} page${extracted.pages === 1 ? '' : 's'} with ${provider.label}…`);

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
    out.innerHTML = markdownToHtml(result.markdown || '_No summary returned._');
    status.textContent = `${result.provider}${extracted.truncated ? ' · text truncated for length' : ''}`;
    footer.innerHTML = '';
    const copy = el('button', { text: 'Copy' });
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(result.markdown);
      toast('Summary copied');
    });
    const again = el('button', { text: 'Regenerate' });
    again.addEventListener('click', () => void showSummaryPanel(panel, pdf, title));
    footer.append(copy, again);
  } catch (e) {
    if (controller.signal.aborted) {
      status.textContent = 'Cancelled.';
    } else {
      status.textContent = '';
      out.append(el('p', { class: 'danger', text: `Summary failed: ${(e as Error).message}` }));
    }
    footer.innerHTML = '';
  }
}
