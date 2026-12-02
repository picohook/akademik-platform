// Addresses, authorization, session expiry and unsaved forms in the full-page areas.
//
//   PLAYWRIGHT_MODULE=<path> CHROME_PATH=<chrome> node test/admin-navigation.browser.mjs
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

async function login(page, email) {
  await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
  const status = await page.evaluate(async ({ email }) => (await fetch('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'demo1234' }),
  })).status, { email });
  assert.equal(status, 200, `login ${email}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(300);
}

try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });

  // ---- addresses: direct, reload, back/forward -------------------------------------
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));
  await login(page, 'librarian@example.edu.tr');
  const workId = await page.evaluate(async () => (await (await fetch('/api/admin/workspace')).json()).works[0].id);
  await page.goto(`${base}/admin/works/${workId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.adm-tab');
  same(pathname(page), `/admin/works/${workId}`, 'a work detail address opens directly');
  const title = await page.locator('#adminContent h1').innerText();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.adm-tab');
  same(await page.locator('#adminContent h1').innerText(), title, 'reload keeps the same work detail');
  await page.locator('[data-admin-nav="/admin/works"]').click();
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Eserler');
  await page.goBack();
  await page.waitForSelector('.adm-tab');
  same(new URL(page.url()).pathname, `/admin/works/${workId}`, 'back returns to the work detail');
  await page.goForward();
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Eserler');
  same(pathname(page), '/admin/works', 'forward returns to the works list');

  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  check(await page.locator('#documentsTitle').isVisible(), 'documents opens directly and survives reload');
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#mainContent') && !document.querySelector('#mainContent').hidden);
  await page.goBack();
  await page.waitForSelector('#documentsPage:not([hidden])');
  same(pathname(page), '/documents', 'back from the library returns to documents');

  // ---- a reader cannot enter the panel ----------------------------------------------
  const readerContext = await browser.newContext();
  const reader = await readerContext.newPage();
  await login(reader, 'reader@example.edu.tr');
  await reader.goto(base + '/admin/works', { waitUntil: 'domcontentloaded' });
  await reader.waitForFunction(() => new URL(location.href).pathname === '/', { timeout: 15000 });
  check((await reader.locator('#toast').innerText()).includes('yetkisi'), 'a reader is redirected with a reason');
  same(await reader.evaluate(async () => (await fetch('/api/admin/workspace')).status), 403, 'the API refuses the reader too');
  await readerContext.close();

  // ---- the session ends while the panel is open -------------------------------------
  await page.goto(base + '/admin/users', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#adminContent h1');
  await context.clearCookies();
  await page.locator('#adminRefresh').click();
  await page.waitForFunction(() => document.querySelector('#adminContent')?.innerText.includes('Oturum sona erdi'), { timeout: 15000 });
  check(true, 'an expired session is stated, not shown as a data error');
  check((await page.locator('#adminContent').innerText()).includes('Giriş ekranına dön'), 'the expired session offers the sign-in page');
  await page.goto(base + '/admin/users', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === false, { timeout: 20000 });
  check(true, 'a direct panel address after expiry shows the sign-in screen');
  await context.close();

  // ---- leaving an unsaved admin form -------------------------------------------------
  const formContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const form = await formContext.newPage();
  await login(form, 'librarian@example.edu.tr');
  await form.goto(`${base}/admin/works/${workId}`, { waitUntil: 'domcontentloaded' });
  await form.waitForSelector('.adm-tab');
  await form.locator('#adminContent button', { hasText: 'Künyeyi düzenle' }).click();
  await form.waitForSelector('#adminAiForm, form.adm-form input[name="title"]');
  await form.locator('form.adm-form input[name="title"]').fill('Kaydedilmemiş başlık');
  let asked = 0;
  form.once('dialog', async (dialog) => { asked += 1; await dialog.dismiss(); });
  await form.locator('[data-admin-nav="/admin/works"]').click();
  await form.waitForTimeout(400);
  same(asked, 1, 'leaving an unsaved form asks first');
  same(pathname(form), `/admin/works/${workId}`, 'dismissing the question keeps the page');
  same(await form.locator('form.adm-form input[name="title"]').inputValue(), 'Kaydedilmemiş başlık', 'dismissing keeps the edited value');
  form.once('dialog', async (dialog) => { asked += 1; await dialog.accept(); });
  await form.locator('[data-admin-nav="/admin/works"]').click();
  await form.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Eserler');
  same(pathname(form), '/admin/works', 'accepting the question leaves the page');
  same(asked, 2, 'the question was asked again on the second attempt');

  // Reload with an unsaved form: the browser's beforeunload question can cancel it.
  await form.goto(`${base}/admin/works/${workId}`, { waitUntil: 'domcontentloaded' });
  await form.waitForSelector('.adm-tab');
  await form.locator('#adminContent button', { hasText: 'Künyeyi düzenle' }).click();
  await form.locator('form.adm-form input[name="title"]').fill('Yenilemede korunacak');
  form.once('dialog', async (dialog) => { await dialog.dismiss(); });
  await form.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  await form.waitForTimeout(700);
  same(pathname(form), `/admin/works/${workId}`, 'dismissing beforeunload cancels the reload');
  check(await form.locator('form.adm-form input[name="title"]').inputValue() === 'Yenilemede korunacak', 'the value survives the cancelled reload');

  // ---- history boundaries are stated ------------------------------------------------
  await form.goto(base + '/admin/audit', { waitUntil: 'domcontentloaded' });
  await form.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'İşlem geçmişi');
  const auditText = await form.locator('#adminContent').innerText(); check(auditText.includes('Tarih, kullanıcı ve işlem türüyle filtreleyin') && auditText.includes('Sonraki sayfa'), 'the activity page states filters and pagination');
  await form.goto(`${base}/admin/works/${workId}`, { waitUntil: 'domcontentloaded' });
  await form.locator('.adm-tab', { hasText: 'İşlem geçmişi' }).click();
  await form.waitForTimeout(400);
  check((await form.locator('#adminContent').innerText()).includes('Son 50'), 'the work activity tab states its 50-record limit');

  same(errors, [], 'no page errors in the panel flows');
  await formContext.close();
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
  await new Promise((resolve) => setTimeout(resolve, 200));
}

