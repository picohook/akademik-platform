// A local note must still be in the reader after the document is reopened: close/open, F5 and
// opening again from the folder. PDF and EPUB both, including a note saved by the older build
// (identified by a duplicated document row) so the repair is exercised, not only new notes.
//
// The folder is a real File System Access handle: an OPFS directory, handed to the page by a
// stub `showDirectoryPicker`. It survives a reload like a linked user folder, without the
// native Windows dialog.
//
//   PLAYWRIGHT_MODULE=<path> CHROME_PATH=<chrome> node test/local-notes-reopen.browser.mjs
import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const temp = path.join(appDir, 'tmp', `local-notes-${process.pid}`);
await mkdir(temp, { recursive: true });
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };

const SHORT = 'A short passage that is easy to select.';
async function makePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let pageNumber = 1; pageNumber <= 2; pageNumber += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawText(pageNumber === 1 ? SHORT : 'The second page of the local document.', { x: 50, y: 700, size: 14, font });
  }
  return Buffer.from(await pdf.save());
}
async function makeEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">local-notes</dc:identifier><dc:title>Local notes EPUB</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
  zip.file('OEBPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>');
  zip.file('OEBPS/c1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>One</title></head><body><p id="short">${SHORT}</p><p>The rest of the chapter.</p></body></html>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  server.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const { spawn } = await import('node:child_process');
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser;

async function db(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open('libread-local-documents'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const all = (store) => new Promise((resolve, reject) => { const r = db.transaction(store, 'readonly').objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const docs = await all('documents');
    const notes = await all('annotations');
    const progress = await all('progress');
    return {
      docs: docs.map((row) => ({ id: row.id, folderId: row.folderId, relativePath: row.relativePath, hash: row.hash, createdAt: row.createdAt })),
      notes: notes.map((row) => ({ id: row.id, docId: row.docId, note: row.note, ownerId: row.ownerId, anchor: row.anchor })),
      progress: progress.map((row) => ({ key: row.key, docId: row.docId, page: row.anchor?.page })),
    };
  });
}

async function reader(page) {
  return page.evaluate(() => ({
    open: !document.querySelector('#reader')?.hidden,
    title: document.querySelector('#readerTitle')?.textContent,
    notes: document.querySelectorAll('#notesList .note-item').length,
    noteText: document.querySelector('#notesList')?.innerText || '',
    highlights: document.querySelectorAll('.highlights .hl').length,
    page: document.querySelector('#pageInput')?.value,
  }));
}
async function openNotePanel(page) {
  if (await page.locator('#notesPanel').isHidden()) {
    await page.locator('#toggleNotes').click();
  }
  // An empty list has no height, so waiting for #notesList to be 'visible' would be a false
  // negative; assert that the panel itself opened, then let the caller count the items.
  await page.waitForFunction(() => document.querySelector('#notesPanel')?.hidden === false, null, { timeout: 5000 });
  await page.waitForTimeout(250);
}
async function epubHighlights(page) {
  // marks-pane draws the highlight in an SVG overlay next to the iframe, not inside it.
  await page.waitForFunction(() => document.querySelectorAll('#epubView .app-epub-highlight').length > 0, null, { timeout: 8000 }).catch(() => {});
  return page.locator('#epubView .app-epub-highlight').count();
}
async function openRow(page, name) {
  await page.locator('#localDocsList tr', { hasText: name }).locator('button', { hasText: 'Aç' }).click();
  await page.waitForSelector('#reader:not([hidden])', { timeout: 20000 });
  if (name.endsWith('.pdf')) {
    await page.waitForSelector('#textLayer span', { timeout: 20000 });
    await page.waitForTimeout(900);
  } else {
    await page.locator('#epubView iframe').first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(1200);
  }
}
async function closeReader(page) {
  await page.locator('#closeReader').click();
  await page.waitForFunction(() => document.querySelector('#reader')?.hidden === true, { timeout: 10000 });
  await page.waitForTimeout(300);
}
async function addPdfNote(page, text) {
  await page.waitForSelector('#textLayer span', { timeout: 20000 });
  await page.waitForTimeout(600);
  await page.locator('#textLayer span').first().click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])', { timeout: 10000 });
  await page.locator('#hlAddNote').click();
  await page.locator('#hlNote').fill(text);
  await page.locator('#hlSaveNote').click();
  await page.waitForFunction((needle) => document.querySelector('#notesList')?.innerText.includes(needle), text, { timeout: 10000 });
}
async function addEpubNote(page, text) {
  const frame = page.locator('#epubView iframe').first().contentFrame();
  await frame.locator('#short').waitFor({ timeout: 20000 });
  await frame.locator('#short').click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])', { timeout: 10000 });
  await page.locator('#hlAddNote').click();
  await page.locator('#hlNote').fill(text);
  await page.locator('#hlSaveNote').click();
  await page.waitForFunction((needle) => document.querySelector('#notesList')?.innerText.includes(needle), text, { timeout: 10000 });
}

