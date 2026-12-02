// Catalog + local EPUB translation UI. Demo server; provider mocked; no real Gemma call.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  server.on('error', reject);
});
const phrase = 'An EPUB passage for translation.';
async function makeEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">translation-epub</dc:identifier><dc:title>Translation EPUB</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
  zip.file('OEBPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><nav epub:type="toc" xmlns:epub="http://www.idpf.org/2007/ops"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>');
  zip.file('OEBPS/c1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>One</title></head><body><p id="short">${phrase}</p></body></html>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser; let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error('server did not start');
  }
  const epubBytes = await makeEpub();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let calls = 0;
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    return route.fulfill({ response, json: { ...config, translationEnabled: true, translationProvider: 'Cloudflare Workers AI', localDocumentsEnabled: true } });
  });
  await page.route('**/api/translation', async (route) => {
    calls += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ translation: 'EPUB çevirisi', sourceLang: 'en', targetLang: 'tr' }) });
  });
  await page.route('**/api/books', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const books = await response.json();
    const epub = {
      ...books[0], id: '77777777-7777-4777-8777-777777777777', title: 'Translation EPUB',
      format: 'epub', asset_id: '66666666-6666-4666-8666-666666666666', storage_key: 'seed/translation.epub',
      page_count: null, work_title: 'Translation EPUB', language: 'en',
    };
    return route.fulfill({ response, json: [books[0], epub] });
  });
  await page.route(/\/api\/books\/66666666-6666-4666-8666-666666666666\/book\.epub/, (route) => route.fulfill({ status: 200, contentType: 'application/epub+zip', body: epubBytes }));
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  // Catalog EPUB.
  const card = page.locator('.card', { hasText: 'Translation EPUB' }).first();
  await card.locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#epubView iframe').first().waitFor();
  const frame = page.frameLocator('#epubView iframe');
  await frame.locator('#short').click({ clickCount: 3, delay: 50 });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  await page.locator('#hlTranslate').click();
  check((await page.locator('#translationSourceLang').inputValue()) === 'en', 'EPUB starts source EN');
  check((await page.locator('#translationTargetLang').inputValue()) === 'tr', 'EPUB starts target TR');
  await page.locator('#translationSourceLang').selectOption('tr');
  check((await page.locator('#translationTargetLang').inputValue()) === 'en', 'EPUB source TR pairs with target EN');
  await page.locator('#translationTargetLang').selectOption('tr');
  check((await page.locator('#translationSourceLang').inputValue()) === 'en', 'EPUB target TR flips source to EN');
  check(calls === 0, 'EPUB language changes make no provider request');
  await page.locator('#translationSubmit').click();
  await page.locator('#translationResultWrap').waitFor({ state: 'visible' });
  check((await page.locator('#translationResult').innerText()) === 'EPUB çevirisi', 'catalog EPUB translation result');
  check(calls === 1, 'catalog EPUB one provider call');
  await page.locator('#translationClose').click();
  // Local EPUB with explicit consent.
  await page.goto(`${base}/documents`);
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.locator('#localDocsFile').setInputFiles({ name: 'local.epub', mimeType: 'application/epub+zip', buffer: epubBytes });
  await page.locator('#localDocsOpen').click();
  await page.locator('#epubView iframe').first().waitFor();
  const localFrame = page.frameLocator('#epubView iframe');
  await localFrame.locator('#short').click({ clickCount: 3, delay: 50 });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  const localApiPaths = [];
  const recordLocalApi = (request) => {
    const url = new URL(request.url());
    if (url.origin === base && url.pathname.startsWith('/api/')) localApiPaths.push(url.pathname);
  };
  page.on('request', recordLocalApi);
  await page.locator('#hlTranslate').click();
  await page.locator('#translationModal').waitFor({ state: 'visible' });
  check(await page.locator('#translationConsent').isVisible(), 'local EPUB consent shown');
  const before = calls;
  check(await page.locator('#translationSubmit').isDisabled(), 'local EPUB submit disabled before consent');
  check(calls === before, 'no EPUB request before consent');
  await page.locator('#translationConsentCheck').check();
  await page.locator('#translationTargetLang').selectOption('en');
  check(await page.locator('#translationConsentCheck').isChecked() === false, 'EPUB language change clears local consent');
  check(await page.locator('#translationSubmit').isDisabled(), 'EPUB language change requires consent again');
  check(calls === before, 'EPUB language change makes no request');
  await page.locator('#translationTargetLang').selectOption('tr');
  await page.locator('#translationConsentCheck').check();
  await page.locator('#translationSubmit').click();
  await page.locator('#translationResultWrap').waitFor({ state: 'visible' });
  check(calls === before + 1, 'local EPUB sends only after consent');
  check(localApiPaths.every((path) => path === '/api/translation'), 'local EPUB sends only /api/translation');
  page.off('request', recordLocalApi);
  check((await page.locator('#translationResult').innerText()) === 'EPUB çevirisi', 'local EPUB translation result');
  // A new selection invalidates the prior consent.
  await page.locator('#translationClose').click();
  await localFrame.locator('#short').dblclick({ position: { x: 4, y: 4 } });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  await page.locator('#hlTranslate').click();
  await page.locator('#translationModal').waitFor({ state: 'visible' });
  check(await page.locator('#translationConsentCheck').isChecked() === false, 'new selection clears prior consent');
  check(await page.locator('#translationSubmit').isDisabled(), 'new selection requires consent again');
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  if (browser) await browser.close();
  server.kill();
}


