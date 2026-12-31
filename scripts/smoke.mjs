// End-to-end smoke test: loads the built extension into Chromium, opens a PDF
// through the viewer (via the DNR redirect), adds overlays and exports, and
// verifies PDF handling (Content-Disposition, modes, exclusions) in the real browser.
// Run: npm run build && node scripts/smoke.mjs
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright';
import { exclusionRegex } from '../src/shared/pdf-handling.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const outDir = resolve(root, '.smoke');
mkdirSync(outDir, { recursive: true });

async function makeTestPdf(jpeg) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]);
  p1.drawText('PDF Studio smoke test – page one', { x: 50, y: 720, size: 20, font });
  p1.drawText('Sign here: ______________________', { x: 50, y: 300, size: 14, font });
  if (jpeg) {
    // Photo on the right (displayed y 312–462); the editing scenario blacks out its left half.
    const img = await doc.embedJpg(jpeg);
    p1.drawImage(img, { x: 350, y: 330, width: 200, height: 150 });
  }
  const form = doc.getForm();
  const tf = form.createTextField('name');
  tf.addToPage(p1, { x: 50, y: 600, width: 250, height: 24 });
  const p2 = doc.addPage([612, 792]);
  p2.setRotation({ type: 'degrees', angle: 90 });
  p2.drawText('Rotated page two', { x: 50, y: 720, size: 20, font });
  return doc.save();
}

let pdfBytes = await makeTestPdf();
/** A Chromium-printed PDF with embedded TrueType subsets (scenario 7c); filled in once the browser is up. */
let invoiceBytes = pdfBytes;
/** The file saved in scenario 7b, served again in 7d. */
let editedBytes = pdfBytes;
/** Requests per path (query string stripped) – used to prove attachments are fetched exactly once. */
const hits = {};
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname;
  hits[path] = (hits[path] ?? 0) + 1;
  const pdf = (headers = {}) => {
    res.writeHead(200, { 'Content-Type': 'application/pdf', ...headers });
    res.end(Buffer.from(pdfBytes));
  };
  switch (path) {
    case '/test.pdf':
    case '/noext':
      return pdf();
    case '/invoice.pdf':
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      return res.end(Buffer.from(invoiceBytes));
    case '/edited.pdf':
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      return res.end(Buffer.from(editedBytes));
    // --- PDF handling scenarios ---
    case '/inline.pdf':
      return pdf({ 'Content-Disposition': 'inline; filename="Jaar overzicht (2026).pdf"; filename*=UTF-8\'\'Jaar%20overzicht%20%282026%29.pdf' });
    case '/statement.pdf':
      return pdf({ 'Content-Disposition': 'attachment; filename="statement.pdf"' });
    case '/api/statement':
      return pdf({ 'Content-Disposition': 'attachment; filename="statement-42.pdf"' });
    case '/api/report':
      if (url.searchParams.get('token') !== 'abc123') {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('forbidden');
      }
      return pdf();
    case '/weird-inline':
      res.writeHead(200, { 'content-type': 'APPLICATION/PDF;charset=binary', 'content-disposition': "INLINE; FILENAME*=utf-8''%E2%82%AC%20rapport.pdf" });
      return res.end(Buffer.from(pdfBytes));
    case '/weird-attach':
      res.writeHead(200, { 'Content-Type': 'application/x-pdf', 'Content-Disposition': 'Attachment' });
      return res.end(Buffer.from(pdfBytes));
    case '/octet.pdf':
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(Buffer.from(pdfBytes));
    case '/secure.pdf':
      if (!/(^|;\s*)session=ok(;|$)/.test(req.headers.cookie ?? '')) {
        res.writeHead(401, { 'Content-Type': 'text/html' });
        return res.end('<h1>login required</h1>');
      }
      return pdf();
    // Like OneDrive/SharePoint links from Outlook: the PDF is only served to the
    // browser's own navigation; the viewer's fetch() gets a 200 HTML page instead.
    case '/onedrive.pdf':
      if (req.headers['sec-fetch-dest'] !== 'document') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end('<!doctype html><title>Sign in</title><body>Sign in to OneDrive</body>');
      }
      return pdf({ 'Content-Disposition': 'inline; filename="attachment.pdf"' });
    case '/post-report':
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'text/plain' });
        return res.end('POST only');
      }
      return pdf({ 'Content-Disposition': 'inline; filename="report.pdf"' });
    case '/app':
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><title>app</title><body><p>app</p></body>');
    default:
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<a id="lnk" href="/test.pdf">pdf</a>');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

// A fresh profile per run: a persistent one would carry over the previous
// build's service worker and rules and make results depend on history.
const profileDir = mkdtempSync(resolve(outDir, 'profile-'));
const context = await chromium.launchPersistentContext(profileDir, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});

const errors = [];
// Headless Chromium cannot show the OS file dialogs; hide the File System Access
// pickers so Save takes the download fallback. Scenario 7b installs a mock.
await context.addInitScript(() => {
  Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, writable: true, configurable: true });
  Object.defineProperty(window, 'showOpenFilePicker', { value: undefined, writable: true, configurable: true });
});
context.on('page', (p) => {
  p.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  p.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
  });
});

// Real JPEG bytes for the test PDF (no encoder in Node): a screenshot of a coloured page.
{
  const jp = await context.newPage();
  await jp.setContent('<body style="margin:0;background:linear-gradient(90deg,#e33,#33e)"><h1 style="color:#fff;font:40px sans-serif;padding:20px">PHOTO</h1></body>');
  // Copy out of Node's shared Buffer pool: pdf-lib reads `.buffer` from offset 0.
  pdfBytes = await makeTestPdf(Uint8Array.from(await jp.screenshot({ type: 'jpeg', quality: 90, clip: { x: 0, y: 0, width: 400, height: 300 } })));
  await jp.setContent(`<html><body style="font-family:'DejaVu Serif',serif;font-size:13px;margin:60px">
    <h2 style="font-family:'DejaVu Sans',sans-serif">Invoice 2026-0042</h2>
    <p>Total amount due: <b>EUR 1.234,56</b> within 30 days.</p>
    <p>Pay to IBAN NL91 ABNA 0417 1643 00, contact billing@example.com. Reference ACME-2026.</p>
    <p>Second mention of ACME-2026 here, and a BSN 111222333 for the record.</p></body></html>`);
  invoiceBytes = Uint8Array.from(await jp.pdf({ format: 'A4' }));
  await jp.close();
}

