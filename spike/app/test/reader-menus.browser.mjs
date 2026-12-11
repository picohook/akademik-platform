// The reader's two menus (Görünüm, Diğer), the Escape order and the names the controls expose
// (real Chromium, demo mode, a PDF and an EPUB).
//
// What is covered: Escape closes the open menu first and never reaches the reader close behind it; focus goes
// back to the button that opened the menu; a click outside closes it; switching to the other menu and pressing
// the same button again; a menu does not survive a book change; focus mode leaves one step at a time; the
// "Aa" button toggles the same menu; the menu buttons say whether they are open; the note toggle and the
// language button have names that match what is on screen.
// NOT covered: a real iPad / Safari (VoiceOver), and the visual design (this change has none).
//
//   PLAYWRIGHT_MODULE=<path to playwright> node test/reader-menus.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { makeEpub, makePdf, routeBooks } from './helpers/reader-books.mjs';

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
  const books = { pdfBytes: await makePdf(), epubBytes: await makeEpub() };
  browser = await chromium.launch();

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await routeBooks(page, books);
  await page.goto(`${base}/?lang=tr`);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });

  const openBook = async (kind) => {
    await page.locator('.card', { hasText: kind === 'epub' ? 'Menus EPUB' : 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor();
    else await page.locator('#epubView iframe').first().waitFor();
    await page.waitForTimeout(500);
  };
  const snapshot = () => page.evaluate(() => ({
    readerOpen: !document.getElementById('reader').hidden,
    focusMode: document.getElementById('reader').classList.contains('reading-focus'),
    openMenus: [...document.querySelectorAll('.reader-menu[open] > summary')].map((summary) => summary.id),
    active: document.activeElement?.id || document.activeElement?.tagName,
    toc: !document.getElementById('tocPanel').hidden,
  }));
  const press = async (key) => { await page.keyboard.press(key); await page.waitForTimeout(150); };

  for (const kind of ['pdf', 'epub']) {
    const label = kind.toUpperCase();
    await openBook(kind);
    same((await snapshot()).readerOpen, true, `${label}: the reader is open`);

    // Escape closes the open menu first and stays out of the reader close
    for (const [summary, name] of [['#themeBtn', 'Görünüm'], ['#moreMenuBtn', 'Diğer']]) {
      await page.click(summary);
      same((await snapshot()).openMenus, [summary.slice(1)], `${label}: ${name} opens`);
      await press('Escape');
      let now = await snapshot();
      same([now.readerOpen, now.openMenus.length], [true, 0], `${label}: Escape with ${name} open closes only the menu`);
      same(now.active, summary.slice(1), `${label}: focus goes back to ${name}`);
    }

    // Escape pressed from a control inside the menu does the same, and focus is not lost
    await page.click('#themeBtn');
    await page.focus('#readerFocus');
    await press('Escape');
    let now = await snapshot();
    same([now.readerOpen, now.openMenus.length, now.active], [true, 0, 'themeBtn'], `${label}: Escape inside the menu closes it and returns focus to the opener`);

    // the order: menu, then the panel, then the reader
    await page.click('#toggleToc');
    await page.click('#moreMenuBtn');
    await press('Escape');
    now = await snapshot();
    same([now.readerOpen, now.toc, now.openMenus.length], [true, true, 0], `${label}: first Escape: the menu only, the contents panel stays`);
    await press('Escape');
    now = await snapshot();
    same([now.readerOpen, now.toc], [true, false], `${label}: second Escape: the panel closes, the reader stays`);

    // a menu is replaced by the other one, and the same button closes it
    await page.click('#moreMenuBtn');
    await page.click('#themeBtn');
    same((await snapshot()).openMenus, ['themeBtn'], `${label}: opening the other menu closes the first`);
    await page.click('#themeBtn');
    same((await snapshot()).openMenus, [], `${label}: pressing the same button closes the menu`);

    // a click outside closes it; a click inside does not
    await page.click('#themeBtn');
    await page.locator('#themeSwatches button[data-theme-choice="sepia"]').click();
    same((await snapshot()).openMenus, ['themeBtn'], `${label}: a click inside the menu keeps it open`);
    await page.mouse.click(720, 600);
    await page.waitForTimeout(150);
    same((await snapshot()).openMenus, [], `${label}: a click outside closes the menu`);
    await page.locator('#themeSwatches').evaluate(() => {}).catch(() => {});

    // the menu buttons say whether they are open and what they control
    for (const summary of ['#themeBtn', '#moreMenuBtn']) {
      const read = () => page.evaluate((selector) => {
        const element = document.querySelector(selector);
        const panel = document.getElementById(element.getAttribute('aria-controls') || '');
        return { expanded: element.getAttribute('aria-expanded'), hasPanel: Boolean(panel), panelName: panel?.getAttribute('aria-labelledby') || '' };
      }, summary);
      let info = await read();
      same([info.expanded, info.hasPanel, info.panelName], ['false', true, summary.slice(1)], `${label}: ${summary} closed: expanded=false, names its panel`);
      await page.click(summary);
      await page.waitForTimeout(100); // the toggle event is queued, not synchronous
      same((await read()).expanded, 'true', `${label}: ${summary} open: expanded=true`);
      await press('Escape');
      same((await read()).expanded, 'false', `${label}: ${summary} after Escape: expanded=false`);
    }

    // focus mode leaves one step at a time
    await page.click('#themeBtn');
    await page.locator('#readerFocus').check();
    await page.mouse.click(720, 600);
    now = await snapshot();
    same([now.focusMode, now.readerOpen], [true, true], `${label}: focus mode is on`);
    await press('Escape');
    now = await snapshot();
    same([now.focusMode, now.readerOpen], [false, true], `${label}: Escape leaves focus mode and the reader stays open`);

    // the note toggle names its action; it is not also a pressed toggle
    const stickyToggle = () => page.evaluate(() => {
      const button = document.getElementById('stickyToggleBtn');
      return { name: button.getAttribute('aria-label'), pressed: button.hasAttribute('aria-pressed') };
    });
    let toggle = await stickyToggle();
    same(toggle, { name: 'Notları gizle', pressed: false }, `${label}: the note toggle names its action and is not a pressed toggle`);
    await page.click('#stickyToggleBtn');
    toggle = await stickyToggle();
    same(toggle, { name: 'Notları göster', pressed: false }, `${label}: and the name follows the state`);
    await page.click('#stickyToggleBtn');

    // the Görünüm button is named by its own word, not by the active theme
    const themeName = await page.evaluate(() => document.getElementById('themeBtn').getAttribute('aria-label'));
    check(themeName === null || themeName.includes('Görünüm'), `${label}: the Görünüm button's name is not replaced by the theme name: ${themeName}`);

    // the language button's name contains what is written on it
    const lang = await page.evaluate(() => {
      const button = document.getElementById('readerLangBtn');
      return { visible: button.textContent.trim(), name: button.getAttribute('aria-label') };
    });
    check(lang.name.toLowerCase().includes(lang.visible.toLowerCase()), `${label}: the language button's name contains its visible text: ${JSON.stringify(lang)}`);
    same(await page.locator('#readerLangBtn').getAttribute('lang'), 'en', `${label}: and the name is marked as English`);

    // a menu does not survive leaving the book with the keyboard
    await page.click('#moreMenuBtn');
    await page.focus('#closeReader');
    await press('Enter');
    await page.waitForFunction(() => document.getElementById('reader').hidden);
    await openBook(kind === 'pdf' ? 'epub' : 'pdf');
    same((await snapshot()).openMenus, [], `${label}: a new book opens with both menus closed`);
    await page.evaluate(() => document.getElementById('closeReader').click());
    await page.waitForFunction(() => document.getElementById('reader').hidden);
  }

  // "Aa" is another way to open the Görünüm menu: pressing it twice opens and closes it.
  // It lives in the classic bottom bar; the new bar (the default) moves the text settings into Görünüm.
  await page.evaluate(() => { const box = document.getElementById('readerNewFooter'); box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); });
  await openBook('epub');
  await page.click('#footerAppearance');
  same((await snapshot()).openMenus, ['themeBtn'], '"Aa" opens the Görünüm menu');
  await page.click('#footerAppearance');
  same((await snapshot()).openMenus, [], '"Aa" pressed again closes it');
  await page.click('#footerAppearance');
  await press('Escape');
  const aa = await snapshot();
  same([aa.openMenus.length, aa.readerOpen], [0, true], 'Escape closes the menu "Aa" opened');
  await press('Escape');
  same((await snapshot()).readerOpen, false, 'and a further Escape closes the reader');

  check(errors.length === 0, `no page errors: ${errors.join('|')}`);
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
