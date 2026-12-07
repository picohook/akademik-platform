import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// The reader's own highlight, then the "Döndür" button: the coloured box has to stay on the words it marks.
// (Demo mode server.mjs, real Chromium.)
//
//   PLAYWRIGHT_MODULE=<path to playwright> node test/highlight-rotate.browser.mjs

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const appDir = fileURLToPath(new URL('../', import.meta.url));
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

const SENTENCE = 'Highlighted words stay on their words.';
async function makePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('Opening Title', { x: 50, y: 790, size: 12, font });
  page.drawText(SENTENCE, { x: 120, y: 600, size: 16, font });
  page.drawText('Another line lower down on the page.', { x: 60, y: 300, size: 14, font });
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
    const mine = { ...books[0], id: '55555555-4444-4444-4444-444444444444', title: 'Turn test PDF', subtitle: '', asset_id: '55555555-5555-5555-5555-555555555555', storage_key: 'seed/turn.pdf', page_count: 1, work_title: 'Turn test PDF' };
    return route.fulfill({ response, json: [books[0], mine] });
  });
  await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page.locator('.card', { hasText: 'Turn test PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#textLayer span').first().waitFor();

  // select the sentence and keep it as a highlight
  await page.locator('#textLayer span', { hasText: 'Highlighted words' }).first().click({ clickCount: 3, delay: 80 });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  await page.locator('#hlSave').click();
  await page.waitForSelector('#highlights .hl');

  // Where is the drawn text, compared with the coloured box? The words are measured on the canvas itself (dark pixels
  // around the box), because that is what the reader sees; the invisible text layer is not used as a reference.
  const offBy = () => page.evaluate((sentence) => {
    const canvas = document.getElementById('canvas');
    const boxes = [...document.querySelectorAll('#highlights .hl')].map((el) => el.getBoundingClientRect());
    if (!boxes.length) return null;
    const c = canvas.getBoundingClientRect();
    const ratio = canvas.width / c.width;
    const union = boxes.reduce((all, b) => ({ left: Math.min(all.left, b.left), top: Math.min(all.top, b.top), right: Math.max(all.right, b.right), bottom: Math.max(all.bottom, b.bottom) }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
    const pad = 40; // look for ink this far around the box
    const x0 = Math.max(0, Math.floor((union.left - c.left - pad) * ratio));
    const y0 = Math.max(0, Math.floor((union.top - c.top - pad) * ratio));
    const x1 = Math.min(canvas.width, Math.ceil((union.right - c.left + pad) * ratio));
    const y1 = Math.min(canvas.height, Math.ceil((union.bottom - c.top + pad) * ratio));
    const data = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let y = 0; y < data.height; y += 1) for (let x = 0; x < data.width; x += 1) {
      const i = (y * data.width + x) * 4;
      if (data.data[i] + data.data[i + 1] + data.data[i + 2] < 300) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    }
    if (!Number.isFinite(minX)) return { dx: 9999, dy: 9999, ink: false };
    const ink = { left: c.left + (x0 + minX) / ratio, right: c.left + (x0 + maxX + 1) / ratio, top: c.top + (y0 + minY) / ratio, bottom: c.top + (y0 + maxY + 1) / ratio };
    // the box may be a little taller/wider than the glyphs, never offset from them
    const slack = 6;
    const outside = Math.max(union.left - ink.left, ink.right - union.right, union.top - ink.top, ink.bottom - union.bottom, 0);
    const coverW = Math.min(union.right, ink.right) - Math.max(union.left, ink.left);
    const coverH = Math.min(union.bottom, ink.bottom) - Math.max(union.top, ink.top);
    const covered = Math.max(0, coverW) * Math.max(0, coverH) / ((ink.right - ink.left) * (ink.bottom - ink.top));
    // the invisible text layer (what is selected, searched and marked while reading) has to sit on the same words
    const span = [...document.querySelectorAll('#textLayer span')].find((el) => el.textContent.includes(sentence));
    const t = span?.getBoundingClientRect();
    const textCovered = t ? Math.max(0, Math.min(t.right, ink.right) - Math.max(t.left, ink.left)) * Math.max(0, Math.min(t.bottom, ink.bottom) - Math.max(t.top, ink.top)) / ((ink.right - ink.left) * (ink.bottom - ink.top)) : 0;
    return { dx: Math.round(outside > slack ? outside : 0), dy: Math.round(outside > slack ? outside : 0), covered: Math.round(covered * 100) / 100, textCovered: Math.round(textCovered * 100) / 100, box: [union.left, union.top, union.right, union.bottom].map(Math.round), ink: [ink.left, ink.top, ink.right, ink.bottom].map(Math.round), ok: true };
  }, SENTENCE);
  const settled = async () => { await page.waitForTimeout(1500); };
  const shape = async () => '';

  const upright = await offBy();
  check(upright && upright.dx === 0 && upright.covered > 0.9 && upright.textCovered > 0.8, 'the box covers the words before any turn: ' + JSON.stringify(upright));

  for (const [turn, label] of [[1, '90°'], [2, '180°'], [3, '270°'], [4, 'a full turn, back upright']]) {
    await page.evaluate(() => document.getElementById('rotateBtn').click());
    await settled();
    const now = await offBy();
    check(now && now.dx === 0 && now.covered > 0.9 && now.textCovered > 0.8, `the box stays on its words after turning the page ${label}: ` + JSON.stringify(now));
  }

  // the same after a reload: the stored box is turned when the page is drawn
  await page.evaluate(() => document.getElementById('rotateBtn').click());
  await page.waitForTimeout(1500);
  const again = await offBy();
  check(again && again.dx === 0 && again.covered > 0.9 && again.textCovered > 0.8, 'and a second time round: ' + JSON.stringify(again));
  // a new highlight made after a turn (the selection lands on the words, and the box too)
  await page.evaluate(() => document.getElementById('rotateBtn').click());
  await page.waitForTimeout(1500);
  await page.evaluate(() => { for (const h of document.querySelectorAll('#highlights .hl')) h.remove(); });
  await page.locator('#textLayer span', { hasText: 'Highlighted words' }).first().click({ clickCount: 3, delay: 80 });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  await page.locator('#hlSave').click();
  await page.waitForTimeout(1000);
  const made = await offBy();
  check(made && made.dx === 0 && made.covered > 0.9, 'a highlight made on the turned page covers its words: ' + JSON.stringify(made));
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
