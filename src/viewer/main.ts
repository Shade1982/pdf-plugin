import 'pdfjs-dist/web/pdf_viewer.css';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { applyPageOps, extractPages, flattenOverlays, insertPages, pdfPageCount, TEXT_PAD, type PageOp, type RedactionSummary, type TextFallback } from '../pdf/edit';
import { confirmRedaction, openPatternDialog } from './redact-dialog';
import { hasEdits, readEdits } from '../pdf/edits-record';
import { stripSubsetPrefix } from '../pdf/doc-font';
import { candidateNames, findInstalledFont, localFontsSupported, previewFamily } from './local-fonts';
import { openFontPicker } from './font-picker';
import { DocumentSearch, type Matcher, type PageMatch } from './search';
import { RedactError, type Box, type RedactWarning } from '../pdf/redact';
import type { DecodedPixels } from '../pdf/redact-image';
import { verifyRedaction } from '../pdf/redact-verify';
import type { PageBox } from '../pdf/geometry';
import { $, el } from '../shared/dom';
import { alignOffset, bundledFontPath, classifyFontName, cssFont, type BundledFamily, type DocFontInfo } from '../shared/fonts';
import { putHandoff, takeHandoff } from '../shared/handoff';
import { initI18n, localizeDom, t } from '../shared/i18n';
import { imageFileToDataUrl } from '../shared/image';
import { sendToBackground } from '../shared/messages';
import { hasPdfHeader } from '../shared/pdf-sniff';
import { placeSize } from '../shared/signature';
import { getSettings } from '../shared/storage';
import type { Overlay } from '../shared/types';
import { fileNameFromUrl, parseFileParam, stripPdfExtension } from '../shared/url';
import { HEADER_GROUP, WATERMARK_GROUP, openHeaderFooterDialog, openWatermarkDialog, reapplyHeaderFooter } from './decorations';
import { TOOL_SHORTCUTS, ToolOptionsBar, remapOverlays } from './editing';
import { showMergePanel } from './merge-panel';
import { OverlayManager } from './overlays';
import { PagesPanel } from './pages-panel';
import { EventBus, PDFFindController, PDFLinkService, PDFViewer, assetUrl, configurePdfjs, loadPdf, pdfjs } from './pdfjs';
import { printPdf } from './print';
import { ensureWritable, handleFromDrop, pickOpenFile, pickSaveFile, writeFile } from './save';
import { openSignatureDialog } from './signature-dialog';
import { openStampDialog } from './stamp-dialog';
import { SidePanel, showSummaryPanel } from './summary-panel';
import { serveDocumentRequests } from './tab-sources';
import { ToolController, type Tool } from './tools';
import { confirmDialog, downloadBytes, promptDialog, readFileBytes, toast } from './ui';

configurePdfjs();
await initI18n();
localizeDom();

const container = $<HTMLDivElement>('viewerContainer');
const viewerEl = $<HTMLDivElement>('viewer');
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 /* BLANK */ });
const findController = new PDFFindController({ eventBus, linkService });
const viewer = new PDFViewer({
  container,
  viewer: viewerEl,
  eventBus,
  linkService,
  findController,
  annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
  imageResourcesPath: chrome.runtime?.getURL ? chrome.runtime.getURL('pdfjs/images/') : '/pdfjs/images/',
  removePageBorders: false,
});
linkService.setViewer(viewer);

const overlays = new OverlayManager();
overlays.attach(viewer);
const tools = new ToolController(overlays, container, onToolChanged);
const toolOptions = new ToolOptionsBar(tools, overlays);
if (localFontsSupported()) toolOptions.pickInstalledFont = openFontPicker;
const panel = new SidePanel($('sidePanel'), $('main'));
const pagesPanel = new PagesPanel($('pagesPanel'), $('main'), {
  pdf: () => doc?.pdf ?? null,
  currentPage: () => viewer.currentPageNumber,
  goTo: (page) => (viewer.currentPageNumber = page),
  applyOps: (ops) => runPageOps(ops),
  insertFiles: (at) => insertPdfFiles(at),
  extract: (pages) => extractToNewTab(pages),
});

interface DocState {
  pdf: PDFDocumentProxy;
  name: string;
  sourceUrl: string | null;
  original: Uint8Array;
  dirty: boolean;
  /** On-disk file behind the document (picker/drop/Save as); Save writes back to it. */
  handle: FileSystemFileHandle | null;
}
let doc: DocState | null = null;

// ---------- Loading ----------

async function openBytes(
  bytes: Uint8Array,
  name: string,
  sourceUrl: string | null = null,
  opts: { keepOverlays?: Overlay[]; keepPage?: number; handle?: FileSystemFileHandle | null; restored?: boolean } = {},
): Promise<void> {
  try {
    // A file saved by PDF Studio with "keep edits editable": open the embedded base with its overlays live.
    if (!opts.keepOverlays && !opts.restored && hasEdits(bytes)) {
      const record = await readEdits(bytes);
      if (record) {
        await openBytes(record.base, name, sourceUrl, { ...opts, keepOverlays: record.overlays, restored: true });
        if (doc) {
          doc.dirty = true;
          toast(t('editsRestored', record.overlays.length), 'info', 5000);
        }
        return;
      }
    }
    const previousScale = doc ? viewer.currentScaleValue : null;
    if (doc) {
      viewer.setDocument(null);
      linkService.setDocument(null);
      await doc.pdf.loadingTask.destroy();
      doc = null;
    }
    overlays.replaceAll(opts.keepOverlays ?? []);
    // pdf.js transfers the buffer to the worker; keep a copy for merge/flatten.
    const original = bytes.slice();
    const [pdf, { defaultZoom }] = await Promise.all([loadPdf(bytes), getSettings()]);
    doc = { pdf, name, sourceUrl, original, dirty: false, handle: opts.handle ?? null };
    // Register before setDocument: pagesinit fires as soon as the first page is known.
    eventBus.on('pagesinit', () => {
      viewer.currentScaleValue = opts.keepPage && previousScale ? previousScale : defaultZoom === '100' ? '1' : defaultZoom;
      if (opts.keepPage) viewer.currentPageNumber = Math.min(opts.keepPage, pdf.numPages);
    }, { once: true });
    viewer.setDocument(pdf);
    linkService.setDocument(pdf, (sourceUrl ?? null) as never);
    $('pageCount').textContent = String(pdf.numPages);
    ($('pageNumber') as HTMLInputElement).max = String(pdf.numPages);
    setDocName(name);
    $('dropzone').classList.add('hidden');
    const storage = pdf.annotationStorage as unknown as { onSetModified: (() => void) | null; onResetModified: (() => void) | null };
    storage.onSetModified = () => markDirty();
    storage.onResetModified = () => markDirty(false);
    // Per-page viewports are placeholders (cloned from page 1) until all pages are initialised.
    await viewer.pagesPromise;
    void pagesPanel.refresh();
  } catch (e) {
    const msg = (e as Error).message || String(e);
    toast(t('errOpenPdf', msg), 'error', 6000);
    $('dropzone').classList.remove('hidden');
  }
}

