// Browser back/forward with an unsaved admin form: dismissing the question keeps the same form
// and values; accepting it navigates; a successful save clears the warning.
//
//   PLAYWRIGHT_MODULE=<path> CHROME_PATH=<chrome> node test/admin-form-history.browser.mjs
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
  // The create form opens from the "Koleksiyon oluştur" button; a page that is already open keeps it open.
  const openForm = async () => {
    await page.waitForSelector('#adminNewCollection');
    if (!(await page.locator('form.adm-inline-form').count())) await page.locator('#adminNewCollection').click();
  };
  const fill = async (value) => {
    await titleInput().fill(value);
    await titleInput().dispatchEvent('input');
  };

  // Back, dismissed: the same form and value stay.
  await page.goto(base + '/admin/works', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Eserler');
  await page.locator('[data-admin-nav="/admin/collections"]').click();
  await openForm();
  await page.waitForSelector('form.adm-inline-form input[name="title"]');
  await fill('Geri iptal');
  dialogAction = 'dismiss';
  dialogs.length = 0;
  await page.evaluate(() => history.back());
  await page.waitForTimeout(700);
  same(dialogs, ['confirm'], 'back with unsaved values asks once');
  same(pathname(page), '/admin/collections', 'dismissing back keeps the page');
  same(await titleInput().inputValue(), 'Geri iptal', 'dismissing back keeps the value');

  // Back, accepted: navigation happens.
  dialogAction = 'accept';
  dialogs.length = 0;
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Eserler', { timeout: 10000 });
  same(pathname(page), '/admin/works', 'accepting back navigates');
  same(dialogs, ['confirm'], 'accepted back asked once');

  // Forward, dismissed: form and value stay on the collection page.
  await page.locator('[data-admin-nav="/admin/collections"]').click();
  await openForm();
  await page.waitForSelector('form.adm-inline-form input[name="title"]');
  await page.locator('[data-admin-nav="/admin/works"]').click();
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Eserler');
  await page.evaluate(() => history.back());
  await openForm();
  await page.waitForSelector('form.adm-inline-form input[name="title"]');
  await fill('İleri iptal');
  dialogAction = 'dismiss';
  dialogs.length = 0;
  await page.evaluate(() => history.forward());
  await page.waitForTimeout(700);
  same(dialogs, ['confirm'], 'forward with unsaved values asks once');
  same(pathname(page), '/admin/collections', 'dismissing forward keeps the form');
  same(await titleInput().inputValue(), 'İleri iptal', 'dismissing forward keeps the value');

  // Forward, accepted (a fresh SPA history: collections -> works -> back).
  dialogAction = 'accept';
  await page.goto(base + '/admin/collections', { waitUntil: 'domcontentloaded' });
  dialogAction = 'dismiss';
  await openForm();
  await page.waitForSelector('form.adm-inline-form input[name="title"]');
  await page.locator('[data-admin-nav="/admin/works"]').click();
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Eserler');
  await page.evaluate(() => history.back());
  await openForm();
  await page.waitForSelector('form.adm-inline-form input[name="title"]');
  await fill('İleri kabul');
  dialogAction = 'accept';
  dialogs.length = 0;
  await page.evaluate(() => history.forward());
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Eserler', { timeout: 10000 });
  same(pathname(page), '/admin/works', 'accepting forward navigates');
  same(dialogs, ['confirm'], 'accepted forward asked once');

  // A successful save clears the warning: back leaves without a question.
  await page.locator('[data-admin-nav="/admin/collections"]').click();
  await openForm();
  await page.waitForSelector('form.adm-inline-form input[name="title"]');
  const name = `Kaydedilen ${Date.now()}`;
  await fill(name);
  await page.locator('form.adm-inline-form button[type="submit"]').click();
  await page.waitForFunction((value) => document.querySelector('#adminContent')?.innerText.includes(value), name, { timeout: 15000 });
  dialogAction = 'dismiss';
  dialogs.length = 0;
  await page.evaluate(() => history.back());
  await page.waitForTimeout(900);
  same(dialogs, [], 'after a successful save back does not warn');
  check(pathname(page) !== '/admin/collections', 'after a successful save back navigates');

  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) {
  console.error('FAILED', error.stack);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await new Promise((resolve) => setTimeout(resolve, 200));
}

