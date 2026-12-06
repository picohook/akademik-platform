// Belgelerim / Notlarım: bulk and selective delete, long file names, and the notes list refreshing.
//   node test/documents-bulk.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const temp = path.join(appDir, 'tmp', `documents-bulk-${process.pid}`);
await mkdir(temp, { recursive: true });
const longName = `${'Cok-uzun-bir-dosya-adi-'.repeat(7)}Sonu.pdf`;

async function makePdf(file, text) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([400, 300]).drawText(text, { x: 40, y: 150, size: 18, font });
  await writeFile(file, await pdf.save());
}
const files = [path.join(temp, 'alpha.pdf'), path.join(temp, 'beta.pdf'), path.join(temp, longName)];
await makePdf(files[0], 'Alpha document text');
await makePdf(files[1], 'Beta document text');
await makePdf(files[2], 'Gamma document with a very long file name');

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let serverLog = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', (c) => { serverLog += c; });
let browser, checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; console.log('ok', label); };
const same = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks += 1; console.log('ok', label); };

const go = async (page, route) => {
  await page.evaluate((r) => { history.pushState({}, '', r); dispatchEvent(new PopStateEvent('popstate')); }, route);
  await page.waitForTimeout(1300);
};
const addFile = async (page, file) => {
  await go(page, '/documents');
  await page.locator('#localDocsFile').setInputFiles(file);
  await page.locator('#localDocsMode').selectOption('persist');
  await page.locator('#localDocsOpen').click();
  await page.waitForSelector('#reader:not([hidden])', { timeout: 15000 });
  await page.waitForTimeout(1500);
};
const rowCount = (page) => page.locator('#localDocsList tbody tr').count();

