// Generates store-listing screenshots (1280x800) from the built extension.
// Run: npm run build && node scripts/store-screenshots.mjs
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const outDir = resolve(root, 'store/screenshots');
mkdirSync(outDir, { recursive: true });

async function makeSamplePdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]);
  const grey = rgb(0.35, 0.35, 0.35);
  page.drawRectangle({ x: 0, y: 782, width: 595, height: 60, color: rgb(0.85, 0.19, 0.15) });
  page.drawText('Northwind Facilities B.V.', { x: 40, y: 805, size: 20, font: bold, color: rgb(1, 1, 1) });
  page.drawText('Purchase order approval form', { x: 40, y: 740, size: 18, font: bold });
  page.drawText('PO-2026-0471  ·  Requested by: Operations  ·  Date: 15 Dec 2026', { x: 40, y: 718, size: 10, font, color: grey });
  const rows = [
    ['Item', 'Qty', 'Unit price', 'Total'],
    ['Ergonomic office chairs (model EX-7)', '24', '€ 289,00', '€ 6.936,00'],
    ['Height-adjustable desks 160×80', '24', '€ 449,00', '€ 10.776,00'],
    ['Monitor arms, dual', '24', '€ 79,00', '€ 1.896,00'],
    ['Delivery & assembly', '1', '€ 650,00', '€ 650,00'],
  ];
  let y = 670;
  rows.forEach((r, i) => {
    const f = i === 0 ? bold : font;
    if (i === 0) page.drawRectangle({ x: 40, y: y - 6, width: 515, height: 20, color: rgb(0.94, 0.94, 0.94) });
    page.drawText(r[0], { x: 48, y, size: 10, font: f });
    page.drawText(r[1], { x: 330, y, size: 10, font: f });
    page.drawText(r[2], { x: 390, y, size: 10, font: f });
    page.drawText(r[3], { x: 470, y, size: 10, font: f });
    y -= 22;
  });
  page.drawLine({ start: { x: 40, y: y + 8 }, end: { x: 555, y: y + 8 }, thickness: 1, color: grey });
  page.drawText('Total excl. VAT', { x: 390, y: y - 10, size: 11, font: bold });
  page.drawText('€ 20.258,00', { x: 470, y: y - 10, size: 11, font: bold });

  const form = doc.getForm();
  const fields = [
    ['Cost centre', 'costcentre', 440],
    ['Budget holder', 'holder', 400],
    ['Comments', 'comments', 360],
  ];
  for (const [label, name, fy] of fields) {
    page.drawText(label, { x: 40, y: fy + 4, size: 10, font, color: grey });
    form.createTextField(name).addToPage(page, { x: 150, y: fy - 4, width: 405, height: 22, borderColor: rgb(0.75, 0.75, 0.75), borderWidth: 1 });
  }
  page.drawText('Decision', { x: 40, y: 290, size: 12, font: bold });
  page.drawText('Approved by (signature)', { x: 40, y: 150, size: 10, font, color: grey });
  page.drawLine({ start: { x: 40, y: 140 }, end: { x: 280, y: 140 }, thickness: 1, color: grey });
  page.drawText('Date', { x: 320, y: 150, size: 10, font, color: grey });
  page.drawLine({ start: { x: 320, y: 140 }, end: { x: 555, y: 140 }, thickness: 1, color: grey });
  page.drawText('Northwind Facilities B.V. · Keizersgracht 100 · 1015 AA Amsterdam · KvK 12345678', { x: 40, y: 40, size: 8, font, color: grey });
  return doc.save();
}

