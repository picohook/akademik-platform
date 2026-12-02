// Notes → passage navigation and explicit local-folder refresh summary.
// Demo server + mocked annotation responses; no local file content is uploaded.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const port = await new Promise((resolve, reject) => {
  const s = net.createServer(); s.listen(0, '127.0.0.1');
  s.on('error', reject); s.on('listening', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
const noteId = '11111111-1111-4111-8111-111111111111';
const assetId = '55555555-5555-5555-5555-555555555555';
const note = {
  id: noteId, asset_id: assetId, selected_text: 'Demo passage', note: 'Target note',
  color: 'yellow', anchor: { type: 'pdf', page: 1, rects: [[10, 10, 60, 12]] },
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
};
let browser; let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error('server did not start');
  }
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]); page.drawText('Demo passage', { x: 50, y: 700, size: 14, font });
  const pdfBytes = Buffer.from(await pdf.save());
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page1 = await context.newPage();
  await page1.route('**/api/annotations**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([note]) }));
  await page1.goto(base);
  await page1.locator('#adminLogin > summary').click();
  await page1.fill('#loginEmail', 'librarian@example.edu.tr');
  await page1.fill('#loginPassword', 'demo1234');
  await page1.locator('#adminLogin button[type=submit]').click();
  await page1.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page1.goto(`${base}/notes`);
  await page1.locator('#notesPage:not([hidden])').waitFor();
  await page1.locator('#notesPage').getByRole('button', { name: 'Notu kitapta aç' }).first().click();
  await page1.locator('#textLayer span').first().waitFor();
  check(await page1.locator('#reader').isVisible(), 'note opens the catalogue reader');
  check(await page1.locator('#highlights .hl.active').count() === 1, 'target highlight is marked active');
  await page1.locator('#closeReader').click();
  await page1.goto(`${base}/documents`);
  await page1.locator('#documentsPage:not([hidden])').waitFor();
  await page1.locator('#localDocsFile').setInputFiles({ name: 'refresh.pdf', mimeType: 'application/pdf', buffer: pdfBytes });
  await page1.locator('#localDocsOpen').click();
  await page1.locator('#textLayer span').first().waitFor();
  await page1.locator('#closeReader').click();
  await page1.locator('#documentsPage:not([hidden])').waitFor();
  await page1.locator('#docRefresh').click();
  await page1.waitForTimeout(800);
  const docsText = await page1.locator('#documentsPage').innerText();
  check(docsText.includes('Yenileme:'), 'explicit refresh shows a summary');
  check(docsText.includes('Arka planda sürekli izleme yok.'), 'refresh says there is no continuous monitoring');
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  if (browser) await browser.close();
  server.kill();
}
