import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { makeEpub, makePdf, routeBooks } from './helpers/reader-books.mjs';

// Security regression: the EPUB bridge must accept only its nonce, never become a
// same-origin loader for /app.js, use a fresh nonce per chapter, and reject messages
// from an origin other than the frame. A host without getRandomValues keeps the
// v186 one-finger path instead of falling back to Math.random.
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
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });

async function login(page) {
  await page.goto(`${base}/?lang=tr&epubbridge=1`);
  await page.locator('#loginScreen').waitFor({ state: 'visible' });
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
}

async function openEpub(page) {
  await page.locator('.card', { hasText: 'Menus EPUB' }).first().locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#epubView iframe').first().waitFor();
  await page.waitForTimeout(900);
}

let browser;
try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (attempt === 99) throw new Error('server did not start');
  }
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  const epubBytes = await makeEpub({ attacks: true });
  await routeBooks(page, { pdfBytes: await makePdf(), epubBytes });

  await login(page);
  await openEpub(page);
  const first = await page.evaluate(() => {
    const frame = document.querySelector('#epubView iframe');
    const doc = frame.contentDocument;
    const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') || '';
    return {
      csp: meta,
      nonce: (meta.match(/script-src 'nonce-([^']+)'/) || [])[1] || '',
      sandbox: frame.getAttribute('sandbox'),
      bridge: frame.contentWindow.__epubTouchBridge === true,
      publisherAttack: frame.contentWindow.__publisherAttack === true,
      publisherHidden: frame.contentWindow.hidden === 'NEVER READ THIS SCRIPT',
      body: doc.body?.innerText || '',
    };
  });
  check(first.sandbox.includes('allow-scripts'), 'bridge frame has allow-scripts');
  check(first.csp.includes("script-src 'nonce-") && !first.csp.includes("'self'"), 'CSP is nonce-only, not self');
  check(Boolean(first.nonce), 'chapter has a nonce');
  check(first.bridge, 'bridge executed');
  same(first.publisherAttack, false, 'unclosed/self-closing/inline publisher scripts did not run');
  same(first.publisherHidden, false, 'existing publisher script was removed');
  check(first.body.includes('Chapter One'), 'chapter body survived script sanitizing');

  const sizeBeforePinch = await page.locator('#epubSize').inputValue();
  const scrollBeforePinch = await page.evaluate(() => [window.scrollY, document.scrollingElement.scrollTop]);
  await page.evaluate(() => {
    const frame = document.querySelector('#epubView iframe');
    const host = frame.contentDocument.body;
    const view = host.ownerDocument.defaultView;
    const touches = (span) => [0, 1].map((i) => new view.Touch({ identifier: i + 1, target: host, clientX: 300 + i * span, clientY: 300 }));
    const fire = (type, list) => host.dispatchEvent(new view.TouchEvent(type, {
      touches: list, targetTouches: list, changedTouches: list, bubbles: true, cancelable: true,
    }));
    fire('touchstart', touches(200));
    fire('touchmove', touches(100));
  });
  await page.waitForTimeout(150);
  const liveTransform = await page.evaluate(() => document.getElementById('epubView').style.transform);
  check(/scale\(/.test(liveTransform), 'EPUB pinch has a temporary live scale while fingers are down');
  await page.evaluate(() => {
    const host = document.querySelector('#epubView iframe').contentDocument.body;
    const view = host.ownerDocument.defaultView;
    host.dispatchEvent(new view.TouchEvent('touchend', { touches: [], targetTouches: [], changedTouches: [], bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(700);
  same(await page.evaluate(() => document.getElementById('epubView').style.transform), '', 'EPUB pinch clears the temporary scale after touchend');
  same(Number(await page.locator('#epubSize').inputValue()), 70, 'EPUB pinch clamps to the 70 lower bound');
  check(Number(await page.locator('#epubSize').inputValue()) <= Number(sizeBeforePinch), 'pinching together does not increase the font');
  same(await page.evaluate(() => [window.scrollY, document.scrollingElement.scrollTop]), scrollBeforePinch, 'the app itself did not move during the pinch');
  check(await page.evaluate(() => window.visualViewport.scale) === 1, 'EPUB pinch does not zoom the browser window');

  const guard = await page.evaluate(() => {
    const make = (target, count) => {
      const touches = Array.from({ length: count }, (_, i) => new target.ownerDocument.defaultView.Touch({
        identifier: i + 1, target, clientX: 100 + i * 40, clientY: 200,
      }));
      const event = new target.ownerDocument.defaultView.TouchEvent('touchmove', {
        touches, targetTouches: touches, changedTouches: touches, bubbles: true, cancelable: true,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const outer = document.getElementById('epubView');
    const frame = document.querySelector('#epubView iframe').contentDocument.body;
    return {
      outerTwo: make(outer, 2), outerOne: make(outer, 1),
      frameTwo: make(frame, 2), frameOne: make(frame, 1),
    };
  });
  same(guard.outerTwo, true, 'two fingers outside the EPUB frame are cancelled');
  same(guard.outerOne, false, 'one finger outside the EPUB frame is left alone');
  same(guard.frameTwo, true, 'two fingers inside the EPUB frame are cancelled');
  same(guard.frameOne, false, 'one finger inside the EPUB frame is left alone');
  const sizeBeforeOuterPinch = Number(await page.locator('#epubSize').inputValue());
  const outerPinch = await page.evaluate(() => {
    const outer = document.getElementById('epubView');
    const view = outer.ownerDocument.defaultView;
    const touches = (span) => [0, 1].map((i) => new view.Touch({ identifier: i + 1, target: outer, clientX: 300 + i * span, clientY: 300 }));
    const fire = (type, list) => {
      const event = new view.TouchEvent(type, { touches: list, targetTouches: list, changedTouches: list, bubbles: true, cancelable: true });
      outer.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const start = fire('touchstart', touches(100));
    const move = fire('touchmove', touches(150));
    fire('touchend', []);
    return { start, move };
  });
  same(outerPinch, { start: false, move: true }, 'outside the book, two fingers are stopped before they move the app');
  await page.waitForTimeout(150);
  same(Number(await page.locator('#epubSize').inputValue()), sizeBeforeOuterPinch,
    'outside the book, two fingers do not change the EPUB text size (intentional change from the old pinch check)');

  const sizeBeforeWrongOrigin = await page.locator('#epubSize').inputValue();
  await page.evaluate(() => {
    const frame = document.querySelector('#epubView iframe');
    const source = frame.contentWindow;
    for (const [phase, extra] of [['pinch-start', { span: 100 }], ['pinch-move', { span: 200 }], ['pinch-end', {}]]) {
      window.dispatchEvent(new MessageEvent('message', {
        data: { kind: 'epub-touch', phase, ...extra },
        origin: 'https://evil.example',
        source,
      }));
    }
  });
  await page.waitForTimeout(150);
  same(await page.locator('#epubSize').inputValue(), sizeBeforeWrongOrigin, 'wrong-origin message is ignored');
  same(await page.locator('#epubView').evaluate((el) => el.style.transform), '', 'wrong-origin message does not transform the frame');

  await page.locator('#toggleToc').click();
  const tocItems = page.locator('#tocList button, #tocList a');
  check(await tocItems.count() >= 2, 'the EPUB table of contents has both chapters');
  await tocItems.filter({ hasText: 'Two' }).first().click();
  await page.waitForTimeout(900);
  const second = await page.evaluate(() => {
    const frame = document.querySelector('#epubView iframe');
    const doc = frame.contentDocument;
    const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') || '';
    return {
      nonce: (meta.match(/script-src 'nonce-([^']+)'/) || [])[1] || '',
      body: doc.body?.innerText || '',
    };
  });
  check(second.body.includes('Chapter Two'), 'the next chapter is rendered');
  check(Boolean(second.nonce), 'next chapter has a nonce');
  check(second.nonce !== first.nonce, 'each chapter gets a fresh nonce');

  await context.close();

  const noCrypto = await browser.newContext({ viewport: { width: 820, height: 1100 } });
  const noCryptoPage = await noCrypto.newPage();
  await noCryptoPage.addInitScript(() => {
    Object.defineProperty(Crypto.prototype, 'getRandomValues', { value: undefined, configurable: true });
  });
  await routeBooks(noCryptoPage, { pdfBytes: await makePdf(), epubBytes });
  await login(noCryptoPage);
  await openEpub(noCryptoPage);
  const fallback = await noCryptoPage.evaluate(() => {
    const frame = document.querySelector('#epubView iframe');
    return {
      sandbox: frame.getAttribute('sandbox') || '',
      bridgeTag: (frame.srcdoc || '').includes('epub-touch-bridge.js'),
      bridge: frame.contentWindow.__epubTouchBridge === true,
    };
  });
  same(fallback.sandbox.includes('allow-scripts'), false, 'without crypto the frame has no allow-scripts');
  same(fallback.bridgeTag, false, 'without crypto the bridge tag is not injected');
  same(fallback.bridge, false, 'without crypto the bridge does not execute');
  await noCrypto.close();

  same(errors, [], 'no page errors');
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
