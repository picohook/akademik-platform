// Admin language switch must repaint labels without losing unsaved fields/selections or the
// unsaved-navigation guard.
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
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page.goto(base + '/admin/collections');
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Koleksiyonlar');
  await page.locator('#adminNewCollection').click();
  const form = page.locator('#adminContent form').first();
  await form.locator('input[name=title]').fill('Unsaved Admin Form');
  await form.locator('select[name=visibility]').selectOption('public');
  await page.evaluate(() => { window.__adminLanguageMarker = 1; });
  await page.locator('#adminLangToggle').click();
  await page.waitForTimeout(600);
  check(await page.evaluate(() => window.__adminLanguageMarker === 1), 'admin language switch no reload');
  check(await page.locator('#adminContent h1').innerText() === 'Collections', 'admin heading repainted EN');
  check(await form.locator('input[name=title]').inputValue() === 'Unsaved Admin Form', 'admin input preserved after EN');
  check(await form.locator('select[name=visibility]').inputValue() === 'public', 'admin selection preserved after EN');
  await page.locator('#adminLangToggle').click();
  await page.waitForTimeout(600);
  check(await page.locator('#adminContent h1').innerText() === 'Koleksiyonlar', 'admin heading back TR');
  check(await form.locator('input[name=title]').inputValue() === 'Unsaved Admin Form', 'admin input preserved after TR');
  check(await form.locator('select[name=visibility]').inputValue() === 'public', 'admin selection preserved after TR');
  // The unsaved guard must still see the dirty form after both repaints.
  await form.locator('input[name=title]').fill('Unsaved Admin Form again');
  let prompted = false;
  page.once('dialog', async (dialog) => { prompted = true; await dialog.dismiss(); });
  await page.evaluate(() => history.back());
  await page.waitForTimeout(500);
  check(prompted, 'unsaved admin form still guarded');
  check(page.url().includes('/admin/collections'), 'dismissing the guard stays on the form page');
  console.log(JSON.stringify({ passed: true, checks }));
} finally { if (browser) await browser.close(); server.kill(); }
