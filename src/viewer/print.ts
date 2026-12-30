import type { PDFDocumentProxy } from 'pdfjs-dist';
import { el } from '../shared/dom';
import { loadPdf } from './pdfjs';

const PRINT_DPI = 150;

/**
 * Rasterises every page of the (already flattened) PDF into #printContainer and
 * triggers the browser print dialog. Mirrors pdf.js' own print strategy.
 */
export async function printPdf(bytes: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<void> {
  let container = document.getElementById('printContainer');
  if (!container) {
    container = el('div', { id: 'printContainer' });
    document.body.append(container);
  }
  container.innerHTML = '';

  const pdf: PDFDocumentProxy = await loadPdf(bytes);
  try {
    const scale = PRINT_DPI / 72;
    const style = el('style');
    document.head.append(style);
    let pageCss = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale });
      const canvas = el('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // canvasContext forces main-thread rendering so toDataURL() works afterwards.
      await page.render({ canvasContext: ctx, canvas: null, viewport, intent: 'print' }).promise;
      const img = el('img', { alt: `Page ${i}` });
      // Lossless, like pdf.js' own print path: JPEG ringing around text is very visible on paper.
      img.src = canvas.toDataURL('image/png');
      const wIn = viewport.width / PRINT_DPI;
      const hIn = viewport.height / PRINT_DPI;
      const wrap = el('div', { class: 'printPage', style: `width:${wIn}in;height:${hIn}in` }, [img]);
      container.append(wrap);
      // Give each page its own physical size so mixed orientations print correctly.
      pageCss += `@media print { #printContainer .printPage:nth-child(${i}) { page: p${i}; } @page p${i} { size: ${wIn}in ${hIn}in; margin: 0; } }\n`;
      page.cleanup();
      onProgress?.(i, pdf.numPages);
    }
    style.textContent = pageCss;
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    await Promise.all([...container.querySelectorAll('img')].map((img) => (img.complete ? Promise.resolve() : new Promise<void>((r) => (img.onload = () => r())))));

    await new Promise<void>((resolve) => {
      const done = () => {
        window.removeEventListener('afterprint', done);
        resolve();
      };
      window.addEventListener('afterprint', done);
      window.print();
      // Safety net if afterprint never fires.
      setTimeout(done, 60_000);
    });
    style.remove();
  } finally {
    container.innerHTML = '';
    await pdf.loadingTask.destroy();
  }
}