const HANDOFF_KEY = 'pdfStudio.handoff';
const HANDOFF_WINDOW_MS = 30_000;

/** Origin and path only – query strings on these URLs tend to carry tokens. */
function safeLocation(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

/**
 * Hands a URL back to the browser (bypassing interception once). Used when the
 * site did not give the viewer's request the PDF the intercepted navigation
 * received – typically a sign-in or landing page because that navigation's
 * cookies or one-time token are not replayed on our fetch (OneDrive/SharePoint
 * links from Outlook, for instance). Guarded so a site that keeps answering
 * with something else cannot bounce between the viewer and itself forever.
 */
async function handOffToBrowser(url: string): Promise<boolean> {
  try {
    const prev = JSON.parse(sessionStorage.getItem(HANDOFF_KEY) ?? 'null') as { url: string; at: number } | null;
    if (prev?.url === url && Date.now() - prev.at < HANDOFF_WINDOW_MS) return false;
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ url, at: Date.now() }));
  } catch {
    /* sessionStorage unavailable: still hand off once */
  }
  const res = await sendToBackground({ type: 'open-native', url });
  if (!res.ok || !res.navigated) location.replace(url);
  return true;
}

async function openUrl(url: string): Promise<void> {
  $('docTitle').textContent = t('loading');
  try {
    const res = await fetch(url, { credentials: 'include' });
    const bytes = res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    if (!bytes || !hasPdfHeader(bytes)) {
      // Diagnostic for "works in the browser, not in the viewer" reports: shows
      // whether the fetch was bounced to a sign-in page, got an HTML wrapper, etc.
      console.warn('PDF Studio: URL did not return a PDF', {
        status: res.status,
        contentType: res.headers.get('content-type'),
        redirected: res.redirected,
        finalLocation: safeLocation(res.url),
        preview: bytes ? new TextDecoder().decode(bytes.subarray(0, 200)) : null,
      });
      if (await handOffToBrowser(url)) return;
      throw new Error(bytes ? t('errNotPdf') : `${res.status} ${res.statusText}`);
    }
    let name = fileNameFromUrl(url);
    const cd = res.headers.get('content-disposition');
    const m = cd && (/filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd));
    if (m?.[1]) {
      try { name = decodeURIComponent(m[1]); } catch { name = m[1]; }
    }
    await openBytes(bytes, name, url);
  } catch (e) {
    const hint = url.startsWith('file:') ? ` ${t('errFileUrlHint')}` : '';
    toast(`${t('errLoadUrl', url, (e as Error).message)}.${hint}`, 'error', 8000);
    $('docTitle').textContent = '';
    $('dropzone').classList.remove('hidden');
  }
}

async function openFile(file: File, handle: FileSystemFileHandle | null = null): Promise<void> {
  await openBytes(await readFileBytes(file), file.name, null, { handle });
}

/** Open dialog: the OS picker when available (its handle lets Save overwrite the file), else the <input>. */
async function openViaPicker(): Promise<void> {
  const picked = await pickOpenFile();
  if (picked === 'cancelled') return;
  if (picked === 'unavailable') {
    const [file] = await pickFiles(fileInput);
    if (file) await openFile(file);
    return;
  }
  await openFile(await picked.getFile(), picked);
}

function markDirty(flag = true) {
  if (doc) doc.dirty = flag;
}

// ---------- Page operations ----------

/** Current page boxes (displayed frame) for every page, for overlay remapping. */
async function allPageBoxes(): Promise<Map<number, PageBox>> {
  const map = new Map<number, PageBox>();
  if (!doc) return map;
  for (let p = 1; p <= doc.pdf.numPages; p++) {
    const box = overlays.pageBox(p);
    if (box) {
      map.set(p, box);
      continue;
    }
    const page = await doc.pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const vb = vp.viewBox as number[];
    map.set(p, { width: vb[2]! - vb[0]!, height: vb[3]! - vb[1]!, rotation: vp.rotation });
  }
  return map;
}

/** Applies reorder/delete/rotate/crop to the document bytes and reloads, keeping overlays. */
async function runPageOps(ops: PageOp[]): Promise<void> {
  if (!doc) return;
  if (!ops.length) return toast(t('pagesCannotDeleteLast'), 'error');
  try {
    const boxes = await allPageBoxes();
    const hasFormChanges = doc.pdf.annotationStorage.size > 0;
    const base = hasFormChanges ? await doc.pdf.saveDocument() : doc.original;
    const bytes = await applyPageOps(base, ops);
    // Page numbers are literal text; drop them here and regenerate after the reload.
    const kept = remapOverlays(overlays.all().filter((o) => o.group !== HEADER_GROUP), ops, boxes);
    const hadHeader = overlays.hasGroup(HEADER_GROUP);
    const current = viewer.currentPageNumber;
    const newIndex = ops.findIndex((o) => o.source === current);
    await openBytes(bytes, doc.name, doc.sourceUrl, { keepOverlays: kept, keepPage: newIndex >= 0 ? newIndex + 1 : 1, handle: doc.handle });
    if (doc) {
      doc.dirty = true;
      if (hadHeader) await reapplyHeaderFooter(overlays, doc.pdf, doc.name, await getSettings());
    }
  } catch (e) {
    toast(t('pagesOpFailed', (e as Error).message), 'error');
  }
}

