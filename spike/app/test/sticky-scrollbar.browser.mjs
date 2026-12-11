// A sticky note never shows a scrollbar for text that fits: not at its smallest size with one line, and not after the
// window is shrunk. Longer text still scrolls, with a thin scrollbar. (real Chromium, demo mode)
// NOT covered: Safari/iPad, which draw overlay scrollbars of their own.
//
//   PLAYWRIGHT_MODULE=<playwright> node test/sticky-scrollbar.browser.mjs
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


  const create = async (page, text) => {
    await page.locator('#stickyAddBtn').click();
    await page.locator('#pageWrap').click({ position: { x: 140, y: 180 } });
    await page.locator('#stickyEditorBackdrop').waitFor({ state: 'visible' });
    await page.fill('#stickyText', text);
    await page.locator('#stickySave').click();
    await page.locator('#stickyEditorBackdrop').waitFor({ state: 'hidden' });
    await page.waitForTimeout(500);
  };
  // scrollHeight is rounded, so a single pixel of overflow is exactly what makes the browser draw a scrollbar
  const overflow = (page) => page.evaluate(() => { const b = document.querySelector('#stickyLayer .sticky-note .sticky-body'); return { over: b.scrollHeight - b.clientHeight, h: Math.round(b.closest('.sticky-note').getBoundingClientRect().height) }; });
  const shrinkNote = async (page) => {
    const box = await page.locator('#stickyLayer .sticky-note .sticky-resize').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 500, box.y - 500, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(700);
  };

  const { page, errors } = await open('pdf', { width: 1440, height: 900 });
  await create(page, 'fnlnf');
  same((await overflow(page)).over <= 0, true, 'a one-line note has no scrollbar at its normal size');
  await shrinkNote(page);
  const smallest = await overflow(page);
  same(smallest.h, 56, 'the note reached its smallest height (56 px)');
  same(smallest.over <= 0, true, `a one-line note has no scrollbar at its smallest size (overflow ${smallest.over} px)`);
  for (const [w, h] of [[900, 500], [700, 420], [560, 380]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(600);
    same((await overflow(page)).over <= 0, true, `no scrollbar for one line after shrinking the window to ${w}x${h}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(600);
  const style = await page.evaluate(() => { const s = getComputedStyle(document.querySelector('#stickyLayer .sticky-note .sticky-body')); return { width: s.scrollbarWidth, overflowY: s.overflowY }; });
  same(style, { width: 'thin', overflowY: 'auto' }, 'long text still scrolls, with a thin scrollbar');
  same(errors, [], 'no page errors');
  console.log(`sticky-scrollbar: ${checks} checks passed`);
} finally {
  await browser?.close();
  server.kill();
}
