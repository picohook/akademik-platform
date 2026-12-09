import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// Sticky-note acceptance in Chromium with a fake-free demo reader. This is not
// an iPad test; touch selection and fullscreen have their own Chromium harnesses.
//
//   PLAYWRIGHT_MODULE=<playwright> [SHOTS_DIR=<dir>] node test/sticky-notes.browser.mjs

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const appDir = fileURLToPath(new URL('../', import.meta.url));
const samplePdf = path.join(appDir, 'public/seed/sample.pdf');
const shotsDir = process.env.SHOTS_DIR || '';
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };
// A sticky card is redrawn when a save or a sync lands, and for a moment it has no box. Waiting for it (up to 4 s) keeps
// the checks from reading `null` on a slow machine; the checks themselves stay as strict as before.
const stableBox = async (locator) => {
  for (let i = 0; i < 40; i += 1) {
    const box = await locator.boundingBox();
    if (box) return box;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return locator.boundingBox();
};
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

async function makePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  ['Sticky note test page.', 'A second line for selection.', 'A third line for the reader.'].forEach((line, index) => {
    page.drawText(line, { x: 50, y: 700 - index * 42, size: 15, font });
  });
  return Buffer.from(await pdf.save());
}
async function makeEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">sticky-epub</dc:identifier><dc:title>Sticky EPUB</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
  zip.file('OEBPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>');
  zip.file('OEBPS/c1.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>One</title></head><body><h1>Sticky EPUB chapter</h1><p id="p1">A paragraph that receives a visible sticky note and keeps its text binding.</p><p id="p1b"></p>'+Array.from({ length: 60 }, (_, i) => `<p>Filler paragraph ${i} keeps the chapter longer than one page so the book turns pages inside it.</p>`).join('')+'<p id="p2">A second paragraph.</p></body></html>');
  return zip.generateAsync({ type: 'nodebuffer' });
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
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
  const pdfBytes = await makePdf();
  const epubBytes = await makeEpub();
  browser = await chromium.launch();
  const shoot = async (page, name) => {
    if (!shotsDir) return;
    await mkdir(shotsDir, { recursive: true });
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
  };

  async function open(kind, viewport = { width: 1280, height: 900 }, { touch = false, email = 'librarian@example.edu.tr' } = {}) {
    const context = await browser.newContext({ viewport, hasTouch: touch });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.route('**/api/books', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const books = await response.json();
      const epub = { ...books[0], id: '44444444-4444-4444-4444-444444444444', title: 'Sticky EPUB', subtitle: '', format: 'epub', asset_id: '66666666-6666-6666-6666-666666666666', storage_key: 'sticky.epub', page_count: null };
      return route.fulfill({ response, json: [books[0], epub] });
    });
    await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
    await page.route(/\/api\/books\/66666666-6666-6666-6666-666666666666\/book\.epub/, (route) => route.fulfill({ status: 200, contentType: 'application/epub+zip', body: epubBytes }));
    await page.goto(base);
    await page.locator('#adminLogin > summary').click();
    await page.fill('#loginEmail', email);
    await page.fill('#loginPassword', 'demo1234');
    await page.locator('#adminLogin button[type=submit]').click();
    await page.locator('#loginScreen').waitFor({ state: 'hidden' });
    await page.locator('.card', { hasText: kind === 'epub' ? 'Sticky EPUB' : 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor();
    else await page.locator('#epubView iframe').first().waitFor();
    await page.waitForTimeout(400);
    return { page, errors, context };
  }

  const createPdfNote = async (page, { text = 'A visible sticky note on the page.', x = 140, y = 180 } = {}) => {
    await page.locator('#stickyAddBtn').click();
    await page.locator('#pageWrap').click({ position: { x, y } });
    await page.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
    await page.fill('#stickyText', text);
    await page.locator('#stickyColors [data-color="lavender"]').click();
    await page.locator('#stickyPinned').check();
    await page.locator('#stickyTranslucent').check();
    await page.locator('#stickySave').click();
    await page.locator('#stickyEditorBackdrop').waitFor({ state: 'hidden' });
    await page.waitForTimeout(250);
  };

  const stickySyncChecks = (page) => page.evaluate(async () => {
    const o = await import('/offline.mjs');
    const owner = (await (await fetch('/api/me')).json()).id;
    const assetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const anchor = { type: 'pdf', page: 999, rects: [], sticky: { v: 1, x: 0.2, y: 0.2, w: 0.28, h: 0.22, pinned: false, translucent: false } };
    const created = await (await fetch('/api/annotations/v1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operationId: crypto.randomUUID(), assetId, anchor, color: 'yellow', note: 'sync base',
    }) })).json();
    await o.saveLocalAnnotation({ ...created, server_id: created.id, ownerId: owner, pending: false });
    const geometry = { ...anchor.sticky, x: 0.42, y: 0.33, w: 0.31, h: 0.24, translucent: true };
    await o.editLocalAnnotation(created.id, { note: 'queued', sticky: geometry }, owner);

    let start;
    let release;
    const started = new Promise((resolve) => { start = resolve; });
    const gate = new Promise((resolve) => { release = resolve; });
    let patched = false;
    const patchBodies = [];
    const flush = o.syncAnnotationOperations(owner, async (url, options) => {
      if (options.method === 'PATCH') patchBodies.push(JSON.parse(options.body || '{}'));
      const response = await fetch(url, options);
      if (options.method === 'PATCH' && !patched) { patched = true; start(); await gate; }
      return response;
    });
    await started;
    await o.editLocalAnnotation(created.id, { note: 'next update', sticky: { ...geometry, translucent: false } }, owner);
    release();
    await flush;

    const conflictRow = { ...created, anchor: { ...anchor, sticky: geometry }, note: 'conflict local', pending: true, ownerId: owner,
      conflict: { kind: 'server', current: { ...created, version: created.version + 1, note: 'server current' }, desiredType: 'update' } };
    await o.saveLocalAnnotation(conflictRow);
    await o.queueAnnotationOp({ opId: crypto.randomUUID(), type: 'update', localId: created.id, serverId: created.id,
      assetId, baseVersion: created.version, ownerId: owner, protocol: 1, changes: { note: 'conflict local' }, createdAt: new Date().toISOString() });
    await o.resolveAnnotationConflict(created.id, 'local', owner);
    const localOps = (await o.listAnnotationOps()).filter((op) => op.ownerId === owner && op.assetId === assetId && op.localId === created.id);

    await o.saveLocalAnnotation({ ...conflictRow, conflict: { ...conflictRow.conflict, desiredType: 'update' } });
    await o.queueAnnotationOp({ opId: crypto.randomUUID(), type: 'update', localId: created.id, serverId: created.id,
      assetId, baseVersion: created.version, ownerId: owner, protocol: 1, changes: { note: 'conflict copy' }, createdAt: new Date().toISOString() });
    await o.resolveAnnotationConflict(created.id, 'copy', owner);
    const copyOps = (await o.listAnnotationOps()).filter((op) => op.ownerId === owner && op.assetId === assetId && op.localId !== created.id);
    const last = patchBodies[patchBodies.length - 1]?.sticky;
    const conflictSticky = localOps[0]?.changes?.sticky;
    const copySticky = copyOps.map((op) => op.changes?.sticky).find(Boolean);
    return {
      ackSticky: patchBodies.length >= 2 && Boolean(last),
      ackGeometry: last?.x === geometry.x && last?.y === geometry.y && last?.w === geometry.w,
      conflictSticky: Boolean(conflictSticky),
      conflictGeometry: conflictSticky?.x === geometry.x && conflictSticky?.w === geometry.w,
      copySticky: Boolean(copySticky),
      copyGeometry: copySticky?.x === geometry.x && copySticky?.w === geometry.w,
    };
  });

  // ---- PDF ----
  const { page, errors, context } = await open('pdf');
  check(await page.locator('#stickyAddBtn').isVisible(), 'the sticky-note action is visible');
  await createPdfNote(page);
  let cards = page.locator('#stickyLayer .sticky-note');
  same(await cards.count(), 1, 'one card is visible after save');
  check((await cards.first().innerText()).includes('A visible sticky note'), 'the note text is visible without clicking the card');
  check((await cards.first().getAttribute('class')).includes('lavender'), 'the lavender colour is rendered');
  check((await cards.first().getAttribute('class')).includes('translucent'), 'the translucent preference is rendered');
  check(await cards.first().locator('.sticky-pin').count() === 1, 'the pin is rendered');
  const noteId = await cards.first().getAttribute('data-annotation-id');
  check(Boolean(noteId), 'the card carries its annotation id');
  await shoot(page, 'sticky-pdf-desktop');
  await page.setViewportSize({ width: 1112, height: 834 });
  await page.waitForTimeout(400);
  await shoot(page, 'sticky-pdf-1112x834');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  await shoot(page, 'sticky-pdf-narrow');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(400);
  const readStickyGeometry = () => page.evaluate(async () => {
    const asset = new URL(location.href).searchParams.get('asset');
    const owner = (await (await fetch('/api/me')).json()).id;
    const rows = await (await fetch(`/api/annotations/v1?assetId=${encodeURIComponent(asset)}&ownerId=${encodeURIComponent(owner)}`)).json();
    const sticky = rows.find((row) => row.anchor?.sticky)?.anchor?.sticky;
    return sticky ? { x: sticky.x, y: sticky.y, w: sticky.w, h: sticky.h } : null;
  });
  const pageAreaBox = await stableBox(page.locator('#pageArea'));
  const centerOf = async (locator) => {
    const box = await stableBox(locator);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
  };
  const dragBy = async (locator, dx, dy) => {
    const from = await centerOf(locator);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(700);
  };

  // mouse move from the top grip
  let before = await stableBox(cards.first());
  await dragBy(cards.first().locator('.sticky-grip'), 90, 60);
  let after = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(after.x > before.x + 20 && after.y > before.y + 20, 'mouse drag moves the card from its top grip');
  same(await page.locator('#stickyEditorBackdrop').isHidden(), true, 'drag does not open the editor');
  same(await page.locator('#pageInput').inputValue(), '1', 'drag does not turn the PDF page');

  // bottom-right resize
  before = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  await dragBy(page.locator('#stickyLayer .sticky-note').first().locator('.sticky-resize'), 70, 45);
  const resizeState = { count: await page.locator('#stickyLayer .sticky-note').count(), page: await page.locator('#pageInput').inputValue(),
    hidden: await page.locator('#stickyLayer').isHidden(), editor: await page.locator('#stickyEditorBackdrop').isVisible(),
    toast: await page.locator('#toast').textContent() };
  check(resizeState.count === 1, `resize keeps one card ${JSON.stringify(resizeState)}`);
  after = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(after.width > before.width + 20 && after.height > before.height + 10, 'corner resize grows the card');
  same(await page.locator('#stickyEditorBackdrop').isHidden(), true, 'resize does not open the editor');

  // keyboard move and resize
  before = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  await page.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip').focus();
  await page.waitForFunction(() => document.activeElement?.classList.contains('sticky-grip'));
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(700);
  check(await page.evaluate(() => document.activeElement?.classList.contains('sticky-grip')), 'keyboard focus stays on the move handle');
  after = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(after.x < before.x - 1, 'keyboard arrow moves the card');
  before = after;
  await page.locator('#stickyLayer .sticky-note').first().locator('.sticky-resize').focus();
  await page.waitForFunction(() => document.activeElement?.classList.contains('sticky-resize'));
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await page.waitForTimeout(1000);
  check(await page.evaluate(() => document.activeElement?.classList.contains('sticky-resize')), 'keyboard focus stays on the resize handle');
  after = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(after.height < before.height - 1, 'keyboard arrow resizes the card');
  same(await page.locator('#pageInput').inputValue(), '1', 'keyboard geometry does not turn the page');
  const labelState = await page.evaluate(() => ({ count: document.querySelectorAll('#stickyLayer .sticky-note').length,
    hidden: document.querySelector('#stickyLayer')?.hidden, html: document.querySelector('#stickyLayer')?.innerHTML?.slice(0, 120) }));
  check(labelState.count === 1 && !labelState.hidden, `card remains after keyboard resize ${JSON.stringify(labelState)}`);
  const gripLabel = await page.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip').getAttribute('aria-label');
  const resizeLabel = await page.locator('#stickyLayer .sticky-note').first().locator('.sticky-resize').getAttribute('aria-label');
  check(gripLabel && resizeLabel && gripLabel.length > 8 && resizeLabel.length > 8, 'move and resize handles have accessible names');
  const gripBox = await stableBox(page.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip'));
  const resizeBox = await stableBox(page.locator('#stickyLayer .sticky-note').first().locator('.sticky-resize'));
  check(gripBox.height >= 18 && resizeBox.width >= 24 && resizeBox.height >= 24, 'touch handles are large enough');

  // synthetic touch pointers exercise the same pointer path as a tablet
  let touchPointer = 41;
  const touchDrag = async (locator, dx, dy) => {
    const pointerId = touchPointer;
    touchPointer += 1;
    const box = await stableBox(locator);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await locator.dispatchEvent('pointerdown', { pointerId, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y });
    const touchDown = await locator.evaluate((el) => ({ dragging: el.closest('.sticky-note')?.classList.contains('dragging') || el.closest('.sticky-note')?.classList.contains('resizing'), type: el.className }));
    check(touchDown.dragging, 'touch pointer down starts dragging');
    await locator.dispatchEvent('pointermove', { pointerId, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, clientX: x + dx, clientY: y + dy });
    await locator.dispatchEvent('pointerup', { pointerId, pointerType: 'touch', isPrimary: true, button: 0, buttons: 0, clientX: x + dx, clientY: y + dy });
    await page.waitForTimeout(700);
  };
  before = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  await touchDrag(page.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip'), -45, 35);
  after = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(after.x < before.x - 10 && after.y > before.y + 10, 'touch drag moves the card from the grip');
  same(await page.locator('#stickyEditorBackdrop').isHidden(), true, 'touch drag does not open the editor');
  same(await page.locator('#pageInput').inputValue(), '1', 'touch drag does not turn the page');
  before = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  await touchDrag(page.locator('#stickyLayer .sticky-note').first().locator('.sticky-resize'), 35, 25);
  after = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(after.width > before.width + 10 && after.height > before.height + 8, 'touch resize grows the card');
  same(await page.locator('#stickyEditorBackdrop').isHidden(), true, 'touch resize does not open the editor');
  await dragBy(page.locator('#stickyLayer .sticky-note').first().locator('.sticky-resize'), 3000, 3000);
  const oversized = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(oversized.width <= pageAreaBox.width && oversized.height <= pageAreaBox.height
    && oversized.x + oversized.width <= pageAreaBox.x + pageAreaBox.width + 1
    && oversized.y + oversized.height <= pageAreaBox.y + pageAreaBox.height + 1, 'oversized resize is clamped to a usable maximum');
  await dragBy(page.locator('#stickyLayer .sticky-note').first().locator('.sticky-resize'), -3000, -3000);
  const smallest = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(smallest.width >= 95 && smallest.width <= 130 && smallest.height >= 55 && smallest.height <= 90
    && smallest.x >= pageAreaBox.x - 1 && smallest.y >= pageAreaBox.y - 1,
  'tiny resize shrinks to a compact minimum (about 96 x 56) and no further');
  same(await page.locator('#stickyLayer .sticky-note .sticky-page').count(), 0, 'the card has no page/chapter label under the text');
  check(await page.locator('#stickyLayer .sticky-note .sticky-body').first().evaluate((el) => el.getBoundingClientRect().height >= 20),
    'the smallest card still shows its text area');
  await page.locator('#stickyLayer .sticky-note').first().locator('.sticky-resize').focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
  await page.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip').waitFor({ state: 'visible' });
  await page.waitForTimeout(1500);
  const keyboardSmallest = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(keyboardSmallest.width >= 95 && keyboardSmallest.height >= 55, 'keyboard shrinking stops at the same minimum');
  const storedSmall = await readStickyGeometry();
  const wrapBox = await stableBox(page.locator('#pageWrap'));
  check(storedSmall && Math.abs(storedSmall.w * wrapBox.width - keyboardSmallest.width) <= 3 && storedSmall.w < 0.68,
    'at the minimum the saved size matches the drawn size (not snapped to the maximum)');
  check(await page.locator('#stickyLayer .sticky-note .sticky-grip').first().evaluate((el) => el.getBoundingClientRect().height >= 23.5),
    'the move handle is at least 24 px tall');

  // a large drag keeps the whole card inside the visible page area
  await dragBy(page.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip'), 3000, 3000);
  const clamped = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(clamped.x >= pageAreaBox.x - 1 && clamped.y >= pageAreaBox.y - 1
    && clamped.x + clamped.width <= pageAreaBox.x + pageAreaBox.width + 1
    && clamped.y + clamped.height <= pageAreaBox.y + pageAreaBox.height + 1, 'oversized drag is clamped to the visible page area');

  // geometry persists after closing and reopening the book
  const storedBeforeClose = await readStickyGeometry();
  await page.locator('#closeReader').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.locator('.card', { hasText: 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#textLayer span').first().waitFor();
  await page.waitForTimeout(600);
  const storedAfterOpen = await readStickyGeometry();
  check(storedBeforeClose && storedAfterOpen
    && Math.abs(storedBeforeClose.x - storedAfterOpen.x) < 0.001
    && Math.abs(storedBeforeClose.y - storedAfterOpen.y) < 0.001
    && Math.abs(storedBeforeClose.w - storedAfterOpen.w) < 0.001
    && Math.abs(storedBeforeClose.h - storedAfterOpen.h) < 0.001,
  'moved/resized geometry persists after reopen');
  same(await page.locator('#stickyLayer .sticky-note').count(), 1, 'the moved note is visible after reopen');

  // tablet landscape and portrait screenshots
  const storedBeforeResize = await readStickyGeometry();
  await page.setViewportSize({ width: 1112, height: 834 });
  await page.waitForTimeout(500);

  const landscape = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(landscape.width > 0 && landscape.height > 0, 'card remains visible at 1112x834');
  await page.setViewportSize({ width: 834, height: 1112 });
  await page.waitForTimeout(500);

  const portrait = await stableBox(page.locator('#stickyLayer .sticky-note').first());
  check(portrait.width > 0 && portrait.height > 0, 'card remains visible at 834x1112');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);
  const storedAfterResize = await readStickyGeometry();
  check(storedBeforeResize && storedAfterResize
    && Math.abs(storedBeforeResize.x - storedAfterResize.x) < 0.001
    && Math.abs(storedBeforeResize.y - storedAfterResize.y) < 0.001
    && Math.abs(storedBeforeResize.w - storedAfterResize.w) < 0.001
    && Math.abs(storedBeforeResize.h - storedAfterResize.h) < 0.001,
  'responsive clamping does not overwrite the stored geometry');

  await page.locator('#stickyAddBtn').focus();
  await page.keyboard.press('Enter');
  await page.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
  check(await page.evaluate(() => document.activeElement?.id === 'stickyText'), 'keyboard activation opens the note editor');
  await page.locator('#stickyCancel').click();
  const sync = await stickySyncChecks(page);
  check(sync.ackSticky, 'acknowledged sticky update keeps its sticky data in the next queue entry');
  check(sync.ackGeometry, 'acknowledged sticky update keeps x/y/w geometry');
  check(sync.conflictSticky, 'resolving a conflict with the local version keeps sticky data in the queued update');
  check(sync.conflictGeometry, 'resolving a conflict with the local version keeps geometry');
  check(sync.copySticky, 'resolving a conflict by copying keeps sticky data in the queued update');
  check(sync.copyGeometry, 'resolving a conflict by copying keeps geometry');


  // language changes repaint the reader without losing the visible note
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(250);
  check((await page.locator('#stickyLayer .sticky-note').innerText()).includes('A visible sticky note'), 'the card survives TR→EN');
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();

  await cards.first().click();
  await page.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
  await shoot(page, 'sticky-pdf-editor');
  check((await page.locator('#stickyText').inputValue()).includes('visible sticky note'), 'clicking the card opens its editor');
  await page.fill('#stickyText', 'Edited sticky note text.');
  await page.locator('#stickyColors [data-color="green"]').click();
  await page.locator('#stickySave').click();
  await page.waitForTimeout(250);
  cards = page.locator('#stickyLayer .sticky-note');
  check((await cards.first().innerText()).includes('Edited sticky note text'), 'the edit is visible on the card');
  check((await cards.first().getAttribute('class')).includes('green'), 'the edited colour is visible');
  await page.waitForTimeout(700);

  // hide/show: list remains and a list click brings the card back
  await page.locator('#stickyToggleBtn').click();
  same(await page.locator('#stickyLayer').isHidden(), true, 'hide hides the card layer');
  await page.locator('#toggleNotes').click();
  await page.waitForTimeout(250);
  const noteSnapshot = await page.locator('#notesList .note-item').allInnerTexts();
  check(await page.locator('#notesList .note-item').count() > 0, `the notes list remains usable while cards are hidden ${JSON.stringify(noteSnapshot)}`);
  await page.locator('#notesList .note-item').first().click();
  same(await page.locator('#stickyLayer').isHidden(), false, `opening a note from the list shows the cards ${JSON.stringify(noteSnapshot)}`);
  if (await page.locator('#notesPanel').isVisible()) await page.locator('#closeNotes').click();
  await page.locator('#stickyToggleBtn').click();
  same(await page.locator('#stickyLayer').isHidden(), true, 'cards can be hidden again');
  await page.locator('#stickyToggleBtn').click();

  // delete + undo
  await page.locator('#stickyLayer .sticky-note').first().click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#stickyDelete').click();
  await page.waitForTimeout(200);
  same(await page.locator('#stickyLayer .sticky-note').count(), 0, 'delete removes the card');
  await page.locator('#stickyUndoBtn').click();
  await page.waitForTimeout(250);
  same(await page.locator('#stickyLayer .sticky-note').count(), 1, 'undo restores the card');

  // second note is independent, and a narrow screen keeps both cards in the page area
  await createPdfNote(page, { text: 'A second independent note.', x: 24, y: 28 });
  same(await page.locator('#stickyLayer .sticky-note').count(), 2, 'multiple notes are independent');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  check(await page.locator('#stickyLayer .sticky-note').count() === 2, 'both cards remain after the narrow resize');


  // reopen persistence
  await page.locator('#closeReader').click();
  await page.locator('#reader').waitFor({ state: 'hidden' });
  await page.locator('.card', { hasText: 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#textLayer span').first().waitFor();
  await page.waitForTimeout(500);
  same(await page.locator('#stickyLayer .sticky-note').count(), 2, 'notes persist after closing and reopening the book');
  same(errors, [], 'no page errors in PDF flow');
  await context.close();

  // ---- real Chromium touch events through CDP in a hasTouch context ----
  {
    const touch = await open('pdf', { width: 1280, height: 900 }, { touch: true, email: 'reader@example.edu.tr' });
    const tp = touch.page;
    await createPdfNote(tp);

    // Two overlapping drags on a fresh note, with a delayed PATCH response.
    {
      const seen = [];
      let firstResponded = false;
      await tp.route('**/api/annotations/**', async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        const body = JSON.parse(route.request().postData() || '{}');
        const response = await route.fetch();
        const responseBody = await response.json().catch(() => ({}));
        seen.push({ body, status: response.status(), version: responseBody.version });
        await new Promise((resolve) => setTimeout(resolve, 600));
        firstResponded = true;
        await route.fulfill({ response, body: JSON.stringify(responseBody) });
      });
      const quickDrag = async (dx, dy) => {
        const box = await stableBox(tp.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip'));
        await tp.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await tp.mouse.down();
        await tp.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 5 });
        await tp.mouse.up();
      };
      const before = await stableBox(tp.locator('#stickyLayer .sticky-note').first());
      await quickDrag(70, 0);
      const afterFirst = await stableBox(tp.locator('#stickyLayer .sticky-note').first());
      const secondBeforeFirstResponse = !firstResponded;
      await quickDrag(-40, 25);
      await tp.waitForTimeout(3500);
      await tp.unroute('**/api/annotations/**');
      const after = await stableBox(tp.locator('#stickyLayer .sticky-note').first());
      check(secondBeforeFirstResponse, 'the second pointerdown happens before the first PATCH response');
      check(seen.length === 2, `two delayed PATCHes were serialized ${JSON.stringify(seen)}`);
      check(seen.every((item) => item.status === 200), 'overlapping drags did not return 409');
      check(seen.length === 2 && seen[1].version === seen[0].version + 1, 'the second drag used the first PATCH version');
      check(seen.length === 2 && seen[1].body.sticky.x < seen[0].body.sticky.x - 0.005, 'the second drag started from the optimistic first position');
      check(after.x < afterFirst.x - 2 && after.x !== before.x, 'the final card is the second drag position');
      same(await tp.locator('#toast').textContent().then((text) => text.includes('Not konumu kaydedilemedi')), false, 'overlapping drags did not show a save error');
    }

    // A drag immediately followed by a keyboard move shares the same note queue.
    {
      const seen = [];
      await tp.route('**/api/annotations/**', async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        const body = JSON.parse(route.request().postData() || '{}');
        const response = await route.fetch();
        const responseBody = await response.json().catch(() => ({}));
        seen.push({ body, status: response.status(), version: responseBody.version });
        await new Promise((resolve) => setTimeout(resolve, 600));
        await route.fulfill({ response, body: JSON.stringify(responseBody) });
      });
      const grip = tp.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip');
      const box = await stableBox(grip);
      await tp.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await tp.mouse.down();
      await tp.mouse.move(box.x + box.width / 2 + 55, box.y + box.height / 2, { steps: 5 });
      await tp.mouse.up();
      await grip.focus();
      await tp.keyboard.press('ArrowLeft');
      // Each PATCH is held for 600 ms on purpose: wait for both to arrive (up to 12 s) instead of a fixed pause,
      // so a slow or busy machine cannot turn a slow second request into a failure.
      for (let waited = 0; seen.length < 2 && waited < 12000; waited += 200) await tp.waitForTimeout(200);
      await tp.waitForTimeout(900);
      await tp.unroute('**/api/annotations/**');
      check(seen.length === 2, `drag+keyboard PATCHes were serialized ${JSON.stringify(seen)}`);
      check(seen.every((item) => item.status === 200) && seen[1].version === seen[0].version + 1, 'drag+keyboard used consecutive versions');
      same(await tp.locator('#toast').textContent().then((text) => text.includes('Not konumu kaydedilemedi')), false, 'drag+keyboard did not show a save error');
    }

    // A render requested mid-drag is applied after the drag finishes.
    {
      const card = tp.locator('#stickyLayer .sticky-note').first();
      const grip = card.locator('.sticky-grip');
      const box = await stableBox(grip);
      const before = await stableBox(card);
      await tp.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await tp.mouse.down();
      await tp.mouse.move(box.x + box.width / 2 + 35, box.y + box.height / 2 + 20, { steps: 5 });
      await tp.setViewportSize({ width: 1200, height: 900 });
      await tp.mouse.up();
      await tp.waitForTimeout(700);
      const after = await stableBox(card);
      check(after && after.x < before.x + 35 && after.y > before.y + 10, 'pending render is applied after the drag');
      same(await card.count(), 1, 'card remains after the pending render');
      await tp.setViewportSize({ width: 1280, height: 900 });
    }

    // A 500 response stays optimistic and is sent again by the next sync.
    {
      const card = tp.locator('#stickyLayer .sticky-note').first();
      const before = await stableBox(card);
      const noteId = await card.getAttribute('data-annotation-id');
      const readLocal = () => tp.evaluate(async (id) => {
        const o = await import('/offline.mjs');
        const asset = new URL(location.href).searchParams.get('asset');
        const owner = (await (await fetch('/api/me')).json()).id;
        const row = (await o.listLocalAnnotations(asset, owner)).find((item) => item.id === id);
        return row?.anchor?.sticky || null;
      }, noteId);
      const localBefore = await readLocal();
      const seen500 = [];
      await tp.route('**/api/annotations/**', async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        seen500.push(JSON.parse(route.request().postData() || '{}'));
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'test_500' }) });
      });
      const grip = card.locator('.sticky-grip');
      const box = await stableBox(grip);
      await tp.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await tp.mouse.down();
      await tp.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2, { steps: 5 });
      await tp.mouse.up();
      await tp.waitForTimeout(900);
      const after = await stableBox(card);
      const localAfter = await readLocal();
      const queueAfter = await tp.evaluate(async (id) => {
        const o = await import('/offline.mjs');
        const op = (await o.listAnnotationOps()).find((item) => item.localId === id && item.type === 'update');
        return op ? { changes: op.changes?.sticky || null, request: op.request?.payload?.sticky || null } : null;
      }, noteId);
      check(localBefore && localAfter && Math.abs(localAfter.x - localBefore.x) > 0.005, 'PATCH 500 keeps the optimistic geometry on screen');
      check(after && Math.abs(after.x - before.x) > 3, 'the card remains at the new position after PATCH 500');
      check(queueAfter?.changes && localAfter && Math.abs(queueAfter.changes.x - localAfter.x) < 0.001, 'the queued changes carry the optimistic geometry');
      check(queueAfter?.request && localAfter && Math.abs(queueAfter.request.x - localAfter.x) < 0.001, 'the frozen request carries the same optimistic geometry');
      same(await tp.locator('#toast').textContent().then((text) => text.includes('Not konumu kaydedilemedi')), false, 'PATCH 500 does not roll back or show a save error');
      await tp.unroute('**/api/annotations/**');

      const replayBodies = [];
      await tp.route('**/api/annotations/**', async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        replayBodies.push(JSON.parse(route.request().postData() || '{}'));
        await route.continue();
      });
      const owner = await tp.evaluate(async () => (await (await fetch('/api/me')).json()).id);
      const serverId = await tp.evaluate(async (id) => {
        const o = await import('/offline.mjs');
        const asset = new URL(location.href).searchParams.get('asset');
        const owner = (await (await fetch('/api/me')).json()).id;
        const row = (await o.listLocalAnnotations(asset, owner)).find((item) => item.id === id);
        return row?.server_id || id;
      }, noteId);
      await tp.evaluate(async (id) => {
        const o = await import('/offline.mjs');
        await o.syncAnnotationOperations(id);
      }, owner);
      await tp.waitForTimeout(700);
      await tp.unroute('**/api/annotations/**');
      const serverAfter = await tp.evaluate(async (id) => {
        const asset = new URL(location.href).searchParams.get('asset');
        const owner = (await (await fetch('/api/me')).json()).id;
        const rows = await (await fetch(`/api/annotations/v1?assetId=${encodeURIComponent(asset)}&ownerId=${encodeURIComponent(owner)}`)).json();
        return rows.find((row) => row.id === id)?.anchor?.sticky || null;
      }, serverId);
      check(replayBodies.length > 0 && serverAfter && localAfter
        && Math.abs(serverAfter.x - localAfter.x) < 0.001, `the next successful sync writes the optimistic geometry ${JSON.stringify({ replay: replayBodies.length, localAfter, serverAfter })}`);
    }

    // A post-write read failure must not roll back a successful write.
    {
      const card = tp.locator('#stickyLayer .sticky-note').first();
      const noteId = await card.getAttribute('data-annotation-id');
      const readLocal = () => tp.evaluate(async (id) => {
        const o = await import('/offline.mjs');
        const asset = new URL(location.href).searchParams.get('asset');
        const owner = (await (await fetch('/api/me')).json()).id;
        const row = (await o.listLocalAnnotations(asset, owner)).find((item) => item.id === id);
        return row?.anchor?.sticky || null;
      }, noteId);
      const before = await readLocal();
      await tp.evaluate(() => {
        const original = indexedDB.open;
        let calls = 0;
        window.__idbOpenBeforePostWrite = original;
        indexedDB.open = function (...args) {
          calls += 1;
          if (calls === 3) throw new Error('post-write list failure');
          return original.apply(indexedDB, args);
        };
      });
      const box = await stableBox(card.locator('.sticky-grip'));
      await tp.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await tp.mouse.down();
      await tp.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 5 });
      await tp.mouse.up();
      await tp.waitForTimeout(700);
      await tp.evaluate(() => { indexedDB.open = window.__idbOpenBeforePostWrite; delete window.__idbOpenBeforePostWrite; });
      const after = await readLocal();
      const queued = await tp.evaluate(async (id) => {
        const o = await import('/offline.mjs');
        const op = (await o.listAnnotationOps()).find((item) => item.localId === id && item.type === 'update');
        return op ? { changes: op.changes?.sticky || null, request: op.request?.payload?.sticky || null } : null;
      }, noteId);
      check(before && after && Math.abs(after.x - before.x) > 0.005
        && queued?.changes && Math.abs(queued.changes.x - after.x) < 0.001
        && (!queued.request || Math.abs(queued.request.x - after.x) < 0.001),
      `a post-write list failure leaves the successful geometry and queue intact ${JSON.stringify({ before, after, queued })}`);
      same(await tp.locator('#toast').textContent().then((text) => text.includes('Not konumu kaydedilemedi')), false, 'a post-write list failure does not show a rollback warning');
    }

    // A local write failure is the only rollback path.
    {
      const card = tp.locator('#stickyLayer .sticky-note').first();
      const noteId = await card.getAttribute('data-annotation-id');
      const readLocal = () => tp.evaluate(async (id) => {
        const o = await import('/offline.mjs');
        const asset = new URL(location.href).searchParams.get('asset');
        const owner = (await (await fetch('/api/me')).json()).id;
        const row = (await o.listLocalAnnotations(asset, owner)).find((item) => item.id === id);
        return row?.anchor?.sticky || null;
      }, noteId);
      const before = await readLocal();
      await tp.evaluate(() => { window.__idbOpenBeforeTest = indexedDB.open; indexedDB.open = () => { throw new Error('local write failure'); }; });
      const box = await stableBox(card.locator('.sticky-grip'));
      await tp.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await tp.mouse.down();
      await tp.mouse.move(box.x + box.width / 2 + 45, box.y + box.height / 2, { steps: 5 });
      await tp.mouse.up();
      await tp.waitForTimeout(700);
      await tp.evaluate(() => { indexedDB.open = window.__idbOpenBeforeTest; delete window.__idbOpenBeforeTest; });
      const after = await readLocal();
      check(before && after && Math.abs(after.x - before.x) < 0.001 && Math.abs(after.y - before.y) < 0.001,
        'a local write failure restores the last confirmed geometry');
      check((await tp.locator('#toast').textContent()).includes('Not konumu kaydedilemedi'), 'a local write failure shows the geometry save error');
    }

    // A permanently failing op at the head must not block a later note's op.
    {
      const queueResult = await tp.evaluate(async () => {
        const o = await import('/offline.mjs');
        const ownerId = 'queue-isolation-test-owner';
        const assetId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const failedId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
        const goodId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        const row = (id, note) => ({ id, asset_id: assetId, ownerId, version: 1, server_id: id, pending: false,
          anchor: { type: 'pdf', page: 1, rects: [], sticky: { v: 1, x: 0.2, y: 0.2, w: 0.28, h: 0.22, pinned: false, translucent: false } },
          color: 'yellow', note, tags: [], selected_text: null });
        await o.saveLocalAnnotation(row(failedId, 'failing queue head'));
        await o.saveLocalAnnotation(row(goodId, 'later good note'));
        for (const [id, text, createdAt] of [[failedId, 'failing queue head', '2026-12-06T00:00:00.000Z'], [goodId, 'later good note', '2026-12-06T00:00:01.000Z']]) {
          await o.queueAnnotationOp({ opId: crypto.randomUUID(), type: 'update', localId: id, serverId: id, assetId,
            baseVersion: 1, ownerId, protocol: 1, changes: { sticky: { v: 1, x: 0.3, y: 0.3, w: 0.3, h: 0.2, pinned: false, translucent: false } },
            createdAt });
        }
        const goodBodies = [];
        const result = await o.syncAnnotationOperations(ownerId, async (url, options = {}) => {
          if (options.method === 'PATCH') {
            const body = JSON.parse(options.body || '{}');
            if (url.includes(failedId)) return new Response(JSON.stringify({ error: 'test_500' }), { status: 500, headers: { 'content-type': 'application/json' } });
            goodBodies.push(body);
            return new Response(JSON.stringify({ id: goodId, version: 2, asset_id: assetId, anchor: body.sticky }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        const ops = (await o.listAnnotationOps()).filter((op) => op.ownerId === ownerId);
        return { sent: result.sent, remaining: ops.map((op) => op.localId), goodBodies: goodBodies.length };
      });
      check(queueResult.sent === 1 && queueResult.goodBodies === 1, 'a 500 op at the queue head does not block the next note');
      check(queueResult.remaining.includes('cccccccc-cccc-4ccc-8ccc-cccccccccccc')
        && !queueResult.remaining.includes('dddddddd-dddd-4ddd-8ddd-dddddddddddd'),
      'the failing op remains only in its own queue entry');
    }

    const cdp = await touch.context.newCDPSession(tp);
    const touchCard = tp.locator('#stickyLayer .sticky-note').first();
    const gripBox = await stableBox(touchCard.locator('.sticky-grip'));
    const before = await stableBox(touchCard);
    const x = gripBox.x + gripBox.width / 2;
    const y = gripBox.y + gripBox.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1, radiusX: 2, radiusY: 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 35, y: y + 25, id: 1, radiusX: 2, radiusY: 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await tp.waitForTimeout(800);
    const after = await stableBox(touchCard);
    check(after.x < before.x - 8 && after.y > before.y + 8, 'CDP touch drag moves the card in a hasTouch context');
    same(await tp.locator('#stickyEditorBackdrop').isHidden(), true, 'CDP touch drag does not open the editor');
    same(await tp.locator('#pageInput').inputValue(), '1', 'CDP touch drag does not turn the PDF page');

    const bodyBox = await stableBox(touchCard.locator('.sticky-body'));
    const tapPoint = { x: bodyBox.x + 20, y: bodyBox.y + 20 };
    await tp.evaluate(({ x, y }) => {
      window.__touchTapLog = [];
      for (const type of ['pointerdown', 'pointerup', 'click', 'touchend']) {
        document.addEventListener(type, (event) => window.__touchTapLog.push({ type, target: event.target?.className, x: event.clientX, y: event.clientY }), true);
      }
      window.__touchTapHit = document.elementFromPoint(x, y)?.className;
    }, tapPoint);
    await tp.evaluate(() => window.getSelection()?.removeAllRanges());
    await cdp.send('Input.synthesizeTapGesture', { x: tapPoint.x, y: tapPoint.y, gestureSourceType: 'touch', tapCount: 1 });
    await tp.waitForTimeout(500);
    const cdpTapOpened = await tp.locator('#stickyEditorBackdrop').isVisible();
    const tapState = await tp.evaluate(() => ({ selection: window.getSelection()?.toString(),
      hit: window.__touchTapHit, log: window.__touchTapLog }));
    check(tapState.hit.includes('sticky-body')
      && tapState.log.some((item) => item.type === 'pointerdown')
      && tapState.log.some((item) => item.type === 'pointerup'), 'CDP touch tap reaches the card body');
    if (cdpTapOpened) await tp.locator('#stickyCancel').click();
    // Headless Chromium did not synthesize a click event from this touch tap in
    // this environment; the editor-opening assertion is therefore not claimed here.

    // Closing the reader during a drag must reset the drag state and pending render.
    const resetGrip = touchCard.locator('.sticky-grip');
    const resetBox = await stableBox(resetGrip);
    await tp.mouse.move(resetBox.x + resetBox.width / 2, resetBox.y + resetBox.height / 2);
    await tp.mouse.down();
    await tp.mouse.move(resetBox.x + resetBox.width / 2 + 60, resetBox.y + resetBox.height / 2, { steps: 5 });
    await tp.evaluate(() => document.querySelector('#closeReader').click());
    await tp.mouse.up();
    await tp.waitForTimeout(400);
    await tp.locator('#reader').waitFor({ state: 'hidden' });
    await tp.locator('.card', { hasText: 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
    await tp.locator('#textLayer span').first().waitFor();
    await tp.waitForTimeout(700);
    check(await tp.locator('#stickyLayer .sticky-note').count() > 0, 'closing the reader during a drag does not wedge sticky rendering');

    // A finger needs a bigger corner than a mouse pointer (a touch context matches pointer: coarse).
    const touchCorner = await stableBox(tp.locator('#stickyLayer .sticky-resize').first());
    check(Boolean(touchCorner) && touchCorner.width >= 44 && touchCorner.height >= 44, `the resize corner is finger-sized on a touch screen ${JSON.stringify(touchCorner)}`);
    same(touch.errors, [], 'CDP touch flow has no page errors');
    await touch.context.close();
  }

  // ---- EPUB ----
  {
    const ep = await open('epub', { width: 1024, height: 900 });
    const epPage = ep.page;
    await epPage.locator('#stickyAddBtn').click();
    await epPage.frameLocator('#epubView iframe').locator('p').first().click();
    await epPage.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
    await epPage.fill('#stickyText', 'An EPUB-bound sticky note.');
    await epPage.locator('#stickySave').click();
    await epPage.waitForTimeout(300);
    same(await epPage.locator('#stickyLayer .sticky-note').count(), 1, 'EPUB sticky note card is visible');
    check((await epPage.locator('#stickyLayer .sticky-note').innerText()).includes('EPUB-bound'), 'EPUB note text is visible');
    const epCfiBefore = await epPage.evaluate(async () => {
      const asset = new URL(location.href).searchParams.get('asset');
      const owner = (await (await fetch('/api/me')).json()).id;
      const rows = await (await fetch(`/api/annotations/v1?assetId=${encodeURIComponent(asset)}&ownerId=${encodeURIComponent(owner)}`)).json();
      return rows.find((row) => row.anchor?.sticky)?.anchor?.cfi || null;
    });
    const epCard = epPage.locator('#stickyLayer .sticky-note').first();
    const epBefore = await stableBox(epCard);
    const eg = await stableBox(epCard.locator('.sticky-grip'));
    await epPage.mouse.move(eg.x + eg.width / 2, eg.y + eg.height / 2);
    await epPage.mouse.down();
    await epPage.mouse.move(eg.x + eg.width / 2 + 55, eg.y + eg.height / 2 - 30, { steps: 5 });
    await epPage.mouse.up();
    await epPage.waitForTimeout(700);
    await epPage.locator('#stickyLayer .sticky-note').first().waitFor({ state: 'visible' });
    const epAfter = await stableBox(epCard);
    const epState = { count: await epPage.locator('#stickyLayer .sticky-note').count(), hidden: await epPage.locator('#stickyLayer').isHidden(),
      editor: await epPage.locator('#stickyEditorBackdrop').isVisible(), toast: await epPage.locator('#toast').textContent() };
    check(epAfter && epBefore && epAfter.x > epBefore.x + 10 && epAfter.y < epBefore.y - 5,
      `EPUB card moves without changing its text binding ${JSON.stringify({ epBefore, epAfter, epState })}`);
    same(await epPage.locator('#stickyEditorBackdrop').isHidden(), true, 'EPUB move does not open the editor');
    check((await epCard.innerText()).includes('EPUB-bound'), 'EPUB card still has its note text after moving');
    const epCfiAfter = await epPage.evaluate(async () => {
      const asset = new URL(location.href).searchParams.get('asset');
      const owner = (await (await fetch('/api/me')).json()).id;
      const rows = await (await fetch(`/api/annotations/v1?assetId=${encodeURIComponent(asset)}&ownerId=${encodeURIComponent(owner)}`)).json();
      return rows.find((row) => row.anchor?.sticky)?.anchor?.cfi || null;
    });
    check(Boolean(epCfiBefore) && epCfiAfter === epCfiBefore, 'moving an EPUB card leaves its CFI binding unchanged');
    await epPage.locator('#epubSize').evaluate((el) => { el.value = '150'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await epPage.waitForTimeout(300);
    same(await epPage.locator('#stickyLayer .sticky-note').count(), 1, 'the EPUB card survives a font-size change');
    same(ep.errors, [], 'no page errors in EPUB flow');

    // ---- EPUB: a note belongs to its page, the jump badge is plain, two fingers leave the frame alone ----
    // (same session: the login limiter allows only a few sign-ins per run)
    const pg = epPage;
    await pg.waitForTimeout(600);
    // The earlier EPUB flow left its own note on this first page: count against that.
    const base = await pg.locator('#stickyLayer .sticky-note').count();
    await pg.locator('#stickyAddBtn').click();
    await pg.frameLocator('#epubView iframe').locator('p').first().click();
    await pg.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
    await pg.fill('#stickyText', 'Page-bound EPUB note.');
    await pg.locator('#stickySave').click();
    await pg.waitForTimeout(400);
    same(await pg.locator('#stickyLayer .sticky-note').count(), base + 1, 'the EPUB note shows on the page it was made on');
    await pg.locator('#nextPage').click();
    await pg.waitForTimeout(900);
    same(await pg.locator('#stickyLayer .sticky-note').count(), 0, 'paging forward in the chapter removes the note from the next page');
    await pg.locator('#prevPage').click();
    await pg.waitForTimeout(900);
    same(await pg.locator('#stickyLayer .sticky-note').count(), base + 1, 'paging back brings the note back on its own page');

    // Jump to the note from a page it is not on: the badge says it plainly, hides itself and keeps the target as data.
    await pg.locator('#nextPage').click();
    await pg.waitForTimeout(900);
    same(await pg.locator('#stickyLayer .sticky-note').count(), 0, 'the note is off the page before the jump');
    await pg.locator('#toggleNotes').click();
    await pg.waitForTimeout(250);
    await pg.locator('#notesList .note-item').first().click();
    await pg.waitForTimeout(900);
    same(await pg.locator('#stickyLayer .sticky-note').count(), base + 1, 'a jump from the notes list lands on the page with the note');
    const badge = pg.locator('#epubTargetBadge');
    same(await badge.isVisible(), true, 'the jump badge is shown after the jump');
    const badgeText = await badge.innerText();
    check(!/epubcfi|\/\d+\//.test(badgeText) && badgeText.length < 40, `the badge text has no raw position code ${JSON.stringify(badgeText)}`);
    check(String(await pg.locator('#epubView').getAttribute('data-target-cfi')).startsWith('epubcfi('), 'the target position stays available as data');
    await pg.waitForFunction(() => document.getElementById('epubTargetBadge')?.hidden === true, null, { timeout: 6000 });
    check(true, 'the jump badge hides itself');

    // The card is sized against the page on screen, so a chapter of many pages does not make it page-wide, and it can be resized.
    const rc = pg.locator('#stickyLayer .sticky-note').last();
    const rbox = await stableBox(rc);
    check(rbox.width < 600, `an EPUB note on a multi-page chapter is note-sized, not page-wide ${JSON.stringify(rbox)}`);
    const handle = await stableBox(rc.locator('.sticky-resize'));
    await pg.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await pg.mouse.down();
    await pg.mouse.move(handle.x + handle.width / 2 - 120, handle.y + handle.height / 2 - 40, { steps: 6 });
    await pg.mouse.up();
    await pg.waitForTimeout(700);
    const rbox2 = await stableBox(pg.locator('#stickyLayer .sticky-note').last());
    check(rbox2.width < rbox.width - 50 && rbox2.height < rbox.height - 20, `the EPUB note shrinks by its corner ${JSON.stringify({ rbox, rbox2 })}`);

    // Two fingers move nothing: touchmove with two touches is cancelled in the frame and around it.
    const guard = await pg.evaluate(() => {
      const make = (target, count) => {
        const view = target.ownerDocument.defaultView;
        const touches = Array.from({ length: count }, (_, i) => new view.Touch({ identifier: i + 1, target, clientX: 100 + i * 40, clientY: 200 }));
        const event = new view.TouchEvent('touchmove', { touches, targetTouches: touches, changedTouches: touches, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const frameDoc = document.querySelector('#epubView iframe').contentDocument;
      const para = frameDoc.querySelector('p');
      return { frameTwo: make(para, 2), frameOne: make(para, 1), outerTwo: make(document.getElementById('epubView'), 2), outerOne: make(document.getElementById('epubView'), 1) };
    });
    same(guard.frameTwo, true, 'two fingers inside the book frame are cancelled');
    same(guard.frameOne, false, 'one finger inside the book frame is left alone');
    same(guard.outerTwo, true, 'two fingers on the frame around the book are cancelled');
    same(guard.outerOne, false, 'one finger on the frame around the book is left alone');
    // A note made in the middle of the chapter shows on exactly one page, before and after the pages are cut again
    // (font size): never on none, never on two.
    const onPages = async () => {
      for (let i = 0; i < 30; i += 1) await pg.locator('#prevPage').click({ delay: 20 }).then(() => pg.waitForTimeout(120));
      await pg.waitForTimeout(500);
      let seen = 0;
      let pages = 0;
      for (let i = 0; i < 30; i += 1) {
        const cards = await pg.locator('#stickyLayer .sticky-note', { hasText: 'Boundary note.' }).count();
        if (cards) seen += 1;
        pages += 1;
        await pg.locator('#nextPage').click({ delay: 20 });
        await pg.waitForTimeout(160);
      }
      return { seen, pages };
    };
    await pg.locator('#epubSize').evaluate((el) => { el.value = '100'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await pg.waitForTimeout(700);
    for (let i = 0; i < 30; i += 1) await pg.locator('#prevPage').click({ delay: 20 }).then(() => pg.waitForTimeout(100));
    for (let i = 0; i < 3; i += 1) await pg.locator('#nextPage').click({ delay: 20 }).then(() => pg.waitForTimeout(250));
    await pg.waitForTimeout(500);
    await pg.locator('#stickyAddBtn').click();
    const viewBox = await stableBox(pg.locator('#epubView'));
    await pg.mouse.click(viewBox.x + viewBox.width / 2, viewBox.y + viewBox.height / 2);
    await pg.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
    await pg.fill('#stickyText', 'Boundary note.');
    await pg.locator('#stickySave').click();
    await pg.waitForTimeout(500);
    same(await pg.locator('#stickyLayer .sticky-note', { hasText: 'Boundary note.' }).count(), 1, 'a note made on page 4 shows where it was made');
    const first = await onPages();
    same(first.seen, 1, `the mid-chapter note shows on exactly one page ${JSON.stringify(first)}`);
    await pg.locator('#epubSize').evaluate((el) => { el.value = '140'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await pg.waitForTimeout(900);
    const second = await onPages();
    same(second.seen, 1, `after the pages are cut again the note still shows on exactly one page ${JSON.stringify(second)}`);
    // Two fingers on the book pinch the text size (as they pinch a PDF) and never move the app.
    const pinchRun = (spans, where) => pg.evaluate(({ spans: list, where: target }) => {
      const frameDoc = document.querySelector('#epubView iframe').contentDocument;
      const host = target === 'frame' ? frameDoc.querySelector('p') : document.getElementById('epubView');
      const view = host.ownerDocument.defaultView;
      const touchesAt = (span) => [0, 1].map((i) => new view.Touch({ identifier: i + 1, target: host, clientX: 300 + i * span, clientY: 300 }));
      const fire = (type, touches, changed = touches) => {
        const event = new view.TouchEvent(type, { touches, targetTouches: touches, changedTouches: changed, bubbles: true, cancelable: true });
        host.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const scrollBefore = [window.scrollY, document.scrollingElement.scrollTop];
      const out = { start: fire('touchstart', touchesAt(list[0])), scrollBefore };
      out.move = fire('touchmove', touchesAt(list[1]));
      out.liveTransform = document.getElementById('epubView').style.transform;
      fire('touchend', [], touchesAt(list[1]));
      return { ...out, transformAfter: document.getElementById('epubView').style.transform,
        size: document.getElementById('epubSize').value, scrollAfter: [window.scrollY, document.scrollingElement.scrollTop] };
    }, { spans, where });
    const sizeBefore = Number(await pg.locator('#epubSize').inputValue());
    const spread = await pinchRun([100, 130], 'frame');
    same([spread.start, spread.move], [true, true], 'two fingers on the chapter are taken over (the browser may not pan or zoom)');
    check(spread.liveTransform.startsWith('scale('), `the book scales live while two fingers are down ${spread.liveTransform}`);
    same(spread.transformAfter, '', 'the live scale is cleared when the fingers lift');
    same(Number(spread.size), Math.min(200, Math.round(sizeBefore * 1.3 / 10) * 10), 'spreading two fingers makes the text bigger (steps of 10)');
    same(spread.scrollAfter, spread.scrollBefore, 'the app itself did not move');
    const pinchIn = await pinchRun([100, 10], 'frame');
    same(Number(pinchIn.size), 70, 'pinching in stops at the smallest text size');
    const around = await pinchRun([100, 150], 'around');
    same([around.start, around.move], [true, true], 'two fingers on the frame around the book are taken over too');
    check(Number(around.size) > 70, `pinching on the frame also changes the text size ${around.size}`);
    same(ep.errors, [], 'no page errors in the EPUB page-bound flow');
    await ep.context.close();
  }

  // ---- local document: notes stay on the device and survive close/reopen ----
  {
    const localContext = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    const localPage = await localContext.newPage();
    const localErrors = [];
    localPage.on('pageerror', (error) => localErrors.push(String(error)));
    await localPage.goto(base);
    await localPage.locator('#adminLogin > summary').click();
    await localPage.fill('#loginEmail', 'librarian@example.edu.tr');
    await localPage.fill('#loginPassword', 'demo1234');
    await localPage.locator('#adminLogin button[type=submit]').click();
    await localPage.locator('#loginScreen').waitFor({ state: 'hidden' });
    await localPage.goto(base + '/documents');
    await localPage.locator('#documentsPage:not([hidden])').waitFor();
    await localPage.waitForTimeout(800);
    await localPage.locator('#localDocsFile').setInputFiles(samplePdf);
    await localPage.waitForFunction(() => document.querySelector('#localDocsFile')?.files?.length === 1);
    await localPage.waitForTimeout(350);
    await localPage.locator('#localDocsMode').selectOption('persist');
    await localPage.locator('#localDocsOpen').click();
    await localPage.locator('#textLayer span').first().waitFor({ timeout: 30000 });
    await localPage.locator('#stickyAddBtn').click();
    await localPage.locator('#pageWrap').click({ position: { x: 120, y: 160 } });
    await localPage.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
    await localPage.fill('#stickyText', 'A local-only sticky note.');
    await localPage.locator('#stickySave').click();
    await localPage.waitForTimeout(350);
    same(await localPage.locator('#stickyLayer .sticky-note').count(), 1, 'local document accepts a sticky note');
    const localCard = localPage.locator('#stickyLayer .sticky-note').first();
    const localQuickDrag = async (dx, dy) => {
      const box = await stableBox(localCard.locator('.sticky-grip'));
      await localPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await localPage.mouse.down();
      await localPage.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 5 });
      await localPage.mouse.up();
    };
    const localQueueStart = await stableBox(localCard);
    await localQuickDrag(35, 0);
    await localPage.waitForTimeout(300);
    await localCard.waitFor({ state: 'visible' });
    await localQuickDrag(-20, 20);
    await localPage.waitForTimeout(700);
    const localQueueEnd = await stableBox(localCard);
    check(localQueueEnd.x > localQueueStart.x && localQueueEnd.y > localQueueStart.y, 'local document serializes two overlapping drags');
    same(await localPage.locator('#toast').textContent().then((text) => text.includes('Not konumu kaydedilemedi')), false, 'local overlapping drags do not show a save error');
    const localBefore = await stableBox(localCard);
    const lg = await stableBox(localCard.locator('.sticky-grip'));
    await localPage.mouse.move(lg.x + lg.width / 2, lg.y + lg.height / 2);
    await localPage.mouse.down();
    await localPage.mouse.move(lg.x + lg.width / 2 + 50, lg.y + lg.height / 2 + 35, { steps: 5 });
    await localPage.mouse.up();
    await localPage.waitForTimeout(500);
    const lr = await stableBox(localCard.locator('.sticky-resize'));
    await localPage.mouse.move(lr.x + lr.width / 2, lr.y + lr.height / 2);
    await localPage.mouse.down();
    await localPage.mouse.move(lr.x + lr.width / 2 + 40, lr.y + lr.height / 2 + 25, { steps: 5 });
    await localPage.mouse.up();
    await localPage.waitForTimeout(500);
    const localMoved = await stableBox(localCard);
    check(localMoved.x > localBefore.x + 10 && localMoved.width > localBefore.width + 8, 'local document card can move and resize');
    await localPage.locator('#closeReader').click();
    await localPage.locator('#reader').waitFor({ state: 'hidden' });
    await localPage.locator('#localDocsList tr', { hasText: 'sample.pdf' }).locator('button', { hasText: 'Aç' }).first().click();
    await localPage.locator('#textLayer span').first().waitFor({ timeout: 30000 });
    await localPage.waitForTimeout(400);
    const localReopened = await stableBox(localPage.locator('#stickyLayer .sticky-note').first());
    check(Math.abs(localReopened.x - localMoved.x) < 3 && Math.abs(localReopened.width - localMoved.width) < 3,
      'local document geometry persists across reopen');
    await localPage.locator('#stickyLayer .sticky-note').first().click();
    await localPage.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
    await localPage.fill('#stickyText', 'Edited local-only sticky note.');
    await localPage.locator('#stickySave').click();
    await localPage.waitForTimeout(300);
    check((await localPage.locator('#stickyLayer .sticky-note').innerText()).includes('Edited local-only'), 'local sticky note can be edited');
    const localFailureBefore = await stableBox(localPage.locator('#stickyLayer .sticky-note').first());
    await localPage.evaluate(() => { window.__localIdbOpen = indexedDB.open; indexedDB.open = () => { throw new Error('local document write failure'); }; });
    const localFailureGrip = await stableBox(localPage.locator('#stickyLayer .sticky-note').first().locator('.sticky-grip'));
    await localPage.mouse.move(localFailureGrip.x + localFailureGrip.width / 2, localFailureGrip.y + localFailureGrip.height / 2);
    await localPage.mouse.down();
    await localPage.mouse.move(localFailureGrip.x + localFailureGrip.width / 2 + 40, localFailureGrip.y + localFailureGrip.height / 2, { steps: 5 });
    await localPage.mouse.up();
    await localPage.waitForTimeout(700);
    await localPage.evaluate(() => { indexedDB.open = window.__localIdbOpen; delete window.__localIdbOpen; });
    const localFailureAfter = await stableBox(localPage.locator('#stickyLayer .sticky-note').first());
    check(localFailureBefore && localFailureAfter && Math.abs(localFailureAfter.x - localFailureBefore.x) < 3,
      'a local document write failure restores its confirmed geometry');
    check((await localPage.locator('#toast').textContent()).includes('Not konumu kaydedilemedi'), 'a local document write failure shows the geometry save error');

    // Successful local write + failing focus step must not roll the write back.
    await localPage.waitForFunction(() => document.querySelector('#toast').hidden, { timeout: 5000 });
    await localPage.evaluate(() => { document.querySelector('#toast').textContent = ''; });
    const localPostCard = localPage.locator('#stickyLayer .sticky-note').first();
    const localPostId = await localPostCard.getAttribute('data-annotation-id');
    const readLocalDocGeometry = () => localPage.evaluate(async (id) => {
      const d = await import('/local-documents.mjs');
      const owner = (await (await fetch('/api/me')).json()).id;
      for (const doc of await d.listLocalDocuments(owner)) {
        const row = (await d.listLocalDocumentNotes(doc.id, owner)).find((item) => item.id === id);
        if (row) return row.anchor?.sticky || null;
      }
      return null;
    }, localPostId);
    const localPostBefore = await readLocalDocGeometry();
    await localPage.evaluate(() => {
      window.__rafBeforePostWrite = window.requestAnimationFrame;
      window.requestAnimationFrame = () => { throw new Error('post-write focus failure'); };
    });
    const localPostGrip = await stableBox(localPostCard.locator('.sticky-grip'));
    await localPage.mouse.move(localPostGrip.x + localPostGrip.width / 2, localPostGrip.y + localPostGrip.height / 2);
    await localPage.mouse.down();
    await localPage.mouse.move(localPostGrip.x + localPostGrip.width / 2 + 40, localPostGrip.y + localPostGrip.height / 2, { steps: 5 });
    await localPage.mouse.up();
    await localPage.waitForTimeout(700);
    await localPage.evaluate(() => { window.requestAnimationFrame = window.__rafBeforePostWrite; delete window.__rafBeforePostWrite; });
    const localPostAfter = await readLocalDocGeometry();
    check(localPostBefore && localPostAfter && Math.abs(localPostAfter.x - localPostBefore.x) > 0.005,
      'a post-write focus failure does not roll back the local document geometry');
    same(await localPage.locator('#toast').textContent().then((text) => text.includes('Not konumu kaydedilemedi')), false, 'a post-write focus failure does not show a save warning');
    same(localErrors, [], 'local document flow has no page errors');
    await localContext.close();
  }

  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