try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const pdfB64 = (await makePdf()).toString('base64');
  const epubB64 = (await makeEpub()).toString('base64');
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  await context.addInitScript(() => {
    window.showDirectoryPicker = async () => {
      if (!window.__opfsDir) throw new DOMException('no directory', 'AbortError');
      return window.__opfsDir;
    };
  });
  const page = await context.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'reader@example.edu.tr', password: 'demo1234' }) })).status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.evaluate(async ({ pdf, epub }) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('Kitaplar', { create: true });
    const write = async (name, base64) => {
      const handle = await dir.getFileHandle(name, { create: true });
      const stream = await handle.createWritable();
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      await stream.write(bytes);
      await stream.close();
    };
    await write('makale.pdf', pdf);
    await write('kitap.epub', epub);
    await write('bolum.pdf', pdf);
    window.__opfsDir = dir;
  }, { pdf: pdfB64, epub: epubB64 });
  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.evaluate(async () => { window.__opfsDir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Kitaplar'); });
  await page.locator('#docLinkFolder').click();
  await page.waitForTimeout(1600);
  check((await page.locator('#localDocsList').innerText()).includes('makale.pdf'), 'the folder lists the PDF');
  check((await page.locator('#localDocsList').innerText()).includes('kitap.epub'), 'the folder lists the EPUB');

  // ---- PDF: save, close, reopen --------------------------------------------------------
  await openRow(page, 'makale.pdf');
  await addPdfNote(page, 'PDF notu: yeniden açılınca görünmeli');
  const pdfBefore = await db(page);
  same(pdfBefore.docs.length, 1, 'one PDF document row');
  const pdfId = pdfBefore.docs[0].id;
  same(pdfBefore.notes[0].docId, pdfId, 'the note points at the PDF document id');
  check((await reader(page)).highlights >= 1, 'the PDF note has a highlight');
  await closeReader(page);
  await openRow(page, 'makale.pdf');
  await openNotePanel(page);
  let pdf = await reader(page);
  check(pdf.notes >= 1 && pdf.noteText.includes('PDF notu'), 'close/open keeps the PDF note in the panel');
  check(pdf.highlights >= 1, 'close/open keeps the PDF highlight');
  await closeReader(page);

  // ---- PDF: F5 -------------------------------------------------------------------------
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.waitForTimeout(1200);
  await openRow(page, 'makale.pdf');
  await openNotePanel(page);
  pdf = await reader(page);
  check(pdf.notes >= 1 && pdf.noteText.includes('PDF notu'), 'F5 keeps the PDF note in the panel');
  check(pdf.highlights >= 1, 'F5 keeps the PDF highlight');
  await page.locator('#pageInput').fill('2');
  await page.locator('#pageInput').press('Enter');
  await page.waitForTimeout(800);
  await addPdfNote(page, 'PDF ikinci sayfa notu');
  const pdfAfterReload = await db(page);
  same(pdfAfterReload.docs.length, 1, 'F5 did not create a second PDF document');
  same(pdfAfterReload.docs[0].id, pdfId, 'F5 opened the same PDF document id');
  await closeReader(page);

  // ---- EPUB: save, close, reopen, F5 ---------------------------------------------------
  await openRow(page, 'kitap.epub');
  await addEpubNote(page, 'EPUB notu: yeniden açılınca görünmeli');
  const epubBefore = await db(page);
  check((await epubHighlights(page)) >= 1, 'the EPUB note has a highlight in the book frame');
  const epubId = epubBefore.docs.find((row) => row.relativePath === 'kitap.epub').id;
  same(epubBefore.notes.find((note) => note.note.includes('EPUB notu')).docId, epubId, 'the EPUB note points at the EPUB document id');
  await closeReader(page);
  await openRow(page, 'kitap.epub');
  await openNotePanel(page);
  let epub = await reader(page);
  check(epub.notes >= 1 && epub.noteText.includes('EPUB notu'), 'close/open keeps the EPUB note in the panel');
  check((await epubHighlights(page)) >= 1, 'close/open keeps the EPUB highlight');
  await closeReader(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.waitForTimeout(1200);
  await openRow(page, 'kitap.epub');
  await openNotePanel(page);
  epub = await reader(page);
  check(epub.notes >= 1 && epub.noteText.includes('EPUB notu'), 'F5 keeps the EPUB note in the panel');
  check((await epubHighlights(page)) >= 1, 'F5 keeps the EPUB highlight');
  same((await db(page)).docs.find((row) => row.relativePath === 'kitap.epub').id, epubId, 'F5 opened the same EPUB document id');
  await closeReader(page);

  // ---- an older build's duplicate row, with the note under the duplicate -----------------
  await openRow(page, 'bolum.pdf');
  await addPdfNote(page, 'Eski kayıt: düzeltmeden önce kaydedilmiş');
  await closeReader(page);
  const seeded = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open('libread-local-documents'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const all = (store) => new Promise((resolve, reject) => { const r = db.transaction(store, 'readonly').objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const docs = await all('documents');
    const canonical = docs.find((row) => row.relativePath === 'bolum.pdf');
    const duplicate = { ...canonical, id: crypto.randomUUID(), createdAt: new Date(Date.now() + 1000).toISOString() };
    const notes = await all('annotations');
    const note = notes.find((row) => row.docId === canonical.id);
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['documents', 'annotations', 'progress'], 'readwrite');
      tx.objectStore('documents').put(duplicate);
      tx.objectStore('annotations').put({ ...note, docId: duplicate.id });
      tx.objectStore('progress').put({ key: `${note.ownerId}:${duplicate.id}`, ownerId: note.ownerId, docId: duplicate.id, anchor: { type: 'pdf', page: 2 }, updatedAt: new Date().toISOString() });
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    return { canonical: canonical.id, duplicate: duplicate.id };
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.waitForTimeout(1200);
  const repaired = await db(page);
  const bolumDocs = repaired.docs.filter((row) => row.relativePath === 'bolum.pdf');
  same(bolumDocs.length, 1, 'the duplicate document row was merged before the list was read');
  same(bolumDocs[0].id, seeded.canonical, 'the older row survives as the document identity');
  const oldNote = repaired.notes.find((note) => note.note.includes('Eski kayıt'));
  same(oldNote?.docId, seeded.canonical, 'the old note was re-pointed at the surviving document');
  check(repaired.progress.some((row) => row.docId === seeded.canonical && row.page === 2), 'the reading position follows the surviving document');
  await openRow(page, 'bolum.pdf');
  await openNotePanel(page);
  const oldReader = await reader(page);
  check(oldReader.notes >= 1 && oldReader.noteText.includes('Eski kayıt'), 'a note saved before the repair is visible after it');
  same(oldReader.page, '2', 'the reading position from the duplicate row survives the merge');
  await page.locator('#pageInput').fill('1');
  await page.locator('#pageInput').press('Enter');
  await page.waitForTimeout(900);
  check((await reader(page)).highlights >= 1, 'its highlight is drawn on its page too');
  await closeReader(page);

  // ---- Notlarım: the note opens its own document ----------------------------------------
  await page.goto(base + '/notes', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#notesPage:not([hidden])');
  await page.waitForTimeout(900);
  const noteItem = page.locator('.notes-item', { hasText: 'PDF ikinci sayfa notu' }).first();
  await noteItem.locator('button', { hasText: 'Belgelerim’de aç' }).click();
  await page.waitForSelector('#reader:not([hidden])', { timeout: 20000 });
  await page.waitForTimeout(900);
  const fromNotes = await reader(page);
  check((fromNotes.title || '').includes('makale'), 'Notlarım opens the PDF that owns the note');
  await openNotePanel(page);
  check((await page.locator('#notesList').innerText()).includes('PDF ikinci sayfa notu'), 'the opened PDF still shows the note');
  same(fromNotes.page, '2', 'Notlarım opens the saved reading position');
  check((await reader(page)).highlights >= 1, 'the opened PDF still shows the highlight');

  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) {
  console.error('FAILED', error.message);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await new Promise((r) => setTimeout(r, 200));
  await rm(temp, { recursive: true, force: true }).catch(() => {});
}