async function insertPdfFiles(at: number): Promise<void> {
  if (!doc) return;
  const files = await pickFiles(insertPdfInput);
  if (!files.length) return;
  try {
    const hasFormChanges = doc.pdf.annotationStorage.size > 0;
    let bytes = hasFormChanges ? await doc.pdf.saveDocument() : doc.original;
    let inserted = 0;
    for (const f of files) {
      const other = await readFileBytes(f);
      const before = await pdfPageCount(bytes);
      bytes = await insertPages(bytes, other, at + inserted);
      inserted += (await pdfPageCount(bytes)) - before;
    }
    // Overlays on pages after the insertion point move down by `inserted`; page numbers are regenerated.
    const hadHeader = overlays.hasGroup(HEADER_GROUP);
    const kept = overlays
      .all()
      .filter((o) => o.group !== HEADER_GROUP)
      .map((o) => (o.page > at ? { ...o, page: o.page + inserted } : o));
    await openBytes(bytes, doc.name, doc.sourceUrl, { keepOverlays: kept, keepPage: at + 1, handle: doc.handle });
    if (doc) {
      doc.dirty = true;
      if (hadHeader) await reapplyHeaderFooter(overlays, doc.pdf, doc.name, await getSettings());
    }
    toast(t('pagesInserted', inserted));
  } catch (e) {
    toast(t('pagesOpFailed', (e as Error).message), 'error');
  }
}

async function extractToNewTab(pages: number[]): Promise<void> {
  if (!doc) return;
  try {
    const bytes = await extractPages(await exportBytes(), pages);
    const name = `${stripPdfExtension(doc.name)}-p${pages.length === 1 ? pages[0] : `${pages[0]}-${pages[pages.length - 1]}`}.pdf`;
    const id = await putHandoff(name, bytes);
    const res = await sendToBackground({ type: 'open-viewer', docId: id });
    if (!res.ok) downloadBytes(bytes, name);
  } catch (e) {
    toast(t('pagesOpFailed', (e as Error).message), 'error');
  }
}

tools.onCrop = async (page, rect) => {
  if (!doc) return;
  if (!(await confirmDialog(t('toolCrop'), t('cropConfirm', page), t('toolCrop')))) return;
  const ops: PageOp[] = Array.from({ length: doc.pdf.numPages }, (_, i) => ({ source: i + 1, ...(i + 1 === page ? { crop: rect } : {}) }));
  await runPageOps(ops);
};

// ---------- Selection context menu: redact / replace ----------

let contextMenu: HTMLElement | null = null;
function closeContextMenu(): void {
  contextMenu?.remove();
  contextMenu = null;
}
container.addEventListener('contextmenu', (e) => {
  if (!doc) return;
  const quads = tools.selectionQuads();
  if (!quads) return;
  e.preventDefault();
  closeContextMenu();
  const selected = document.getSelection()?.toString().replace(/\s+/g, ' ').trim() ?? '';
  const item = (label: string, icon: string, onclick: () => void) =>
    el('button', { type: 'button', onclick: () => { closeContextMenu(); onclick(); } }, [el('i', { text: icon }), el('span', { text: label })]);
  contextMenu = el('div', { class: 'dropdown-menu context-menu', role: 'menu' }, [
    item(t('ctxRedactSelection'), '⬛', () => {
      for (const [page, rects] of quads) tools.redactRects(page, rects);
      document.getSelection()?.removeAllRanges();
      toast(t('redactMarked', [...quads.values()].reduce((n, r) => n + r.length, 0)));
    }),
    item(t('ctxReplaceSelection'), '⬜', async () => {
      document.getSelection()?.removeAllRanges();
      for (const [page, rects] of quads) await tools.replaceRects(page, rects);
    }),
    item(t('ctxRedactAllOccurrences', selected.length > 24 ? `${selected.slice(0, 24)}…` : selected), '🔍', () => void redactAllOccurrences(selected)),
  ]);
  document.body.append(contextMenu);
  const { innerWidth, innerHeight } = window;
  const rect = contextMenu.getBoundingClientRect();
  contextMenu.style.left = `${Math.min(e.clientX, innerWidth - rect.width - 8)}px`;
  contextMenu.style.top = `${Math.min(e.clientY, innerHeight - rect.height - 8)}px`;
});
document.addEventListener('pointerdown', (e) => {
  if (contextMenu && !contextMenu.contains(e.target as Node)) closeContextMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeContextMenu();
});

// ---------- Whiteout: match the replaced text ----------

interface TextLine {
  /** Displayed baseline y (of the most-covered item) and start x of the covered part. */
  baseline: number;
  startX: number;
  weight: number;
}

/**
 * Looks at the page text under a whiteout box and returns overlay fields that
 * make the replacement match it: the font (previewed with pdf.js' loaded face,
 * written with the document's own font on save), its size, the baseline and
 * left edge of the covered text, the line pitch and the text colour.
 */
