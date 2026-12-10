import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAccountMenu } from './helpers/account-menu.mjs';

// The sign-in page of an institution's own deployment (BRAND_MODE=institution), in a real Chromium
// against server.mjs in demo mode:
//   * the institution's name and logo, nothing that says LibEdge, before and after sign-in, in both
//     languages;
//   * an ordinary e-mail/password form that is open without a click, for a reader and a librarian;
//   * a wrong password keeps it there with the error; signing out comes back to it;
//   * it fits a phone, with a long institution name.
// The LibEdge face is covered by login-ui.browser.mjs.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS_DIR=<dir>] node test/institution-login.browser.mjs

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const appDir = fileURLToPath(new URL('../', import.meta.url));
const shotsDir = process.env.SHOTS_DIR || '';
const NAME = 'Örnek Üniversitesi Kütüphane ve Dokümantasyon Daire Başkanlığı';

let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.equal(actual, expected, message); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = {
  ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development',
  BRAND_MODE: 'institution', BRAND_NAME: NAME, BRAND_TAGLINE: '',
  // any PNG will do as the institution's logo
  BRAND_LOGO_FILE: path.join(appDir, 'public/icons/icon-192.png'),
};
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });

let browser;
try {
  for (let attempt = 0; ; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up yet */ }
    if (attempt === 300) throw new Error(`server did not start:\n${serverLog}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || process.env.CHROME_PATH || undefined });
  const shoot = async (page, name) => {
    if (!shotsDir) return;
    await mkdir(shotsDir, { recursive: true });
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
  };
  // Everything a person can read or have read out: the text on screen, the title, labels and links.
  const traces = (page) => page.evaluate(() => {
    const shown = [document.title, document.body.innerText];
    for (const element of document.querySelectorAll('[href], [aria-label], [title], [alt], [placeholder]')) {
      for (const attr of ['href', 'aria-label', 'title', 'alt', 'placeholder']) shown.push(element.getAttribute(attr) || '');
    }
    return shown.filter((value) => /libedge/i.test(value));
  });
  const signIn = async (page, email, password = 'demo1234') => {
    await page.fill('#loginEmail', email);
    await page.fill('#loginPassword', password);
    await page.locator('#adminLogin button[type=submit]').click();
  };

  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base);
  await page.locator('#loginScreen').waitFor({ state: 'visible' });
  await page.waitForFunction((name) => document.title === `LibRead — ${name}`, NAME);
  check(await page.locator('#loginEmail').isVisible(), 'the e-mail field is open without a click');
  check(await page.locator('#loginPassword').isVisible(), 'the password field is open without a click');
  same(await page.locator('#adminLogin > summary').isVisible(), false, 'no "administrator" fold');
  same(await page.locator('#ssoLogin').count(), 0, 'no LibEdge sign-in button');
  same((await page.locator('.institution-name').innerText()).trim(), NAME, 'institution name in the header');
  same(await page.locator('.institution-logo').evaluate((img) => img.complete && img.naturalWidth > 0), true, 'logo loaded');
  check((await page.locator('.product-access-note').innerText()).includes('kurumunuzun size verdiği'), 'how to sign in');
  assert.deepEqual(await traces(page), [], 'no LibEdge on the sign-in page'); checks += 1;
  await shoot(page, 'institution-desktop-login');

  await signIn(page, 'reader@example.edu.tr', 'wrong-password');
  await page.locator('#loginError').waitFor({ state: 'visible' });
  check(await page.locator('#loginPassword').isVisible(), 'the form stays after a wrong password');

  await signIn(page, 'reader@example.edu.tr');
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  same(await page.locator('#openUpload').isVisible(), false, 'a reader does not get "+ Kitap ekle"');
  check(await page.locator('.lr-institution').isVisible(), 'the institution is named inside the application');
  same((await page.locator('.lr-institution').innerText()).trim(), NAME, 'its name under the product logo');
  same(await page.locator('.lr-sidebar').evaluate((el) => el.scrollWidth <= el.clientWidth), true, 'a long name does not widen the sidebar');
  check((await page.locator('#siteFooter').innerText()).includes(NAME), 'footer name');
  await page.locator('.lr-nav-item[data-view="favorites"]').click();
  await page.waitForURL(`${base}/favorites`);
  await page.locator('.lr-nav-item[data-view="all"]').click();
  assert.deepEqual(await traces(page), [], 'no LibEdge inside the application'); checks += 1;
  await shoot(page, 'institution-desktop-library');

  // signing out reloads the page: wait for the new one before typing into it
  await openAccountMenu(page);
  await Promise.all([page.waitForEvent('load'), page.locator('#logoutBtn').click()]);
  await page.locator('#loginScreen').waitFor({ state: 'visible' });
  check(await page.locator('#loginPassword').isVisible(), 'signing out returns to the open form');
  await signIn(page, 'librarian@example.edu.tr');
  await page.locator('#openUpload').waitFor({ state: 'visible' });
  check(await page.locator('#openUpload').isVisible(), 'a librarian gets "+ Kitap ekle"');
  assert.deepEqual(errors, [], 'no page errors'); checks += 1;
  await context.close();

  const phone = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true });
  const mobile = await phone.newPage();
  await mobile.goto(base);
  await mobile.locator('#loginPassword').waitFor({ state: 'visible' });
  same(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll');
  const box = await mobile.locator('.login-card').boundingBox();
  const header = await mobile.locator('.product-header').boundingBox();
  check(box.x >= header.x - 1 && box.x + box.width <= header.x + header.width + 1, 'the sign-in card stays inside the page margins');
  await shoot(mobile, 'institution-phone-login');
  await mobile.evaluate(() => localStorage.setItem('uiLang', 'en'));
  await mobile.reload();
  await mobile.waitForFunction(() => document.querySelector('.product-access-note')?.textContent.includes('your institution gave you'));
  same((await mobile.locator('.institution-name').innerText()).trim(), NAME, 'the name is not translated');
  assert.deepEqual(await traces(mobile), [], 'no LibEdge in English'); checks += 1;
  await shoot(mobile, 'institution-phone-login-en');
  await phone.close();

  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  console.error(serverLog.split('\n').slice(-15).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
