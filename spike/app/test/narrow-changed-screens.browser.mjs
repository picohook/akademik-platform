// Narrow-screen smoke for the changed full-page areas.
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
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error('server did not start');
  }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  const pages = [
    ['/notes', '#notesPage', 'Notlarım'],
    ['/documents', '#documentsPage', 'Belgelerim'],
    ['/admin/collections', '#adminContent', 'Koleksiyonlar'],
    ['/admin/audit', '#adminContent', 'İşlem geçmişi'],
    ['/admin/settings', '#adminContent', 'Özellik ayarları'],
  ];
  for (const [route, selector, label] of pages) {
    await page.goto(base + route, { waitUntil: 'domcontentloaded' });
    await page.locator(selector).first().waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForTimeout(500);
    const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    check(overflow <= 1, `${label} has no horizontal overflow (${overflow}px)`);
    check(await page.locator(selector).first().isVisible(), `${label} content is reachable at 390px`);
  }
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  if (browser) await browser.close();
  server.kill();
}
