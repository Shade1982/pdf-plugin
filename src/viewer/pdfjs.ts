import { t } from '../shared/i18n';
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
// pdf_viewer.mjs reads `globalThis.pdfjsLib`, which pdf.mjs sets as a side effect,
// so the core library must be evaluated first: import the viewer only via this module.
export { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';

/** Resolves an extension asset URL, falling back to a relative path outside the extension (tests). */
export function assetUrl(path: string): string {
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) return chrome.runtime.getURL(path);
  return new URL(`/${path}`, location.href).href;
}

let configured = false;
export function configurePdfjs(): void {
  if (configured) return;
  configured = true;
  pdfjs.GlobalWorkerOptions.workerSrc = assetUrl('pdfjs/pdf.worker.min.mjs');
}

export interface LoadResult {
  pdf: PDFDocumentProxy;
}

export async function loadPdf(
  data: Uint8Array,
  options: { password?: () => Promise<string | null> } = {},
): Promise<PDFDocumentProxy> {
  configurePdfjs();
  const task = pdfjs.getDocument({
    data,
    cMapUrl: assetUrl('pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: assetUrl('pdfjs/standard_fonts/'),
    wasmUrl: assetUrl('pdfjs/wasm/'),
    iccUrl: assetUrl('pdfjs/iccs/'),
    enableXfa: true,
    // Exposes font names/classes on the loaded font objects (used to match replaced text).
    fontExtraProperties: true,
  });
  task.onPassword = (update: (pw: string) => void, reason: number) => {
    const ask = options.password ?? (async () => prompt(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? t('passwordIncorrect') : t('passwordPrompt')));
    void ask().then((pw) => {
      if (pw === null) task.destroy();
      else update(pw);
    });
  };
  return task.promise;
}

export { pdfjs };
