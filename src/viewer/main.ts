import 'pdfjs-dist/web/pdf_viewer.css';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { flattenOverlays } from '../pdf/edit';
import { $, el } from '../shared/dom';
import { takeHandoff } from '../shared/handoff';
import { sendToBackground } from '../shared/messages';
import { getSettings } from '../shared/storage';
import type { Overlay } from '../shared/types';
import { fileNameFromUrl, parseFileParam, stripPdfExtension } from '../shared/url';
import { showMergePanel } from './merge-panel';
import { OverlayManager } from './overlays';
import { EventBus, PDFFindController, PDFLinkService, PDFViewer, configurePdfjs, loadPdf, pdfjs } from './pdfjs';
import { printPdf } from './print';
import { openSignatureDialog } from './signature-dialog';
import { openStampDialog } from './stamp-dialog';
import { SidePanel, showSummaryPanel } from './summary-panel';
import { ToolController, type Tool } from './tools';
import { confirmDialog, downloadBytes, readFileBytes, toast } from './ui';

configurePdfjs();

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
const panel = new SidePanel($('sidePanel'), $('main'));

interface DocState {
  pdf: PDFDocumentProxy;
  name: string;
  sourceUrl: string | null;
  original: Uint8Array;
  dirty: boolean;
}
let doc: DocState | null = null;

// ---------- Loading ----------

async function openBytes(bytes: Uint8Array, name: string, sourceUrl: string | null = null): Promise<void> {
  try {
    if (doc) {
      viewer.setDocument(null);
      linkService.setDocument(null);
      await doc.pdf.loadingTask.destroy();
      doc = null;
      overlays.clear();
    }
    // pdf.js transfers the buffer to the worker; keep a copy for merge/flatten.
    const original = bytes.slice();
    const pdf = await loadPdf(bytes);
    doc = { pdf, name, sourceUrl, original, dirty: false };
    viewer.setDocument(pdf);
    linkService.setDocument(pdf, (sourceUrl ?? null) as never);
    $('pageCount').textContent = String(pdf.numPages);
    ($('pageNumber') as HTMLInputElement).max = String(pdf.numPages);
    $('docTitle').textContent = name;
    $('docTitle').title = name;
    document.title = `${name} – PDF Studio`;
    $('dropzone').classList.add('hidden');
    const storage = pdf.annotationStorage as unknown as { onSetModified: (() => void) | null; onResetModified: (() => void) | null };
    storage.onSetModified = () => markDirty();
    storage.onResetModified = () => markDirty(false);
    const { defaultZoom } = await getSettings();
    eventBus.on('pagesinit', () => {
      viewer.currentScaleValue = defaultZoom === '100' ? '1' : defaultZoom;
    }, { once: true });
  } catch (e) {
    const msg = (e as Error).message || String(e);
    toast(`Could not open PDF: ${msg}`, 'error', 6000);
    $('dropzone').classList.remove('hidden');
  }
}

async function openUrl(url: string): Promise<void> {
  $('docTitle').textContent = 'Loading…';
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let name = fileNameFromUrl(url);
    const cd = res.headers.get('content-disposition');
    const m = cd && (/filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd));
    if (m?.[1]) {
      try { name = decodeURIComponent(m[1]); } catch { name = m[1]; }
    }
    await openBytes(bytes, name, url);
  } catch (e) {
    const hint = url.startsWith('file:') ? ' For local files, enable "Allow access to file URLs" for this extension in edge://extensions.' : '';
    toast(`Could not load ${url}: ${(e as Error).message}.${hint}`, 'error', 8000);
    $('docTitle').textContent = '';
    $('dropzone').classList.remove('hidden');
  }
}

async function openFile(file: File): Promise<void> {
  await openBytes(await readFileBytes(file), file.name);
}

function markDirty(flag = true) {
  if (doc) doc.dirty = flag;
}

// ---------- Saving ----------

/** Current document with form values and overlays burnt in. */
async function exportBytes(): Promise<Uint8Array> {
  if (!doc) throw new Error('No document');
  const hasFormChanges = doc.pdf.annotationStorage.size > 0;
  const base = hasFormChanges ? await doc.pdf.saveDocument() : doc.original;
  return flattenOverlays(base, overlays.all(), { rasterizeText: rasterizeTextOverlay });
}

