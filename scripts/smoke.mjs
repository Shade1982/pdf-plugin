// End-to-end smoke test: loads the built extension into Chromium, opens a PDF
// through the viewer (via the DNR redirect), adds overlays and exports.
// Run: npm run build && node scripts/smoke.mjs
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const outDir = resolve(root, '.smoke');
mkdirSync(outDir, { recursive: true });

async function makeTestPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]);
  p1.drawText('PDF Studio smoke test – page one', { x: 50, y: 720, size: 20, font });
  p1.drawText('Sign here: ______________________', { x: 50, y: 300, size: 14, font });
  const form = doc.getForm();
  const tf = form.createTextField('name');
  tf.addToPage(p1, { x: 50, y: 600, width: 250, height: 24 });
  const p2 = doc.addPage([612, 792]);
  p2.setRotation({ type: 'degrees', angle: 90 });
  p2.drawText('Rotated page two', { x: 50, y: 720, size: 20, font });
  return doc.save();
}

const pdfBytes = await makeTestPdf();
const server = createServer((req, res) => {
  if (req.url?.startsWith('/test.pdf')) {
    res.writeHead(200, { 'Content-Type': 'application/pdf' });
    res.end(Buffer.from(pdfBytes));
  } else if (req.url?.startsWith('/noext')) {
    res.writeHead(200, { 'Content-Type': 'application/pdf' });
    res.end(Buffer.from(pdfBytes));
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<a id="lnk" href="/test.pdf">pdf</a>');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const context = await chromium.launchPersistentContext(resolve(outDir, 'profile'), {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});

const errors = [];
context.on('page', (p) => {
  p.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  p.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
  });
});

let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
console.log('extension id', extId);
await new Promise((r) => setTimeout(r, 500));

function check(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log('ok  ', msg);
}

// 1. Navigating directly to a .pdf URL is redirected into the viewer.
const page = await context.newPage();
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => m.type() === 'error' && errors.push(`[console] ${m.text()}`));
await page.goto(`${base}/test.pdf`, { waitUntil: 'domcontentloaded' });
await page.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`), { timeout: 10_000 });
check(page.url().includes(`file=${base}/test.pdf`), 'DNR redirect sends .pdf URLs to the viewer');

await page.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
check((await page.textContent('#pageCount')) === '2', 'document loads with 2 pages');
check(await page.isHidden('#dropzone'), 'dropzone hidden after load');
check(await page.locator('.annotationLayer input[type="text"]').count() >= 1, 'form field rendered as editable input');

// 2. Fill the form field.
await page.fill('.annotationLayer input[type="text"]', 'Ada Lovelace');

// 3. Add a text overlay and a check mark.
await page.click('#toolText');
const firstPage = page.locator('.pdfViewer .page').first();
const box = await firstPage.boundingBox();
await page.mouse.click(box.x + 100, box.y + 400);
await page.waitForSelector('.overlay.text textarea');
await page.keyboard.type('Typed overlay');
if ((await page.inputValue('.overlay.text textarea')) !== 'Typed overlay') {
  console.log('DEBUG active:', await page.evaluate(() => { const a = document.activeElement; return a ? a.outerHTML.slice(0, 200) : null; }));
  console.log('DEBUG value:', await page.inputValue('.overlay.text textarea'));
  console.log('DEBUG form value:', await page.inputValue('.annotationLayer input[type="text"]'));
}
check((await page.inputValue('.overlay.text textarea')) === 'Typed overlay', 'text overlay accepts typing');
await page.click('#toolCheck');
await page.mouse.click(box.x + 300, box.y + 400);
check((await page.locator('.overlay.check').count()) === 1, 'check mark overlay added');

// 4. Scroll to page 2 (rotated) and add a stamp.
await page.click('#toolStamp');
await page.waitForSelector('dialog.dlg .stamp-item');
check((await page.locator('dialog.dlg .stamp-item').count()) >= 8, 'stamp dialog lists built-in stamps');
await page.locator('dialog.dlg .stamp-item').first().click();
await page.waitForSelector('dialog.dlg', { state: 'detached' });
check(await page.evaluate(() => document.body.classList.contains('tool-place')), 'stamp enters placement mode');
await page.locator('#pageNumber').fill('2');
await page.locator('#pageNumber').press('Enter');
await page.waitForSelector('.pdfViewer .page[data-page-number="2"][data-loaded="true"]');
const box2 = await page.locator('.pdfViewer .page[data-page-number="2"]').boundingBox();
await page.mouse.move(box2.x + 200, box2.y + 200);
await page.mouse.click(box2.x + 200, box2.y + 200);
check((await page.locator('.page[data-page-number="2"] .overlay.image').count()) === 1, 'stamp placed on rotated page');

// 5. Zoom change keeps overlays.
await page.selectOption('#zoomSelect', '1.5');
await page.waitForTimeout(800);
check((await page.locator('.overlay').count()) === 3, 'overlays survive zoom re-render');

// 6. Signature dialog – type tab renders a preview.
await page.click('#toolSign');
await page.waitForSelector('dialog.dlg');
await page.click('dialog.dlg .tabs button[data-id="type"]');
await page.fill('dialog.dlg input[placeholder="Your name"]', 'Ada');
await page.waitForSelector('dialog.dlg .sig-preview img');
check(true, 'typed signature preview renders');
await page.click('dialog.dlg .dlg-footer button.primary');
await page.waitForSelector('dialog.dlg', { state: 'detached' });
await page.locator('#pageNumber').fill('1');
await page.locator('#pageNumber').press('Enter');
await page.waitForTimeout(300);
const b1 = await page.locator('.pdfViewer .page[data-page-number="1"]').boundingBox();
await page.mouse.move(b1.x + 700, b1.y + 500);
await page.mouse.click(b1.x + 700, b1.y + 500);
check((await page.locator('.overlay.image').count()) === 2, 'signature placed');

// 7. Save → flattened download with form value + overlays.
const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btnSave')]);
check(download.suggestedFilename() === 'test-edited.pdf', `download named ${download.suggestedFilename()}`);
const savedPath = resolve(outDir, 'saved.pdf');
await download.saveAs(savedPath);
const saved = await PDFDocument.load(await (await import('node:fs/promises')).readFile(savedPath));
check(saved.getPageCount() === 2, 'saved PDF keeps 2 pages');
check(saved.getForm().getTextField('name').getText() === 'Ada Lovelace', 'form value persisted in saved PDF');
const xo1 = saved.getPage(0).node.Resources()?.lookup(saved.context.obj('XObject'));
check(String(xo1).includes('Image'), 'signature image embedded on page 1');
const xo2 = saved.getPage(1).node.Resources()?.lookup(saved.context.obj('XObject'));
check(String(xo2).includes('Image'), 'stamp image embedded on page 2');

// 7b. Editing tools: whiteout + type over, shapes, undo, highlight, note, page ops.
const ePage = await context.newPage();
ePage.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
ePage.on('console', (m) => m.type() === 'error' && errors.push(`[console] ${m.text()}`));
await ePage.goto(`${base}/test.pdf`, { waitUntil: 'commit' });
await ePage.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`), { waitUntil: 'commit', timeout: 10_000 });
await ePage.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
await ePage.selectOption('#zoomSelect', '1');
await ePage.waitForTimeout(500);
const eBox = await ePage.locator('.pdfViewer .page[data-page-number="1"]').boundingBox();
const ek = eBox.width / 612;
const eDrag = async (x1, y1, x2, y2) => {
  await ePage.mouse.move(eBox.x + x1 * ek, eBox.y + y1 * ek);
  await ePage.mouse.down();
  await ePage.mouse.move(eBox.x + x2 * ek, eBox.y + y2 * ek, { steps: 6 });
  await ePage.mouse.up();
  await ePage.waitForTimeout(150);
};
await ePage.keyboard.press('w');
await eDrag(48, 60, 300, 85);
await ePage.waitForSelector('.overlay.text textarea');
await ePage.keyboard.type('Replaced');
check((await ePage.locator('.overlay.rect').count()) === 1 && (await ePage.inputValue('.overlay.text textarea')) === 'Replaced', 'whiteout covers text and opens a text box');
await ePage.keyboard.press('Escape');
check(await ePage.evaluate(() => document.activeElement?.tagName !== 'TEXTAREA'), 'Escape leaves the text editor');
await ePage.keyboard.press('r');
await eDrag(100, 250, 300, 350);
await ePage.keyboard.press('a');
await eDrag(320, 250, 500, 350);
check((await ePage.locator('.overlay.rect').count()) === 2 && (await ePage.locator('.overlay.arrow').count()) === 1, 'rectangle and arrow drawn');
await ePage.keyboard.press('Escape');
await ePage.click('#btnUndo');
check((await ePage.locator('.overlay.arrow').count()) === 0, 'undo removes the arrow');
await ePage.click('#btnRedo');
check((await ePage.locator('.overlay.arrow').count()) === 1, 'redo restores it');
await ePage.keyboard.press('h');
const span = await ePage.locator('.page[data-page-number="1"] .textLayer span').filter({ hasText: 'smoke' }).first().boundingBox();
await ePage.mouse.move(span.x + 2, span.y + span.height / 2);
await ePage.mouse.down();
await ePage.mouse.move(span.x + span.width - 2, span.y + span.height / 2, { steps: 5 });
await ePage.mouse.up();
await ePage.waitForTimeout(400);
check((await ePage.locator('.overlay.highlight').count()) === 1, 'selecting text with the highlighter creates a highlight');
await ePage.keyboard.press('Escape');
await ePage.keyboard.press('n');
await ePage.mouse.click(eBox.x + 500 * ek, eBox.y + 420 * ek);
await ePage.waitForSelector('.notePopup textarea');
await ePage.keyboard.type('Please review');
await ePage.click('.notePopup .tb');
check((await ePage.locator('.overlay.note').count()) === 1, 'sticky note added');
await ePage.click('#ddDocument');
await ePage.click('#btnPages');
await ePage.waitForSelector('#pagesPanel .thumb[data-page="2"] canvas');
await ePage.waitForTimeout(600);
await ePage.hover('#pagesPanel .thumb[data-page="2"]');
await ePage.click('#pagesPanel .thumb[data-page="2"] .thumb-actions button:last-child');
await ePage.waitForFunction(() => document.querySelector('#pageCount')?.textContent === '1', null, { timeout: 15_000 });
await ePage.waitForTimeout(500);
check((await ePage.locator('.overlay').count()) >= 5, 'overlays survive deleting a page');
const [eDownload] = await Promise.all([ePage.waitForEvent('download'), ePage.click('#btnSave')]);
const ePath = resolve(outDir, 'edited.pdf');
await eDownload.saveAs(ePath);
const eDoc = await PDFDocument.load(await (await import('node:fs/promises')).readFile(ePath));
check(eDoc.getPageCount() === 1, 'edited PDF has 1 page after deletion');
const { PDFName: PN } = await import('pdf-lib');
const eSubtypes = (eDoc.getPage(0).node.Annots()?.asArray() ?? []).map((r) => String(eDoc.context.lookup(r).get(PN.of('Subtype'))));
check(eSubtypes.includes('/Highlight') && eSubtypes.includes('/Text'), `highlight and note saved as PDF annotations (${eSubtypes.join(', ')})`);
await ePage.screenshot({ path: resolve(outDir, 'viewer-editing.png') });
await ePage.close();

