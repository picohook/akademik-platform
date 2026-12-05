// The library screen must not be wider than the window: on an iPad home-screen app the right panel could be
// dragged under the fixed sidebar. Chromium only: it cannot reproduce Safari's panning, so this checks the
// two rules that keep the library inside the window.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const port = 4872, base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { env, stdio: 'ignore' });
let browser, checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks += 1; console.log('ok', label); };

try {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1112, height: 834 }, hasTouch: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page.locator('#libraryFilters summary').waitFor();

  const sticking = () => page.evaluate(() => [...document.querySelectorAll('#mainContent *')]
    .filter((el) => el.getBoundingClientRect().width && el.getBoundingClientRect().right > innerWidth + 1).length);
  const widths = () => page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);

  for (const [width, height] of [[1112, 834], [834, 1112], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    ok(await sticking() === 0, `${width}px: nothing in the closed filters sticks out of the window`);

    await page.locator('#libraryFilters summary').click();
    ok(await page.locator('#libraryPublisher').isVisible() && await page.locator('#libraryYearTo').isVisible(), `${width}px: the filters open`);
    ok(await sticking() === 0, `${width}px: the open filters stay inside the window`);
    await page.locator('#libraryFilters summary').click();

    // Anything too wide that shows up in the library later is cut off instead of widening the page.
    await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.id = 'panProbe';
      probe.style.cssText = 'width:4000px;height:4px';
      document.querySelector('#mainContent').append(probe);
    });
    const [scroll, client] = await widths();
    ok(scroll === client, `${width}px: the page cannot be scrolled sideways (${scroll}/${client})`);
    await page.evaluate(() => document.querySelector('#panProbe').remove());
  }
  console.log(`library-pan: ${checks} checks passed`);
} finally {
  await browser?.close();
  server.kill();
}