const pdfBytes = await makeSamplePdf();
const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/pdf' });
  res.end(Buffer.from(pdfBytes));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const context = await chromium.launchPersistentContext(resolve(root, '.smoke/store-profile'), {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  colorScheme: 'light',
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
await new Promise((r) => setTimeout(r, 500));

// Seed settings so stamps show a name.
const opt = await context.newPage();
await opt.goto(`chrome-extension://${extId}/options.html`);
const baseSettings = { userName: 'Ada Lovelace', dateFormat: 'locale', includeTime: true, pdfMode: 'smart', excludedSites: [], aiProvider: 'auto', aiEndpoint: 'https://api.openai.com/v1', aiApiKey: '', aiModel: 'gpt-4o-mini', defaultZoom: 'auto' };
await opt.evaluate((settings) => chrome.storage.local.set({ settings }), { ...baseSettings, language: 'en' });

const page = await context.newPage();
await page.goto(`${base}/purchase-order-0471.pdf`, { waitUntil: 'domcontentloaded' });
await page.waitForURL((u) => u.href.startsWith(`chrome-extension://${extId}/viewer.html`));
await page.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20_000 });
await page.waitForTimeout(600);
const pageBox = () => page.locator('.pdfViewer .page').first().boundingBox();
/** Scrolls so the PDF point (x, y in pt, top-left origin) is visible, then returns its client position. */
async function clientPoint(xPt, yPt) {
  let b = await pageBox();
  const k = b.width / 595;
  const targetY = b.y + yPt * k;
  const vh = page.viewportSize().height;
  if (targetY < 100 || targetY > vh - 100) {
    await page.evaluate((dy) => document.querySelector('#viewerContainer').scrollBy(0, dy), targetY - vh / 2);
    await page.waitForTimeout(250);
    b = await pageBox();
  }
  return { x: b.x + xPt * k, y: b.y + yPt * k };
}
async function clickPdf(xPt, yPt) {
  const p = await clientPoint(xPt, yPt);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(200);
}

// Fill the form.
const inputs = page.locator('.annotationLayer input[type="text"]');
await inputs.nth(0).fill('CC-4410 Facilities');
await inputs.nth(1).fill('M. de Vries');
await inputs.nth(2).fill('Within annual budget; delivery before 15 January.');

// 1. Stamp dialog (dynamic stamps).
await page.click('#toolStamp');
await page.waitForSelector('dialog.dlg .stamp-item img');
await page.waitForTimeout(300);
await page.screenshot({ path: resolve(outDir, '2-dynamic-stamps.png') });

// Place APPROVED.
await page.locator('dialog.dlg .stamp-item').first().click();
await page.waitForSelector('dialog.dlg', { state: 'detached' });
await clickPdf(150, 842 - 250);

// 2. Signature dialog – typed signature preview.
await page.click('#toolSign');
await page.waitForSelector('dialog.dlg');
await page.click('dialog.dlg .tabs button[data-id="type"]');
await page.fill('dialog.dlg input[placeholder="Your name"]', 'Ada Lovelace');
await page.waitForSelector('dialog.dlg .sig-preview img');
await page.waitForTimeout(300);
await page.screenshot({ path: resolve(outDir, '3-signature.png') });
await page.click('dialog.dlg .dlg-footer button.primary');
await page.waitForSelector('dialog.dlg', { state: 'detached' });
await clickPdf(140, 842 - 178);

// Date as typed text.
await page.click('#toolText');
await clickPdf(330, 842 - 158);
await page.waitForSelector('.overlay.text textarea');
await page.keyboard.type('17 Dec 2026');
await page.click('#toolSelect');
await clickPdf(560, 842 - 300); // deselect on empty area
await page.waitForTimeout(300);

// 1. Main viewer with filled form, stamp and signature.
await page.evaluate(() => document.querySelector('#toast')?.classList.add('hidden'));
await clientPoint(300, 842 - 330);
await page.waitForTimeout(400);
await page.screenshot({ path: resolve(outDir, '1-fill-sign-stamp.png') });

// 4. Combine panel.
await page.click('#btnMerge');
await page.waitForSelector('#sidePanel .merge-list li');
await page.waitForTimeout(300);
await page.screenshot({ path: resolve(outDir, '4-combine.png') });
await page.click('#sidePanel header button');

// 5. Dutch UI with Dutch stamps (options page).
await opt.evaluate((settings) => chrome.storage.local.set({ settings }), { ...baseSettings, language: 'nl' });
await opt.reload();
await opt.waitForSelector('#stampList .stamp-row img');
await opt.waitForTimeout(300);
await opt.screenshot({ path: resolve(outDir, '5-settings-dutch.png') });

await context.close();
server.close();
console.log('Screenshots written to', outDir);
