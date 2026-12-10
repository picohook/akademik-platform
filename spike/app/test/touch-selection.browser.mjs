import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// Touch screens (iPad): a finger selection ends without a mouseup, and WebKit delivers no events from the
// scriptless EPUB frame. The selection bar must still open by itself, once, below the words.
// Chromium with touch emulation: this is NOT a test on iPad Safari. The EPUB engine's own 'selected' event is
// switched off here to stand in for WebKit not delivering it.
//
//   PLAYWRIGHT_MODULE=<path to playwright> node test/touch-selection.browser.mjs

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const appDir = fileURLToPath(new URL('../', import.meta.url));
const shotsDir = process.env.SHOTS_DIR || '';
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

const SHORT = 'A short passage that is easy to select.';
const LONG = Array.from({ length: 14 }, (_, i) => `Long passage sentence number ${i + 1} keeps going so the quote has to scroll.`).join(' ');
async function makePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText(SHORT, { x: 50, y: 700, size: 14, font });
  page.drawText('A second passage on another line.', { x: 50, y: 660, size: 14, font });
  return Buffer.from(await pdf.save());
}
async function makeEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">sel-note</dc:identifier><dc:title>Selection note EPUB</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
  zip.file('OEBPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>');
  zip.file('OEBPS/c1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>One</title></head><body><p id="short">${SHORT}</p><p id="long">${LONG}</p></body></html>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });

let browser;
try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (attempt === 99) throw new Error(`server did not start:\n${serverLog}`);
  }
  const pdfBytes = await makePdf();
  const epubBytes = await makeEpub();
  browser = await chromium.launch();
  const shoot = async (page, name) => {
    if (!shotsDir) return;
    await mkdir(shotsDir, { recursive: true });
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
  };

  async function open(kind, { touch = true } = {}) {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: touch, serviceWorkers: 'block' });
    // iPad opens the app over plain HTTP on the LAN, where crypto.randomUUID is absent.
    await context.addInitScript(() => {
      try { Object.defineProperty(window.crypto, 'randomUUID', { value: undefined, configurable: true }); } catch { /* already absent */ }
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.route('**/api/books', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const books = await response.json();
      const epub = { ...books[0], id: '44444444-4444-4444-4444-444444444444', title: 'Touch EPUB', subtitle: '', format: 'epub', asset_id: '66666666-6666-6666-6666-666666666666', storage_key: 'x.epub' };
      return route.fulfill({ response, json: [books[0], epub] });
    });
    await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
    await page.route(/\/api\/books\/66666666-6666-6666-6666-666666666666\/book\.epub/, (route) => route.fulfill({ status: 200, contentType: 'application/epub+zip', body: epubBytes }));
    await page.route(/\/epub-engine\.mjs/, async (route) => {
      const response = await route.fetch();
      const text = await response.text();
      assert.ok(text.includes("this.rendition.on('selected'"), 'the engine hook the test switches off is still there');
      return route.fulfill({ response, body: text.replace("this.rendition.on('selected'", "this.rendition.on('selected-off'") });
    });
    await page.goto(base);
    await page.locator('#adminLogin > summary').click();
    await page.fill('#loginEmail', 'librarian@example.edu.tr');
    await page.fill('#loginPassword', 'demo1234');
    await page.locator('#adminLogin button[type=submit]').click();
    await page.locator('#loginScreen').waitFor({ state: 'hidden' });
    const card = page.locator('.card', { hasText: kind === 'epub' ? 'Touch EPUB' : 'Demo PDF' }).first();
    const button = card.locator('button', { hasText: 'Oku' }).first();
    if (touch) await button.tap(); else await button.click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor();
    else await page.locator('#epubView iframe').first().waitFor();
    await page.waitForTimeout(600);
    return { page, errors, context };
  }
  // a selection made without any mouse event, the way a long press ends up
  const selectPdf = (page) => page.evaluate(() => {
    const span = [...document.querySelectorAll('#textLayer span')].find((item) => item.textContent.includes('short passage'));
    const range = document.createRange();
    range.selectNodeContents(span);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  const selectEpub = (page) => page.evaluate(() => {
    const win = document.querySelector('#epubView iframe').contentWindow;
    const paragraph = win.document.querySelector('p');
    const range = win.document.createRange();
    range.selectNodeContents(paragraph);
    win.getSelection().removeAllRanges();
    win.getSelection().addRange(range);
  });
  const places = (page, inFrame) => page.evaluate((frame) => {
    const host = frame ? document.querySelector('#epubView iframe') : null;
    const range = (host ? host.contentWindow : window).getSelection().getRangeAt(0).getBoundingClientRect();
    const top = host ? host.getBoundingClientRect().top : 0;
    return { selectionBottom: range.bottom + top, barTop: document.querySelector('#hlBar').getBoundingClientRect().top };
  }, inFrame);

  for (const kind of ['pdf', 'epub']) {
    const { page, errors, context } = await open(kind);
    const select = kind === 'pdf' ? selectPdf : selectEpub;
    same(await page.locator('#hlBar').isVisible(), false, `${kind}: no bar before a selection`);
    await select(page);
    await page.locator('#hlBar').waitFor({ state: 'visible', timeout: 4000 });
    check((await page.locator('#hlQuote').innerText()).includes('passage'), `${kind}: the bar holds the selected words`);
    const where = await places(page, kind === 'epub');
    check(where.barTop >= where.selectionBottom + 8, `${kind}: the bar sits below the words: ${JSON.stringify(where)}`);
    await page.locator('#hlCancel').tap();
    await page.waitForTimeout(1200);
    same(await page.locator('#hlBar').isVisible(), false, `${kind}: a cancelled bar stays closed`);
    await select(page);
    await page.locator('#hlBar').waitFor({ state: 'visible', timeout: 4000 });
    await page.locator('#hlAddNote').tap();
    await page.locator('#hlNote').fill('touch note');
    await page.waitForTimeout(1200);
    same(await page.locator('#hlNote').inputValue(), 'touch note', `${kind}: typing a note is not disturbed`);
    await page.locator('#hlSaveNote').tap();
    await page.locator('#hlBar').waitFor({ state: 'hidden' });
    await page.waitForTimeout(1200);
    same(await page.locator('#hlBar').isVisible(), false, `${kind}: saved, and the bar does not come back`);
    same(errors, [], `${kind}: no page errors`);
    if (kind === 'pdf') {
      await select(page);
      await page.locator('#hlBar').waitFor({ state: 'visible', timeout: 4000 });
      await page.locator('#hlSticky').tap();
      await page.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
      await page.locator('#stickyText').fill('touch sticky note');
      await page.locator('#stickySave').tap();
      await page.waitForTimeout(500);
      check(await page.locator('#stickyLayer .sticky-note').count() === 1, 'touch selection bar creates a visible sticky note');
      check((await page.locator('#stickyLayer .sticky-note').innerText()).includes('touch sticky note'), 'touch sticky note text is visible');
      same(errors, [], 'touch sticky flow has no page errors');
    }
    if (kind === 'epub') {
      // a touch laptop used with the mouse: the page does not read the EPUB selection on its own
      await page.evaluate(() => document.querySelector('#epubView iframe').contentWindow.getSelection().removeAllRanges());
      await page.waitForTimeout(800);
      await page.locator('.reader-title').click();
      await selectEpub(page);
      await page.waitForTimeout(1500);
      same(await page.locator('#hlBar').isVisible(), false, 'touch screen, mouse in use: no bar from the page reading the frame');
    }
    await context.close();
  }

  // without a touch screen nothing changes: the PDF bar still waits for the mouse
  {
    const { page, context } = await open('pdf', { touch: false });
    await selectPdf(page);
    await page.waitForTimeout(1500);
    same(await page.locator('#hlBar').isVisible(), false, 'no touch screen: a selection alone does not open the bar');
    await context.close();
  }

  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await browser?.close();
  server.kill();
}