// 8. Find bar.
await page.click('#btnFind');
await page.fill('#findInput', 'smoke');
await page.waitForFunction(() => /1 of 1/.test(document.querySelector('#findStatus')?.textContent ?? ''), null, { timeout: 5000 });
check(true, 'find reports matches');

// 9. Content-type fallback (URL without .pdf extension) re-navigates to viewer.
const page2 = await context.newPage();
await page2.goto(`${base}/noext`, { waitUntil: 'commit' }).catch(() => {});
await page2.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`), { timeout: 10_000 });
check(true, 'application/pdf responses without .pdf extension open in the viewer');
await page2.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });

// 10. Merge panel from popup-style #merge hash.
const page3 = await context.newPage();
await page3.goto(`chrome-extension://${extId}/viewer.html#merge`);
await page3.waitForSelector('#sidePanel header');
check((await page3.textContent('#sidePanel header')).includes('Combine'), 'merge panel opens via #merge');
await page3.setInputFiles('#mergeInput', [
  { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdfBytes) },
]);
// pickFiles() attaches onchange lazily; trigger through the button then set files
await page3.evaluate(() => document.querySelector('#sidePanel button')?.dispatchEvent(new Event('noop')));

// 11. Options page renders stamps and saves a setting.
const opt = await context.newPage();
await opt.goto(`chrome-extension://${extId}/options.html`);
await opt.waitForSelector('#stampList .stamp-row img');
check((await opt.locator('#stampList .stamp-row').count()) >= 9, 'options lists built-in stamps');
await opt.fill('#userName', 'Ada Lovelace');
await opt.dispatchEvent('#userName', 'change');
await opt.waitForTimeout(300);
const stored = await opt.evaluate(() => chrome.storage.local.get('settings'));
check(stored.settings?.userName === 'Ada Lovelace', 'settings persist to chrome.storage');