try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); if (i === 99) throw new Error(serverLog); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(base + '/?lang=en');
  await page.waitForSelector('#loginForm');
  await page.evaluate(() => fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) }));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true);
  await page.waitForTimeout(600);

  // Notlarım is visited while empty, then a note is taken: the next visit must list it without a reload.
  await go(page, '/notes');
  check((await page.locator('#notesPage').innerText()).includes('No notes'), 'Notlarım is empty at first');
  await addFile(page, files[0]);
  await page.waitForSelector('#textLayer span', { timeout: 15000 });
  await page.locator('#textLayer span').first().click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])', { timeout: 10000 });
  await page.locator('#hlSave').click();
  await page.waitForTimeout(700);
  await page.locator('#closeReader').click();
  await go(page, '/notes');
  check((await page.locator('#notesPage').innerText()).includes('alpha'), 'a note taken after the first visit is listed without a reload');

  // The notes API fails: the error is shown and the notes already listed stay, the catalogue ones included
  // (a failed request is not an empty list). One catalogue note is served first so there is one to keep.
  const catalogueNote = { id: 'cat-note-1', asset_id: '99999999-9999-9999-9999-999999999999', note: 'catalogue note text', selected_text: 'catalogue quote', created_at: '2026-12-06T08:00:00Z' };
  await page.route('**/api/annotations/v1?all=1', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([catalogueNote]) }));
  await go(page, '/documents');
  await go(page, '/notes');
  check((await page.locator('#notesPage').innerText()).includes('catalogue note text'), 'a catalogue note is listed');
  await page.unroute('**/api/annotations/v1?all=1');
  await page.route('**/api/annotations/v1?all=1', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
  await go(page, '/documents');
  await go(page, '/notes');
  check(await page.locator('#notesPage .docs-error').isVisible(), 'a failed notes request shows an error');
  const afterError = await page.locator('#notesPage').innerText();
  check(afterError.includes('catalogue note text'), 'the catalogue note already listed stays when the request fails');
  check(afterError.includes('alpha'), 'the local note stays too');
  await page.unroute('**/api/annotations/v1?all=1');
  await go(page, '/documents');
  await go(page, '/notes');
  check(await page.locator('#notesPage .docs-error').count() === 0, 'the error is gone after the next successful load');
  check(!(await page.locator('#notesPage').innerText()).includes('catalogue note text'), 'and the list follows the server again');

  await addFile(page, files[1]); await page.locator('#closeReader').click();
  await addFile(page, files[2]); await page.locator('#closeReader').click();
  await go(page, '/documents');
  check(await rowCount(page) === 3, 'three own documents are listed');

  // Long file name: the row and the cover card keep their size and the page does not widen.
  const rows = await page.evaluate(() => [...document.querySelectorAll('#localDocsList tbody tr')].map((tr) => ({ h: tr.getBoundingClientRect().height, t: tr.innerText.slice(0, 20) })));
  check(Math.max(...rows.map((r) => r.h)) - Math.min(...rows.map((r) => r.h)) <= 24, `list rows stay similar in height: ${rows.map((r) => Math.round(r.h))}`);
  check(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'long name does not widen the list page');
  await page.getByRole('button', { name: 'Cover' }).click();
  await page.waitForTimeout(300);
  const cards = await page.evaluate(() => [...document.querySelectorAll('#localDocsList .docs-cover')].map((c) => c.getBoundingClientRect().height));
  check(Math.max(...cards) - Math.min(...cards) <= 40, `cover cards stay similar in height: ${cards.map(Math.round)}`);
  check(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'long name does not widen the cover view');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'long name does not widen the page at 390 px');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: 'List' }).click();
  await page.waitForTimeout(300);

  // Selective delete: cancel keeps everything, confirm removes only the ticked document.
  check(await page.locator('#docDeleteSelected').isDisabled(), 'delete selected is off while nothing is ticked');
  // Finger target: the tick box is small, the area around it is not (list at 1280 and 390, cover cards).
  const target = async () => page.evaluate(() => [...document.querySelectorAll('#localDocsList .docs-check-hit')].map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
  check((await target()).length === 3 && (await target()).every(([w, h]) => w >= 44 && h >= 44), 'list: every tick box has a 44 px target');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  check((await target()).every(([w, h]) => w >= 44 && h >= 44), 'list at 390 px: every tick box has a 44 px target');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: 'Cover' }).click();
  await page.waitForTimeout(300);
  check((await target()).length === 3 && (await target()).every(([w, h]) => w >= 44 && h >= 44), 'cover cards: every tick box has a 44 px target');
  // a tap on the area beside the box (not on the box) still ticks it
  const hit = await page.locator('#localDocsList .docs-check-hit').first().boundingBox();
  await page.mouse.click(hit.x + 3, hit.y + 3);
  check(await page.locator('#localDocsList .docs-check').first().isChecked(), 'a tap beside the box ticks it');
  await page.mouse.click(hit.x + 3, hit.y + 3);
  check(!(await page.locator('#localDocsList .docs-check').first().isChecked()), 'a second tap unticks it');
  await page.getByRole('button', { name: 'List' }).click();
  await page.waitForTimeout(300);
  await page.locator('#localDocsList tbody tr .docs-check').nth(1).check();
  check((await page.locator('#docSelectedCount').innerText()).startsWith('1'), 'one document is counted as selected');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.locator('#docDeleteSelected').click();
  await page.waitForTimeout(500);
  check(await rowCount(page) === 3, 'cancelling the confirmation deletes nothing');
  let message = '';
  page.once('dialog', async (dialog) => { message = dialog.message(); await dialog.accept(); });
  await page.locator('#docDeleteSelected').click();
  await page.waitForTimeout(1200);
  check(message.includes('cannot be undone') && message.includes('(1)') && message.includes('The selected document will'), 'the confirmation says it cannot be undone and how many, in the singular for one');
  check(await rowCount(page) === 2, 'only the ticked document was deleted');
  check((await page.locator('#toast').innerText()).trim() === '1 document deleted.', `the English message for one document is singular (got "${(await page.locator('#toast').innerText()).trim()}")`);

  // Documents that are already gone when "delete" is pressed (deleted in another tab, say): one or several.
  for (const name of ['delta', 'epsilon', 'zeta']) {
    const file = path.join(temp, `${name}.pdf`);
    await makePdf(file, `${name} document text`);
    await addFile(page, file); await page.locator('#closeReader').click();
  }
  await go(page, '/documents');
  check(await rowCount(page) === 5, 'three more documents are listed');
  const dropBehindTheScenes = (name) => page.evaluate(async (key) => {
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('libread-local-documents');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('documents', 'readwrite');
        tx.objectStore('documents').delete(key);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, name);
  const rowKey = (name) => page.locator('#localDocsList tbody tr', { hasText: name }).first().getAttribute('data-key');
  const tick = (name) => page.locator('#localDocsList tbody tr', { hasText: name }).first().locator('.docs-check').check();
  const deleteAndRead = async () => {
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#docDeleteSelected').click();
    await page.waitForTimeout(1200);
    return (await page.locator('#toast').innerText()).trim();
  };
  await tick('delta');
  await dropBehindTheScenes((await rowKey('delta')).slice(2));
  same(await deleteAndRead(), 'The selected document was already deleted.', 'one document that was already gone: singular message');
  await tick('epsilon'); await tick('zeta');
  await dropBehindTheScenes((await rowKey('epsilon')).slice(2));
  await dropBehindTheScenes((await rowKey('zeta')).slice(2));
  same(await deleteAndRead(), 'The selected documents were already deleted.', 'several documents that were already gone: plural message');
  check(await rowCount(page) === 2, 'the list follows the stored documents again');

  // One delete fails (the database refuses it): the other goes, and the message counts both.
  await page.locator('#docSelectAll').check();
  await page.evaluate(() => { const original = IDBObjectStore.prototype.delete; let calls = 0; IDBObjectStore.prototype.delete = function (...args) { calls += 1; if (calls === 1) throw new DOMException('refused', 'ConstraintError'); return original.apply(this, args); }; window.__restoreDelete = () => { IDBObjectStore.prototype.delete = original; }; });
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#docDeleteSelected').click();
  await page.waitForTimeout(1500);
  const partial = (await page.locator('#toast').innerText()).trim();
  check(partial === '1 document deleted. 1 document could not be deleted.', `a partial failure is counted both ways (got "${partial}")`);
  check(await rowCount(page) === 1, 'the document that could not be deleted is still listed');
  await page.evaluate(() => window.__restoreDelete());

  // Select all, then delete everything. The note of the first document goes with it.
  await page.locator('#docSelectAll').check();
  check((await page.locator('#docSelectedCount').innerText()).startsWith('1'), 'select all ticks every own document left');
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#docDeleteSelected').click();
  await page.waitForTimeout(1200);
  check(await rowCount(page) === 0, 'deleting everything empties the list');
  check(/^1 document deleted\.$/.test((await page.locator('#toast').innerText()).trim()), 'the last single delete is singular again');
  await go(page, '/notes');
  check(!(await page.locator('#notesPage').innerText()).includes('alpha'), 'the notes of deleted documents are gone from Notlarım');
  console.log(`documents-bulk: ${checks} checks passed`);
} finally {
  await browser?.close();
  server.kill();
  await rm(temp, { recursive: true, force: true });
}
