// A local PDF/EPUB is read from the device. Opening it, closing/reopening it and reloading
// must not call server content APIs (including the OCR manifest), and no request may carry
// the local document id. The folder is a real handle (OPFS) handed to the page by a stub
// picker, so the test does not need the native dialog.
//
//   PLAYWRIGHT_MODULE=<path> CHROME_PATH=<chrome> node test/local-documents-network.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const temp = path.join(appDir, 'tmp', `local-network-${process.pid}`);
const source = path.join(temp, 'Kitaplar');
await mkdir(source, { recursive: true });
await copyFile(path.join(appDir, 'public/seed/sample.pdf'), path.join(source, 'makale.pdf'));
await copyFile(path.join(appDir, 'public/seed/sample.epub'), path.join(source, 'kitap.epub'));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  server.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser;
let checks = 0;
let failed = false;
const results = [];
const check = (value, label) => { results.push(`${value ? 'PASS' : 'FAIL'} ${label}`); if (value) checks += 1; else failed = true; };
const CONTENT_API = /^\/api\/(ocr|books|annotations|progress|files?|works|collections|assets|download|tickets|catalog|reader)/;
const requests = [];
const allRequests = [];
const interesting = () => requests.filter((url) => {
  const parsed = new URL(url);
  return parsed.pathname.startsWith('/api/') || /local(%3A|:)/i.test(url);
});
const contentRequests = () => requests.filter((url) => CONTENT_API.test(new URL(url).pathname));

async function openRow(page, name) {
  await page.locator('#localDocsList tr', { hasText: name }).locator('button', { hasText: 'Aç' }).click();
  await page.waitForSelector('#reader:not([hidden])', { timeout: 30000 });
  if (name.endsWith('.pdf')) {
    await page.waitForSelector('#textLayer span', { timeout: 30000 });
    await page.waitForTimeout(1000);
  } else {
    await page.locator('#epubView iframe').first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(1200);
  }
}
async function closeReader(page) {
  await page.locator('#closeReader').click();
  await page.waitForFunction(() => document.querySelector('#reader')?.hidden === true, { timeout: 10000 });
  await page.waitForTimeout(300);
}

try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  await context.addInitScript(() => {
    window.showDirectoryPicker = async () => {
      if (!window.__opfsDir) throw new DOMException('no directory', 'AbortError');
      return window.__opfsDir;
    };
  });
  const page = await context.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('request', (request) => { if (request.url().startsWith(base)) { requests.push(request.url()); allRequests.push(request.url()); } });
  page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'reader@example.edu.tr', password: 'demo1234' }) })).status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  const pdf64 = (await readFile(path.join(appDir, 'public/seed/sample.pdf'))).toString('base64');
  const epub64 = (await readFile(path.join(appDir, 'public/seed/sample.epub'))).toString('base64');
  await page.evaluate(async ({ pdf, epub }) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('Kitaplar', { create: true });
    const write = async (name, base64) => {
      const handle = await dir.getFileHandle(name, { create: true });
      const stream = await handle.createWritable();
      await stream.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
      await stream.close();
    };
    await write('makale.pdf', pdf);
    await write('kitap.epub', epub);
    window.__opfsDir = dir;
  }, { pdf: pdf64, epub: epub64 });
  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.waitForTimeout(800);
  await page.evaluate(async () => { window.__opfsDir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Kitaplar'); });
  await page.locator('#docLinkFolder').click();
  await page.waitForTimeout(1500);
  check((await page.locator('#localDocsList').innerText()).includes('makale.pdf'), 'the local PDF is listed');

  requests.length = 0;
  await openRow(page, 'makale.pdf');
  check(contentRequests().length === 0, 'opening a local PDF calls no content API: ' + JSON.stringify(contentRequests()));
  await closeReader(page);
  await openRow(page, 'makale.pdf');
  check(contentRequests().length === 0, 'reopening a local PDF calls no content API: ' + JSON.stringify(contentRequests()));
  await closeReader(page);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.waitForTimeout(1000);
  requests.length = 0;
  await openRow(page, 'makale.pdf');
  check(contentRequests().length === 0, 'F5 + local PDF open calls no content API: ' + JSON.stringify(contentRequests()));
  await closeReader(page);

  requests.length = 0;
  await openRow(page, 'kitap.epub');
  check(contentRequests().length === 0, 'opening a local EPUB calls no content API: ' + JSON.stringify(contentRequests()));
  await closeReader(page);
  await openRow(page, 'kitap.epub');
  check(contentRequests().length === 0, 'reopening a local EPUB calls no content API: ' + JSON.stringify(contentRequests()));
  await closeReader(page);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.waitForTimeout(1000);
  requests.length = 0;
  await openRow(page, 'kitap.epub');
  check(contentRequests().length === 0, 'F5 + local EPUB open calls no content API: ' + JSON.stringify(contentRequests()));
  await closeReader(page);

  check(requests.every((url) => !/\/api\/ocr/i.test(url)), 'no /api/ocr request in the whole local flow');
  check(allRequests.every((url) => !/local(%3A|:)/i.test(url)), 'no request carries a local document id: ' + JSON.stringify(allRequests.filter((url) => /local(%3A|:)/i.test(url))));
  const leftover = interesting().filter((url) => !/\/api\/(me|config|health)$/i.test(new URL(url).pathname));
  if (leftover.length) console.log('OTHER API', leftover);
  console.log(results.join('\n'));
  console.log(JSON.stringify({ passed: !failed, checks }, null, 2));
  process.exitCode = failed ? 1 : 0;
} catch (error) {
  console.error('FAILED', error.stack || error.message);
  console.log(results.join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await new Promise((r) => setTimeout(r, 200));
  await rm(temp, { recursive: true, force: true }).catch(() => {});
}


