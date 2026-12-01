// The duplicate-row repair is one IndexedDB transaction. If it is interrupted after the note
// or position writes but before commit, nothing may be deleted; running it again must finish
// the move, and running it after a successful merge must be a no-op.
//
//   PLAYWRIGHT_MODULE=<path> CHROME_PATH=<chrome> node test/local-notes-merge-safety.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  server.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser;
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };

try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const page = await browser.newPage();
  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'reader@example.edu.tr', password: 'demo1234' }) })).status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });

  const seeded = await page.evaluate(async () => {
    const me = await (await fetch('/api/me', { cache: 'no-store' })).json();
    const ownerId = me.user?.id || me.id;
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open('libread-local-documents'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const folderId = crypto.randomUUID();
    const canonical = {
      id: crypto.randomUUID(), ownerId, hash: 'hash-same', format: 'pdf', title: 'Eski belge',
      filename: 'eski.pdf', size: 1200, mode: 'folder', folderId, relativePath: 'eski.pdf',
      lastModified: 1, createdAt: '2026-01-01T00:00:00.000Z',
    };
    const duplicate = { ...canonical, id: crypto.randomUUID(), createdAt: '2026-01-02T00:00:00.000Z' };
    const note = {
      id: `local-${crypto.randomUUID()}`, ownerId, docId: duplicate.id, anchor: { type: 'pdf', page: 2 },
      color: 'yellow', note: 'Eski not', selected_text: 'Eski metin', status: 'active',
      created_at: '2026-01-02T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z', localOnly: true,
    };
    const progress = {
      key: `${ownerId}:${duplicate.id}`, ownerId, docId: duplicate.id,
      anchor: { type: 'pdf', page: 2 }, updatedAt: '2026-01-02T00:00:00.000Z',
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['documents', 'annotations', 'progress'], 'readwrite');
      tx.objectStore('documents').put(canonical);
      tx.objectStore('documents').put(duplicate);
      tx.objectStore('annotations').put(note);
      tx.objectStore('progress').put(progress);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    const read = async () => {
      const all = (store) => new Promise((resolve, reject) => { const r = db.transaction(store, 'readonly').objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
      return { docs: await all('documents'), notes: await all('annotations'), progress: await all('progress') };
    };
    return { ownerId, canonical, duplicate, note, progress, before: await read() };
  });
  same(seeded.before.docs.length, 2, 'the fixture starts with two rows for the same file');
  same(seeded.before.notes[0].docId, seeded.duplicate.id, 'the note belongs to the duplicate row');
  same(seeded.before.progress[0].docId, seeded.duplicate.id, 'the position belongs to the duplicate row');

  // Interrupt after the note write and while the position write is pending: the transaction
  // must roll back, leaving the source row and its note/position in place.
  const interrupted = await page.evaluate(async ({ ownerId }) => {
    const original = IDBObjectStore.prototype.put;
    let failed = false;
    IDBObjectStore.prototype.put = function (...args) {
      if (!failed && this.name === 'progress') {
        failed = true;
        throw new DOMException('simulated interruption', 'AbortError');
      }
      return original.apply(this, args);
    };
    let error = null;
    try {
      const module = await import('/local-documents.mjs');
      await module.mergeDuplicateFolderDocuments(ownerId);
    } catch (problem) {
      error = problem.name;
    } finally {
      IDBObjectStore.prototype.put = original;
    }
    const db = await new Promise((resolve) => { const r = indexedDB.open('libread-local-documents'); r.onsuccess = () => resolve(r.result); });
    const all = (store) => new Promise((resolve) => { const r = db.transaction(store, 'readonly').objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); });
    return { error, docs: await all('documents'), notes: await all('annotations'), progress: await all('progress') };
  }, { ownerId: seeded.ownerId });
  same(interrupted.error, 'AbortError', 'the simulated interruption stops the merge');
  same(interrupted.docs.length, 2, 'no source row was deleted before the transaction committed');
  same(interrupted.notes.length, 1, 'the note still exists');
  same(interrupted.notes[0].docId, seeded.duplicate.id, 'the note was not half-moved');
  same(interrupted.progress[0].docId, seeded.duplicate.id, 'the position was not half-moved');

  // Run to completion, then again: the second run is a no-op.
  const merged = await page.evaluate(async ({ ownerId }) => {
    const module = await import('/local-documents.mjs');
    const first = await module.mergeDuplicateFolderDocuments(ownerId);
    const db = await new Promise((resolve) => { const r = indexedDB.open('libread-local-documents'); r.onsuccess = () => resolve(r.result); });
    const all = (store) => new Promise((resolve) => { const r = db.transaction(store, 'readonly').objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); });
    const afterFirst = { docs: await all('documents'), notes: await all('annotations'), progress: await all('progress') };
    const second = await module.mergeDuplicateFolderDocuments(ownerId);
    const afterSecond = { docs: await all('documents'), notes: await all('annotations'), progress: await all('progress') };
    return { first, second, afterFirst, afterSecond };
  }, { ownerId: seeded.ownerId });
  same(merged.first, 1, 'the retry merges exactly one duplicate');
  same(merged.afterFirst.docs.length, 1, 'one document row survives');
  same(merged.afterFirst.docs[0].id, seeded.canonical.id, 'the oldest row is the surviving identity');
  same(merged.afterFirst.notes[0].docId, seeded.canonical.id, 'the note was moved to the surviving row');
  same(merged.afterFirst.progress[0].key, `${seeded.ownerId}:${seeded.canonical.id}`, 'the position key was moved to the surviving row');
  same(merged.afterFirst.progress[0].docId, seeded.canonical.id, 'the position row points at the surviving row');
  same(merged.afterFirst.progress[0].anchor.page, 2, 'the position value is unchanged');
  same(merged.second, 0, 'a second merge is a no-op');
  same(merged.afterSecond, merged.afterFirst, 'the no-op merge changes nothing');

  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) {
  console.error('FAILED', error.stack || error.message);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await new Promise((r) => setTimeout(r, 200));
}
