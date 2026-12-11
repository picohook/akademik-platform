import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { openAccountMenu } from './helpers/account-menu.mjs';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const samplePdf = path.join(appDir, 'public/seed/sample.pdf');
const sampleEpub = path.join(appDir, 'public/seed/sample.epub');
const temp = path.join(appDir, 'tmp', `local-docs-browser-${process.pid}`);
await mkdir(temp, { recursive: true });
const sessionPdf = path.join(temp, 'session-only.pdf');
await copyFile(samplePdf, sessionPdf);
const externalEpub = path.join(temp, 'external-resource.epub');
{
  const zip = await JSZip.loadAsync(await readFile(sampleEpub));
  const chapter = await zip.file('OEBPS/ch1.xhtml').async('string');
  zip.file('OEBPS/ch1.xhtml', chapter
    .replace('</head>', '<link rel="stylesheet" href="https://example.com/tracker.css" /></head>')
    .replace('</body>', '<img src="https://example.com/tracker.png" alt="external" /><img src="http://example.com/insecure.png" alt="external-http" /></body>'));
  await writeFile(externalEpub, await zip.generateAsync({ type: 'nodebuffer' }));
}
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let serverLog = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', c => { serverLog += c; });
let browser;
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };
async function login(page, email) {
  await page.goto(base + '/?lang=en', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#loginForm');
  const status = await page.evaluate(async (email) => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'demo1234' }) })).status, email);
  assert.equal(status, 200, `login ${email}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(600);
}
async function logout(page) {
  await openAccountMenu(page);
  await page.locator('#logoutBtn').click();
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === false, { timeout: 15000 });
}
async function panel(page) { if (await page.locator('#documentsPage').isVisible()) return; await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('#documentsPage:not([hidden])'); }
async function addFile(page, file, mode = 'persist') {
  await panel(page);
  await page.locator('#localDocsFile').setInputFiles(file);
  await page.locator('#localDocsMode').selectOption(mode);
  await page.locator('#localDocsOpen').click();
  await page.waitForTimeout(2000);
}
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); if (i === 99) throw new Error(serverLog); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  const page = await context.newPage({ viewport: { width: 1280, height: 900 } });
  const requests = [];
  page.on('request', r => requests.push(r.url()));
  await context.route('https://**', route => route.abort());
  await login(page, 'librarian@example.edu.tr');
  const label = await page.locator('#localDocsBtn').textContent();
  same(label.trim(), 'My documents', 'local menu is translated');
  await panel(page);
  check((await page.locator('#documentsTitle').textContent()).includes('My documents'), 'local documents heading is translated');
  check((await page.locator('#localDocsOpenArea').innerText()).includes('Pick file'), 'local open controls are translated');
  await addFile(page, samplePdf, 'persist');
  check(await page.locator('#reader').isVisible(), 'PDF reader opened');
  check(await page.locator('#pageWrap canvas').count() > 0, 'PDF rendered a canvas');
  // A real selection creates a local note.
  await page.waitForSelector('#textLayer span', { timeout: 15000 });
  const line = page.locator('#textLayer span').first();
  await line.click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])', { timeout: 10000 });
  await page.locator('#hlSave').click();
  await page.waitForTimeout(700);
  const noteCount = await page.locator('#noteCount').textContent();
  check(Number(noteCount) >= 1, 'a local note was created from a real selection: ' + noteCount);
  await page.locator('#closeReader').click();
  await page.waitForTimeout(300);
  await panel(page);
  const rowText = (await page.locator('#localDocsList').innerText()).replace(/\s+/g, ' ');
  check(rowText.includes('sample.pdf'), 'persistent PDF is listed');
  await page.locator('#localDocsList .mini-btn').first().click();
  await page.waitForTimeout(1500);
  check(await page.locator('#reader').isVisible(), 'persistent PDF reopens');
  await page.locator('#closeReader').click();

  // Session-only file must not survive a reload.
  await addFile(page, sessionPdf, 'session');
  await page.locator('#closeReader').click();
  await page.waitForTimeout(200);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(600);
  await panel(page);
  const afterReload = (await page.locator('#documentsPage').innerText()).replace(/\s+/g, ' ');
  check(afterReload.includes('sample.pdf'), 'persistent PDF survives reload');
  check(!afterReload.includes('session-only.pdf'), 'session-only PDF does not survive reload');

  // EPUB opens in the real engine.
  await addFile(page, sampleEpub, 'session');
  check(await page.locator('#reader').isVisible(), 'EPUB reader opened');
  await page.waitForTimeout(1500);
  check(await page.locator('#epubView iframe').count() > 0, 'EPUB rendered an iframe');
  await page.locator('#closeReader').click();

  // A local EPUB with an external image must not contact that address.
  await addFile(page, externalEpub, 'session');
  check(await page.locator('#reader').isVisible(), 'external-resource EPUB opened');
  await page.waitForTimeout(1000);
  const externalEpubRequests = requests.filter(url => !url.startsWith(base));
  same(externalEpubRequests, [], 'local EPUB made no external resource requests');
  await page.locator('#toggleNotes').click();
  check(await page.locator('#notesPanel').isVisible(), 'notes panel is open before account change');

  // Account change must close the open document and notes panel.
  await page.evaluate(() => document.querySelector('#logoutBtn').click());
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === false, { timeout: 15000 });
  check(!(await page.locator('#reader').isVisible()), 'account change closes the open reader');
  check(!(await page.locator('#notesPanel').isVisible()), 'account change closes the notes panel');
  await login(page, 'reader@example.edu.tr');
  await panel(page);
  const otherUserRows = (await page.locator('#documentsPage').innerText()).replace(/\s+/g, ' ');
  check(!otherUserRows.includes('sample.pdf'), 'another user does not see the first user’s document');

  const localDataRequests = [...new Set(requests.filter(u => /\/api\/(upload|books\/[^/]+\/file|annotations|progress|ai|translate|board)/.test(u)))];
  same(localDataRequests, [], 'no local document/note API requests left the browser');
  same([...new Set(requests.filter(url => !url.startsWith(base)))], [], 'no external address was contacted during local operations');
  await context.close();

  // A failed config read is fail-closed for the menu, while local data management stays.
  const off = await browser.newContext();
  const offPage = await off.newPage();
  await offPage.route('**/api/config', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ brandName: 'LibEdge', brandTagline: 'spike', mode: 'demo', version: 'test', environment: 'development', localDocumentsEnabled: false }) }));
  await login(offPage, 'librarian@example.edu.tr');
  check(await offPage.locator('#localDocsBtn').isHidden(), 'setting off hides the menu');
  check(await offPage.locator('#localDataBtn').isVisible(), 'setting off keeps local data management');
  await offPage.locator('#localDataBtn').click();
  await offPage.waitForSelector('#documentsPage:not([hidden])');
  check(await offPage.locator('#localDocsOpenArea').isHidden(), 'setting off blocks direct open controls');
  await off.close();
  // Offline config: cached-on allows local area; a first load with no cache is fail-closed.
  async function offline(cached) {
    const c = await browser.newContext();
    const p = await c.newPage();
    await p.route('**/api/config', route => route.abort('failed'));
    if (cached !== null) await p.addInitScript(({ value }) => localStorage.setItem('localDocsEnabled', value), { value: String(cached) });
    await login(p, 'librarian@example.edu.tr');
    const menuVisible = await p.locator('#localDocsBtn').isVisible();
    const manageVisible = await p.locator('#localDataBtn').isVisible();
    await c.close();
    return { menuVisible, manageVisible };
  }
  const offlineCached = await offline(true);
  check(offlineCached.menuVisible, 'cached-on setting keeps the local menu available offline');
  const offlineUnknown = await offline(null);
  check(!offlineUnknown.menuVisible && offlineUnknown.manageVisible, 'unknown offline setting is fail-closed but keeps local data management');
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
  await new Promise(r => setTimeout(r, 200));
}