let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
console.log('extension id', extId);

// The service worker installs the interception rules asynchronously on start;
// on slow machines that can take longer than the first navigation below.
{
  const deadline = Date.now() + 15_000;
  let ids = [];
  while (Date.now() < deadline) {
    ids = (await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).map((r) => r.id);
    if (ids.length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!ids.length) throw new Error('interception rules were not installed within 15s');
  console.log('dynamic rules', ids.join(','));
}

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

// 6b. Remember a size for the saved signature and place it again at that size.
check(await page.locator('#optSigSize').isVisible(), 'placed saved signature offers "use this size by default"');
const placedSigPt = (await page.locator('.overlay.image.selected').evaluate((n) => n.getBoundingClientRect().width)) / (b1.width / 612);
await page.click('#optSigSize');
await page.waitForSelector('#toast:not(.hidden)');
await page.click('#toolSign');
await page.waitForSelector('dialog.dlg .saved-item');
await page.click('dialog.dlg .saved-item');
await page.waitForSelector('dialog.dlg .sig-size:not(.hidden)');
const sigSlider = page.locator('dialog.dlg .sig-size input[type="range"]');
check(Math.abs(Number(await sigSlider.inputValue()) - placedSigPt * 25.4 / 72) <= 1, `saved size row reflects the remembered width (${await sigSlider.inputValue()} mm vs ${(placedSigPt * 25.4 / 72).toFixed(1)})`);
await sigSlider.fill('100');
await page.waitForTimeout(200);
check((await page.textContent('dialog.dlg .sig-size output')) === '100 mm wide', 'size slider updates the label');
await page.screenshot({ path: resolve(outDir, 'viewer-signature-size.png') });
await page.click('dialog.dlg .dlg-footer button.primary');
await page.waitForSelector('dialog.dlg', { state: 'detached' });
await page.mouse.click(b1.x + 400, b1.y + 650);
await page.waitForTimeout(200);
const newSigWidth = await page.locator('.overlay.image.selected').evaluate((n) => n.getBoundingClientRect().width);
const expectedSigWidth = (100 * 72 / 25.4) * (b1.width / 612);
check((await page.locator('.overlay.image').count()) === 3 && Math.abs(newSigWidth - expectedSigWidth) < 3, `signature re-placed at the remembered 100 mm (${newSigWidth.toFixed(1)} vs ${expectedSigWidth.toFixed(1)} px)`);
await page.keyboard.press('Escape');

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


// 7b. Save as / Save with the File System Access API (mocked picker): the first save
// shows the dialog and writes to the chosen file; the next Save overwrites it silently.
{
  await page.evaluate(() => {
    const files = (window.__fsa = { picks: [], writes: [] });
    const handle = (name) => ({
      kind: 'file',
      name,
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      createWritable: async () => ({
        write: async (chunk) => files.writes.push({ name, head: new TextDecoder().decode(new Uint8Array(chunk).subarray(0, 5)) }),
        close: async () => {},
        abort: async () => {},
      }),
    });
    window.showSaveFilePicker = async (opts) => {
      files.picks.push(opts);
      return handle('Chosen name.pdf');
    };
  });
  await page.click('#btnSave');
  await page.waitForFunction(() => window.__fsa.writes.length === 1);
  let fsa = await page.evaluate(() => window.__fsa);
  check(fsa.picks[0]?.suggestedName === 'test-edited.pdf' && fsa.picks[0]?.id, 'Save as: OS dialog suggests the output name and remembers its directory');
  check(fsa.writes[0]?.name === 'Chosen name.pdf' && fsa.writes[0]?.head === '%PDF-', 'Save as: PDF written to the chosen file');
  check((await page.textContent('#docTitle')) === 'Chosen name.pdf', 'Save as: document takes the chosen name');
  await page.click('#btnSave');
  await page.waitForFunction(() => window.__fsa.writes.length === 2);
  fsa = await page.evaluate(() => window.__fsa);
  check(fsa.picks.length === 1 && fsa.writes[1]?.name === 'Chosen name.pdf', 'Save: writes back to the same file without a dialog');
  check((await page.getAttribute('#btnSave', 'title')) === 'Save (Ctrl+S)' && (await page.getAttribute('#btnSaveAs', 'title')) === 'Save as… (Ctrl+Shift+S)', 'Save and Save as buttons describe themselves accurately');
  await page.click('#btnSaveAs');
  await page.waitForFunction(() => window.__fsa.writes.length === 3);
  fsa = await page.evaluate(() => window.__fsa);
  check(fsa.picks.length === 2 && fsa.picks[1]?.suggestedName === 'Chosen name.pdf', 'Save as button: shows the dialog again even though the file is known');
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => {
      throw new DOMException('cancelled', 'AbortError');
    };
  });
  await page.keyboard.press('Control+Shift+S');
  await page.waitForTimeout(700);
  fsa = await page.evaluate(() => window.__fsa);
  check(fsa.writes.length === 3 && (await page.textContent('#docTitle')) === 'Chosen name.pdf', 'Save as cancelled: nothing written, name unchanged');
}
// 7b. Editing tools: whiteout + type over, shapes, undo, highlight, note, page ops.
const ePage = await context.newPage();
ePage.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
ePage.on('console', (m) => m.type() === 'error' && errors.push(`[console] ${m.text()}`));
await ePage.goto(`${base}/test.pdf`, { waitUntil: 'commit' });
await ePage.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`), { waitUntil: 'commit', timeout: 10_000 });
await ePage.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
await ePage.selectOption('#zoomSelect', '1');
await ePage.waitForTimeout(500);
// Measure per drag: showing the tool options bar shifts the page down.
const ePageBox = () => ePage.locator('.pdfViewer .page[data-page-number="1"]').boundingBox();
let eBox = await ePageBox();
const ek = eBox.width / 612;
const eDrag = async (x1, y1, x2, y2) => {
  eBox = await ePageBox();
  await ePage.mouse.move(eBox.x + x1 * ek, eBox.y + y1 * ek);
  await ePage.mouse.down();
  await ePage.mouse.move(eBox.x + x2 * ek, eBox.y + y2 * ek, { steps: 6 });
  await ePage.mouse.up();
  await ePage.waitForTimeout(150);
};
// Highlight first: the whiteout below covers this line.
await ePage.keyboard.press('h');
const span = await ePage.locator('.page[data-page-number="1"] .textLayer span').filter({ hasText: 'smoke' }).first().boundingBox();
await ePage.mouse.move(span.x + 2, span.y + span.height / 2);
await ePage.mouse.down();
await ePage.mouse.move(span.x + span.width - 2, span.y + span.height / 2, { steps: 5 });
await ePage.mouse.up();
await ePage.waitForTimeout(400);
check((await ePage.locator('.overlay.highlight').count()) === 1, 'selecting text with the highlighter creates a highlight');
await ePage.keyboard.press('Escape');
await ePage.keyboard.press('w');
await eDrag(48, 60, 300, 85);
await ePage.waitForSelector('.overlay.text textarea');
await ePage.keyboard.type('Replaced');
check((await ePage.locator('.overlay.rect').count()) === 0 && (await ePage.locator('.overlay.text').evaluate((n) => getComputedStyle(n).backgroundColor)) === 'rgb(255, 255, 255)' && (await ePage.inputValue('.overlay.text textarea')) === 'Replaced', 'whiteout is a single white-filled text box');
{
  const detected = { family: await ePage.inputValue('#optFontFamily'), size: await ePage.inputValue('#optFontSize'), option: await ePage.locator('#optFontDocument').textContent(), css: await ePage.locator('.overlay.text textarea').evaluate((n) => n.style.fontFamily) };
  check(detected.family === 'document' && detected.size === '20' && /Helvetica/.test(detected.option) && /g_d\d+_f\d+/.test(detected.css), `whiteout detected the replaced text's font and size (${JSON.stringify(detected)})`);
}
check(await ePage.locator('#optFontFamily').isVisible() && (await ePage.locator('#optBold').isVisible()), 'typography options shown for the whiteout text box');
await ePage.keyboard.press('Control+b');
await ePage.selectOption('#optFontFamily', 'carlito');
await ePage.waitForTimeout(100);
const eTextStyle = await ePage.locator('.overlay.text textarea').evaluate((n) => ({ weight: n.style.fontWeight, family: n.style.fontFamily, pressed: document.querySelector('#optBold')?.getAttribute('aria-pressed') }));
check(eTextStyle.weight === 'bold' && /Carlito/.test(eTextStyle.family) && eTextStyle.pressed === 'true', `Ctrl+B and font select style the text box (${JSON.stringify(eTextStyle)})`);
await ePage.keyboard.press('Escape');
check(await ePage.evaluate(() => document.activeElement?.tagName !== 'TEXTAREA'), 'Escape leaves the text editor');
// Black out the "Sign here" line and the left half of the photo (redaction, verified on the saved file below).
await ePage.keyboard.press('b');
await eDrag(45, 478, 330, 500);
await eDrag(340, 305, 450, 470);
check((await ePage.locator('.overlay.rect').count()) === 2, 'black-out boxes drawn');
// The whiteout can be moved as a unit via its grip, and moved back.
{
  const grip = await ePage.locator('.overlay.text .grip');
  await ePage.click('.overlay.text textarea');
  const before = await ePage.locator('.overlay.text').boundingBox();
  const g = await grip.boundingBox();
  await ePage.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await ePage.mouse.down();
  await ePage.mouse.move(g.x + g.width / 2 + 60, g.y + g.height / 2 + 40, { steps: 5 });
  await ePage.mouse.up();
  const after = await ePage.locator('.overlay.text').boundingBox();
  check(Math.abs(after.x - before.x - 60) < 2 && Math.abs(after.y - before.y - 40) < 2, 'whiteout moves with its grip');
  const g2 = await grip.boundingBox();
  await ePage.mouse.move(g2.x + g2.width / 2, g2.y + g2.height / 2);
  await ePage.mouse.down();
  await ePage.mouse.move(g2.x + g2.width / 2 - 60, g2.y + g2.height / 2 - 40, { steps: 5 });
  await ePage.mouse.up();
  await ePage.keyboard.press('Escape');
}
await ePage.keyboard.press('Escape');
await ePage.keyboard.press('r');
await eDrag(100, 250, 300, 350);
await ePage.keyboard.press('a');
await eDrag(320, 250, 500, 350);
check((await ePage.locator('.overlay.rect').count()) === 3 && (await ePage.locator('.overlay.arrow').count()) === 1, 'rectangle and arrow drawn');
await ePage.keyboard.press('Escape');
await ePage.click('#btnUndo');
check((await ePage.locator('.overlay.arrow').count()) === 0, 'undo removes the arrow');
await ePage.click('#btnRedo');
check((await ePage.locator('.overlay.arrow').count()) === 1, 'redo restores it');
await ePage.keyboard.press('n');
eBox = await ePageBox();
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
// Saving with redactions shows a summary first; confirm it (and check what it says).
const confirmRedactions = async (p, expectations) => {
  await p.click('#btnSave');
  await p.waitForSelector('dialog.dlg .redact-summary', { timeout: 30_000 });
  const summary = await p.evaluate(() => document.querySelector('dialog.dlg .dlg-body')?.textContent ?? '');
  for (const [re, label] of expectations) check(re.test(summary), `${label} (${JSON.stringify(summary.slice(0, 200))})`);
  await p.click('dialog.dlg .dlg-footer button.primary');
};
const [eDownload] = await Promise.all([
  ePage.waitForEvent('download', { timeout: 30_000 }).catch(async (e) => {
    throw new Error(`${e.message}\ntoasts: ${await ePage.evaluate(() => [...document.querySelectorAll('.toast')].map((n) => n.textContent).join(' | '))}\nerrors: ${errors.join('\n')}`);
  }),
  confirmRedactions(ePage, [
    [/Page 1: .*character/, 'summary lists removed characters'],
    [/image\(s\) partly blanked/, 'summary lists the partly blanked JPEG'],
    [/Hidden information/, 'summary mentions hidden information'],
    [/Verified: no text remains/, 'summary states the pdf.js verification'],
  ]),
]);
const ePath = resolve(outDir, 'edited.pdf');
await eDownload.saveAs(ePath);
const eDoc = await PDFDocument.load(await (await import('node:fs/promises')).readFile(ePath));
check(eDoc.getPageCount() === 1, 'edited PDF has 1 page after deletion');
const { PDFName: PN } = await import('pdf-lib');
const eSubtypes = (eDoc.getPage(0).node.Annots()?.asArray() ?? []).map((r) => String(eDoc.context.lookup(r).get(PN.of('Subtype'))));
check(eSubtypes.includes('/Highlight') && eSubtypes.includes('/Text'), `highlight and note saved as PDF annotations (${eSubtypes.join(', ')})`);
// Redaction: the whiteout/black-out boxes removed the text underneath and edited the JPEG in the browser.
{
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const ePdf = await pdfjs.getDocument({ data: new Uint8Array(await (await import('node:fs/promises')).readFile(ePath)), useWorkerFetch: false, verbosity: 0 }).promise;
  const eText = (await (await ePdf.getPage(1)).getTextContent()).items.map((i) => i.str ?? '').join(' ');
  await ePdf.loadingTask.destroy();
  check(!eText.includes('Sign here') && !eText.includes('PDF Studio'), `redacted text is gone from the saved file (${JSON.stringify(eText)})`);
  check(eText.includes('Replaced'), 'typed replacement text is present');
  const eFonts = [...(eDoc.getPage(0).node.Resources()?.lookup(PN.of('Font'))?.entries() ?? [])].map(([, v]) => String(eDoc.context.lookup(v).get(PN.of('BaseFont'))));
  check(eFonts.some((b) => /Carlito-Bold/.test(b)), `bundled font embedded (subset) for the replacement text (${eFonts.join(', ')})`);
  const eXo = eDoc.getPage(0).node.Resources()?.lookup(PN.of('XObject'));
  const eImages = (eXo?.entries() ?? []).map(([k, v]) => [k.decodeText(), eDoc.context.lookup(v)]).filter(([, s]) => String(s.dict?.get(PN.of('Subtype'))) === '/Image');
  const photo = eImages.find(([k]) => k.startsWith('RdImg'));
  check(photo && String(photo[1].dict.get(PN.of('Filter'))) === '/DCTDecode' && eImages.every(([k]) => !/^Im/.test(k)), `partially covered JPEG was re-encoded in the browser and the original dropped (${eImages.map(([k]) => k).join(', ')})`);
}
await ePage.screenshot({ path: resolve(outDir, 'viewer-editing.png') });
await ePage.close();

