import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const pdfBytes = await readFile(path.join(appDir, 'public/seed/sample.pdf'));
const epubBytes = await readFile(path.join(appDir, 'public/seed/sample.epub'));
const pdfBook = { id: 'a0000000-0000-4000-8000-000000000001', asset_id: 'b0000000-0000-4000-8000-000000000001',
  title: 'Language PDF', language: 'en', format: 'pdf', allow_copy: true, allow_download: true, allow_print: true,
  publisher: 'Test', metadata: {} };
const epubBook = { id: 'a0000000-0000-4000-8000-000000000002', asset_id: 'b0000000-0000-4000-8000-000000000002',
  title: 'Language EPUB', language: 'en', format: 'epub', allow_copy: true, allow_download: true, allow_print: true,
  publisher: 'Test', metadata: {} };
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let log = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', c => { log += c; });
let browser;
let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
const same = (a, b, m) => { assert.deepEqual(a, b, m); checks += 1; };
const controls = ['#themeBtn', '#toggleNotes', '#moreMenuBtn', '#bookInfoBtn', '#exportBtn', '#citeBook', '#selectionTools', '#rotateBtn', '#fullscreenBtn', '#shortcutsBtn', '#readerLangBtn', '#closeReader', '#hlSave', '#hlAddNote', '#hlSaveNote'];
const turkishControlText = /Görünüm|Notlar|Diğer|Kitap bilgileri|Dışa aktar|Atıf|Seçim araçları|Döndür|Tam ekran|Klavye|Kütüphane|Vurgula|Not ekle|Notu kaydet/;
async function login(page) {
  await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#loginForm');
  const status = await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  assert.equal(status, 200);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(800);
}
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); if (i === 99) throw new Error(log); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.route('**/api/books', route => route.fulfill({ json: [pdfBook, epubBook] }));
  await page.route('**/api/books/*/file', route => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
  await page.route('**/api/books/*/book.epub', route => route.fulfill({ status: 200, contentType: 'application/epub+zip', body: epubBytes }));
  await login(page);
  const pdfCard = page.locator('#grid .card').filter({ hasText: pdfBook.title });
  await pdfCard.locator('.open-btn').click();
  await page.waitForSelector('#pageWrap canvas');
  await page.waitForSelector('#textLayer span');
  check((await page.locator('#readerTitle').textContent()).includes('Language PDF · PDF'), 'PDF heading includes the actual format');
  check((await page.locator('#themeBtn').textContent()).trim() === 'Görünüm', 'TR appearance control starts in Turkish');
  await page.locator('#textLayer span').first().click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])');
  await page.locator('#hlAddNote').click();
  await page.locator('#hlNote').fill('Kullanıcı notu — draft');
  const pageBefore = await page.locator('#pageInput').inputValue();
  const textBefore = await page.locator('#textLayer').innerText();
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(300);
  check((await page.locator('#themeBtn').textContent()).trim() === 'Appearance', 'appearance control switches to English');
  check((await page.locator('#readerLangBtn').textContent()).trim() === 'TR', 'reader language button offers Turkish');
  check((await page.locator('#readerTitle').textContent()).includes('Language PDF · PDF'), 'format stays in the heading after language change');
  same(await page.locator('#hlNote').inputValue(), 'Kullanıcı notu — draft', 'note draft is preserved');
  same(await page.locator('#pageInput').inputValue(), pageBefore, 'PDF position is preserved');
  same(await page.locator('#textLayer').innerText(), textBefore, 'PDF document text is not translated');
  // The side-rail labels ("Bookmarks" is the longest) stay on one line and inside the rail, with some room for wider fonts.
  const rail = await page.evaluate(() => [...document.querySelectorAll('.rail-btn span')].map((span) => {
    const box = span.getBoundingClientRect(); const lineHeight = parseFloat(getComputedStyle(span).lineHeight) || 11;
    return { text: span.textContent, lines: Math.round(box.height / lineHeight), room: Math.round(span.parentElement.getBoundingClientRect().width - 4 - box.width) };
  }));
  check(rail.length === 4 && rail.every((label) => label.lines === 1 && label.room >= 8), 'English rail labels fit on one line with room to spare: ' + JSON.stringify(rail));
  const visibleControls = await page.locator(controls.join(',')).allTextContents();
  check(!visibleControls.some(text => turkishControlText.test(text)), 'visible reader controls are English after toggle: ' + JSON.stringify(visibleControls));
  const aria = await page.locator('#closeReader').getAttribute('aria-label');
  check(aria && !/Kütüphane|dön/.test(aria), 'control aria-label switches to English');
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(250);
  check((await page.locator('#themeBtn').textContent()).trim() === 'Görünüm', 'appearance returns to Turkish');
  same(await page.locator('#hlNote').inputValue(), 'Kullanıcı notu — draft', 'draft survives the return to Turkish');
  await page.locator('#closeReader').click();

  const epubCard = page.locator('#grid .card').filter({ hasText: epubBook.title });
  await epubCard.locator('.open-btn').click();
  await page.waitForSelector('#epubView iframe');
  await page.waitForTimeout(800);
  check((await page.locator('#readerTitle').textContent()).includes('Language EPUB · EPUB'), 'EPUB heading includes the actual format');
  check((await page.locator('#themeBtn').textContent()).trim() === 'Görünüm', 'EPUB controls start in Turkish');
  await page.locator('#nextPage').click();
  await page.waitForTimeout(350);
  const epubTextBefore = await page.locator('#epubView iframe').first().contentFrame().locator('body').innerText();
  const epubLabelBefore = await page.locator('#pageLabel').textContent();
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(300);
  check((await page.locator('#themeBtn').textContent()).trim() === 'Appearance', 'EPUB appearance control switches to English');
  check((await page.locator('#readerTitle').textContent()).includes('Language EPUB · EPUB'), 'EPUB format stays in the heading');
  same(await page.locator('#pageLabel').textContent(), epubLabelBefore, 'EPUB position is preserved');
  same(await page.locator('#epubView iframe').first().contentFrame().locator('body').innerText(), epubTextBefore, 'EPUB document text is not translated');
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) { console.log(JSON.stringify({ passed: false, checks, error: String(error).slice(0, 1000) }, null, 2)); process.exitCode = 1; }
finally { if (browser) await browser.close(); server.kill(); }


