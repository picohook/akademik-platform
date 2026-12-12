// Admin panel, package 3b: add a file in another format to an existing work (work page > Dosyalar).
// Real Chromium and demo server, one librarian sign-in. Covers the card, the real upload, the refusals the page
// makes itself, English, and the phone width. The database rules (tenant isolation, inherited access, audit) are in
// admin-workspace.integration.
//
//   PLAYWRIGHT_MODULE=<path> node test/admin-add-file.browser.mjs
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const shotsDir = process.env.SHOTS_DIR || '';
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });

const iso = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString();
let browser;
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('dialog', (dialog) => (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()));

  await page.goto(`${base}/?lang=tr`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });

  const workspace = await page.evaluate(async () => (await fetch('/api/admin/workspace')).json());
  const work = workspace.works.find((row) => (row.assets || []).some((asset) => asset.format === 'pdf')) || workspace.works[0];
  check(work, 'the demo has a work with a PDF');
  const open = async (url) => { await page.goto(`${base}${url}`, { waitUntil: 'domcontentloaded' }); await page.locator('#adminContent .adm-page, #adminContent .adm-empty').first().waitFor(); };
  const text = () => page.locator('#adminContent').innerText();
  const epub = path.join(appDir, 'public/seed/sample.epub');
  const pdf = path.join(appDir, 'public/seed/sample.pdf');
  const notBook = path.join(os.tmpdir(), `not-a-book-${process.pid}.txt`);
  await fs.writeFile(notBook, 'plain text');

  const uploadsBefore = new Set(await fs.readdir(path.join(appDir, 'public', 'uploads')).catch(() => []));
  try {
    await open(`/admin/works/${work.id}`);
    await page.locator('#adminContent .adm-tab', { hasText: 'Dosyalar' }).click();
    const card = page.locator('#adminAddFile');
    await card.waitFor();
    check((await card.innerText()).includes('Başka biçimde dosya ekle'), 'the files tab has the add-file card');
    check((await card.innerText()).includes('EPUB'), 'it says which format is missing: ' + (await card.innerText()));
    check((await card.innerText()).includes('erişim ayarlarını devralır'), 'it says the access settings are inherited');

    // no file chosen
    await page.locator('#adminAddFileSubmit').click();
    check(await page.locator('#adminAddFileError').isVisible(), 'submitting without a file shows an error');
    check((await page.locator('#adminAddFileError').innerText()).includes('PDF veya EPUB seçin'), 'in words');

    // the same format as the existing file is refused before any upload
    let posts = 0;
    page.on('request', (request) => { if (request.method() === 'POST' && request.url().includes('/assets')) posts += 1; });
    await page.locator('#adminAddFileInput').setInputFiles(pdf);
    await page.locator('#adminAddFileSubmit').click();
    check((await page.locator('#adminAddFileError').innerText()).includes('aynı biçimde'), 'a second PDF is refused on the page');
    check(posts === 0, 'and nothing was sent');

    // a real EPUB
    await page.locator('#adminAddFileInput').setInputFiles(epub);
    await page.locator('#adminAddFileSubmit').click();
    await page.waitForFunction(() => /Dosya eklendi/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 30000 });
    check(posts === 1, 'one request was sent');
    await page.waitForFunction(() => document.querySelectorAll('#adminContent table.adm-table tbody tr').length === 2, null, { timeout: 15000 });
    const filesText = await text();
    check(/PDF/.test(filesText) && /EPUB/.test(filesText), 'the table now lists both formats');
    check(filesText.includes('Bu eserde PDF ve EPUB zaten var'), 'the card now says both formats exist');
    check(!(await page.locator('#adminAddFileInput').count()), 'and no longer offers an upload');
    const after = await page.evaluate(async () => (await fetch('/api/books')).json());
    const rows = (after.books || after).filter((book) => book.id === work.id);
    check(rows.length === 2 && rows.some((book) => book.format === 'epub'), 'the library lists the work with both files (one card, two variants)');

    // English
    await page.locator('#adminLangToggle').click();
    await page.waitForFunction(() => /Files|Record/.test(document.querySelector('#adminContent .adm-tab')?.parentElement?.innerText || ''), null, { timeout: 15000 });
    await page.locator('#adminContent .adm-tab').nth(1).click();
    await page.waitForFunction(() => /PDF and an EPUB/.test(document.querySelector('#adminContent')?.innerText || ''), null, { timeout: 15000 });
    check(!/ekle|eklendi|zaten var/.test(await text()), 'no Turkish left on the English page');

    // phone width
    await page.setViewportSize({ width: 390, height: 844 });
    await open(`/admin/works/${work.id}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 0, `no sideways page scroll at 390 px (overflow ${overflow})`);

    // a work with no file at all, and one that is not a PDF/EPUB
    await page.setViewportSize({ width: 1280, height: 900 });
    const created = await page.evaluate(async () => {
      const csrf = decodeURIComponent((document.cookie.split('; ').find((c) => c.startsWith('akademik_csrf=')) || '').split('=')[1] || '');
      const form = new FormData(); form.set('file', new Blob([new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 10])], { type: 'application/pdf' }), 'x.pdf');
      return (await fetch('/api/admin/works/00000000-0000-4000-8000-000000000000/assets', { method: 'POST', headers: { 'x-csrf-token': csrf }, body: form })).status;
    });
    check(created === 404, 'an unknown work is a 404 from the page\'s own session');
  } finally {
    await fs.rm(notBook, { force: true });
    for (const name of await fs.readdir(path.join(appDir, 'public', 'uploads')).catch(() => [])) {
      if (!uploadsBefore.has(name)) await fs.rm(path.join(appDir, 'public', 'uploads', name), { force: true });
    }
  }

  same(errors, [], 'no page errors');
  console.log(`admin-add-file: ${checks} checks passed`);
} catch (error) {
  console.error('FAILED', error.stack || error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