// 7d. Reopen the saved file: the edits come back editable (embedded record), redactions stay final.
{
  const rp = await context.newPage();
  rp.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  editedBytes = await (await import('node:fs/promises')).readFile(ePath);
  await rp.goto(`${base}/edited.pdf`, { waitUntil: 'commit' });
  await rp.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`), { waitUntil: 'commit', timeout: 10_000 });
  await rp.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
  await rp.waitForSelector('.overlay', { timeout: 10_000 });
  const restored = await rp.evaluate(() => ({ toast: document.getElementById('toast')?.textContent ?? '', overlays: [...document.querySelectorAll('.overlay')].map((n) => n.className), text: [...document.querySelectorAll('.textLayer span')].map((s) => s.textContent).join('|') }));
  check(/restored/.test(restored.toast) && restored.overlays.length >= 5, `reopened file restores its edits (${JSON.stringify(restored.toast)}, ${restored.overlays.length} overlays)`);
  check(restored.overlays.some((c) => /\btext\b/.test(c)) && !restored.overlays.some((c) => /redact-pending/.test(c)), 'restored whiteout is an editable text box and no longer a pending redaction');
  check(!/Sign here|PDF Studio smoke/.test(restored.text), `redacted text stays gone in the embedded base (${JSON.stringify(restored.text)})`);
  await rp.close();
}

// 7c. Whiteout on a real embedded font: the replacement is typed in the document's own font,
// positioned on the original baseline; glyphs the subset lacks come from the same font installed
// on this machine (DejaVu Serif Bold is present here) once the local-fonts permission is granted.
{
  await context.grantPermissions(['local-fonts']);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const src = await pdfjs.getDocument({ data: invoiceBytes.slice(), useWorkerFetch: false, verbosity: 0 }).promise;
  const srcPage = await src.getPage(1);
  const amt = (await srcPage.getTextContent()).items.find((i) => i.str?.includes('1.234,56'));
  const [, , c, d, e, f] = amt.transform;
  const size = Math.hypot(c, d);
  const pageH = srcPage.getViewport({ scale: 1 }).height;
  await src.loadingTask.destroy();
  // The item is "EUR 1.234,56": the amount starts after "EUR ", roughly a third in.
  const x0 = e + amt.width * (4 / 12) + 1, x1 = e + amt.width;
  const rect = { x: x0, y: pageH - f - size * 0.85, w: x1 - x0 + 2, h: size * 1.15 };
  const ip = await context.newPage();
  ip.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  await ip.goto(`${base}/invoice.pdf`, { waitUntil: 'commit' });
  await ip.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`), { waitUntil: 'commit', timeout: 10_000 });
  await ip.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
  await ip.selectOption('#zoomSelect', '2');
  await ip.waitForTimeout(600);
  await ip.keyboard.press('w');
  const ibox = await ip.locator('.pdfViewer .page[data-page-number="1"]').boundingBox();
  const ik = ibox.width / 595.28;
  await ip.mouse.move(ibox.x + rect.x * ik, ibox.y + rect.y * ik);
  await ip.mouse.down();
  await ip.mouse.move(ibox.x + (rect.x + rect.w) * ik, ibox.y + (rect.y + rect.h) * ik, { steps: 6 });
  await ip.mouse.up();
  await ip.waitForSelector('.overlay.text textarea');
  const det = { family: await ip.inputValue('#optFontFamily'), size: Number(await ip.inputValue('#optFontSize')), option: await ip.locator('#optFontDocument').textContent(), css: await ip.locator('.overlay.text textarea').evaluate((n) => n.style.fontFamily) };
  check(det.family === 'document' && Math.abs(det.size - size) < 0.2 && /DejaVuSerif-Bold/.test(det.option), `embedded TrueType font detected under the whiteout (${JSON.stringify(det)})`);
  check(/PDF Studio Local DejaVuSerif-Bold/.test(det.css), 'installed copy of the font found and used for the preview');
  await ip.keyboard.type('9.876,54');
  const [idl] = await Promise.all([ip.waitForEvent('download', { timeout: 30_000 }), confirmRedactions(ip, [[/Page 1: .*character/, 'invoice summary lists removed characters']])]);
  const iPath = resolve(outDir, 'invoice-edited.pdf');
  await idl.saveAs(iPath);
  const iToast = await ip.evaluate(() => document.getElementById('toast')?.textContent ?? '');
  check(iToast.trim() === 'Saved', `no fallback notice: missing glyphs came from the installed font (${JSON.stringify(iToast)})`);
  const iDoc = await PDFDocument.load(await (await import('node:fs/promises')).readFile(iPath));
  const fontsDict = iDoc.getPage(0).node.Resources()?.lookup(PN.of('Font'));
  const bases = [...fontsDict.entries()].map(([, v]) => String(iDoc.context.lookup(v).get(PN.of('BaseFont'))));
  const outPdf = await pdfjs.getDocument({ data: new Uint8Array(await (await import('node:fs/promises')).readFile(iPath)), useWorkerFetch: false, verbosity: 0 }).promise;
  const outItems = (await (await outPdf.getPage(1)).getTextContent()).items.filter((i) => i.str?.trim());
  await outPdf.loadingTask.destroy();
  const newText = outItems.map((i) => i.str).join('');
  const first = outItems.find((i) => i.str.startsWith('9'));
  check(!newText.includes('1.234,56') && newText.includes('9.876,54'), `amount replaced in the saved invoice (${JSON.stringify(newText)})`);
  check(first && Math.abs(first.transform[5] - f) < 0.75, `replacement sits on the original baseline (${first?.transform[5]?.toFixed(2)} vs ${f.toFixed(2)})`);
  check(bases.filter((b) => /DejaVuSerif-Bold/.test(b)).length === 2 && !bases.some((b) => /Times|Helvetica/.test(b)), `document font reused, missing digits embedded from the installed DejaVu Serif Bold (${bases.join(', ')})`);
  await ip.close();
}

