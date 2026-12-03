import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// Safari 17 compatibility for PDF.js: remove the newer platform APIs before
// the app loads, open the shipped demo PDF, then exercise PDF.js's data mode
// (the same getDocument call used by the offline blob path).
//
// This does not emulate iPadOS; it proves the page's polyfill path. The worker
// entry point is covered separately by pdfjs-compat.test.mjs because
// addInitScript does not run inside a worker.
//
//   PLAYWRIGHT_MODULE=<playwright> node test/pdfjs-safari17-compat.browser.mjs

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const appDir = fileURLToPath(new URL('../', import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser;
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };

async function makePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('Offline/data mode PDF.', { x: 50, y: 700, size: 16, font });
  return Buffer.from(await pdf.save()).toString('base64');
}

try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ }
    if (i === 99) throw new Error('server did not start');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const dataPdf = await makePdf();
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  await context.addInitScript(() => {
    window.__pdfjsCompatProbe = {};
    try { delete URL.parse; window.__pdfjsCompatProbe.urlParse = typeof URL.parse; } catch (error) { window.__pdfjsCompatProbe.urlParseError = String(error); }
    try { delete Promise.withResolvers; window.__pdfjsCompatProbe.withResolvers = typeof Promise.withResolvers; } catch (error) { window.__pdfjsCompatProbe.withResolversError = String(error); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });

  const probe = await page.evaluate(() => window.__pdfjsCompatProbe);
  check(probe.urlParse === 'undefined' && probe.withResolvers === 'undefined', 'the page started with both APIs deleted: ' + JSON.stringify(probe));
  check(await page.evaluate(() => typeof URL.parse === 'function' && typeof Promise.withResolvers === 'function'), 'the app restored both compatibility APIs before PDF.js');

  await page.locator('.card', { hasText: 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#textLayer span').first().waitFor({ timeout: 30000 });
  check(await page.locator('#textLayer span').count() > 0, 'the demo PDF rendered a text layer');
  check(!(await page.locator('#toast').textContent() || '').includes('PDF yüklenemedi'), 'no PDF load error toast');
  check(await page.locator('#pageInput').inputValue() === '1', 'the reader is on page 1');
  check(errors.length === 0, 'no page errors: ' + errors.join(' | '));

  // The same PDF.js getDocument({data}) path the offline blob uses; it must
  // not need URL.parse inside the page.
  const dataMode = await page.evaluate(async (base64) => {
    const pdfjs = await import('/vendor/pdfjs/pdf.mjs');
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const task = pdfjs.getDocument({
      data: bytes,
      cMapUrl: '/vendor/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
      isEvalSupported: false,
    });
    const doc = await task.promise;
    const pages = doc.numPages;
    await doc.destroy();
    return pages;
  }, dataPdf);
  check(dataMode === 1, 'the data/offline-blob getDocument path loaded the PDF');

  const fakeWorkerHandler = await page.evaluate(async () => {
    const wrapper = await import('/vendor/pdfjs/pdf.worker.compat.mjs');
    return typeof wrapper.WorkerMessageHandler;
  });
  check(fakeWorkerHandler === 'function', 'the worker wrapper re-exports WorkerMessageHandler for _setupFakeWorkerGlobal');

  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