tools.detectText = async (pageNumber, rect, update) => {
  if (!doc) return null;
  const pageView = viewer.getPageView(pageNumber - 1) as { pdfPage?: pdfjs.PDFPageProxy; viewport?: { rotation: number }; canvas?: HTMLCanvasElement | null } | undefined;
  const pdfPage = pageView?.pdfPage ?? (await doc.pdf.getPage(pageNumber));
  const vp = pdfPage.getViewport({ scale: 1, rotation: pageView?.viewport?.rotation ?? pdfPage.rotate });
  const { items, styles } = await pdfPage.getTextContent({ disableNormalization: true });
  const toDisplayed = (x: number, y: number) => vp.convertToViewportPoint(x, y) as [number, number];

  const perFont = new Map<string, number>();
  const lines: TextLine[] = [];
  let size = 0, sizeWeight = 0;
  for (const raw of items) {
    if (!('str' in raw) || !raw.str.trim() || !(raw.width > 0)) continue;
    const [a, b, c, d, e, f] = raw.transform as [number, number, number, number, number, number];
    const bl = Math.hypot(a, b) || 1, ul = Math.hypot(c, d) || 1;
    const ux = (a / bl) * raw.width, uy = (b / bl) * raw.width, vx = (c / ul) * raw.height, vy = (d / ul) * raw.height;
    const corners = [toDisplayed(e, f), toDisplayed(e + ux, f + uy), toDisplayed(e + vx, f + vy), toDisplayed(e + ux + vx, f + uy + vy)];
    const x0 = Math.min(...corners.map((p) => p[0])), x1 = Math.max(...corners.map((p) => p[0]));
    const y0 = Math.min(...corners.map((p) => p[1])), y1 = Math.max(...corners.map((p) => p[1]));
    const ow = Math.min(x1, rect.x + rect.w) - Math.max(x0, rect.x);
    const oh = Math.min(y1, rect.y + rect.h) - Math.max(y0, rect.y);
    if (ow <= 1 || oh <= 0.3 * (y1 - y0)) continue;
    const covered = raw.str.length * Math.min(1, ow / (x1 - x0));
    perFont.set(raw.fontName, (perFont.get(raw.fontName) ?? 0) + covered);
    const itemSize = Math.hypot(c, d);
    size += itemSize * covered;
    sizeWeight += covered;
    // Baseline and left edge, only meaningful for text that runs left-to-right on screen.
    const [sx, sy] = toDisplayed(e, f);
    const [ex] = toDisplayed(e + ux, f + uy);
    if (Math.abs(ex - sx) > Math.abs(toDisplayed(e + ux, f + uy)[1] - sy)) {
      const charW = (ex - sx) / Math.max(1, raw.str.length);
      // First glyph that is (mostly) inside the box.
      const firstIn = sx >= rect.x ? sx : sx + Math.ceil((rect.x - sx) / Math.max(charW, 0.1)) * charW;
      const line = lines.find((l) => Math.abs(l.baseline - sy) < 1.5);
      if (!line) lines.push({ baseline: sy, startX: firstIn, weight: covered });
      else {
        if (covered >= 0.5) line.startX = Math.min(line.startX, firstIn);
        if (covered > line.weight) Object.assign(line, { baseline: sy, weight: covered });
      }
    }
  }
  if (!sizeWeight) return null;

  const fontName = [...perFont.entries()].sort((p, q) => q[1] - p[1])[0]![0];
  size = Math.round((size / sizeWeight) * 10) / 10;
  const loaded = fontLoadedBy(pdfPage, fontName);
  const hintFlags = (loaded?.isMonospace ? 1 : 0) | (loaded?.isSerifFont ? 2 : 0);
  const classified = classifyFontName(loaded?.name ?? '', hintFlags);
  const docFont: DocFontInfo = {
    name: loaded?.name ? stripSubsetPrefix(loaded.name) : undefined,
    css: `"${fontName}", ${styles[fontName]?.fontFamily ?? 'sans-serif'}`,
    twin: classified.twin,
    standard: classified.standard,
    bold: loaded?.bold ?? classified.bold,
    italic: loaded?.italic ?? classified.italic,
  };
  // Still within the drag gesture, so the browser may ask for permission to read installed fonts.
  // Not awaited: the text box should open at once even if the prompt is showing.
  if (docFont.name) {
    void findInstalledFont(candidateNames(docFont.name, docFont.bold, docFont.italic)).then((installed) => {
      if (!installed) return;
      const family = previewFamily(installed);
      update({ docFont: { ...docFont, installed: installed.postscriptName, css: family ? `"${fontName}", "${family}"` : docFont.css } });
    });
  }

  const out: Partial<Overlay> = { fontSize: size, docFont, bold: docFont.bold, italic: docFont.italic };
  lines.sort((p, q) => p.baseline - q.baseline);
  const first = lines[0];
  if (first) {
    // May be slightly negative when the box hugs the text: glyphs then rise a little above the box top.
    out.padTop = Math.max(-0.3 * size, Math.min(rect.h, first.baseline - rect.y - size * 0.95));
    out.padLeft = Math.max(0, Math.min(rect.w / 2, first.startX - rect.x - TEXT_PAD));
    if (lines.length > 1) out.lineHeight = Math.max(0.9, Math.min(2.5, (lines[1]!.baseline - first.baseline) / size));
  }
  const colors = sampleColors(pageView?.canvas ?? null, vp.width, rect);
  if (colors?.text) out.color = colors.text;
  // Cover in the page's own background colour, so whiteout also works on tinted or grey pages.
  if (colors?.background) out.fill = colors.background;
  return out;
};

/** pdf.js' loaded font object for a text item's fontName, once the page has rendered. */
function fontLoadedBy(pdfPage: pdfjs.PDFPageProxy, fontName: string): { name?: string; bold?: boolean; italic?: boolean; isSerifFont?: boolean; isMonospace?: boolean } | null {
  try {
    const objs = pdfPage.commonObjs as unknown as { has(id: string): boolean; get(id: string): unknown };
    if (!objs.has(fontName)) return null;
    const font = objs.get(fontName) as { name?: string; bold?: boolean; italic?: boolean; isSerifFont?: boolean; isMonospace?: boolean } | null;
    return font && typeof font === 'object' ? font : null;
  } catch {
    return null;
  }
}

/**
 * Dominant non-background colour of the rendered page inside `rect`, as CSS hex.
 * Falls back to null when the canvas cannot be read.
 */
/**
 * Dominant colour (background) and most common clearly different colour (text) of the
 * rendered page inside `rect`, as CSS hex. Null when the canvas cannot be read.
 */
function sampleColors(canvas: HTMLCanvasElement | null, pageWidthPt: number, rect: { x: number; y: number; w: number; h: number }): { background: string | null; text: string | null } | null {
  if (!canvas || !canvas.width) return null;
  try {
    const k = canvas.width / pageWidthPt;
    const x = Math.max(0, Math.floor(rect.x * k)), y = Math.max(0, Math.floor(rect.y * k));
    const w = Math.max(1, Math.min(canvas.width - x, Math.ceil(rect.w * k))), h = Math.max(1, Math.min(canvas.height - y, Math.ceil(rect.h * k)));
    const data = canvas.getContext('2d')!.getImageData(x, y, w, h).data;
    const counts = new Map<number, { n: number; r: number; g: number; b: number }>();
    for (let i = 0; i < data.length; i += 4) {
      const key = ((data[i]! >> 4) << 8) | ((data[i + 1]! >> 4) << 4) | (data[i + 2]! >> 4);
      const c = counts.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      c.n++;
      c.r += data[i]!;
      c.g += data[i + 1]!;
      c.b += data[i + 2]!;
      counts.set(key, c);
    }
    const ranked = [...counts.values()].sort((p, q) => q.n - p.n).map((c) => ({ n: c.n, r: c.r / c.n, g: c.g / c.n, b: c.b / c.n }));
    const bg = ranked[0];
    if (!bg) return null;
    const text = ranked.find((c) => Math.abs(c.r - bg.r) + Math.abs(c.g - bg.g) + Math.abs(c.b - bg.b) > 96);
    // Snap near-white/near-black so anti-aliasing noise does not produce odd colours like #010001.
    const snap = (v: number) => (v > 247 ? 255 : v < 8 ? 0 : Math.round(v));
    const hex = (c: { r: number; g: number; b: number }) => `#${[c.r, c.g, c.b].map((v) => snap(v).toString(16).padStart(2, '0')).join('')}`;
    return { background: hex(bg), text: text ? hex(text) : null };
  } catch {
    return null;
  }
}