// 7e. Redact from selection, from the find bar, and by pattern (marks only; applied on save).
{
  const xp = await context.newPage();
  xp.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  await xp.goto(`${base}/invoice.pdf`, { waitUntil: 'commit' });
  await xp.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`), { waitUntil: 'commit', timeout: 10_000 });
  await xp.waitForSelector('.pdfViewer .page[data-loaded="true"] .textLayer span', { timeout: 20_000 });
  await xp.waitForTimeout(500);
  // Selection → context menu → Redact selection.
  const span = await xp.locator('.textLayer span').filter({ hasText: 'billing@example.com' }).first().boundingBox();
  await xp.mouse.move(span.x + 2, span.y + span.height / 2);
  await xp.mouse.down();
  await xp.mouse.move(span.x + span.width - 2, span.y + span.height / 2, { steps: 5 });
  await xp.mouse.up();
  await xp.mouse.click(span.x + span.width / 2, span.y + span.height / 2, { button: 'right' });
  await xp.waitForSelector('.context-menu');
  await xp.click('.context-menu button:has-text("Redact selection")');
  check((await xp.locator('.overlay.redact-pending').count()) >= 1, 'context menu marks the selection for redaction');
  // Find bar → Redact all.
  await xp.click('#btnFind');
  await xp.fill('#findInput', 'ACME-2026');
  await xp.click('#findRedactAll');
  await xp.waitForSelector('dialog.dlg');
  check(/2 occurrence/.test(await xp.locator('dialog.dlg').textContent()), 'find & redact all counts both occurrences');
  await xp.click('dialog.dlg .dlg-footer button.primary');
  await xp.waitForTimeout(300);
  const afterFind = await xp.locator('.overlay.redact-pending').count();
  check(afterFind >= 3, `find & redact all added marks for every occurrence (${afterFind} marks)`);
  // Pattern dialog: IBAN + BSN.
  await xp.click('#ddDocument');
  await xp.click('#btnRedactPatterns');
  await xp.waitForSelector('dialog.dlg .pattern-picker');
  await xp.click('dialog.dlg .dlg-footer button:has-text("Scan document")');
  await xp.waitForSelector('dialog.dlg .pattern-list', { timeout: 20_000 });
  const found = await xp.locator('dialog.dlg .pattern-list li').allTextContents();
  check(found.some((f) => /IBAN.*NL91 ABNA 0417 1643 00/.test(f)) && found.some((f) => /BSN.*111222333/.test(f)), `pattern scan finds the IBAN and BSN (${JSON.stringify(found)})`);
  check(!found.some((f) => /1\.234,56|2026/.test(f)), 'pattern scan does not flag the amount or the year');
  await xp.click('dialog.dlg .dlg-footer button:has-text("Mark for redaction")');
  await xp.waitForTimeout(300);
  const total = await xp.locator('.overlay.redact-pending').count();
  check(total >= afterFind + 2, `pattern matches added as pending redactions (${total} marks)`);
  // Save: everything marked must be gone from the file.
  const [xdl] = await Promise.all([
    xp.waitForEvent('download', { timeout: 30_000 }).catch(async (e) => {
      throw new Error(`${e.message}\ntoast: ${await xp.evaluate(() => document.getElementById('toast')?.textContent)}\ndialog: ${await xp.evaluate(() => document.querySelector('dialog.dlg')?.textContent)}\nerrors: ${errors.join('\n')}`);
    }),
    confirmRedactions(xp, [[/character\(s\)/, 'summary for marked redactions']]),
  ]);
  const xPath = resolve(outDir, 'invoice-redacted.pdf');
  await xdl.saveAs(xPath);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const xPdf = await pdfjs.getDocument({ data: new Uint8Array(await (await import('node:fs/promises')).readFile(xPath)), useWorkerFetch: false, verbosity: 0 }).promise;
  const xText = (await (await xPdf.getPage(1)).getTextContent()).items.map((i) => i.str ?? '').join(' ');
  await xPdf.loadingTask.destroy();
  check(!/billing@example|ACME-2026|NL91|1643|111222333/.test(xText) && /within 30 days/.test(xText), `all marked text removed, the rest kept (${JSON.stringify(xText)})`);
  await xp.close();
}

// 8. Find bar.
await page.click('#btnFind');
await page.fill('#findInput', 'smoke');
await page.waitForFunction(() => /1 of 1/.test(document.querySelector('#findStatus')?.textContent ?? ''), null, { timeout: 5000 });
check(true, 'find reports matches');

// 9. PDF handling: the decision is made by a declarativeNetRequest rule that is
// evaluated once response headers are known, so these scenarios exercise the
// real browser behaviour rather than a JavaScript re-implementation.
const viewerBase = `chrome-extension://${extId}/viewer.html`;
const isViewer = (u) => String(u).startsWith(viewerBase);
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

async function setSettings(patch) {
  await sw.evaluate(async (patch) => {
    // Settings follow the browser profile (chrome.storage.sync); see src/shared/storage.ts.
    const { settings = {} } = await chrome.storage.sync.get('settings');
    await chrome.storage.sync.set({ settings: { ...settings, ...patch } });
  }, patch);
  // Wait until the background has re-applied the rule set. Ids alone are not
  // enough: changing an exclusion's subdomain flag keeps id 100 and only
  // swaps its regex, so compare the exclusion rules' content as well.
  const deadline = Date.now() + 5000;
  for (;;) {
    const [rules, cur] = await Promise.all([
      sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules()),
      sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings ?? {}),
    ]);
    const ids = rules.map((r) => r.id).sort((a, b) => a - b);
    const mode = cur.pdfMode ?? 'smart';
    const exclusions = cur.excludedSites ?? [];
    const expected = mode === 'download' ? [] : [...(mode === 'always' ? [1, 2] : [2]), ...exclusions.map((_, i) => 100 + i)];
    const exclusionsApplied = mode === 'download' || exclusions.every((x, i) => rules.find((r) => r.id === 100 + i)?.condition.regexFilter === exclusionRegex(x));
    if (JSON.stringify(ids) === JSON.stringify(expected) && exclusionsApplied) return;
    if (Date.now() > deadline) throw new Error(`rules not updated: got ${JSON.stringify(rules.map((r) => [r.id, r.condition.regexFilter]))} expected ids ${expected}`);
    await settle(100);
  }
}

