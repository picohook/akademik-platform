// Chromium check for the EPUB touch bridge: the chapter keeps a nonce-only script CSP
// (no 'self'), publisher scripts stay blocked, and parent-owned listeners receive
// swipe/pinch because the frame is allowed to run scripts only enough for event delivery.
// Real iPad/WebKit acceptance is still manual.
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
const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser;
try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 820, height: 1100 } })).newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await routeBooks(page, { pdfBytes: await makePdf(), epubBytes: await makeEpub() });
  await page.goto(`${base}/?lang=tr&epubbridge=1`);
  same(await page.evaluate(() => localStorage.getItem('lr-epub-bridge')), '1', 'bridge flag persists before login');
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  await page.locator('.card', { hasText: 'Menus EPUB' }).first().locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#epubView iframe').first().waitFor();
  await page.waitForTimeout(900);

  const state = await page.evaluate(() => {
    const frame = document.querySelector('#epubView iframe');
    const doc = frame.contentDocument;
    const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') || '';
    return {
      sandbox: frame.getAttribute('sandbox'),
      csp: meta,
      bridgeExecuted: frame.contentWindow.__epubTouchBridge === true,
      publisherScriptRan: frame.contentWindow.hidden === 'NEVER READ THIS SCRIPT',
    };
  });
  check(state.sandbox.includes('allow-scripts'), 'bridge frame has allow-scripts');
  check(state.csp.includes("script-src 'nonce-") && !state.csp.includes("'self'"), 'bridge frame has a nonce-only script policy');
  check(state.bridgeExecuted, 'the nonce bridge script executed');
  same(state.publisherScriptRan, false, 'publisher script did not run');

  const swipeBefore = await page.locator('#footerLocation').textContent();
  await page.evaluate(() => {
    const doc = document.querySelector('#epubView iframe').contentDocument;
    const host = doc.body;
    const view = host.ownerDocument.defaultView;
    const touch = (x) => new view.Touch({ identifier: 1, target: host, clientX: x, clientY: 300 });
    const fire = (type, touches, changed) => host.dispatchEvent(new view.TouchEvent(type, {
      touches, targetTouches: touches, changedTouches: changed, bubbles: true, cancelable: true,
    }));
    fire('touchstart', [touch(320)], [touch(320)]);
    fire('touchend', [], [touch(100)]);
  });
  await page.waitForTimeout(900);
  check((await page.locator('#footerLocation').textContent()) !== swipeBefore, 'bridge swipe turns the EPUB page');

  const sizeBefore = Number(await page.locator('#epubSize').inputValue());
  await page.evaluate(() => {
    const doc = document.querySelector('#epubView iframe').contentDocument;
    const host = doc.body;
    const view = host.ownerDocument.defaultView;
    const touches = (span) => [0, 1].map((i) => new view.Touch({ identifier: i + 1, target: host, clientX: 300 + i * span, clientY: 300 }));
    const fire = (type, list) => host.dispatchEvent(new view.TouchEvent(type, {
      touches: list, targetTouches: list, changedTouches: list, bubbles: true, cancelable: true,
    }));
    fire('touchstart', touches(100));
    fire('touchmove', touches(130));
    fire('touchend', []);
  });
  await page.waitForTimeout(700);
  check(Number(await page.locator('#epubSize').inputValue()) > sizeBefore, 'bridge pinch changes the EPUB text size');

  await page.evaluate(() => {
    const doc = document.querySelector('#epubView iframe').contentDocument;
    const paragraph = doc.querySelector('p');
    const range = doc.createRange();
    range.selectNodeContents(paragraph);
    const selection = doc.defaultView.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    doc.dispatchEvent(new Event('selectionchange', { bubbles: true }));
  });
  await page.waitForTimeout(900);
  check(!(await page.locator('#hlBar').isHidden()), 'bridge forwards the EPUB selection to the highlight bar');
  await page.evaluate(() => {
    document.querySelector('#epubView iframe').contentWindow.getSelection().removeAllRanges();
    document.getElementById('hlBar').hidden = true;
  });

  await page.locator('#stickyAddBtn').click();
  await page.evaluate(() => {
    const doc = document.querySelector('#epubView iframe').contentDocument;
    const host = doc.body;
    const view = host.ownerDocument.defaultView;
    const touch = new view.Touch({ identifier: 1, target: host, clientX: 400, clientY: 400 });
    const fire = (type, touches, changed) => host.dispatchEvent(new view.TouchEvent(type, {
      touches, targetTouches: touches, changedTouches: changed, bubbles: true, cancelable: true,
    }));
    fire('touchstart', [touch], [touch]);
    fire('touchend', [], [touch]);
  });
  await page.waitForTimeout(500);
  check(!(await page.locator('#stickyEditorBackdrop').isHidden()), 'bridge tap places a sticky note');
  same(errors, [], 'no page errors');
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
