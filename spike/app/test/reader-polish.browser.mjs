// Reader polish: the note settings window is compact, EPUB text defaults to the medium width, the Görünüm choices have
// accessible names and the new bottom bar carries no "deneme" wording. (real Chromium, demo mode)
// NOT covered: real iPad/Safari, VoiceOver.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS=<dir>] node test/reader-polish.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { makeEpub, makePdf, routeBooks } from './helpers/reader-books.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const appDir = fileURLToPath(new URL('../', import.meta.url));
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });

let browser;
try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (attempt === 99) throw new Error(`server did not start:\n${serverLog}`);
  }
  const books = { pdfBytes: await makePdf(4), epubBytes: await makeEpub() };
  browser = await chromium.launch();
  const open = async (page, kind) => {
    await page.locator('.card', { hasText: kind === 'epub' ? 'Menus EPUB' : 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor(); else await page.locator('#epubView iframe').first().waitFor();
    await page.waitForTimeout(900);
  };
  const zoom = async (page) => parseInt(await page.locator('#zoomLabel').textContent(), 10);

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await routeBooks(page, books);
  await page.goto(`${base}/?lang=tr`);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await open(page, 'epub');

  same(await page.evaluate(() => document.getElementById('epubView').dataset.measure), 'medium', 'EPUB text opens at the medium width by default');
  same(await page.locator('#epubWidth').inputValue(), 'medium', 'the width choice shows Orta');
  await page.evaluate(() => { document.getElementById('themeBtn').closest('details').open = true; });
  await page.selectOption('#epubWidth', 'auto');
  same(await page.evaluate(() => document.getElementById('epubView').dataset.measure), 'auto', 'a reader can still pick the full width');

  // Görünüm: every choice is named for assistive technology
  for (const name of ['Standart', 'Kâğıt', 'Gece', 'Temaya uygun', 'Açık gri', 'Sıcak krem', 'Koyu gri']) {
    same(await page.getByRole('radio', { name, exact: true }).count(), 1, `a radio is named "${name}"`);
  }
  const unnamed = await page.evaluate(() => [...document.querySelectorAll('#themeSwatches [role=radio], #workspaceSwatches [role=radio]')].filter((b) => !(b.getAttribute('aria-label') || b.textContent).trim()).length);
  same(unnamed, 0, 'no Görünüm radio is without a name');
  const label = await page.evaluate(() => document.getElementById('readerNewFooter').closest('label').textContent.trim());
  check(label === 'Yeni alt çubuk', `the bottom bar switch reads "${label}" and not as a trial`);
  same(await page.evaluate(() => document.getElementById('reader').dataset.footer), 'new', 'the new bottom bar is the default');
  await page.evaluate(() => { document.getElementById('themeBtn').closest('details').open = false; });

  // the note settings window
  await page.evaluate(() => { document.getElementById('stickyEditorBackdrop').hidden = false; });
  const box = await page.locator('#stickyEditor').boundingBox();
  check(box.width <= 400, `the note settings window is narrow (${Math.round(box.width)} px)`);
  check(box.height <= 420, `the note settings window is short (${Math.round(box.height)} px)`);
  const dots = await page.evaluate(() => [...document.querySelectorAll('#stickyColors .sticky-color')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
  check(dots.length === 6 && dots.every(([w, h]) => w >= 32 && h >= 32), `the six colour choices keep a finger-sized target ${JSON.stringify(dots)}`);
  const sameRow = await page.evaluate(() => { const a = document.getElementById('stickyPinned').getBoundingClientRect(); const b = document.getElementById('stickyTranslucent').getBoundingClientRect(); return Math.abs(a.top - b.top) < 4; });
  check(sameRow, 'the two paper options sit on one row');
  for (const [width, height] of [[390, 800]]) {
    await page.setViewportSize({ width, height });
    const narrow = await page.locator('#stickyEditor').boundingBox();
    check(narrow.x >= 0 && narrow.x + narrow.width <= width && narrow.y >= 0 && narrow.y + narrow.height <= height, 'on a phone the window fits the screen');
  }
  same(errors, [], 'no page errors');
  await context.close();

  console.log(`reader-polish: ${checks} checks passed`);
} finally {
  await browser?.close();
  server.kill();
}