// ---------- Saving ----------

/**
 * Current document with form values and overlays burnt in. Whiteout/black-out
 * boxes remove the content underneath; the result is cross-checked with pdf.js
 * and the export fails rather than produce a file that still carries the text.
 */
/** Things the user should know about the last export (fallback fonts, removed images); shown with the result. */
let exportNotices: string[] = [];

/** Shows an outcome toast, with any export notices appended so they are not overwritten by it. */
function exportDone(message: string): void {
  if (exportNotices.length) toast(`${message} ${exportNotices.join(' ')}`, 'info', 4000 + 4000 * exportNotices.length);
  else toast(message);
  exportNotices = [];
}

/** Summary of the last export's redaction, for the confirmation dialog. */
let lastSummary: RedactionSummary | null = null;

async function exportBytes(): Promise<Uint8Array> {
  if (!doc) throw new Error('No document');
  exportNotices = [];
  lastSummary = null;
  const hasFormChanges = doc.pdf.annotationStorage.size > 0;
  const base = hasFormChanges ? await doc.pdf.saveDocument() : doc.original;
  const { stripHiddenInfo, keepEditable } = await getSettings();
  try {
    return await flattenOverlays(base, overlays.all(), {
      rasterizeText: rasterizeTextOverlay,
      redact: { decodeJpeg, encodeJpeg, onWarning: reportRedactWarning },
      verifyRedaction: checkRedaction,
      stripHiddenInfo: stripHiddenInfo && overlays.all().some((o) => o.redact),
      // Embedding the base doubles the file; skip it for very large documents.
      keepEditable: keepEditable && base.length < 40_000_000,
      onRedactionSummary: (s) => (lastSummary = s),
      loadFont: loadBundledFont,
      loadInstalledFont: async (font) => {
        const hit = await findInstalledFont(font.installed ? [font.installed] : candidateNames(font.name ?? '', font.bold, font.italic));
        return hit ? { bytes: hit.bytes, subsetAllowed: hit.subsetAllowed, name: hit.postscriptName } : null;
      },
      onTextFallback: (f: TextFallback) => exportNotices.push(t('textFallbackGlyphs', f.page, f.chars, f.usedFont)),
    });
  } catch (e) {
    if (e instanceof RedactError && e.reason === 'encrypted') throw new Error(t('redactEncrypted'));
    throw e;
  }
}

/** pdf.js cross-check: refuses the export if any text is still found under a redaction box. */
async function checkRedaction(bytes: Uint8Array, redactions: Map<number, Box[]>): Promise<void> {
  const check = await loadPdf(bytes);
  try {
    const failures = await verifyRedaction(pdfjs as unknown as { OPS: Record<string, number> }, check, redactions);
    if (failures.length) throw new Error(t('redactVerifyFailed', failures.map((f) => f.page).join(', ')));
  } finally {
    await check.loadingTask.destroy();
  }
}

