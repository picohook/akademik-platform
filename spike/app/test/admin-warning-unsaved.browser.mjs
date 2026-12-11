// Query-only warning navigation must protect unsaved collection fields.
//
//   PLAYWRIGHT_MODULE=<path> CHROME_PATH=<chrome> node test/admin-warning-unsaved.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  server.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser;
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };
const pathname = (page) => new URL(page.url()).pathname;

try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const dialogs = [];
  let dialogAction = 'dismiss';
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.type());
    if (dialogAction === 'accept') await dialog.accept(); else await dialog.dismiss();
  });
  await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });

  const titleInput = () => page.locator('form.adm-inline-form input[name="title"]');
  const fill = async (value) => {
    await titleInput().fill(value);
    await titleInput().dispatchEvent('input');
  };

  // The warning's All link changes only the query string, while the collection
  // creation form contains unsaved fields. Exercise the actual rendered link.
  await page.goto(base + '/admin/collections?warning=empty-collection', { waitUntil: 'domcontentloaded' });
  await page.locator('#adminNewCollection').click();
  await titleInput().waitFor();
  await fill('Query-only unsaved draft');
  await page.locator('form.adm-inline-form select[name="visibility"]').selectOption('public');
  await page.evaluate(() => { window.__queryGuardMarker = 1; });
  const all = () => page.locator('#adminContent [role="status"] a[data-link]');
  dialogAction = 'dismiss';
  dialogs.length = 0;
  await all().click();
  same(dialogs, ['confirm'], 'query-only All asks once');
  same(new URL(page.url()).search, '?warning=empty-collection', 'stay preserves warning query');
  same(await titleInput().inputValue(), 'Query-only unsaved draft', 'stay preserves input');
  same(await page.locator('form.adm-inline-form select[name="visibility"]').inputValue(), 'public', 'stay preserves selection');
  same(await all().count(), 1, 'stay preserves warning banner');

  dialogAction = 'accept';
  dialogs.length = 0;
  await all().click();
  await page.waitForFunction(() => location.search === '' && !document.querySelector('#adminContent [role="status"] a[data-link]'));
  same(dialogs, ['confirm'], 'leave asks once');
  same(pathname(page), '/admin/collections', 'leave retains pathname');
  same(await titleInput().inputValue(), '', 'accepted query navigation discards draft');
  same(await page.evaluate(() => window.__queryGuardMarker), 1, 'query navigation does not reload');

  // Back to warning, forward to All: both are query-only history entries.
  await page.evaluate(() => history.back());
  await all().waitFor();
  await fill('Forward query draft');
  dialogAction = 'dismiss';
  dialogs.length = 0;
  await page.evaluate(() => history.forward());
  await page.waitForTimeout(500);
  same(dialogs, ['confirm'], 'query-only forward asks once');
  same(new URL(page.url()).search, '?warning=empty-collection', 'dismissed forward restores warning URL');
  same(await titleInput().inputValue(), 'Forward query draft', 'dismissed forward preserves draft');

  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) {
  console.error('FAILED', error.stack);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await new Promise((resolve) => setTimeout(resolve, 200));
}
