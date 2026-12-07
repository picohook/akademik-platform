// A book deleted in the library must be gone from the administration lists when the panel is
// opened again (the panel keeps its lists between visits, so they used to go stale).
//
//   PLAYWRIGHT_MODULE=<path> node test/admin-stale-works.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const port = await new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
// The demo server removes the deleted book's file from disk; keep the seed files for the other tests.
const seedDir = path.join(appDir, 'public/seed');
const seedFiles = fs.readdirSync(seedDir).filter((name) => fs.statSync(path.join(seedDir, name)).isFile()).map((name) => [name, fs.readFileSync(path.join(seedDir, name))]);
let browser; let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };
const titles = (page) => page.locator('#adminPanel .adm-row-title, .adm-table .adm-row-title').allTextContents();
const spaGo = (page, href) => page.evaluate((to) => { const a = document.createElement('a'); a.href = to; a.setAttribute('data-link', ''); a.textContent = 'go'; document.body.appendChild(a); a.click(); a.remove(); }, href);

try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const page = await (await browser.newContext()).newPage();
  await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
  const status = await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  assert.equal(status, 200, 'login');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });

  await spaGo(page, '/admin/works');
  await page.locator('.adm-table .adm-row-title').first().waitFor({ timeout: 15000 });
  const before = await titles(page);
  check(before.length >= 1, 'the works list shows the demo titles: ' + before.join(' | '));

  // leave the panel for the library, delete the first book there (what the edit dialog does)
  await spaGo(page, '/');
  await page.waitForFunction(() => document.querySelector('#adminRoot, .adm-root')?.hidden !== false || !document.body.classList.contains('admin-mode'), { timeout: 10000 });
  check(!(await page.evaluate(() => document.body.classList.contains('admin-mode'))), 'the library is showing');
  const books = await page.evaluate(async () => (await (await fetch('/api/books')).json()));
  const victim = books.find((book) => book.title === before[0]) || books[0];
  const csrf = await page.evaluate(() => document.cookie.split('; ').find((c) => c.startsWith('akademik_csrf='))?.split('=')[1] || '');
  const del = await page.evaluate(async ({ id, csrf }) => (await fetch('/api/books/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'x-csrf-token': csrf } })).status, { id: victim.id, csrf });
  same(del, 200, 'the book is deleted');

  await spaGo(page, '/admin/works');
  await page.waitForFunction((title) => ![...document.querySelectorAll('.adm-table .adm-row-title')].some((node) => node.textContent === title), victim.title, { timeout: 10000 });
  const after = await titles(page);
  check(!after.includes(victim.title), 'the deleted title is gone from the works list when the panel is opened again');
  same(after.length, before.length - 1, 'every other work is still listed');
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  for (const [name, bytes] of seedFiles) fs.writeFileSync(path.join(seedDir, name), bytes);
}