/** Navigates a fresh tab and expects the extension viewer to open the URL. */
async function expectViewer(url, label) {
  const p = await context.newPage();
  p.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  await p.goto(url, { waitUntil: 'commit' }).catch(() => {});
  await p.waitForURL(isViewer, { timeout: 10_000 });
  check(p.url() === `${viewerBase}?file=${url}`, `${label}: opens in PDF Studio with the original URL intact`);
  await p.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
  return p;
}

/** Navigates a fresh tab and expects the browser (not the extension) to handle it. */
async function expectNative(url, label, { download } = {}) {
  const p = await context.newPage();
  const dl = p.waitForEvent('download', { timeout: 8000 }).then((d) => d, () => null);
  await p.goto(url, { waitUntil: 'commit' }).catch(() => {});
  const d = download ? await dl : null;
  await settle();
  check(!isViewer(p.url()) && p.frames().every((f) => !isViewer(f.url())), `${label}: never redirected into PDF Studio`);
  if (download) check(d !== null, `${label}: browser download started`);
  return { page: p, download: d };
}

const beforeHits = (path) => hits[path] ?? 0;

// 9a. Content-Disposition: inline → viewer; filename with spaces/parentheses survives.
{
  const p = await expectViewer(`${base}/inline.pdf`, 'Content-Disposition inline');
  check((await p.textContent('#docTitle')).includes('Jaar overzicht (2026)'), 'inline: quoted/encoded filename parameter is honoured');
  await p.close();
}

