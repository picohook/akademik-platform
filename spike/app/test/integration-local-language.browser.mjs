import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const pdf = path.join(appDir, 'public/seed/sample.pdf');
const epub = path.join(appDir, 'public/seed/sample.epub');
const port = await new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let log = ''; for (const stream of [server.stdout, server.stderr]) stream.on('data', c => { log += c; });
let browser;
let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
const same = (a, b, m) => { assert.deepEqual(a, b, m); checks += 1; };
async function login(page, email) {
  await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#loginForm');
  const status = await page.evaluate(async (email) => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'demo1234' }) })).status, email);
  assert.equal(status, 200, `login ${email}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(700);
}
async function panel(page) { if (await page.locator('#documentsPage').isVisible()) return; await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('#documentsPage:not([hidden])'); }
async function add(page, file, mode = 'persist') {
  await panel(page);
  await page.locator('#localDocsFile').setInputFiles(file);
  await page.locator('#localDocsMode').selectOption(mode);
  await page.locator('#localDocsOpen').click();
  await page.waitForTimeout(1800);
}
async function composeDraft(page) {
  const line = page.locator('#textLayer span').first();
  await line.click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])');
  await page.locator('#hlAddNote').click();
  await page.locator('#hlNote').fill('Birleşik taslak');
}
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); if (i === 99) throw new Error(log); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  const page = await context.newPage({ viewport: { width: 1440, height: 1000 } });
  const requests = [];
  page.on('request', r => requests.push(r.url()));
  await context.route('https://**', route => route.abort());
  await login(page, 'librarian@example.edu.tr');
  await add(page, pdf, 'persist');
  check((await page.locator('#readerTitle').textContent()).includes('sample.pdf · PDF'), 'local PDF heading has PDF format');
  await page.locator('#textLayer span').first().click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])');
  await page.locator('#hlSave').click();
  await page.waitForTimeout(300);
  await composeDraft(page);
  const title = await page.locator('#readerTitle').textContent();
  const textBefore = await page.locator('#textLayer').innerText();
  const pageBefore = await page.locator('#pageInput').inputValue();
  const countBefore = await page.locator('#noteCount').textContent();
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(300);
  const themeText = (await page.locator('#themeBtn').textContent()).trim();
  check(themeText === 'Appearance', 'reader control switches to English: ' + themeText);
  check((await page.locator('#readerTitle').textContent()) === title, 'local PDF title and format survive EN');
  same(await page.locator('#hlNote').inputValue(), 'Birleşik taslak', 'local PDF draft survives EN');
  same(await page.locator('#textLayer').innerText(), textBefore, 'local PDF text is not translated');
  same(await page.locator('#pageInput').inputValue(), pageBefore, 'local PDF position survives EN');
  same(await page.locator('#noteCount').textContent(), countBefore, 'saved local note remains');
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(250);
  check((await page.locator('#themeBtn').textContent()).trim() === 'Görünüm', 'reader control returns to Turkish');
  same(await page.locator('#hlNote').inputValue(), 'Birleşik taslak', 'local PDF draft survives TR');
  await page.locator('#closeReader').click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(700);
  await panel(page);
  await page.locator('#localDocsList .mini-btn').first().click();
  await page.waitForTimeout(1500);
  check((await page.locator('#readerTitle').textContent()).includes('sample.pdf · PDF'), 'reopened persistent local PDF keeps format');
  check(Number(await page.locator('#noteCount').textContent()) >= 1, 'saved local note remains after reload');
  await page.locator('#closeReader').click();

  await add(page, epub, 'session');
  check((await page.locator('#readerTitle').textContent()).includes('sample.epub · EPUB'), 'local EPUB heading has EPUB format');
  await page.locator('#nextPage').click();
  await page.waitForTimeout(400);
  const frame = page.locator('#epubView iframe').first().contentFrame();
  await frame.locator('body').click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])');
  await page.locator('#hlAddNote').click();
  await page.locator('#hlNote').fill('EPUB taslağı');
  const epubTitle = await page.locator('#readerTitle').textContent();
  const epubText = await frame.locator('body').innerText();
  const epubLabel = await page.locator('#pageLabel').textContent();
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(300);
  check((await page.locator('#themeBtn').textContent()).trim() === 'Appearance', 'EPUB control switches to English');
  same(await page.locator('#readerTitle').textContent(), epubTitle, 'local EPUB title and format survive EN');
  same(await page.locator('#hlNote').inputValue(), 'EPUB taslağı', 'local EPUB draft survives EN');
  same(await frame.locator('body').innerText(), epubText, 'local EPUB text is not translated');
  same(await page.locator('#pageLabel').textContent(), epubLabel, 'local EPUB position survives EN');
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  same(await page.locator('#hlNote').inputValue(), 'EPUB taslağı', 'local EPUB draft survives TR');

  await page.locator('#toggleNotes').click();
  await page.evaluate(() => document.querySelector('#logoutBtn').click());
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === false, { timeout: 15000 });
  check(!(await page.locator('#reader').isVisible()), 'account change closes local reader');
  check(!(await page.locator('#notesPanel').isVisible()), 'account change closes local notes');
  await login(page, 'reader@example.edu.tr');
  await panel(page);
  check(!(await page.locator('#documentsPage').innerText()).includes('sample.pdf'), 'account change hides previous local documents');

  const localApi = [...new Set(requests.filter(u => /\/api\/(upload|books\/[^/]+\/file|annotations|progress|ai|translate|board)/.test(u)))];
  same(localApi, [], 'local PDF/EPUB/note operations made no local data API requests');
  same([...new Set(requests.filter(u => !u.startsWith(base)))], [], 'local operations made no external requests');
  await context.close();

  const off = await browser.newContext();
  const p = await off.newPage();
  await p.route('**/api/config', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ brandName: 'LibEdge', brandTagline: 'spike', mode: 'demo', version: 'test', environment: 'development', localDocumentsEnabled: false }) }));
  await login(p, 'librarian@example.edu.tr');
  check(await p.locator('#localDocsBtn').isHidden(), 'admin/off hides local menu');
  check(await p.locator('#localDataBtn').isVisible(), 'admin/off keeps local backup management');
  await p.locator('#localDataBtn').click();
  await p.waitForSelector('#documentsPage:not([hidden])');
  check(await p.locator('#localDocsOpenArea').isHidden(), 'admin/off blocks local open controls');
  await p.locator('#docBackup summary').click();
  check(await p.locator('#localDocsExport').isVisible(), 'admin/off keeps backup export available');
  await off.close();
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) { console.log(JSON.stringify({ passed: false, checks, error: String(error).slice(0, 1000) }, null, 2)); process.exitCode = 1; }
finally { if (browser) await browser.close(); server.kill(); }



