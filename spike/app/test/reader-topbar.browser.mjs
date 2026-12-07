// The reader's top bar (PR-A of the toolbar simplification): which buttons are on screen at 1280 / 900 / 390 px,
// that nothing overflows, that icon-only buttons keep their names, that the touch targets are big enough, and
// that the Diğer menu holds the language switch and, on a phone, Görünüm / Not bırak / the eye.
// (real Chromium, demo mode, a PDF and an EPUB).
// NOT covered: a real iPad / Safari, VoiceOver, and a real phone's touch behaviour.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS=<dir>] node test/reader-topbar.browser.mjs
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

  const openBook = async (page, kind) => {
    await page.locator('.card', { hasText: kind === 'epub' ? 'Menus EPUB' : 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor();
    else await page.locator('#epubView iframe').first().waitFor();
    await page.waitForTimeout(400);
  };
  const state = (page) => page.evaluate(() => {
    const shown = (id) => { const el = document.getElementById(id); return Boolean(el && !el.hidden && el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true })); };
    const box = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
    const top = document.querySelector('.reader-top');
    return {
      overflowPage: document.documentElement.scrollWidth > window.innerWidth,
      overflowBar: top.scrollWidth > top.clientWidth + 1,
      shown: Object.fromEntries(['closeReader', 'readerTitle', 'stickyAddBtn', 'toggleNotes', 'stickyToggleBtn', 'raBtn', 'themeBtn', 'moreMenuBtn', 'readerLangBtn'].map((id) => [id, shown(id)])),
      small: ['closeReader', 'stickyAddBtn', 'toggleNotes', 'stickyToggleBtn', 'raBtn', 'themeBtn', 'moreMenuBtn'].filter((id) => shown(id) && Math.min(...box(id)) < 40),
      labelShown: (id) => null,
      sayfa: document.getElementById('pageInput')?.value,
    };
  });
  const labelVisible = (page, id) => page.evaluate((target) => {
    const label = document.querySelector(`#${target} .tb-label`);
    if (!label) return false;
    const r = label.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }, id);
  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };

  for (const [width, height, tier] of [[1280, 800, 'wide'], [900, 800, 'mid'], [390, 800, 'phone']]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: tier === 'phone', isMobile: tier === 'phone' });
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

    for (const kind of ['pdf', 'epub']) {
      const label = `${tier}/${kind}`;
      await openBook(page, kind);
      const s = await state(page);
      check(!s.overflowPage && !s.overflowBar, `${label}: the bar does not overflow ${JSON.stringify({ page: s.overflowPage, bar: s.overflowBar })}`);
      same(s.small, [], `${label}: every visible bar button is at least 40 px`);
      check(s.shown.closeReader && s.shown.readerTitle && s.shown.toggleNotes && s.shown.moreMenuBtn, `${label}: back, title, Notlar and Diğer are on screen`);
      same(s.shown.readerLangBtn, false, `${label}: the language switch is not in the bar`);
      same(await page.locator('#readerTitle').getAttribute('title'), await page.locator('#readerTitle').textContent(), `${label}: the full title is in the tooltip`);
      check((await page.locator('#readerTitle').textContent()).endsWith(kind.toUpperCase()), `${label}: the title names the format`);
      const raShown = await page.evaluate(() => !document.getElementById('raBtn').hidden);
      if (tier === 'phone') {
        same([s.shown.stickyAddBtn, s.shown.stickyToggleBtn, s.shown.themeBtn], [false, false, false], `${label}: Görünüm, Not bırak and the eye are not in the bar`);
        if (raShown) check(s.shown.raBtn && await labelVisible(page, 'raBtn'), `${label}: Sesli oku stays on screen with its word`);
        await page.click('#moreMenuBtn');
        for (const id of ['phoneAppearanceBtn', 'phoneAddNoteBtn', 'phoneToggleNotesBtn', 'readerLangBtn', 'bookInfoBtn']) {
          check(await page.locator(`#${id}`).isVisible(), `${label}: ${id} is in the Diğer menu`);
        }
        const langBox = await page.locator('#readerLangBtn').boundingBox();
        check(Math.min(langBox.width, langBox.height) >= 44, `${label}: the language button is at least 44 px on a touch screen ${JSON.stringify(langBox)}`);
        const menuBox = await page.locator('#moreMenuBtnPanel').boundingBox();
        check(menuBox.x >= 0 && menuBox.x + menuBox.width <= width && menuBox.y + menuBox.height <= height, `${label}: the Diğer menu fits the screen ${JSON.stringify(menuBox)}`);
        await shot(page, `${label}-more`);
        await page.click('#phoneAppearanceBtn');
        check(await page.locator('#themeSwatches').isVisible(), `${label}: Görünüm opens from Diğer`);
        same(await page.evaluate(() => document.querySelectorAll('.reader-menu[open]').length), 1, `${label}: only one menu is open`);
        await shot(page, `${label}-appearance`);
        await page.keyboard.press('Escape');
        same(await page.evaluate(() => document.activeElement.id), 'moreMenuBtn', `${label}: Escape returns focus to Diğer`);
        same(await page.evaluate(() => document.getElementById('reader').hidden), false, `${label}: and the reader stays open`);
        await page.click('#moreMenuBtn');
        await page.click('#phoneToggleNotesBtn');
        same(await page.locator('#stickyToggleBtn').getAttribute('aria-label'), 'Notları göster', `${label}: the eye row hides the notes`);
        await page.click('#moreMenuBtn');
        same((await page.locator('#phoneToggleNotesBtn').textContent()).trim(), 'Notları göster', `${label}: and the row names the next action`);
        await page.click('#phoneToggleNotesBtn');
        await page.click('#moreMenuBtn');
        await page.click('#phoneAddNoteBtn');
        same(await page.locator('#stickyAddBtn').getAttribute('aria-pressed'), 'true', `${label}: Not bırak from Diğer starts a note`);
        await page.keyboard.press('Escape');
      } else {
        check(s.shown.stickyAddBtn && s.shown.stickyToggleBtn && s.shown.themeBtn, `${label}: Görünüm, Not bırak and the eye are in the bar`);
        if (raShown) check(s.shown.raBtn, `${label}: Sesli oku is in the bar`);
        const labelled = tier === 'wide';
        for (const id of ['stickyAddBtn', 'toggleNotes', 'themeBtn']) same(await labelVisible(page, id), labelled, `${label}: ${id} label ${labelled ? 'shown' : 'hidden (icon only)'}`);
        same(await page.locator('#stickyAddBtn').getAttribute('aria-label'), 'Not bırak', `${label}: the icon button keeps its name`);
        check((await page.locator('#themeBtn').textContent()).includes('Görünüm'), `${label}: Görünüm keeps its word in the name`);
        check((await page.locator('#toggleNotes').textContent()).includes('Notlar'), `${label}: Notlar keeps its word in the name`);
        check(await page.locator('#noteCount').isVisible(), `${label}: the note count stays visible`);
        await page.click('#moreMenuBtn');
        check(await page.locator('#readerLangBtn').isVisible(), `${label}: the language switch is in Diğer`);
        await shot(page, `${label}-more`);
        const pageBefore = await page.locator('#pageInput').inputValue();
        await page.click('#readerLangBtn');
        same(await page.evaluate(() => document.querySelectorAll('.reader-menu[open]').length), 0, `${label}: switching the language folds Diğer away`);
        same(await page.evaluate(() => document.activeElement.id), 'moreMenuBtn', `${label}: and focus goes back to Diğer`);
        same(await page.locator('#pageInput').inputValue(), pageBefore, `${label}: the reading position is unchanged`);
        same(await page.evaluate(() => document.getElementById('reader').hidden), false, `${label}: the reader stays open`);
        check((await page.locator('#stickyAddBtn').getAttribute('aria-label')) === 'Leave a note', `${label}: the bar is in English`);
        await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; });
        await page.click('#readerLangBtn');
      }
      await shot(page, `${label}`);
      await page.evaluate(() => document.getElementById('closeReader').click());
      await page.waitForFunction(() => document.getElementById('reader').hidden);
    }
    same(errors, [], `${tier}: no page errors`);
    await context.close();
  }
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  console.error(serverLog.split('\n').slice(-12).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
