import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// A line-end hyphen set as a text item of its own: read aloud has to take the page text as one word.
// (Demo mode server.mjs, real Chromium.)
//
//   PLAYWRIGHT_MODULE=<path to playwright> node test/read-aloud-hyphen-item.browser.mjs

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const appDir = fileURLToPath(new URL('../', import.meta.url));
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

async function makePdf() {
  // the line-end hyphen is a text item of its own, as in many typeset books
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const size = 16;
  const first = 'This book is about the signi';
  page.drawText(first, { x: 60, y: 700, size, font });
  page.drawText('-', { x: 60 + font.widthOfTextAtSize(first, size), y: 700, size, font });
  page.drawText('ficance of rare events.', { x: 60, y: 680, size, font });
  return Buffer.from(await pdf.save());
}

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
  const pdfBytes = await makePdf();
  browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.route(/\/api\/books$/, async (route) => {
    const response = await route.fetch();
    const books = await response.json();
    const mine = { ...books[0], id: '55555555-4444-4444-4444-444444444444', title: 'Hyphen item PDF', subtitle: '', asset_id: '55555555-5555-5555-5555-555555555555', storage_key: 'seed/hyphen.pdf', page_count: 1, work_title: 'Hyphen item PDF' };
    return route.fulfill({ response, json: [books[0], mine] });
  });
  await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page.locator('.card', { hasText: 'Hyphen item PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#textLayer span').first().waitFor();

  // the hyphen really is a span of its own in the text layer
  const spans = await page.evaluate(() => [...document.querySelectorAll('#textLayer span')].map((el) => el.textContent));
  check(spans.some((text) => text.trim() === '-'), 'the hyphen is a text item of its own: ' + JSON.stringify(spans));
  const joined = await page.evaluate(async () => {
    const { textFromSpans } = await import('/read-aloud-sources.mjs');
    const leaves = [...document.querySelectorAll('#textLayer span')].filter((el) => !el.querySelector('span') && (el.textContent || '').trim());
    return textFromSpans(leaves).text;
  });
  check(joined.includes('significance of rare'), 'the split word is one word in the page text: ' + JSON.stringify(joined));
  check(!/signi\s*-/.test(joined), 'no hyphen is left in the middle of the word: ' + JSON.stringify(joined));
  check(errors.length === 0, 'no page errors: ' + errors.join('|'));
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  console.error(serverLog.split('\n').slice(-8).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
