// Language switching must not reload or destroy the reader's draft, selection, note text,
// reading position, document identity, or translation source/target pair.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
let browser; let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    return route.fulfill({ response, json: { ...config, translationEnabled: true } });
  });
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'reader@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page.locator('.card', { hasText: 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#textLayer span').first().waitFor();
  await page.waitForTimeout(500);
  const pageBefore = await page.locator('#pageInput').inputValue();
  const titleBefore = await page.locator('#readerTitle').innerText();
  await page.locator('#textLayer span').first().click({ clickCount: 3, delay: 40 });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  await page.evaluate(() => { window.__preserveMarker = 1; });
  await page.locator('#hlAddNote').click();
  await page.locator('#hlNote').fill('Draft stays in the reader language switch');
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(300);
  check(await page.evaluate(() => window.__preserveMarker === 1), 'reader language switch did not reload');
  check((await page.locator('#pageInput').inputValue()) === pageBefore, 'reading position preserved');
  check((await page.locator('#readerTitle').innerText()) === titleBefore, 'document title preserved');
  check((await page.locator('#hlNote').inputValue()) === 'Draft stays in the reader language switch', 'draft preserved');
  check(await page.locator('#hlBar').isVisible(), 'selection bar preserved');
  check((await page.locator('#hlTranslate').innerText()) === 'Translate', 'selection Translate label EN');
  // Save the note, inspect user content after a further language switch.
  await page.locator('#hlSaveNote').click();
  await page.waitForTimeout(500);
  await page.locator('#toggleNotes').click();
  await page.waitForTimeout(300);
  const noteBefore = await page.locator('#notesList').innerText();
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(300);
  const noteAfter = await page.locator('#notesList').innerText();
  check(noteBefore.includes('Draft stays in the reader language switch') && noteAfter.includes('Draft stays in the reader language switch'), 'user note text preserved');
  check(await page.evaluate(() => window.__preserveMarker === 1), 'second language switch did not reload');
  // Translation source/target are separate document state and are deliberately not touched by
  // this UI-only language path; the panel is covered by the translation UI tests.
  console.log(JSON.stringify({ passed: true, checks }));
} finally { if (browser) await browser.close(); server.kill(); }