async function loadBundledFont(family: BundledFamily, bold: boolean, italic: boolean): Promise<Uint8Array | null> {
  try {
    const res = await fetch(assetUrl(bundledFontPath(family, bold, italic)));
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

function reportRedactWarning(w: RedactWarning): void {
  const key = w.kind === 'imageRemoved' ? 'redactImageRemoved' : w.kind === 'inlineImageRemoved' ? 'redactInlineImageRemoved' : w.kind === 'pathPartiallyCovered' ? 'redactPathKept' : 'redactTextFallback';
  exportNotices.push(t(key, w.page));
}

async function decodeJpeg(bytes: Uint8Array): Promise<DecodedPixels> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
  try {
    const canvas = el('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return { width: canvas.width, height: canvas.height, data };
  } finally {
    bitmap.close();
  }
}

async function encodeJpeg(pixels: DecodedPixels): Promise<Uint8Array> {
  const canvas = el('canvas');
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  canvas.getContext('2d')!.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
  if (!blob) throw new Error('JPEG encoding failed');
  return new Uint8Array(await blob.arrayBuffer());
}

async function rasterizeTextOverlay(ov: Overlay): Promise<string> {
  const scale = 4;
  const size = ov.fontSize ?? 12;
  const canvas = el('canvas');
  canvas.width = Math.ceil(ov.w * scale);
  canvas.height = Math.ceil(ov.h * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.font = cssFont(ov);
  ctx.fillStyle = ov.color ?? '#000';
  ctx.textBaseline = 'alphabetic';
  const rule = Math.max(0.5, size * 0.06);
  (ov.text ?? '').split('\n').forEach((line, i) => {
    const width = ctx.measureText(line).width;
    const x = alignOffset(ov.align, ov.w, width, TEXT_PAD);
    const baseline = size * 0.95 + i * size * 1.2;
    ctx.fillText(line, x, baseline);
    if (!line) return;
    // Canvas has no text-decoration; mirror the rules drawn by the PDF exporter.
    if (ov.underline) ctx.fillRect(x, baseline + size * 0.12 - rule / 2, width, rule);
    if (ov.strike) ctx.fillRect(x, baseline - size * 0.28 - rule / 2, width, rule);
  });
  return canvas.toDataURL('image/png');
}

function outputName(): string {
  if (!doc) return 'document.pdf';
  // A file the user already chose a name for keeps it.
  if (doc.handle) return doc.name;
  const edited = overlays.count > 0 || doc.pdf.annotationStorage.size > 0 || doc.dirty;
  return edited && !/-edited\.pdf$/i.test(doc.name) ? `${stripPdfExtension(doc.name)}-edited.pdf` : doc.name;
}

function setDocName(name: string): void {
  if (!doc) return;
  doc.name = name;
  $('docTitle').textContent = name;
  $('docTitle').title = name;
  document.title = `${name} – ${t('appName')}`;
}

/**
 * Save writes back to the document's file when there is one, otherwise (and
 * for "Save as") it shows the OS dialog. Pickers and permission prompts need
 * the click's user activation, so they run before the export, which may take
 * a moment for large documents. Falls back to a browser download where the
 * File System Access API is unavailable.
 */
/**
 * Exports, and when content was redacted shows what will be removed before the
 * file is written. Returns null when the user cancels.
 */
async function exportForSave(): Promise<Uint8Array | null> {
  const bytes = await exportBytes();
  if (lastSummary && (lastSummary.pages.length || lastSummary.hiddenInfo)) {
    const ok = await confirmRedaction(lastSummary, exportNotices);
    if (!ok) return null;
  }
  return bytes;
}

async function save(as = false): Promise<void> {
  if (!doc) return;
  try {
    let target = !as && doc.handle && (await ensureWritable(doc.handle)) ? doc.handle : null;
    if (!target) {
      const picked = await pickSaveFile(outputName(), doc.handle ?? undefined);
      if (picked === 'cancelled') return;
      if (picked === 'unavailable') {
        const bytes = await exportForSave();
        if (!bytes) return;
        downloadBytes(bytes, outputName());
        exportDone(t('saved'));
        return;
      }
      target = picked;
    }
    const bytes = await exportForSave();
    if (!bytes) return;
    await writeFile(target, bytes);
    doc.handle = target;
    setDocName(target.name);
    exportDone(t('savedTo', target.name));
  } catch (e) {
    toast(t('errSave', (e as Error).message), 'error');
  }
}

async function print(): Promise<void> {
  if (!doc) return;
  const btn = $<HTMLButtonElement>('btnPrint');
  btn.disabled = true;
  try {
    const bytes = await exportBytes();
    await printPdf(bytes, (done, total) => toast(t('printPreparing', done, total), 'info', 1500));
    if (exportNotices.length) exportDone(exportNotices.shift()!);
  } catch (e) {
    toast(t('errPrint', (e as Error).message), 'error');
  } finally {
    btn.disabled = false;
  }
}

// ---------- Toolbar wiring ----------

function pickFiles(input: HTMLInputElement): Promise<File[]> {
  return new Promise((resolve) => {
    input.value = '';
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

const fileInput = $<HTMLInputElement>('fileInput');
const mergeInput = $<HTMLInputElement>('mergeInput');
const imageInput = $<HTMLInputElement>('imageInput');
const insertPdfInput = $<HTMLInputElement>('insertPdfInput');

for (const id of ['btnOpen', 'btnOpenEmpty']) {
  $(id).addEventListener('click', () => void openViaPicker());
}
$('btnSave').addEventListener('click', () => void save());
$('btnSaveAs').addEventListener('click', () => void save(true));
$('btnPrint').addEventListener('click', () => void print());
$('btnPrev').addEventListener('click', () => viewer.previousPage());
$('btnNext').addEventListener('click', () => viewer.nextPage());
$('btnZoomIn').addEventListener('click', () => viewer.increaseScale({ drawingDelay: 400 }));
$('btnZoomOut').addEventListener('click', () => viewer.decreaseScale({ drawingDelay: 400 }));
$('btnRotate').addEventListener('click', () => {
  viewer.pagesRotation = (viewer.pagesRotation + 90) % 360;
});
$('btnRotateCcw').addEventListener('click', () => {
  viewer.pagesRotation = (viewer.pagesRotation + 270) % 360;
});

const pageNumber = $<HTMLInputElement>('pageNumber');
pageNumber.addEventListener('change', () => {
  const n = Number(pageNumber.value);
  if (n >= 1 && n <= (doc?.pdf.numPages ?? 0)) viewer.currentPageNumber = n;
  else pageNumber.value = String(viewer.currentPageNumber);
});
eventBus.on('pagechanging', (evt: { pageNumber: number }) => {
  pageNumber.value = String(evt.pageNumber);
});

const zoomSelect = $<HTMLSelectElement>('zoomSelect');
zoomSelect.addEventListener('change', () => {
  viewer.currentScaleValue = zoomSelect.value;
});
eventBus.on('scalechanging', (evt: { scale: number; presetValue?: string }) => {
  const preset = evt.presetValue;
  if (preset && [...zoomSelect.options].some((o) => o.value === preset)) {
    zoomSelect.value = preset;
    return;
  }
  const pct = `${Math.round(evt.scale * 100)}%`;
  let custom = zoomSelect.querySelector<HTMLOptionElement>('option[data-custom]');
  if (!custom) {
    custom = el('option', { 'data-custom': '1' });
    zoomSelect.prepend(custom);
  }
  custom.value = String(evt.scale);
  custom.textContent = pct;
  zoomSelect.value = String(evt.scale);
});

// Tools
for (const btn of document.querySelectorAll<HTMLButtonElement>('.tool[data-tool]')) {
  btn.addEventListener('click', () => {
    const next = btn.dataset['tool'] as Tool;
    if (!doc && next !== 'select') return toast(t('openPdfFirst'), 'error');
    tools.setTool(tools.current === next ? 'select' : next);
    btn.blur();
    closeDropdowns();
  });
}
function onToolChanged(tool: Tool) {
  document.querySelectorAll<HTMLButtonElement>('.tool[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset['tool'] === tool));
  // Highlight the dropdown that contains the active tool.
  document.querySelectorAll<HTMLElement>('.dropdown').forEach((dd) => {
    const active = dd.querySelector(`.tool[data-tool="${tool}"]`) !== null;
    dd.querySelector(':scope > .tb')?.classList.toggle('active', active);
  });
  toolOptions.showForTool(tool);
}

// Dropdown menus
function closeDropdowns() {
  document.querySelectorAll('.dropdown.open').forEach((d) => d.classList.remove('open'));
}
for (const dd of document.querySelectorAll<HTMLElement>('.dropdown')) {
  const trigger = dd.querySelector<HTMLButtonElement>(':scope > .tb')!;
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = dd.classList.contains('open');
    closeDropdowns();
    menu.classList.add('hidden');
    if (!open) dd.classList.add('open');
  });
  dd.querySelector('.dropdown-menu')!.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) closeDropdowns();
  });
}
document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('.dropdown')) closeDropdowns();
});

