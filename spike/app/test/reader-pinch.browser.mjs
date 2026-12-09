// Two-finger pinch zoom on a PDF: the document zooms (not the browser window), the spot between the fingers stays, one finger
// still scrolls / turns pages, a zoomed page is panned and not turned. (real Chromium with touch events, demo mode)
// NOT covered: real iOS Safari / iPad (its own gesture events), a real phone.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS=<dir>] node test/reader-pinch.browser.mjs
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
  browser = await chromium.launch();
  const open = async (page, kind) => {
    await page.locator('.card', { hasText: kind === 'epub' ? 'Menus EPUB' : 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor(); else await page.locator('#epubView iframe').first().waitFor();
    await page.waitForTimeout(900);
  };
  const zoom = async (page) => parseInt(await page.locator('#zoomLabel').textContent(), 10);

  for (const [width, height, label] of [[390, 800, 'phone'], [820, 1100, 'ipad']]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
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
    await open(page, 'pdf');
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const area = await page.locator('#pageArea').boundingBox();
    const cx = area.x + area.width / 2;
    const cy = area.y + 200;

    check(await page.evaluate(() => getComputedStyle(document.getElementById('pageArea')).touchAction) === 'pan-x pan-y', `${label}: the page area leaves pinch to the reader`);

    // spread: zoom in
    const startPage = await page.inputValue('#pageInput'); // the demo user's saved place from the previous run
    const before = await zoom(page);
    await touch('touchStart', [[cx - 40, cy], [cx + 40, cy]]);
    await touch('touchMove', [[cx - 70, cy], [cx + 70, cy]]);
    await touch('touchMove', [[cx - 100, cy], [cx + 100, cy]]);
    const live = await page.evaluate(() => document.getElementById('pageWrap').style.transform);
    check(/scale\(/.test(live), `${label}: the page follows the fingers while they are down (${live})`);
    await touch('touchEnd', []);
    await page.waitForTimeout(900);
    const after = await zoom(page);
    check(after > before * 1.5, `${label}: spreading zooms the document in (${before}% -> ${after}%)`);
    same(await page.evaluate(() => document.getElementById('pageWrap').style.transform), '', `${label}: the live transform is cleared`);
    check(await page.evaluate(() => window.visualViewport.scale) === 1, `${label}: the browser window did not zoom`);
    same(await page.inputValue('#pageInput'), startPage, `${label}: no page turn from the pinch`);
    check(await page.evaluate(() => document.getElementById('pageArea').scrollWidth > document.getElementById('pageArea').clientWidth), `${label}: the zoomed page is wider than the window (can be panned)`);

    // a sideways swipe on a zoomed page pans, it does not turn the page
    await touch('touchStart', [[cx + 80, cy]]);
    await touch('touchMove', [[cx - 10, cy]]);
    await touch('touchMove', [[cx - 120, cy]]);
    await touch('touchEnd', []);
    await page.waitForTimeout(500);
    same(await page.inputValue('#pageInput'), startPage, `${label}: a sideways swipe on a zoomed page does not turn it`);

    // pinch together: zoom out, down to the floor
    for (let i = 0; i < 3; i += 1) {
      await touch('touchStart', [[cx - 120, cy], [cx + 120, cy]]);
      await touch('touchMove', [[cx - 60, cy], [cx + 60, cy]]);
      await touch('touchMove', [[cx - 10, cy], [cx + 10, cy]]);
      await touch('touchEnd', []);
      await page.waitForTimeout(700);
    }
    const small = await zoom(page);
    check(small < after && small >= 50, `${label}: pinching together zooms out and stops at 50% (${small}%)`);

    // the +/- buttons still work and agree with the label
    const beforeButton = await zoom(page);
    await page.evaluate(() => document.getElementById('zoomIn').click());
    await page.waitForTimeout(500);
    check(await zoom(page) > beforeButton, `${label}: + still zooms in`);

    // fit page again so a sideways swipe turns the page as before
    await page.evaluate(() => document.getElementById('fitToggle').click());
    await page.evaluate(() => document.getElementById('fitToggle').click());
    await page.waitForTimeout(700);
    check(await page.evaluate(() => document.getElementById('pageArea').scrollWidth <= document.getElementById('pageArea').clientWidth + 2), `${label}: fitted page fits the window`);
    await touch('touchStart', [[cx + 100, cy]]);
    await touch('touchMove', [[cx, cy]]);
    await touch('touchMove', [[cx - 100, cy]]);
    await touch('touchEnd', []);
    await page.waitForTimeout(700);
    same(await page.inputValue('#pageInput'), String(Number(startPage) + 1), `${label}: a sideways swipe on a fitted page still turns it`);
    same(errors, [], `${label}: no page errors`);
    await context.close();
  }

  // Two fingers on the bars, the rail, the panels or the book's own frame must not zoom the window either (iPad).
  {
    const context = await browser.newContext({ viewport: { width: 820, height: 1100 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await routeBooks(page, books);
    await page.goto(`${base}/?lang=tr`);
    await page.locator('#adminLogin > summary').click();
    await page.fill('#loginEmail', 'librarian@example.edu.tr');
    await page.fill('#loginPassword', 'demo1234');
    await page.locator('#adminLogin button[type=submit]').click();
    await page.locator('#loginScreen').waitFor({ state: 'hidden' });
    await open(page, 'pdf');
    const touch = (selector) => page.evaluate((q) => getComputedStyle(document.querySelector(q)).touchAction, selector);
    for (const selector of ['#closeReader', '#railSearch', '#zoomIn', '#toolRail', '#tocPanel']) {
      if (await page.locator(selector).count()) same(await touch(selector), 'pan-x pan-y', `pdf: ${selector} does not let two fingers zoom the window`);
    }
    check(await page.locator('#hlBar .hl-grip').count() === 0 || (await touch('#hlBar .hl-grip')) === 'none', 'pdf: the highlight grip keeps its own touch-action');
    const prevented = (selector) => page.evaluate((q) => { const event = new Event('gesturestart', { bubbles: true, cancelable: true }); document.querySelector(q).dispatchEvent(event); return event.defaultPrevented; }, selector);
    check(await prevented('#closeReader'), 'pdf: Safari\'s pinch gesture over the top bar is stopped');
    check(await prevented('#railSearch'), 'pdf: ... and over the side rail');
    await page.evaluate(() => document.getElementById('closeReader').click());
    await page.waitForFunction(() => document.getElementById('reader').hidden);
    check(!(await prevented('body')), 'library: the pinch gesture outside the reader is left alone');
    await open(page, 'epub');
    check(['pan-y', 'pan-x pan-y'].includes(await page.evaluate(() => getComputedStyle(document.getElementById('pageArea')).touchAction)), 'epub: the page area scrolls but does not zoom the window');
    const frame = () => page.evaluate(() => {
      const doc = document.querySelector('#epubView iframe').contentDocument;
      const event = new Event('gesturestart', { bubbles: true, cancelable: true });
      doc.body.dispatchEvent(event);
      return { touch: getComputedStyle(doc.documentElement).touchAction, prevented: event.defaultPrevented };
    });
    const inside = await frame();
    same(inside.touch, 'none', 'epub: the book\'s frame owns the two-finger gesture (app pinch, not window zoom/move)');
    check(inside.prevented, 'epub: the pinch gesture inside the book\'s frame is stopped');
    // Safari's own pinch events (the iPad can send these instead of touch events): they drive the same text-size pinch.
    const label = async () => parseInt(await page.locator('#zoomLabel').textContent(), 10);
    const gesture = (type, scale) => page.evaluate(([t, k]) => {
      const doc = document.querySelector('#epubView iframe').contentDocument;
      const event = Object.assign(new Event(t, { bubbles: true, cancelable: true }), { scale: k });
      doc.body.dispatchEvent(event);
      return event.defaultPrevented;
    }, [type, scale]);
    const before = await label();
    check(await gesture('gesturestart', 1), 'epub: Safari\'s pinch gesture start is taken over by the reader');
    await gesture('gesturechange', 1.6);
    check(await page.evaluate(() => /scale\(/.test(document.getElementById('epubView').style.transform)), 'epub: the book follows the gesture while the fingers move');
    await gesture('gestureend', 1.6);
    await page.waitForTimeout(400);
    const grown = await label();
    check(grown > before, `epub: a Safari spread makes the text bigger (${before}% -> ${grown}%)`);
    await gesture('gesturestart', 1);
    await gesture('gesturechange', 0.5);
    await gesture('gestureend', 0.5);
    await page.waitForTimeout(400);
    const shrunk = await label();
    check(shrunk < grown, `epub: a Safari pinch-in makes it smaller (${grown}% -> ${shrunk}%)`);
    check(await page.evaluate(() => document.getElementById('epubView').style.transform === ''), 'epub: the book is back to normal after the gesture');
    // The iPad diagnostic (?touchdebug=1) is off unless asked for; when on it shows the events without changing them.
    const shown = async () => {
      const b = await page.locator('#epubView').boundingBox();
      await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
      await page.waitForTimeout(300);
      return page.evaluate(() => [...document.querySelectorAll('pre[aria-hidden="true"]')].map((el) => el.textContent).join('\n'));
    };
    same(await shown(), '', 'touchdebug off: no box on the screen');
    await page.evaluate(() => { localStorage.setItem('lr-touchdebug', '1'); document.getElementById('closeReader').click(); });
    await page.waitForFunction(() => document.getElementById('reader').hidden);
    await open(page, 'epub');
    const box = await shown();
    check(/frame-doc touchstart/.test(box), 'touchdebug on: the box shows the touch inside the book');
    check(/HOOK .*pinch bound/.test(box) || /HOOK \w+ iframes=/.test(box), 'touchdebug on: the box says the book frame was hooked');
    check(!/HOOK ERR/.test(box), 'touchdebug on: no hook step failed');
    await context.close();
  }

  console.log(`reader-pinch: ${checks} checks passed`);
} finally {
  await browser?.close();
  server.kill();
}
