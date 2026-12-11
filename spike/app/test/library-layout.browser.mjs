// Library layout: the shelf holds as many covers per row as fit, "+ Kitap ekle" stays beside the tabs on a tablet.
// (real Chromium, demo mode) NOT covered: real iPad/phone, a large catalogue.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS=<dir>] node test/library-layout.browser.mjs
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

  const columns = (page) => page.evaluate(() => getComputedStyle(document.getElementById('grid')).gridTemplateColumns.split(' ').length);
  // [width, height, design, min columns, max columns]
  const cases = [
    [1280, 800, 'light', 4, 6], [820, 1100, 'light', 3, 4], [390, 800, 'light', 2, 2],
    [1100, 800, 'light', 4, 6], [1920, 1000, 'light', 6, 12], [1400, 900, 'salon', 3, 3],
  ];
  let signedIn;
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${base}/?lang=tr`);
    await page.locator('#adminLogin > summary').click();
    await page.fill('#loginEmail', 'librarian@example.edu.tr');
    await page.fill('#loginPassword', 'demo1234');
    await page.locator('#adminLogin button[type=submit]').click();
    await page.locator('#loginScreen').waitFor({ state: 'hidden' });
    signedIn = await context.storageState();
    await context.close();
  }
  for (const [width, height, design, min, max] of cases) {
    const tag = `${width} ${design}`;
    // Sign in once: the server limits repeated password attempts, and the layout is what is being tested here.
    const context = await browser.newContext({ viewport: { width, height }, storageState: signedIn });
    await context.addInitScript((value) => { try { localStorage.setItem('libreadDesign', value); } catch { /* ignore */ } }, design);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(`${base}/?lang=tr`);
    await page.locator('#grid .card').first().waitFor();
    const n = await columns(page);
    check(n >= min && n <= max, `${tag}: ${n} covers fit in a row (${min}-${max})`);
    const card = await page.locator('#grid .card').first().boundingBox();
    check(card.width >= 150 && card.width <= 360, `${tag}: a cover card is ${Math.round(card.width)} px wide`);
    const add = await page.locator('#openUpload').boundingBox();
    check(add && add.width > 0 && add.height > 0, `${tag}: "+ Kitap ekle" is visible`);
    if (width === 820 || width === 1280) {
      const tab = await page.locator('#filters .chip:visible').first().boundingBox();
      check(tab && Math.abs(add.y - tab.y) < 24, `${tag}: "+ Kitap ekle" sits beside the tabs (${Math.round(add.y)} vs ${Math.round(tab?.y)})`);
    }
    same(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `${tag}: no sideways scrolling`);
    same(errors, [], `${tag}: no page errors`);
    await context.close();
  }
  console.log(`library-layout: ${checks} checks passed`);
} finally {
  await browser?.close();
  server.kill();
}