// Undo / redo
const undoBtn = $<HTMLButtonElement>('btnUndo');
const redoBtn = $<HTMLButtonElement>('btnRedo');
overlays.onChange(() => {
  undoBtn.disabled = !overlays.canUndo;
  redoBtn.disabled = !overlays.canRedo;
});
undoBtn.addEventListener('click', () => overlays.undo());
redoBtn.addEventListener('click', () => overlays.redo());

// Image insertion
$('toolImage').addEventListener('click', async () => {
  if (!doc) return toast(t('openPdfFirst'), 'error');
  const [file] = await pickFiles(imageInput);
  if (!file) return;
  try {
    const { dataUrl, width, height } = await imageFileToDataUrl(file);
    // Default to roughly half the page width.
    const box = overlays.pageBox(viewer.currentPageNumber);
    const targetW = box ? Math.min(width * 0.75, box.width * 0.5) : 250;
    tools.place({ dataUrl, width: targetW, height: (height / width) * targetW });
    toast(t('placeImage'));
  } catch (e) {
    toast(t('imageFailed', (e as Error).message), 'error');
  }
});

// Document menu
$('btnPages').addEventListener('click', () => {
  if (!doc) return toast(t('openPdfFirst'), 'error');
  pagesPanel.toggle();
});
$('btnHeaderFooter').addEventListener('click', async () => {
  if (!doc) return toast(t('openPdfFirst'), 'error');
  await openHeaderFooterDialog(overlays, doc.pdf, doc.name, await getSettings());
});
$('btnRedactPatterns').addEventListener('click', async () => {
  if (!doc) return toast(t('openPdfFirst'), 'error');
  const result = await openPatternDialog((matcher) => findAll(matcher));
  if (!result) return;
  let count = 0;
  for (const m of result) {
    tools.redactRects(m.page, m.rects);
    count++;
  }
  overlays.select(null);
  if (count) toast(t('redactMarked', count));
});
$('btnWatermark').addEventListener('click', async () => {
  if (!doc) return toast(t('openPdfFirst'), 'error');
  await openWatermarkDialog(overlays, doc.pdf);
});
eventBus.on('pagechanging', (evt: { pageNumber: number }) => pagesPanel.markCurrent(evt.pageNumber));

$('toolSign').addEventListener('click', async () => {
  if (!doc) return toast(t('openPdfFirst'), 'error');
  const choice = await openSignatureDialog('signature');
  if (!choice) return;
  const { image, savedId, placeWidth } = choice;
  const size = placeSize({ ...image, placeWidth });
  tools.place({ dataUrl: image.dataUrl, ...size, sourceId: savedId });
  toast(t('placeSignature'));
});
$('toolStamp').addEventListener('click', async () => {
  if (!doc) return toast(t('openPdfFirst'), 'error');
  const stamp = await openStampDialog();
  if (!stamp) return;
  tools.place({ dataUrl: stamp.dataUrl, width: stamp.width, height: stamp.height });
  toast(t('placeStamp'));
});

$('btnMerge').addEventListener('click', () => {
  void showMergePanel(panel, {
    current: doc ? { name: doc.name, bytes: exportBytes } : undefined,
    pickFiles: () => pickFiles(mergeInput),
  });
});
// Other viewer tabs can pull this document into their Combine list.
serveDocumentRequests(() => (doc ? { name: doc.name, pages: doc.pdf.numPages, sourceUrl: doc.sourceUrl, bytes: exportBytes } : null));
$('btnSummary').addEventListener('click', () => {
  if (!doc) return toast(t('openPdfFirst'), 'error');
  void showSummaryPanel(panel, doc.pdf, doc.name);
});

// Find bar
const findbar = $('findbar');
const findInput = $<HTMLInputElement>('findInput');
const findCase = $<HTMLInputElement>('findCase');
const findStatus = $('findStatus');
function dispatchFind(type: string, findPrevious = false) {
  eventBus.dispatch('find', {
    source: window,
    type,
    query: findInput.value,
    caseSensitive: findCase.checked,
    entireWord: false,
    highlightAll: true,
    findPrevious,
    matchDiacritics: false,
  });
}
function toggleFind(show = findbar.classList.contains('hidden')) {
  findbar.classList.toggle('hidden', !show);
  if (show) {
    findInput.focus();
    findInput.select();
  } else {
    eventBus.dispatch('findbarclose', { source: window });
  }
}
$('btnFind').addEventListener('click', () => toggleFind());
$('findClose').addEventListener('click', () => toggleFind(false));
findInput.addEventListener('input', () => dispatchFind(''));
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') dispatchFind('again', e.shiftKey);
  if (e.key === 'Escape') toggleFind(false);
});
findCase.addEventListener('change', () => dispatchFind('casesensitivitychange'));
$('findNext').addEventListener('click', () => dispatchFind('again', false));
$('findPrev').addEventListener('click', () => dispatchFind('again', true));

// ---------- Find & redact / replace ----------

let search: DocumentSearch | null = null;
function documentSearch(): DocumentSearch | null {
  if (!doc) return null;
  if (!search) {
    const pdf = doc.pdf;
    search = new DocumentSearch(pdf, (page) => (viewer.getPageView(page - 1) as { viewport?: { rotation: number } } | undefined)?.viewport?.rotation ?? 0);
  }
  return search;
}
eventBus.on('pagesinit', () => (search = null));

async function findAll(matcher: Matcher): Promise<PageMatch[]> {
  const s = documentSearch();
  if (!s) return [];
  return s.find(matcher, (page, total) => {
    if (total > 10 && page % 10 === 0) toast(t('searchProgress', page, total), 'info', 1500);
  });
}

async function redactAllOccurrences(query: string, caseSensitive = findCase.checked): Promise<void> {
  if (!doc || !query.trim()) return;
  const matches = await findAll({ kind: 'literal', query: query.trim(), caseSensitive });
  if (!matches.length) return toast(t('findNoMatches'), 'info');
  if (!(await confirmDialog(t('findRedactAll'), t('findRedactAllConfirm', matches.length, query.trim()), t('findRedactAll')))) return;
  for (const m of matches) tools.redactRects(m.page, m.rects);
  overlays.select(null);
  toast(t('redactMarked', matches.length));
}

