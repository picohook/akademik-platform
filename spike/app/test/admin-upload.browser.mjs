// Uploading a work from the admin panel instead of the library dialog.
//
// Demo mode is enough here: POST /api/upload has a real implementation without a database
// (it stores the file and appends to the in-memory catalogue), and the success path navigates
// to the work detail page, which reads /api/admin/workspace.
//
//   PLAYWRIGHT_MODULE=<path> CHROME_PATH=<chrome> node test/admin-upload.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const temp = path.join(appDir, 'tmp', `admin-upload-${process.pid}`);
const uploadsDir = path.join(appDir, 'public', 'uploads');
await mkdir(temp, { recursive: true });
const pdf = path.join(temp, 'panel-makale.pdf');
const epub = path.join(appDir, 'public/seed/sample.epub');
// A ~1 MB PDF (the sample plus padding) so throttled upload progress is observable.
{
  const base = await readFile(path.join(appDir, 'public/seed/sample.pdf'));
  const padding = Buffer.alloc(Math.max(0, 1024 * 1024 - base.length), 0x20);
  await writeFile(pdf, Buffer.concat([base, Buffer.from('\n%'), padding]));
}
const beforeUploads = new Set(await readdir(uploadsDir).catch(() => []));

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

try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  const page = await context.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));
  page.on('dialog', (dialog) => dialog.accept().catch(() => {}));

  await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
  const login = await page.evaluate(async () => (await fetch('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }),
  })).status);
  same(login, 200, 'librarian login');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });

  // Direct address: the page appears without the catalogue dialog.
  await page.goto(base + '/admin/works/new', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#adminUploadForm');
  same(await page.locator('#adminContent h1').innerText(), 'Eser ekle', 'page title is Eser ekle');
  same(await page.locator('#uploadModal').count() > 0 ? await page.locator('#uploadModal').isVisible() : false, false, 'the library upload dialog is not opened');
  same(await page.locator('#adminUploadProgress').evaluate((node) => node.hidden), true, 'progress is hidden before the upload');
  same(await page.locator('#adminUploadType option').evaluateAll((options) => options.map((option) => option.value)), ['monograph', 'article', 'thesis'], 'book, article and thesis are offered');

  await page.locator('#adminUploadFile').setInputFiles(pdf);
  await page.locator('#adminUploadType').selectOption('article');
  await page.locator('#adminUploadTitle').fill('Panelden Yüklenen Makale');
  await page.locator('#adminUploadSubtitle').fill('Bir alt başlık');
  await page.locator('#adminUploadAuthors').fill('Yılmaz, Ayşe; Kaya, Mehmet');
  await page.locator('#adminUploadYear').fill('2024');
  await page.locator('#adminUploadPublisher').fill('Marmara Yayınları');
  await page.locator('#adminUploadSubjects').fill('Tıp;Klinik araştırma');
  check((await page.locator('#adminUploadFileName').innerText()).includes('panel-makale.pdf'), 'the selected file is shown');

  // Throttle the upload so a mid-flight percentage is observable.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 60, downloadThroughput: 2 * 1024 * 1024, uploadThroughput: 300 * 1024,
  });
  const progressSeen = page.waitForFunction(() => {
    const progress = document.querySelector('#adminUploadProgress');
    return progress && !progress.hidden && Number(progress.value) > 0;
  }, { timeout: 15000 });
  await page.locator('#adminUploadSubmit').click();
  await progressSeen;
  check(true, 'upload progress is shown while the file is in flight');
  await page.waitForURL(/\/admin\/works\/[0-9a-f-]{36}$/, { timeout: 40000 });
  await page.waitForSelector('.adm-tab');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  same(await page.locator('#adminContent h1').innerText(), 'Panelden Yüklenen Makale', 'success navigates to the work detail');
  check((await page.locator('#adminContent').innerText()).includes('Makale'), 'the uploaded record keeps the article type');
  check((await page.locator('#adminContent').innerText()).includes('Marmara Yayınları'), 'the publisher is saved');
  same(await page.locator('#uploadModal').count() > 0 ? await page.locator('#uploadModal').isVisible() : false, false, 'no dialog after success');

  // A duplicate file produces an explained error and a retry that can succeed with another file.
  await page.goto(base + '/admin/works/new', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#adminUploadForm');
  await page.locator('#adminUploadFile').setInputFiles(pdf);
  await page.locator('#adminUploadType').selectOption('thesis');
  await page.locator('#adminUploadTitle').fill('Tekrar deneme');
  await page.locator('#adminUploadSubmit').click();
  await page.waitForFunction(() => {
    const box = document.querySelector('#adminUploadError');
    return box && !box.hidden && box.textContent.includes('zaten yüklü');
  }, { timeout: 20000 });
  check(true, 'a duplicate upload explains itself');
  same(await page.locator('#adminUploadSubmit').innerText(), 'Yeniden dene', 'the button becomes a retry');
  check(await page.inputValue('#adminUploadTitle') === 'Tekrar deneme', 'the form values survive the error');
  await page.locator('#adminUploadFile').setInputFiles(epub);
  await page.locator('#adminUploadSubmit').click();
  await page.waitForURL(/\/admin\/works\/[0-9a-f-]{36}$/, { timeout: 30000 });
  await page.waitForSelector('.adm-tab');
  check((await page.locator('#adminContent').innerText()).includes('Tez'), 'retry with another file succeeds and keeps the chosen type');

  same(errors, [], 'no page errors during upload');
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = await readdir(uploadsDir).catch(() => []);
  for (const name of after) {
    if (!beforeUploads.has(name)) await unlink(path.join(uploadsDir, name)).catch(() => {});
  }
  await rm(temp, { recursive: true, force: true }).catch(() => {});
}
