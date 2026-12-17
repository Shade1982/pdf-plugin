import type { PDFDocumentProxy } from 'pdfjs-dist';

export interface ExtractedText {
  text: string;
  pages: number;
  truncated: boolean;
}

/** Extracts plain text from a pdf.js document, capped to `maxChars`. */
export async function extractText(pdf: PDFDocumentProxy, maxChars = 60_000): Promise<ExtractedText> {
  const parts: string[] = [];
  let total = 0;
  let truncated = false;
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    let last: { y: number } | null = null;
    let line = '';
    const lines: string[] = [];
    for (const item of content.items) {
      if (!('str' in item)) continue;
      const y = item.transform[5] as number;
      if (last && Math.abs(y - last.y) > 2) {
        lines.push(line.trimEnd());
        line = '';
      }
      line += item.str + (item.hasEOL ? '\n' : '');
      last = { y };
    }
    if (line) lines.push(line.trimEnd());
    const pageText = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!pageText) continue;
    const chunk = `--- Page ${i} ---\n${pageText}\n`;
    if (total + chunk.length > maxChars) {
      parts.push(chunk.slice(0, Math.max(0, maxChars - total)));
      truncated = true;
      break;
    }
    parts.push(chunk);
    total += chunk.length;
  }
  return { text: parts.join('\n'), pages: pdf.numPages, truncated };
}
