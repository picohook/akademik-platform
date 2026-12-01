import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const pdf = path.join(appDir, 'public/seed/sample.pdf');
const epub = path.join(appDir, 'public/seed/sample.epub');
const tmp = path.join(appDir, 'tmp', `local-docs-backup-${process.pid}`);
await mkdir(tmp, { recursive: true });
const port = await new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let log = ''; for (const s of [server.stdout, server.stderr]) s.on('data', c => { log += c; });
let browser;
let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
async function waitServer() { for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); } throw new Error(log); }
async function login(page) {
  await page.goto(base + '/?lang=en', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#loginForm');
  const status = await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  if (status !== 200) throw new Error('login ' + status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(600);
}
async function panel(page) { if (await page.locator('#documentsPage').isVisible()) return; await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('#documentsPage:not([hidden])'); }
async function wipe(page) {
  await page.evaluate(async () => { await new Promise((resolve, reject) => { const request = indexedDB.deleteDatabase('libread-local-documents'); request.onsuccess = resolve; request.onerror = () => reject(request.error); }); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
}
async function exportBackup(page, includeFiles, name) {
  await panel(page);
  if (!(await page.locator('#docBackup').evaluate((node) => node.open))) await page.locator('#docBackup summary').click();
  const checkbox = page.locator('#localDocsIncludeFiles');
  if (includeFiles) await checkbox.check(); else await checkbox.uncheck();
  const download = page.waitForEvent('download');
  await page.locator('#localDocsExport').click();
  const file = path.join(tmp, name);
  await (await download).saveAs(file);
  return file;
}
try {
  await waitServer();
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await login(page);
  await panel(page);
  await page.locator('#localDocsFile').setInputFiles(pdf);
  await page.locator('#localDocsMode').selectOption('persist');
  await page.locator('#localDocsOpen').click();
  await page.waitForTimeout(1600);
  if (await page.locator('#reader').isVisible()) await page.locator('#closeReader').click();
  await page.waitForTimeout(300);
  const withFiles = await exportBackup(page, true, 'with-files.json');
  const noFiles = await exportBackup(page, false, 'no-files.json');
  check(fs.statSync(withFiles).size > fs.statSync(noFiles).size, 'backup with files is larger than metadata-only backup');

  await wipe(page); await panel(page);
  await page.locator('#localDocsImport').setInputFiles(withFiles);
  await page.waitForTimeout(700);
  const withRows = (await page.locator('#localDocsList').innerText()).replace(/\s+/g, ' ');
  check(withRows.includes('sample.pdf'), 'backup with files restores a document');
  await page.locator('#localDocsList .mini-btn').first().click();
  await page.waitForTimeout(1400);
  check(await page.locator('#reader').isVisible(), 'restored document opens after re-import');
  if (await page.locator('#reader').isVisible()) await page.locator('#closeReader').click();

  await wipe(page); await panel(page);
  await page.locator('#localDocsImport').setInputFiles(noFiles);
  await page.waitForTimeout(700);
  const noRows = (await page.locator('#localDocsList').innerText()).replace(/\s+/g, ' ');
  check(noRows.includes('Re-link'), 'metadata-only restore asks for a file');
  let chooser = page.waitForEvent('filechooser');
  await page.locator('#localDocsList button', { hasText: 'Re-link' }).first().click();
  await (await chooser).setFiles(epub);
  
  await page.waitForTimeout(400);
  check((await page.locator('#localDocsError').textContent()).includes('old notes were not applied'), 'a different file is rejected');
  check(!(await page.locator('#reader').isVisible()), 'wrong file does not open a reader');
  chooser = page.waitForEvent('filechooser');
  await page.locator('#localDocsList button', { hasText: 'Re-link' }).first().click();
  await (await chooser).setFiles(pdf);
  await page.waitForTimeout(1400);
  check(await page.locator('#reader').isVisible(), 'correct file re-links and opens');

  // Quota/write failure: no success claim and no stored record.
  await wipe(page); await panel(page);
  await page.evaluate(() => { IDBObjectStore.prototype.put = function () { throw new DOMException('quota', 'QuotaExceededError'); }; });
  await page.locator('#localDocsMode').selectOption('persist');
  await page.locator('#localDocsFile').setInputFiles(epub);
  await page.locator('#localDocsOpen').click();
  await page.waitForTimeout(700);
  check((await page.locator('#localDocsError').textContent()).includes('storage'), 'quota failure is explained');
  check(!(await page.locator('#documentsPage').innerText()).includes('sample.epub'), 'failed write is not reported as saved');
  const localApi = [...new Set(requests.filter(url => /\/api\/(upload|books\/[^/]+\/file|annotations|progress|ai|translate|board)/.test(url)))];
  check(localApi.length === 0, 'backup/re-link/quota operations do not call local-data APIs');
  await context.close();
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
}











