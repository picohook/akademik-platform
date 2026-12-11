// The reader's bottom bar, new view (PR-C): "Yeni alt çubuk" opt-in, "Sayfa X · PDF N/M", the Sayfa düzeni menu, no "Aa".
// Off, the bar is the one that was there before. (real Chromium, demo mode, PDF and EPUB)
// NOT covered: a real iPad / Safari, VoiceOver, a real phone.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS=<dir>] node test/reader-footer.browser.mjs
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
  const books = { pdfBytes: await makePdf(4), epubBytes: await makeEpub() };
  const labelled = await makePdf(4, { printedFrom: 3 });
  browser = await chromium.launch();

  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
  const open = async (page, kind) => {
    await page.locator('.card', { hasText: kind === 'epub' ? 'Menus EPUB' : 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor(); else await page.locator('#epubView iframe').first().waitFor();
    await page.waitForTimeout(900);
  };
  const closeReader = async (page) => {
    await page.evaluate(() => document.getElementById('closeReader').click());
    await page.waitForFunction(() => document.getElementById('reader').hidden);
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
  const setNewFooter = async (page, on) => {
    await page.evaluate(() => { document.getElementById('themeBtn').closest('details').open = true; });
    await (on ? page.check('#readerNewFooter') : page.uncheck('#readerNewFooter'));
    await page.evaluate(() => { document.getElementById('themeBtn').closest('details').open = false; });
  };
  const vis = (page, selector) => page.locator(selector).isVisible();
  const row = (page, id) => page.locator(`#footerLayoutMenu [data-layout-for="${id}"]`);

  // wide window
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await login(page);

    // the new bar is the default; a reader can still switch it off, which keeps the bar as it was
    await open(page, 'pdf');
    same(await page.evaluate(() => document.getElementById('reader').dataset.footer), 'new', 'the new bar is on by default');
    check(!/deneme/i.test(await page.evaluate(() => document.getElementById('readerNewFooter').closest('label').textContent)), 'the switch is no longer labelled as a trial');
    await setNewFooter(page, false);
    same(await page.evaluate(() => document.getElementById('reader').dataset.footer), 'classic', 'off: classic when switched off');
    for (const id of ['fitToggle', 'spreadBtn', 'scrollBtn']) check(await vis(page, `#${id}`), `off: ${id} is where it was`);
    check(!(await vis(page, '#footerAppearance')), 'off: Aa is an EPUB control, as before');
    check(!(await vis(page, '#footerLayoutMenu')), 'off: no Sayfa düzeni menu');
    check(!(await vis(page, '.page-pdf-word')) && !(await vis(page, '#footerPrinted')), 'off: the page box reads as before');
    await shot(page, 'wide-pdf-off');
    const boxed = (sel) => page.evaluate((q) => { const c = getComputedStyle(document.querySelector(q)); return c.borderTopColor !== 'rgba(0, 0, 0, 0)' && parseFloat(c.borderTopWidth) > 0; }, sel);
    check(!(await boxed('#toggleNotes')) && !(await boxed('#themeBtn')), 'off: the top bar buttons have no box');
    check(!(await boxed('#zoomOut')) && !(await boxed('#prevPage')) && !(await boxed('#nextPage')) && !(await boxed('#readerPanelToggle')) && !(await boxed('#fitToggle')) && !(await boxed('#spreadBtn')) && !(await boxed('#scrollBtn')), 'off: the old bottom bar buttons have no box either');
    check(await boxed('#pageInput'), 'off: the page number field keeps its box');
    check(await page.evaluate(() => ['#closeReader span', '#readerPanelToggle span'].every((q) => [...document.querySelectorAll(q)].every((e) => getComputedStyle(e).backgroundColor === 'rgba(0, 0, 0, 0)'))), 'off: no pill behind the label of Kütüphane and Kitap araçları');
    await page.hover('#zoomOut');
    check(await page.evaluate(() => getComputedStyle(document.getElementById('zoomOut')).backgroundColor !== 'rgba(0, 0, 0, 0)'), 'off: a bottom bar button shows a background under the pointer');

    // on
    await setNewFooter(page, true);
    same(await page.evaluate(() => document.getElementById('reader').dataset.footer), 'new', 'on: new bar');
    same(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('readerNewFooter:')).map((k) => localStorage.getItem(k))), ['1'], 'on: the choice is stored');
    for (const id of ['footerAppearance', 'fitToggle', 'spreadBtn', 'scrollBtn']) check(!(await vis(page, `#${id}`)), `on: ${id} is not in the bar`);
    check(await page.evaluate(() => !!document.getElementById('themeBtn').closest('details').querySelector('#epubFont')), 'on: text settings live in Görünüm');
    check(await vis(page, '#footerLayoutMenu'), 'on: Sayfa düzeni menu');
    same(await page.locator('#footerLayoutBtn').getAttribute('aria-label'), 'Sayfa düzeni', 'on: the menu button is named');
    same((await page.locator('#footerLayoutBtn').innerText()).trim(), '▾', 'on: no words beside the icon (only the arrow)');
    check(await vis(page, '.page-pdf-word'), 'on: "PDF" is written before the number');
    check(!(await vis(page, '#footerPrinted')), 'on: no printed page when the PDF has none');
    same(await page.evaluate(() => document.querySelector('.page-jump').innerText.replace(/\s+/g, ' ').trim()), 'PDF / 4', 'on: reads "PDF [n] / 4" (n is the box)');
    same(await page.inputValue('#pageInput'), '1', 'on: the jump box still holds the page');
    const bar = await page.evaluate(() => { const f = document.getElementById('readerFooter'); return { sw: f.scrollWidth, cw: f.clientWidth }; });
    check(bar.sw <= bar.cw, `on: the bar does not overflow ${JSON.stringify(bar)}`);
    await shot(page, 'wide-pdf-on');
    check(!(await boxed('#zoomOut')) && !(await boxed('#footerLayoutBtn')) && !(await boxed('#prevPage')), 'on: bottom bar buttons have no box');
    check(await boxed('#pageInput'), 'on: the page number field keeps its box');
    check(await page.evaluate(() => getComputedStyle(document.querySelector('.tb-notes-group'), '::after').content !== 'none'), 'on: a thin divider follows the notes group');
    check(await page.evaluate(() => getComputedStyle(document.querySelector('.footer-layout'), '::before').content !== 'none'), 'on: a thin divider comes before Sayfa düzeni');

    // menu rows
    await page.click('#footerLayoutBtn');
    check(await vis(page, '#footerLayoutMenu .layout-panel'), 'menu: opens');
    await page.waitForFunction(() => document.getElementById('footerLayoutBtn').getAttribute('aria-expanded') === 'true');
    checks += 1; // menu: says it is open
    same(await page.locator('#footerLayoutMenu [data-layout-for]').evaluateAll((rows) => rows.map((r) => [r.textContent.trim(), r.getAttribute('role'), r.getAttribute('aria-checked')])),
      [['Genişliğe sığdır', 'switch', 'true'], ['Çift sayfa', 'switch', 'false'], ['Sürekli kaydırma', 'switch', 'false']], 'menu: three rows, width fit is on');
    const box = await page.locator('#footerLayoutMenu .layout-panel').boundingBox();
    check(box && box.y + box.height <= 800 && box.y >= 0, `menu: opens upward and stays on screen ${JSON.stringify(box)}`);
    await shot(page, 'wide-pdf-menu');
    await page.keyboard.press('Escape');
    same(await page.locator('#footerLayoutMenu').evaluate((d) => d.open), false, 'menu: Escape closes it');
    same(await page.evaluate(() => document.activeElement.id), 'footerLayoutBtn', 'menu: focus goes back to the button');
    check(await vis(page, '#readerFooter') && (await page.evaluate(() => !document.getElementById('reader').hidden)), 'menu: the reader stays open');

    await page.click('#footerLayoutBtn');
    await row(page, 'spreadBtn').click();
    same(await page.locator('#footerLayoutMenu').evaluate((d) => d.open), false, 'spread: choosing a row closes the menu');
    same(await page.locator('#spreadBtn').getAttribute('aria-pressed'), 'true', 'spread: Çift sayfa is on');
    await page.click('#footerLayoutBtn');
    same(await row(page, 'spreadBtn').getAttribute('aria-checked'), 'true', 'spread: and the row says so');
    await row(page, 'spreadBtn').click();
    same(await page.locator('#spreadBtn').getAttribute('aria-pressed'), 'false', 'spread: off again');

    await page.click('#footerLayoutBtn');
    await row(page, 'fitToggle').click();
    same(await page.locator('#fitToggle').getAttribute('aria-pressed'), 'true', 'fit: width fit turned off (whole page)');
    await page.click('#footerLayoutBtn');
    same(await row(page, 'fitToggle').getAttribute('aria-checked'), 'false', 'fit: the row is off');
    await row(page, 'fitToggle').click();
    same(await page.locator('#fitToggle').getAttribute('aria-pressed'), 'false', 'fit: back to width');

    await page.click('#footerLayoutBtn');
    await row(page, 'scrollBtn').click();
    await page.waitForTimeout(500);
    check(await page.evaluate(() => document.getElementById('reader').classList.contains('scroll-mode')), 'scroll: continuous scroll is on');
    await page.click('#footerLayoutBtn');
    same(await row(page, 'scrollBtn').getAttribute('aria-checked'), 'true', 'scroll: the row says so');
    await row(page, 'scrollBtn').click();
    await page.waitForTimeout(500);
    check(await page.evaluate(() => !document.getElementById('reader').classList.contains('scroll-mode')), 'scroll: and off');

    // a press elsewhere closes the menu
    await page.click('#footerLayoutBtn');
    await page.mouse.click(400, 300);
    same(await page.locator('#footerLayoutMenu').evaluate((d) => d.open), false, 'menu: a press elsewhere closes it');
    // only one menu open at a time
    await page.click('#footerLayoutBtn');
    await page.waitForFunction(() => document.getElementById('footerLayoutBtn').getAttribute('aria-expanded') === 'true');
    await page.click('#themeBtn');
    await page.waitForFunction(() => !document.getElementById('footerLayoutMenu').open);
    checks += 1; // menu: opening Görünüm closes Sayfa düzeni
    await page.waitForFunction(() => document.getElementById('themeBtn').closest('details').open);
    await page.evaluate(() => { document.getElementById('themeBtn').closest('details').open = false; });

    // the printed page
    await closeReader(page);
    await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: labelled }));
    await open(page, 'pdf');
    check(await vis(page, '#footerPrinted'), 'printed: shown when the PDF has printed numbers');
    same((await page.locator('#footerPrinted').textContent()).trim(), 'Sayfa i ·', 'printed: page 1 is roman i');
    await page.fill('#pageInput', '3');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(700);
    same((await page.locator('#footerPrinted').textContent()).trim(), 'Sayfa 1 ·', 'printed: PDF page 3 is printed page 1');
    same(await page.evaluate(() => document.querySelector('.page-jump').innerText.replace(/\s+/g, ' ').trim()), 'Sayfa 1 · PDF / 4', 'printed: "Sayfa 1 · PDF [3] / 4"');
    same(await page.inputValue('#pageInput'), '3', 'printed: the box holds the PDF number');
    await shot(page, 'wide-pdf-printed');
    // off again: the printed text is not part of the old bar
    await setNewFooter(page, false);
    check(!(await vis(page, '#footerPrinted')) && await vis(page, '#fitToggle') && !(await vis(page, '#footerLayoutMenu')), 'off again: the old bar is back');
    await setNewFooter(page, true);
    await closeReader(page);

    // EPUB
    await open(page, 'epub');
    check(!(await vis(page, '#footerLayoutMenu')), 'epub: no Sayfa düzeni (these are PDF tools)');
    check(!(await vis(page, '#footerPrinted')) && !(await vis(page, '.page-pdf-word')) && !(await vis(page, '#pageInput')), 'epub: no PDF page text');
    check(!(await vis(page, '#footerAppearance')), 'epub: no Aa either');
    check(await vis(page, '#zoomIn') && await vis(page, '#zoomOut') && await vis(page, '#footerLocation'), 'epub: text size and the place in the book stay');
    check((await page.locator('#footerLocation').textContent()).trim().endsWith('%'), 'epub: shows the progress');
    await shot(page, 'wide-epub-on');
    await setNewFooter(page, false);
    check(await vis(page, '#footerAppearance'), 'epub, off: Aa is back in the old bar');
    await setNewFooter(page, true);

    // focus mode (PDF)
    await closeReader(page);
    await open(page, 'pdf');
    await page.evaluate(() => { document.getElementById('themeBtn').closest('details').open = true; });
    await page.check('#readerFocus');
    await page.evaluate(() => { document.getElementById('themeBtn').closest('details').open = false; });
    check(!(await vis(page, '#readerFooter')), 'focus: the bar is hidden');
    check(await vis(page, '#leaveFocus'), 'focus: the way out is visible');
    await page.keyboard.press('Tab');
    await page.locator('#leaveFocus').focus();
    await page.keyboard.press('Enter');
    check(await vis(page, '#readerFooter') && !(await page.locator('#readerFocus').isChecked()), 'focus: the way out works from the keyboard');
    // the page is centred in its column when the notes panel is closed (and when it is open)
    for (const notesOpen of [false, true]) {
      await page.evaluate((open) => { document.getElementById('notesPanel').hidden = !open; }, notesOpen);
      await page.waitForTimeout(300);
      const c = await page.evaluate(() => {
        const wrap = document.getElementById('pageWrap').getBoundingClientRect();
        const area = document.getElementById('pageArea');
        const box = area.getBoundingClientRect();
        return { wrap: wrap.left + wrap.width / 2, area: box.left + (area.clientWidth) / 2, scroll: area.scrollWidth > area.clientWidth };
      });
      check(Math.abs(c.wrap - c.area) <= 2, `centre (notes ${notesOpen ? 'open' : 'closed'}): the page sits in the middle of its column ${JSON.stringify(c)}`);
    }
    same(errors, [], 'wide: no page errors');
    await context.close();
  }

  // narrow, touch
  for (const [width, height] of [[390, 800]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await login(page);
    await open(page, 'pdf');
    await setNewFooter(page, true);
    same(await page.evaluate(() => document.getElementById('reader').dataset.footer), 'new', `${width}: new bar`);
    const fit = await page.evaluate(() => {
      const f = document.getElementById('readerFooter');
      const out = [];
      for (const el of f.querySelectorAll('button, summary, input')) {
        const r = el.getBoundingClientRect();
        if (!r.width || !el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true })) continue;
        out.push({ id: el.id, l: r.left, r: r.right, w: r.width, h: r.height, t: r.top });
      }
      return { sw: f.scrollWidth, cw: f.clientWidth, out };
    });
    check(fit.sw <= fit.cw, `${width}: bar does not overflow ${JSON.stringify([fit.sw, fit.cw])}`);
    for (const item of fit.out) check(item.l >= 0 && item.r <= width, `${width}: ${item.id} is on screen ${JSON.stringify(item)}`);
    const layout = fit.out.find((item) => item.id === 'footerLayoutBtn');
    check(layout && layout.w >= 44 && layout.h >= 44, `${width}: Sayfa düzeni is at least 44 px ${JSON.stringify(layout)}`);
    const centres = fit.out.map((item) => item.t + item.h / 2);
    check(Math.max(...centres) - Math.min(...centres) < 6, `${width}: the bar is one row ${JSON.stringify(centres)}`);
    await shot(page, `${width}-pdf-on`);
    await page.tap('#footerLayoutBtn');
    const rows = await page.locator('#footerLayoutMenu [data-layout-for]').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { h: r.height, l: r.left, r: r.right }; }));
    check(rows.every((r) => r.h >= 44 && r.l >= 0 && r.r <= 390), `${width}: rows are 44 px high and on screen ${JSON.stringify(rows)}`);
    same(await page.locator('#layoutZoomLabel').textContent(), await page.locator('#zoomLabel').textContent(), `${width}: the menu shows the zoom`);
    const before = await page.locator('#zoomLabel').textContent();
    await page.tap('#layoutZoomIn');
    check(await page.locator('#zoomLabel').textContent() !== before, `${width}: + in the menu zooms`);
    same(await page.locator('#layoutZoomLabel').textContent(), await page.locator('#zoomLabel').textContent(), `${width}: and the menu follows`);
    same(await page.locator('#footerLayoutMenu').evaluate((d) => d.open), true, `${width}: the menu stays open while zooming`);
    check((await page.locator('.layout-zoom button').first().boundingBox()).height >= 44 - 4, `${width}: zoom buttons are finger-sized`);
    await shot(page, `${width}-pdf-menu`);
    await page.tap('#footerLayoutMenu [data-layout-for="spreadBtn"]');
    same(await page.locator('#spreadBtn').getAttribute('aria-pressed'), 'true', `${width}: a tap on a row works`);
    same(errors, [], `${width}: no page errors`);
    await context.close();
  }

  console.log(`reader-footer: ${checks} checks passed`);
} finally {
  await browser?.close();
  server.kill();
}