async function replaceAllOccurrences(query: string): Promise<void> {
  if (!doc || !query.trim()) return;
  const matches = await findAll({ kind: 'literal', query: query.trim(), caseSensitive: findCase.checked });
  if (!matches.length) return toast(t('findNoMatches'), 'info');
  const replacement = await promptDialog(t('findReplaceAll'), t('findReplaceAllPrompt', matches.length, query.trim()), query.trim());
  if (replacement === null) return;
  for (const m of matches) await tools.replaceRects(m.page, m.rects, replacement);
  overlays.select(null);
  toast(t('replaceMarked', matches.length));
}

$('findRedactAll').addEventListener('click', () => void redactAllOccurrences(findInput.value));
$('findReplaceAll').addEventListener('click', () => void replaceAllOccurrences(findInput.value));
eventBus.on('updatefindmatchescount', (evt: { matchesCount: { current: number; total: number } }) => {
  const { current, total } = evt.matchesCount;
  findStatus.textContent = total ? t('findCount', current, total) : findInput.value ? t('findNoMatches') : '';
});
eventBus.on('updatefindcontrolstate', (evt: { state: number; matchesCount: { current: number; total: number } }) => {
  findbar.classList.toggle('not-found', evt.state === 1 /* NOT_FOUND */);
  const { current, total } = evt.matchesCount;
  findStatus.textContent = total ? t('findCount', current, total) : evt.state === 1 ? t('findNoMatches') : '';
});

// Menu
const menu = $('menu');
$('btnMenu').addEventListener('click', (e) => {
  e.stopPropagation();
  menu.classList.toggle('hidden');
});
document.addEventListener('click', (e) => {
  if (!menu.contains(e.target as Node)) menu.classList.add('hidden');
});
menu.addEventListener('click', async (e) => {
  const action = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset['action'];
  menu.classList.add('hidden');
  switch (action) {
    case 'save-as':
      await save(true);
      break;
    case 'open-native': {
      if (!doc?.sourceUrl) return toast(t('nativeOnlyUrl'), 'error');
      await sendToBackground({ type: 'bypass-once', url: doc.sourceUrl });
      location.href = doc.sourceUrl;
      break;
    }
    case 'options':
      chrome.runtime.openOptionsPage();
      break;
    case 'clear-overlays':
      if (overlays.count && (await confirmDialog(t('clearOverlaysTitle'), t('clearOverlaysConfirm', overlays.count), t('remove')))) overlays.clear();
      break;
    case 'remove-header-footer':
      toast(overlays.removeGroup(HEADER_GROUP) ? t('removed') : t('nothingToRemove'));
      break;
    case 'remove-watermark':
      toast(overlays.removeGroup(WATERMARK_GROUP) ? t('removed') : t('nothingToRemove'));
      break;
    case 'about':
      toast(`${t('appName')} ${chrome.runtime?.getManifest?.().version ?? ''} – pdf.js ${pdfjs.version}`, 'info', 5000);
      break;
  }
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes((document.activeElement as HTMLElement)?.tagName);
  if (!mod && !e.altKey && !inField && doc && !document.querySelector('dialog[open]')) {
    const shortcut = TOOL_SHORTCUTS[e.key.toLowerCase()];
    if (shortcut && !e.shiftKey) {
      e.preventDefault();
      tools.setTool(tools.current === shortcut && shortcut !== 'select' ? 'select' : shortcut);
      return;
    }
    if (e.key.toLowerCase() === 'i' && !e.shiftKey) {
      e.preventDefault();
      $('toolImage').click();
      return;
    }
  }
  if (!mod) return;
  switch (e.key.toLowerCase()) {
    case 'o':
      e.preventDefault();
      $('btnOpen').click();
      break;
    case 's':
      e.preventDefault();
      void save(e.shiftKey);
      break;
    case 'p':
      e.preventDefault();
      void print();
      break;
    case 'f':
      e.preventDefault();
      toggleFind(true);
      break;
    case '=':
    case '+':
      if (inField) return;
      e.preventDefault();
      $('btnZoomIn').click();
      break;
    case '-':
      if (inField) return;
      e.preventDefault();
      $('btnZoomOut').click();
      break;
    case '0':
      if (inField) return;
      e.preventDefault();
      viewer.currentScaleValue = 'auto';
      break;
  }
});

// Drag & drop
const dropzone = $('dropzone');
for (const target of [document.body]) {
  target.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      dropzone.classList.add('drag-over');
      document.body.classList.add('drag-over');
    }
  });
  target.addEventListener('dragleave', (e) => {
    if ((e as DragEvent).relatedTarget === null) {
      dropzone.classList.remove('drag-over');
      document.body.classList.remove('drag-over');
    }
  });
  target.addEventListener('drop', async (e) => {
    dropzone.classList.remove('drag-over');
    document.body.classList.remove('drag-over');
    const items = [...(e.dataTransfer?.items ?? [])];
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!files.length) return;
    e.preventDefault();
    if (files.length === 1) {
      // Handles must be requested synchronously within the drop event.
      const item = items.find((i) => i.kind === 'file' && i.getAsFile()?.name === files[0]!.name);
      await openFile(files[0]!, item ? await handleFromDrop(item) : null);
    }
    else {
      toast(t('openingInCombine', files.length));
      await showMergePanel(panel, { pickFiles: () => pickFiles(mergeInput), initialFiles: files });
    }
  });
}

window.addEventListener('beforeunload', (e) => {
  if (doc && (overlays.count > 0 || doc.dirty || doc.pdf.annotationStorage.size > 0)) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ---------- Boot ----------

(async () => {
  const params = new URLSearchParams(location.search);
  const docId = params.get('doc');
  const fileUrl = parseFileParam(location.search);
  if (docId) {
    const handoff = await takeHandoff(docId);
    if (handoff) await openBytes(handoff.bytes, handoff.name);
    else toast(t('handoffMissing'), 'error', 6000);
  } else if (fileUrl) {
    await openUrl(fileUrl);
  }
  if (location.hash === '#merge') {
    void showMergePanel(panel, { pickFiles: () => pickFiles(mergeInput) });
  }
})();
