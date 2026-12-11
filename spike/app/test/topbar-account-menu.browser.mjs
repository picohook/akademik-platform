import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

// The library top bar groups account actions under one menu and lets the search box
// use the freed width. This checks the shipped UI in Chromium, demo mode only.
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
delete env.DATABASE_CATALOG_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { serverLog += chunk; });

async function login(page, email = 'librarian@example.edu.tr') {
  await page.goto(base);
  await page.locator('#loginScreen').waitFor({ state: 'visible' });
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', email);
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page.locator('#accountMenu').waitFor({ state: 'visible' });
}

let browser;
try {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (attempt === 299) throw new Error(`server did not start:\n${serverLog}`);
  }

  browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(base);
  await page.locator('#loginScreen').waitFor({ state: 'visible' });
  same(await page.locator('#accountMenu').isVisible(), false, 'account menu is hidden before sign-in');

  await login(page);
  same(await page.locator('#adminBtn').isVisible(), false, 'Yönetim is not a separate top-bar link');
  same(await page.locator('#passwordBtn').isVisible(), false, 'Parola is not a separate top-bar link');
  same(await page.locator('#logoutBtn').isVisible(), false, 'Çıkış is not a separate top-bar link');
  check(await page.locator('#lrDesignBtn').isVisible(), 'the existing design button stays visible');
  const searchWidth = (await page.locator('.search').boundingBox()).width;
  check(searchWidth >= 360, `search box uses the freed width (${searchWidth}px)`);

  const summary = page.locator('#accountMenu > summary');
  await summary.click();
  same(await page.locator('#accountMenu').evaluate((el) => el.open), true, 'summary opens the account menu');
  check(await page.locator('#adminBtn').isVisible(), 'Yönetim is inside the open menu');
  check(await page.locator('#passwordBtn').isVisible(), 'Parola is inside the open menu');
  check(await page.locator('#logoutBtn').isVisible(), 'Çıkış is inside the open menu');
  check((await summary.getAttribute('aria-label')).includes('Hesap menüsü'), 'menu trigger has an accessible name');

  await page.keyboard.press('Escape');
  same(await page.locator('#accountMenu').evaluate((el) => el.open), false, 'Escape closes the menu');
  same(await summary.evaluate((el) => el === document.activeElement), true, 'focus returns to the account trigger');

  await summary.focus();
  await page.keyboard.press('Enter');
  same(await page.locator('#accountMenu').evaluate((el) => el.open), true, 'keyboard opens the menu');
  await page.keyboard.press('End');
  same(await page.evaluate(() => document.activeElement.id), 'logoutBtn', 'End focuses the last account action');
  await page.keyboard.press('Home');
  same(await page.evaluate(() => document.activeElement.id), 'adminBtn', 'Home focuses the first account action');
  await page.keyboard.press('ArrowDown');
  same(await page.evaluate(() => document.activeElement.id), 'passwordBtn', 'ArrowDown moves to the next account action');
  await page.keyboard.press('ArrowUp');
  same(await page.evaluate(() => document.activeElement.id), 'adminBtn', 'ArrowUp moves to the previous account action');
  await page.keyboard.press('Escape');
  same(await page.locator('#accountMenu').evaluate((el) => el.open), false, 'keyboard Escape closes it');
  await summary.focus();
  await page.keyboard.press('Space');
  same(await page.locator('#accountMenu').evaluate((el) => el.open), true, 'Space opens the menu');
  await page.keyboard.press('Escape');

  await summary.click();
  await page.locator('#search').click();
  same(await page.locator('#accountMenu').evaluate((el) => el.open), false, 'outside click closes the menu');

  await page.evaluate(() => localStorage.setItem('uiLang', 'en'));
  await page.reload();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page.locator('#accountMenu').waitFor({ state: 'visible' });
  await summary.click();
  same((await page.locator('#adminBtn').innerText()).trim(), 'Admin', 'menu item is translated to English');
  same((await page.locator('#passwordBtn').innerText()).trim(), 'Password', 'password item is translated to English');
  same((await page.locator('#logoutBtn').innerText()).trim(), 'Sign out', 'sign-out item is translated to English');
  check((await summary.getAttribute('aria-label')).includes('Account menu'), 'English accessible name');
  await page.keyboard.press('Escape');
  await context.close();

  const readerContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const readerPage = await readerContext.newPage();
  await login(readerPage, 'reader@example.edu.tr');
  await readerPage.locator('#accountMenu > summary').click();
  same(await readerPage.locator('#adminBtn').isVisible(), false, 'a reader does not get the admin item');
  check(await readerPage.locator('#passwordBtn').isVisible(), 'a reader gets the password item');
  check(await readerPage.locator('#logoutBtn').isVisible(), 'a reader gets the sign-out item');
  await readerContext.close();

  const passwordContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const passwordPage = await passwordContext.newPage();
  await login(passwordPage);
  await passwordPage.route('**/api/password', (route) => route.fulfill({ json: { ok: true } }));
  await passwordPage.locator('#accountMenu > summary').click();
  await passwordPage.locator('#passwordBtn').click();
  await passwordPage.fill('#passwordCurrent', 'demo1234');
  await passwordPage.fill('#passwordNew', 'newdemo1234');
  await passwordPage.locator('#passwordForm button[type=submit]').click();
  await passwordPage.locator('#loginScreen').waitFor({ state: 'visible' });
  same(await passwordPage.locator('#passwordModal').isHidden(), true, 'password change closes the dialog and signs out');
  await passwordContext.close();

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, serviceWorkers: 'block' });
  const mobile = await phone.newPage();
  await login(mobile, 'librarian@example.edu.tr');
  same(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'phone top bar has no horizontal scroll');
  const phoneTrigger = await mobile.locator('#accountMenu > summary').boundingBox();
  check(phoneTrigger.width <= 44, `phone account trigger stays compact (${phoneTrigger.width}px)`);
  await mobile.locator('#accountMenu > summary').click();
  const panel = await mobile.locator('.account-panel').boundingBox();
  check(panel.x >= 0 && panel.x + panel.width <= 390, 'phone account panel stays inside the viewport');
  const phoneItems = await mobile.locator('.account-item').count();
  same(phoneItems, 3, 'phone account menu exposes the three account actions');
  await phone.close();

  same(errors, [], 'no page errors');
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  console.error(serverLog.split('\n').slice(-20).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
