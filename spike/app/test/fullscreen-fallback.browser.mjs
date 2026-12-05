import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// When the browser refuses fullscreen (an iPad home-screen app does), the button falls back to focus mode.
// The refusal is simulated in Chromium: this is NOT a test on iPad.
//
//   PLAYWRIGHT_MODULE=<path to playwright> node test/fullscreen-fallback.browser.mjs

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
    browser = await chromium.launch();
  const shoot = async (page, name) => {
    if (!shotsDir) return;
    await mkdir(shotsDir, { recursive: true });
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
  };

  async function open(refuse) {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, serviceWorkers: 'block' });
    if (refuse) await context.addInitScript((mode) => {
      if (mode === 'missing') Element.prototype.requestFullscreen = undefined;
      else Element.prototype.requestFullscreen = () => Promise.reject(new TypeError('refused'));
    }, refuse);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
    await page.goto(base);
    await page.locator('#adminLogin > summary').click();
    await page.fill('#loginEmail', 'librarian@example.edu.tr');
    await page.fill('#loginPassword', 'demo1234');
    await page.locator('#adminLogin button[type=submit]').click();
    await page.locator('#loginScreen').waitFor({ state: 'hidden' });
    await page.locator('.card', { hasText: 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    await page.locator('#textLayer span').first().waitFor();
    return { page, errors, context };
  }
  const press = async (page) => {
    await page.evaluate(() => { document.getElementById('fullscreenBtn').closest('details').open = true; });
    await page.locator('#fullscreenBtn').click();
    await page.waitForTimeout(400);
  };
  const focused = (page) => page.evaluate(() => document.getElementById('reader').classList.contains('reading-focus'));

  for (const refuse of ['rejects', 'missing']) {
    const { page, errors, context } = await open(refuse);
    await press(page);
    same(await focused(page), true, `${refuse}: focus mode takes over`);
    same(await page.locator('.reader-top').isVisible(), false, `${refuse}: the top bar is hidden`);
    same(await page.locator('#readerFooter').isVisible(), false, `${refuse}: the footer is hidden`);
    await page.locator('#leaveFocus').click();
    same(await focused(page), false, `${refuse}: and can be left`);
    same(await page.locator('.reader-top').isVisible(), true, `${refuse}: with the bar back`);
    same(errors, [], `${refuse}: no page errors`);
    await context.close();
  }
  {
    const { page, context } = await open('');
    await press(page);
    same(await page.evaluate(() => document.fullscreenElement?.id), 'reader', 'a browser that allows fullscreen still gets it');
    same(await focused(page), false, 'without focus mode');
    await context.close();
  }

  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await browser?.close();
  server.kill();
}