// 9b. Content-Disposition: attachment → downloaded by the browser exactly once, never the viewer.
{
  const n = beforeHits('/statement.pdf');
  const { download, page: p } = await expectNative(`${base}/statement.pdf`, 'Content-Disposition attachment (.pdf URL)', { download: true });
  check(download.suggestedFilename() === 'statement.pdf', 'attachment: downloaded under the server-provided filename');
  check(hits['/statement.pdf'] - n === 1, 'attachment: requested exactly once');
  await p.close();
}

// 9c. No Content-Disposition, no .pdf extension → viewer (existing behaviour).
await (await expectViewer(`${base}/noext`, 'application/pdf without extension or disposition')).close();

// 9d. Dynamically generated PDF behind a token, no extension → viewer; token preserved in the file URL.
{
  const url = `${base}/api/report?token=abc123&format=pdf`;
  const n = beforeHits('/api/report');
  const p = await expectViewer(url, 'dynamic PDF with auth token');
  check(hits['/api/report'] - n === 2, 'dynamic PDF: one probe navigation plus one viewer fetch (no extra requests)');
  await p.close();
}

// 9e. Dynamically generated attachment without extension → download once.
{
  const n = beforeHits('/api/statement');
  const { download, page: p } = await expectNative(`${base}/api/statement?id=42`, 'dynamic attachment without extension', { download: true });
  check(download.suggestedFilename() === 'statement-42.pdf' && hits['/api/statement'] - n === 1, 'dynamic attachment: downloaded once with server filename');
  await p.close();
}

// 9f. Authenticated sessions: 401 pages are untouched; with the session cookie the viewer loads the PDF.
await (await expectNative(`${base}/secure.pdf`, 'unauthenticated response (401 HTML)')).page.close();
await context.addCookies([{ name: 'session', value: 'ok', url: base }]);
await (await expectViewer(`${base}/secure.pdf`, 'cookie-protected PDF')).close();

// 9f'. The site serves the PDF to the navigation only (OneDrive/SharePoint links from
// Outlook): the viewer's re-fetch gets an HTML page, so it hands the URL back to the
// browser once instead of failing with "Invalid PDF structure".
{
  const url = `${base}/onedrive.pdf`;
  const n = beforeHits('/onedrive.pdf');
  const p = await context.newPage();
  await p.goto(url, { waitUntil: 'commit' }).catch(() => {});
  // Viewer first (intercepted), then back to the original URL via the one-shot bypass.
  await p.waitForURL((u) => u.href === url, { timeout: 10_000 });
  await settle();
  check(p.url() === url && p.frames().every((f) => !isViewer(f.url())), 'navigation-only PDF: handed back to the browser instead of failing in the viewer');
  check(hits['/onedrive.pdf'] - n === 3, `navigation-only PDF: probe + viewer fetch + hand-off = 3 requests (got ${hits['/onedrive.pdf'] - n})`);
  await p.close();
}
// Loop guard: a URL that keeps not being a PDF is handed off once per tab, then reported.
{
  const url = `${base}/app`;
  const p = await context.newPage();
  await p.goto(`${viewerBase}?file=${url}`, { waitUntil: 'commit' }).catch(() => {});
  await p.waitForURL(url, { timeout: 10_000 });
  check(p.url() === url, 'non-PDF URL opened via the viewer is handed to the browser');
  await p.goto(`${viewerBase}?file=${url}`, { waitUntil: 'commit' }).catch(() => {});
  await p.waitForSelector('.toast.error', { timeout: 10_000 });
  check(isViewer(p.url()) && (await p.textContent('.toast.error')).includes('did not return a PDF'), 'second non-PDF response within 30 s shows an error instead of bouncing again');
  await p.close();
}