async function rasterizeTextOverlay(ov: Overlay): Promise<string> {
  const scale = 4;
  const canvas = el('canvas');
  canvas.width = Math.ceil(ov.w * scale);
  canvas.height = Math.ceil(ov.h * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.font = `${ov.fontSize ?? 12}px Helvetica, Arial, sans-serif`;
  ctx.fillStyle = ov.color ?? '#000';
  ctx.textBaseline = 'top';
  (ov.text ?? '').split('\n').forEach((line, i) => ctx.fillText(line, 2, 2 + i * (ov.fontSize ?? 12) * 1.2));
  return canvas.toDataURL('image/png');
}

function outputName(): string {
  if (!doc) return 'document.pdf';
  const edited = overlays.count > 0 || doc.pdf.annotationStorage.size > 0;
  return edited ? `${stripPdfExtension(doc.name)}-signed.pdf` : doc.name;
}

async function save(): Promise<void> {
  if (!doc) return;
  try {
    const bytes = await exportBytes();
    downloadBytes(bytes, outputName());
    toast('Saved');
  } catch (e) {
    toast(`Save failed: ${(e as Error).message}`, 'error');
  }
}

async function print(): Promise<void> {
  if (!doc) return;
  const btn = $<HTMLButtonElement>('btnPrint');
  btn.disabled = true;
  try {
    const bytes = await exportBytes();
    await printPdf(bytes, (done, total) => toast(`Preparing page ${done}/${total}…`, 'info', 1500));
  } catch (e) {
    toast(`Print failed: ${(e as Error).message}`, 'error');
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

for (const id of ['btnOpen', 'btnOpenEmpty']) {
  $(id).addEventListener('click', async () => {
    const [file] = await pickFiles(fileInput);
    if (file) await openFile(file);
  });
}
$('btnSave').addEventListener('click', () => void save());
$('btnPrint').addEventListener('click', () => void print());
$('btnPrev').addEventListener('click', () => viewer.previousPage());
$('btnNext').addEventListener('click', () => viewer.nextPage());
$('btnZoomIn').addEventListener('click', () => viewer.increaseScale({ drawingDelay: 400 }));
$('btnZoomOut').addEventListener('click', () => viewer.decreaseScale({ drawingDelay: 400 }));
$('btnRotate').addEventListener('click', () => {
  viewer.pagesRotation = (viewer.pagesRotation + 90) % 360;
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
    const t = btn.dataset['tool'] as Tool;
    tools.setTool(tools.current === t ? 'select' : t);
    btn.blur();
  });
}
function onToolChanged(tool: Tool) {
  document.querySelectorAll<HTMLButtonElement>('.tool[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset['tool'] === tool));
}

$('toolSign').addEventListener('click', async () => {
  if (!doc) return toast('Open a PDF first', 'error');
  const choice = await openSignatureDialog('signature');
  if (!choice) return;
  const { image } = choice;
  const maxW = 200;
  const k = Math.min(1, maxW / image.width);
  tools.place({ dataUrl: image.dataUrl, width: image.width * k, height: image.height * k });
  toast('Click on the page to place your signature');
});
$('toolStamp').addEventListener('click', async () => {
  if (!doc) return toast('Open a PDF first', 'error');
  const stamp = await openStampDialog();
  if (!stamp) return;
  tools.place({ dataUrl: stamp.dataUrl, width: stamp.width, height: stamp.height });
  toast('Click on the page to place the stamp');
});

$('btnMerge').addEventListener('click', () => {
  void showMergePanel(panel, {
    current: doc ? { name: doc.name, bytes: exportBytes } : undefined,
    pickFiles: () => pickFiles(mergeInput),
  });
});
$('btnSummary').addEventListener('click', () => {
  if (!doc) return toast('Open a PDF first', 'error');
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
eventBus.on('updatefindmatchescount', (evt: { matchesCount: { current: number; total: number } }) => {
  const { current, total } = evt.matchesCount;
  findStatus.textContent = total ? `${current} of ${total}` : findInput.value ? 'No matches' : '';
});
eventBus.on('updatefindcontrolstate', (evt: { state: number; matchesCount: { current: number; total: number } }) => {
  findbar.classList.toggle('not-found', evt.state === 1 /* NOT_FOUND */);
  const { current, total } = evt.matchesCount;
  findStatus.textContent = total ? `${current} of ${total}` : evt.state === 1 ? 'No matches' : '';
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
    case 'open-native': {
      if (!doc?.sourceUrl) return toast('Only PDFs opened from a URL can be opened in the browser viewer', 'error');
      await sendToBackground({ type: 'bypass-once', url: doc.sourceUrl });
      location.href = doc.sourceUrl;
      break;
    }
    case 'options':
      chrome.runtime.openOptionsPage();
      break;
    case 'clear-overlays':
      if (overlays.count && (await confirmDialog('Remove all added items', `Remove ${overlays.count} added item(s) from this document?`, 'Remove'))) overlays.clear();
      break;
    case 'about':
      toast(`PDF Studio ${chrome.runtime?.getManifest?.().version ?? ''} – pdf.js ${pdfjs.version}`, 'info', 5000);
      break;
  }
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const inField = ['INPUT', 'TEXTAREA'].includes((document.activeElement as HTMLElement)?.tagName);
  switch (e.key.toLowerCase()) {
    case 'o':
      e.preventDefault();
      $('btnOpen').click();
      break;
    case 's':
      e.preventDefault();
      void save();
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
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!files.length) return;
    e.preventDefault();
    if (files.length === 1) await openFile(files[0]!);
    else {
      toast(`Opening ${files.length} files in Combine`);
      await showMergePanel(panel, { pickFiles: () => pickFiles(mergeInput), initialFiles: files });
    }
  });
}

window.addEventListener('beforeunload', (e) => {
  if (doc && (overlays.count > 0 || doc.dirty)) {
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
    else toast('The document to open was not found (it may have expired).', 'error', 6000);
  } else if (fileUrl) {
    await openUrl(fileUrl);
  }
  if (location.hash === '#merge') {
    void showMergePanel(panel, { pickFiles: () => pickFiles(mergeInput) });
  }
})();
