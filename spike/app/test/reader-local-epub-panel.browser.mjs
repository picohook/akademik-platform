// Local EPUB footer panel: open -> close -> reopen on clean pages, all designs, desktop and 390px.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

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
const epub = await readFile(path.join(appDir, 'public/seed/sample.epub'));
const designs = ['classic', 'light', 'salon'];
const sizes = [{ name: 'desktop', width: 1280, height: 900 }, { name: 'narrow', width: 390, height: 844 }];
let browser; let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: sizes[0] });
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'reader@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  for (const design of designs) {
    for (const size of sizes) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.evaluate((d) => localStorage.setItem('libreadDesign', d), design);
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true);
      await page.goto(base + '/documents');
      await page.waitForSelector('#documentsPage:not([hidden])');
      await page.locator('#localDocsFile').setInputFiles({ name: `${design}-${size.name}.epub`, mimeType: 'application/epub+zip', buffer: epub });
      await page.locator('#localDocsOpen').click();
      await page.locator('#epubView iframe').first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(350);
      // wide: the left rail opens the panel; narrow: the footer's "Kitap araçları" does
      const wide = size.name === 'desktop';
      const toggle = page.locator(wide ? '#toggleToc' : '#readerPanelToggle');
      const bookmark = page.locator('#bookmarkBtn');
      const overlap = async () => {
        const a = await toggle.boundingBox(); const b = await bookmark.boundingBox();
        return Boolean(a && b && a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y);
      };
      check(await page.locator('html').getAttribute('data-design') === design, `${design}/${size.name}: design applied`);
      check(await toggle.isVisible(), `${design}/${size.name}: toggle visible`);
      check((await page.locator(wide ? '#readerPanelToggle' : '#toggleToc').isVisible()) === false, `${design}/${size.name}: and only that one`);
      check(await bookmark.isVisible(), `${design}/${size.name}: bookmark visible`);
      check(!(await overlap()), `${design}/${size.name}: no overlap`);
      await toggle.click();
      await page.waitForTimeout(200);
      check(await page.locator('#tocPanel').isVisible(), `${design}/${size.name}: opens`);
      check(await toggle.getAttribute('aria-expanded') === 'true', `${design}/${size.name}: expanded after open`);
      if (wide) await toggle.click(); else await page.locator('#closeToc').click();
      await page.waitForTimeout(200);
      check(await page.locator('#tocPanel').isHidden(), `${design}/${size.name}: closes`);
      check(await toggle.getAttribute('aria-expanded') === 'false', `${design}/${size.name}: collapsed after close`);
      await toggle.click();
      await page.waitForTimeout(200);
      check(await page.locator('#tocPanel').isVisible(), `${design}/${size.name}: reopens`);
      check(await toggle.getAttribute('aria-expanded') === 'true', `${design}/${size.name}: expanded after reopen`);
      check(await bookmark.isVisible(), `${design}/${size.name}: bookmark still reachable`);
      await page.locator('#closeReader').click();
    }
  }
  console.log(JSON.stringify({ passed: true, checks }));
} finally { if (browser) await browser.close(); server.kill(); }