// 9g. Unusual headers: case, charset parameter, RFC 5987 filename, bare "Attachment", x-pdf, octet-stream.
await (await expectViewer(`${base}/weird-inline`, 'uppercase Content-Type with charset + INLINE filename*')).close();
{
  const n = beforeHits('/weird-attach');
  const { page: p } = await expectNative(`${base}/weird-attach`, 'application/x-pdf with bare "Attachment"', { download: true });
  check(hits['/weird-attach'] - n === 1, 'bare Attachment: requested exactly once');
  await p.close();
}
await (await expectNative(`${base}/octet.pdf`, 'application/octet-stream with .pdf URL', { download: true })).page.close();

// 9h. JavaScript-initiated downloads and embeds from a web page.
{
  const app = await context.newPage();
  await app.goto(`${base}/app`);
  const popups = [];
  context.on('page', (p) => popups.push(p));

  // <a download> pointing at an inline PDF: the site asked for a download, so the browser downloads.
  let n = beforeHits('/inline.pdf');
  let dl = app.waitForEvent('download', { timeout: 8000 });
  await app.evaluate((u) => { const a = document.createElement('a'); a.href = u; a.download = ''; document.body.append(a); a.click(); }, `${base}/inline.pdf`);
  check((await dl).suggestedFilename().includes('Jaar overzicht') && hits['/inline.pdf'] - n === 1, 'a[download] on an inline PDF downloads once, not intercepted');

  // Hidden iframe pointing at an attachment (the "bank statement" pattern).
  n = beforeHits('/statement.pdf');
  dl = app.waitForEvent('download', { timeout: 8000 });
  await app.evaluate((u) => { const f = document.createElement('iframe'); f.style.display = 'none'; f.src = u; document.body.append(f); }, `${base}/statement.pdf`);
  check((await dl).suggestedFilename() === 'statement.pdf' && hits['/statement.pdf'] - n === 1, 'hidden-iframe attachment downloads once');
  await settle();
  check(app.frames().every((f) => !isViewer(f.url())), 'hidden-iframe attachment: no frame was redirected to the viewer');

  // window.open on an attachment.
  n = beforeHits('/statement.pdf');
  dl = Promise.race([app.waitForEvent('download', { timeout: 8000 }), context.waitForEvent('page').then((p) => p.waitForEvent('download', { timeout: 8000 }))]);
  await app.evaluate((u) => window.open(u), `${base}/statement.pdf`);
  check((await dl).suggestedFilename() === 'statement.pdf' && hits['/statement.pdf'] - n === 1, 'window.open on an attachment downloads once');

  // Frames are left to the browser by default: a hidden iframe used for silent
  // printing stays same-origin so the page can still call contentWindow.print().
  const printable = await app.evaluate((u) => new Promise((done) => {
    const f = document.createElement('iframe'); f.style.display = 'none'; f.src = u;
    f.onload = () => { try { done(typeof f.contentWindow.print === 'function'); } catch { done(false); } };
    document.body.append(f);
  }), `${base}/noext`);
  check(printable && app.frames().every((f) => !isViewer(f.url())), 'hidden-iframe inline PDF stays native so contentWindow.print() still works');
  await app.evaluate((u) => { const f = document.createElement('iframe'); f.id = 'emb'; f.src = u; document.body.append(f); }, `${base}/inline.pdf`);
  await settle(1500);
  check(app.frames().every((f) => !isViewer(f.url())), 'embedded inline PDF uses the browser viewer by default');

  // Opt-in: embedded PDFs open PDF Studio inside the iframe.
  await setSettings({ interceptFrames: true });
  await app.evaluate((u) => { const f = document.createElement('iframe'); f.id = 'emb2'; f.src = u; document.body.append(f); }, `${base}/inline.pdf`);
  await settle(1500);
  check(app.frames().some((f) => isViewer(f.url()) && f.url().endsWith('/inline.pdf')), 'embedded inline PDF opens PDF Studio inside the iframe when enabled');
  n = beforeHits('/statement.pdf');
  dl = app.waitForEvent('download', { timeout: 8000 });
  await app.evaluate((u) => { const f = document.createElement('iframe'); f.style.display = 'none'; f.src = u; document.body.append(f); }, `${base}/statement.pdf?v=2`);
  check((await dl).suggestedFilename() === 'statement.pdf' && hits['/statement.pdf'] - n === 1, 'frames enabled: hidden-iframe attachment still downloads once');
  await setSettings({ interceptFrames: false });

  // fetch() + blob URL: XHR/fetch are never intercepted and blob: URLs stay with the browser.
  n = beforeHits('/statement.pdf');
  const popupPromise = context.waitForEvent('page');
  const head = await app.evaluate(async (u) => {
    const res = await fetch(u);
    const buf = await res.arrayBuffer();
    const blob = new Blob([buf], { type: 'application/pdf' });
    window.open(URL.createObjectURL(blob));
    return String.fromCharCode(...new Uint8Array(buf.slice(0, 4)));
  }, `${base}/statement.pdf`);
  const popup = await popupPromise;
  await settle(1000);
  check(head === '%PDF' && hits['/statement.pdf'] - n === 1, 'fetch() of an attachment returns the bytes to the page once');
  check(popup.url().startsWith('blob:') && !isViewer(popup.url()), 'blob: URLs are left to the browser');

  // Programmatic download of a generated blob.
  dl = app.waitForEvent('download', { timeout: 8000 });
  await app.evaluate(async (u) => {
    const blob = await (await fetch(u)).blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'generated.pdf'; document.body.append(a); a.click();
  }, `${base}/inline.pdf`);
  check((await dl).suggestedFilename() === 'generated.pdf', 'JS-generated blob download is untouched');

  // Form POST that returns an inline PDF: the viewer cannot replay a POST, so the browser renders it.
  n = beforeHits('/post-report');
  const postPopup = context.waitForEvent('page');
  await app.evaluate((u) => { const f = document.createElement('form'); f.method = 'POST'; f.action = u; f.target = '_blank'; document.body.append(f); f.submit(); }, `${base}/post-report`);
  const pp = await postPopup;
  await settle(1000);
  check(!isViewer(pp.url()) && hits['/post-report'] - n === 1, 'POST responses are left to the browser (documented limitation)');

  for (const p of popups) await p.close().catch(() => {});
  await app.close();
}

