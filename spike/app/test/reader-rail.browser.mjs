// The reader's left rail and navigation panel (PR-B): icons, the active tool, one panel without repeated tabs beside
// the rail, and the narrow-window way in ("Kitap araçları" and the four tabs). (real Chromium, demo mode, PDF and EPUB)
// NOT covered: a real iPad / Safari, VoiceOver, a real phone.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS=<dir>] node test/reader-rail.browser.mjs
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

  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
  const open = async (page, kind) => {
    await page.locator('.card', { hasText: kind === 'epub' ? 'Menus EPUB' : 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor(); else await page.locator('#epubView iframe').first().waitFor();
    await page.waitForTimeout(900);
  };
  const login = async (page) => {
    await routeBooks(page, books);
    await page.goto(`${base}/?lang=tr`);
    await page.locator('#adminLogin > summary').click();
    await page.fill('#loginEmail', 'librarian@example.edu.tr');
    await page.fill('#loginPassword', 'demo1234');
    await page.locator('#adminLogin button[type=submit]').click();
    await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  };
  const roles = (page) => page.evaluate(() => ['tocView', 'searchView', 'bookmarksView', 'pagesView'].map((id) => document.getElementById(id).getAttribute('role')));

  // wide window: the rail
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await login(page);
    for (const kind of ['pdf', 'epub']) {
      const label = `wide/${kind}`;
      await open(page, kind);
      const rail = ['toggleToc', 'railSearch', 'railBookmarks', ...(kind === 'pdf' ? ['railPages'] : [])];
      for (const id of rail) {
        check(await page.locator(`#${id}`).isVisible(), `${label}: ${id} is on the rail`);
        check(await page.locator(`#${id} svg.rail-ico`).count() === 1, `${label}: ${id} has an icon`);
        check((await page.locator(`#${id}`).textContent()).trim().length > 2, `${label}: ${id} has a short label`);
        const box = await page.locator(`#${id}`).boundingBox();
        check(box.width >= 44 && box.height >= 44, `${label}: ${id} is at least 44 px ${JSON.stringify(box)}`);
      }
      if (kind === 'epub') check(!(await page.locator('#railPages').isVisible()), `${label}: Sayfalar is a PDF tool`);
      check(!(await page.locator('#readerPanelToggle').isVisible()), `${label}: no Paneli göster button beside the rail`);
      same(await page.locator('#tocPanel').isHidden(), true, `${label}: the panel starts closed`);
      same(await roles(page), ['region', 'region', 'region', 'region'], `${label}: the views are regions, not tab panels`);
      await page.click('#railSearch');
      check(await page.locator('#tocPanel').isVisible(), `${label}: the rail opens the panel`);
      same(await page.locator('.toc-tabs').isHidden(), true, `${label}: its four tabs are not repeated`);
      same((await page.locator('#tocPanelTitle').textContent()).trim(), 'Ara', `${label}: the panel is titled with the tool`);
      same(await page.locator('#railSearch').getAttribute('aria-expanded'), 'true', `${label}: the open tool says so`);
      same(await page.locator('#toggleToc').getAttribute('aria-expanded'), 'false', `${label}: the others do not`);
      const style = await page.evaluate(() => { const b = document.getElementById('railSearch'); const l = b.querySelector('span'); return { weight: getComputedStyle(l).fontWeight, shadow: getComputedStyle(b).boxShadow }; });
      check(Number(style.weight) >= 600 && style.shadow !== 'none', `${label}: active tool is not shown by colour alone ${JSON.stringify(style)}`);
      await shot(page, `${label}-search`);
      await page.click('#railBookmarks');
      same((await page.locator('#tocPanelTitle').textContent()).trim(), 'Yer imleri', `${label}: switching tool changes the title`);
      same(await page.locator('#bookmarksView').isVisible(), true, `${label}: and the view`);
      await page.click('#railBookmarks');
      same(await page.locator('#tocPanel').isHidden(), true, `${label}: the same button closes the panel`);
      same(await page.evaluate(() => document.activeElement.id), 'railBookmarks', `${label}: focus stays on that rail button`);
      await page.click('#toggleToc');
      same((await page.locator('#tocPanelTitle').textContent()).trim(), 'İçindekiler', `${label}: contents`);
      await shot(page, `${label}-toc`);
      await page.click('#closeToc');
      same(await page.locator('#tocPanel').isHidden(), true, `${label}: Kapat closes it`);
      same(await page.evaluate(() => document.activeElement.id), 'toggleToc', `${label}: Kapat gives focus back to the open tool's rail button`);
      // Escape from inside the panel (the search box has focus when Ara opens), and from the panel's own content
      await page.click('#railSearch');
      await page.locator('#bookSearch').focus();
      same(await page.evaluate(() => document.activeElement.id), 'bookSearch', `${label}: the cursor is in the search box`);
      await page.keyboard.press('Escape');
      same(await page.locator('#tocPanel').isHidden(), true, `${label}: Escape in the search box closes the panel`);
      same(await page.evaluate(() => document.activeElement.id), 'railSearch', `${label}: and focus is on Ara`);
      same(await page.evaluate(() => document.getElementById('reader').hidden), false, `${label}: the reader stays open`);
      await page.click('#railBookmarks');
      await page.locator('#closeToc').focus();
      await page.keyboard.press('Escape');
      same(await page.locator('#tocPanel').isHidden(), true, `${label}: Escape on Kapat closes the panel`);
      same(await page.evaluate(() => document.activeElement.id), 'railBookmarks', `${label}: and focus is on Yer imleri`);
      await page.evaluate(() => document.getElementById('closeReader').click());
      await page.waitForFunction(() => document.getElementById('reader').hidden);
    }
    same(errors, [], 'wide: no page errors');
    // resizing across 900 px swaps the roles and the controls without reopening the book
    await open(page, 'pdf');
    await page.setViewportSize({ width: 800, height: 800 });
    await page.waitForTimeout(300);
    same(await roles(page), ['tabpanel', 'tabpanel', 'tabpanel', 'tabpanel'], 'resize: narrow gives tab panels');
    check(await page.locator('#readerPanelToggle').isVisible() && await page.locator('.tool-rail').isHidden(), 'resize: and Kitap araçları instead of the rail');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    same(await roles(page), ['region', 'region', 'region', 'region'], 'resize: wide gives regions again');
    await context.close();
  }

  // narrow window: no rail, "Kitap araçları" and the tabs
  for (const [width, height] of [[768, 900], [390, 800]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 500, isMobile: width < 500 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await login(page);
    for (const kind of ['pdf', 'epub']) {
      const label = `${width}/${kind}`;
      await open(page, kind);
      same(await page.locator('.tool-rail').isHidden(), true, `${label}: no rail`);
      const toggle = page.locator('#readerPanelToggle');
      check(await toggle.isVisible(), `${label}: Kitap araçları is in the footer`);
      same(await toggle.getAttribute('aria-label'), 'Kitap araçları', `${label}: its name`);
      same(await toggle.getAttribute('aria-expanded'), 'false', `${label}: closed`);
      await toggle.click();
      check(await page.locator('#tocPanel').isVisible(), `${label}: it opens the panel`);
      same(await toggle.getAttribute('aria-expanded'), 'true', `${label}: and says so`);
      check(await page.locator('.toc-tabs').isVisible(), `${label}: the four tabs are the way between tools`);
      same(await roles(page), ['tabpanel', 'tabpanel', 'tabpanel', 'tabpanel'], `${label}: the views are tab panels`);
      const tabs = await page.locator('.toc-tabs [role=tab]:visible').count();
      same(tabs, kind === 'pdf' ? 4 : 3, `${label}: every tool is reachable (${tabs} tabs)`);
      await page.click('#tabSearch');
      same(await page.locator('#searchView').isVisible(), true, `${label}: Ara opens from its tab`);
      same((await page.locator('#tocPanelTitle').textContent()).trim(), 'Ara', `${label}: title follows`);
      await page.click('#tabBookmarks');
      same(await page.locator('#bookmarksView').isVisible(), true, `${label}: Yer imleri opens from its tab`);
      await shot(page, `${label}-drawer`);
      await page.click('#closeToc');
      same(await page.locator('#tocPanel').isHidden(), true, `${label}: Kapat closes the drawer`);
      same(await page.evaluate(() => document.activeElement.id), 'readerPanelToggle', `${label}: Kapat gives focus back to Kitap araçları`);
      await toggle.click();
      await page.locator('#closeToc').focus();
      await page.keyboard.press('Escape');
      same(await page.locator('#tocPanel').isHidden(), true, `${label}: Escape closes the drawer`);
      same(await page.evaluate(() => document.activeElement.id), 'readerPanelToggle', `${label}: and focus is on Kitap araçları`);
      same(await page.evaluate(() => document.getElementById('reader').hidden), false, `${label}: the reader stays open`);
      await page.evaluate(() => document.getElementById('closeReader').click());
      await page.waitForFunction(() => document.getElementById('reader').hidden);
    }
    same(errors, [], `${width}: no page errors`);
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