// 12. Language switch: Dutch UI, Dutch built-in stamp labels, manifest localisation present.
await opt.selectOption('#language', 'nl');
await opt.waitForLoadState('load');
await opt.waitForFunction(() => document.documentElement.lang === 'nl');
check((await opt.textContent('h1')) === 'PDF Studio-instellingen', 'options page switches to Dutch');
check((await opt.locator('#stampList .stamp-row img[alt="GOEDGEKEURD"]').count()) === 1, 'built-in stamps are rendered with Dutch labels');
const nlViewer = await context.newPage();
await nlViewer.goto(`${base}/test.pdf`, { waitUntil: 'domcontentloaded' });
await nlViewer.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`), { timeout: 10_000 });
await nlViewer.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
check((await nlViewer.textContent('#toolSign span')) === 'Ondertekenen', 'viewer toolbar is Dutch');
check((await nlViewer.getAttribute('#findInput', 'placeholder')) === 'Zoeken in document…', 'placeholders are localised');
await nlViewer.click('#toolStamp');
await nlViewer.waitForSelector('dialog.dlg .stamp-item');
check((await nlViewer.locator('dialog.dlg .stamp-item img[alt="AFGEKEURD"]').count()) === 1, 'stamp dialog lists Dutch stamp names');
await nlViewer.locator('dialog.dlg .stamp-item img[alt="AFGEKEURD"]').click();
await nlViewer.waitForSelector('dialog.dlg textarea');
check((await nlViewer.textContent('dialog.dlg:last-of-type .dlg-header span')) === 'AFGEKEURD – opmerking', 'rejection comment prompt is Dutch');
await nlViewer.fill('dialog.dlg:last-of-type textarea', 'Handtekening ontbreekt');
await nlViewer.click('dialog.dlg:last-of-type .dlg-footer button.primary');
await nlViewer.waitForSelector('dialog.dlg', { state: 'detached' });
const nlBox = await nlViewer.locator('.pdfViewer .page').first().boundingBox();
await nlViewer.mouse.move(nlBox.x + 300, nlBox.y + 300);
await nlViewer.mouse.click(nlBox.x + 300, nlBox.y + 300);
check((await nlViewer.locator('.overlay.image').count()) === 1, 'Dutch rejection stamp placed');
await nlViewer.screenshot({ path: resolve(outDir, 'viewer-nl.png') });
await nlViewer.close();
await opt.selectOption('#language', 'en');
await opt.waitForFunction(() => document.documentElement.lang === 'en');
const manifest = JSON.parse((await import('node:fs')).readFileSync(resolve(dist, 'manifest.json'), 'utf8'));
check(manifest.default_locale === 'en' && manifest.name === '__MSG_extName__', 'manifest uses chrome.i18n placeholders');
check((await import('node:fs')).existsSync(resolve(dist, '_locales/nl/messages.json')), '_locales/nl/messages.json is shipped');
check(await opt.evaluate(() => chrome.i18n.getMessage('extName').length > 0), 'chrome.i18n resolves the extension name');

await page.screenshot({ path: resolve(outDir, 'viewer.png') });
await opt.screenshot({ path: resolve(outDir, 'options.png'), fullPage: true });

const realErrors = errors.filter((e) => !/favicon|net::ERR_|Failed to load resource/.test(e));
if (realErrors.length) {
  console.log('\nConsole/page errors:');
  for (const e of realErrors) console.log('  ', e);
}
await context.close();
server.close();
if (realErrors.length) process.exit(1);
console.log('\nSMOKE OK');