// 9i. Excluded websites – matched against the original request URL, exact host vs. subdomains.
{
  await setSettings({ excludedSites: [{ host: 'localhost', includeSubdomains: false }] });
  await (await expectNative(`http://localhost:${port}/inline.pdf`, 'excluded exact host')).page.close();
  await (await expectViewer(`http://sub.localhost:${port}/inline.pdf`, 'subdomain of an exact-host exclusion')).close();
  await setSettings({ excludedSites: [{ host: 'localhost', includeSubdomains: true }] });
  await (await expectNative(`http://sub.localhost:${port}/inline.pdf`, 'excluded with subdomains')).page.close();
  await setSettings({ excludedSites: [] });
}

// 9j. Handling modes.
{
  await setSettings({ pdfMode: 'download' });
  await (await expectNative(`${base}/inline.pdf`, 'download mode: inline PDF')).page.close();
  await (await expectNative(`${base}/test.pdf`, 'download mode: .pdf URL')).page.close();
  check((await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length === 0, 'download mode: no interception rules installed');

  await setSettings({ pdfMode: 'always' });
  await (await expectViewer(`${base}/statement.pdf`, 'always mode: attachment is overridden')).close();
  await (await expectViewer(`${base}/api/statement?id=7`, 'always mode: extensionless attachment is overridden')).close();

  await setSettings({ pdfMode: 'smart' });
  await (await expectNative(`${base}/statement.pdf`, 'back in smart mode: attachment', { download: true })).page.close();
}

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

// 10b. Combine: pull PDFs straight out of other open tabs, no save round-trip.
{
  const other = await expectViewer(`${base}/inline.pdf`, 'second viewer tab for tab-to-tab combine');
  // `page` (Chosen name.pdf, with edits) and `other` hold documents; page3 is the empty Combine panel.
  await page3.bringToFront();
  await page3.locator('#sidePanel button', { hasText: 'Add from open tabs' }).click();
  await page3.waitForSelector('dialog.dlg .tab-pick-list label');
  const names = await page3.locator('dialog.dlg .tab-pick-list .name').allTextContents();
  check(
    names.length === 2 && names.includes('Chosen name.pdf') && names.includes('Jaar overzicht (2026).pdf'),
    `tab picker lists the PDFs open in other viewer tabs (${names.join(', ')})`,
  );
  check(await page3.locator('dialog.dlg .dlg-footer button.primary').isDisabled(), 'tab picker: Add is disabled until something is ticked');
  for (const box of await page3.locator('dialog.dlg .tab-pick-list input').all()) await box.check();
  await page3.click('dialog.dlg .dlg-footer button.primary');
  await page3.waitForFunction(() => document.querySelectorAll('#sidePanel .merge-list li').length === 2, null, { timeout: 20_000 });
  const pageCounts = await page3.locator('#sidePanel .merge-list .pages').allTextContents();
  check(pageCounts.every((p) => p === '2 p.'), `documents pulled from tabs are complete (${pageCounts.join(', ')})`);
  const [combined] = await Promise.all([context.waitForEvent('page'), page3.click('#sidePanel .panel-footer button.primary')]);
  await combined.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
  check((await combined.textContent('#pageCount')) === '4', 'PDFs taken from two tabs combine into a 4-page document');
  await combined.close();

  // The picker never offers the requesting tab its own document.
  await other.click('#btnMerge');
  await other.locator('#sidePanel button', { hasText: 'Add from open tabs' }).click();
  await other.waitForSelector('dialog.dlg .tab-pick-list label');
  const names2 = await other.locator('dialog.dlg .tab-pick-list .name').allTextContents();
  check(names2.length === 1 && names2[0] === 'Chosen name.pdf', `tab picker excludes the requesting tab itself (${names2.join(', ')})`);
  check(await other.locator('dialog.dlg .tab-pick-list input').isChecked(), 'tab picker pre-ticks a single candidate');
  await other.keyboard.press('Escape');
  await other.close();
}

// 11. Options page renders stamps and saves a setting.
const opt = await context.newPage();
await opt.goto(`chrome-extension://${extId}/options.html`);
await opt.waitForSelector('#stampList .stamp-row img');
check((await opt.locator('#stampList .stamp-row').count()) >= 9, 'options lists built-in stamps');
await opt.fill('#userName', 'Ada Lovelace');
await opt.dispatchEvent('#userName', 'change');
await opt.waitForTimeout(300);
let stored = await opt.evaluate(() => chrome.storage.sync.get('settings'));
check(stored.settings?.userName === 'Ada Lovelace', 'settings persist to chrome.storage.sync (browser profile)');
check(await opt.isChecked('input[name="pdfMode"][value="smart"]'), 'options: smart mode is selected by default');
check((await opt.isVisible('#interceptFrames')) && !(await opt.isChecked('#interceptFrames')), 'options: frame interception is shown for smart mode and off by default');
await opt.fill('#exclusionHost', 'not a host');
await opt.click('#exclusionForm button[type="submit"]');
check(await opt.isVisible('#exclusionError'), 'options: invalid exclusion shows an error');
await opt.fill('#exclusionHost', 'https://InsideBusiness.ING.com/portal');
await opt.check('#exclusionSubdomains');
await opt.click('#exclusionForm button[type="submit"]');
await opt.waitForSelector('#exclusionList li');
stored = await opt.evaluate(() => chrome.storage.sync.get('settings'));
check(JSON.stringify(stored.settings?.excludedSites) === JSON.stringify([{ host: 'insidebusiness.ing.com', includeSubdomains: true }]), 'options: exclusion is normalised and stored');
check((await opt.textContent('#exclusionList li')).includes('*.insidebusiness.ing.com'), 'options: exclusion listed with subdomain marker');
await opt.click('#exclusionList li button');
await opt.waitForSelector('#exclusionList li', { state: 'detached' });
stored = await opt.evaluate(() => chrome.storage.sync.get('settings'));
check(stored.settings?.excludedSites.length === 0, 'options: exclusion removed');
await opt.check('input[name="pdfMode"][value="always"]');
await opt.waitForTimeout(300);
stored = await opt.evaluate(() => chrome.storage.sync.get('settings'));
check(stored.settings?.pdfMode === 'always', 'options: mode change persists');
check(await opt.isHidden('#interceptFrames'), 'options: frame option hidden outside smart mode');
await opt.check('input[name="pdfMode"][value="smart"]');
await opt.waitForTimeout(300);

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
rmSync(profileDir, { recursive: true, force: true });
if (realErrors.length) process.exit(1);
console.log('\nSMOKE OK');
