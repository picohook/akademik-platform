// Belgelerim as a full page: linking a folder, reading from it, keeping notes through a
// missing or changed file, and separating "remove the link" from "delete my notes".
//
// Run with a real Chrome (Playwright drives the browser; the File System Access picker is
// replaced by the webkitdirectory fallback because a native dialog cannot be automated):
//
//   PLAYWRIGHT_MODULE=file:///C:/Users/OWNER/node_modules/playwright/index.js \
//   CHROME_PATH='C:/Program Files/Google/Chrome/Application/chrome.exe' \
//     node test/documents-page.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAccountMenu } from './helpers/account-menu.mjs';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const samplePdf = path.join(appDir, 'public/seed/sample.pdf');
const sampleEpub = path.join(appDir, 'public/seed/sample.epub');
const temp = path.join(appDir, 'tmp', `documents-page-${process.pid}`);
const library = path.join(temp, 'Kitaplar');
const nested = path.join(library, 'alt klasör');
await mkdir(nested, { recursive: true });
await copyFile(samplePdf, path.join(library, 'makale.pdf'));
await copyFile(samplePdf, path.join(nested, 'bolum.pdf'));
await copyFile(sampleEpub, path.join(library, 'kitap.epub'));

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
const requests = [];

async function login(page, email) {
  const status = await page.evaluate(async (email) => (await fetch('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'demo1234' }),
  })).status, email);
  assert.equal(status, 200, `login ${email}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(500);
}

async function pickFolder(page, folderPath) {
  await page.locator('#docFolderInput').setInputFiles(folderPath);
  await page.waitForTimeout(1400);
}

// The fallback folder cannot be re-read by the browser, so "refresh" asks for it again.
async function refreshFolderLink(page, name, folderPath) {
  await page.locator('.lr-folder-tree button', { hasText: name }).click();
  const chooserPromise = page.waitForEvent('filechooser', { timeout: 15000 });
  await page.locator('#lrFolderPanel button', { hasText: 'Klasörü yenile' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles(folderPath);
  await page.waitForTimeout(1500);
}

const rowText = (page) => page.locator('#localDocsList').innerText().then((text) => text.replace(/\s+/g, ' '));

async function localDbState(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('libread-local-documents');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const readAll = (store) => new Promise((resolve, reject) => {
      const request = db.transaction(store, 'readonly').objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const documents = await readAll('documents');
    const annotations = await readAll('annotations');
    const folders = await readAll('folders');
    const files = await readAll('folderFiles');
    return {
      documents: documents.map((row) => ({ title: row.title, mode: row.mode, hasBlob: Boolean(row.blob), folderId: row.folderId, hash: Boolean(row.hash), detachedAt: Boolean(row.detachedAt) })),
      annotations: annotations.map((row) => ({ docId: row.docId, note: row.note, selected: row.selected_text })),
      folders, files,
    };
  });
}

try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (i === 99) throw new Error('server did not start');
  }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  // The picker cannot be automated: remove it so the page uses the directory-input fallback.
  await context.addInitScript(() => { try { delete window.showDirectoryPicker; } catch { window.showDirectoryPicker = undefined; } });
  const page = await context.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('request', (request) => requests.push(request.url()));
  page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
  await context.route('https://**', (route) => route.abort());

  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await login(page, 'reader@example.edu.tr');
  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  check(await page.locator('#documentsTitle').isVisible(), 'Belgelerim is a page, not a dialog');

  // A fallback folder link lists the supported files and shows subfolders in the sidebar.
  await pickFolder(page, library);
  let text = await rowText(page);
  check(text.includes('makale.pdf'), 'PDF in the linked folder is listed');
  check(text.includes('kitap.epub'), 'EPUB in the linked folder is listed');
  check(await page.locator('.lr-folder-tree').innerText().then((value) => value.includes('alt klasör')), 'subfolder appears in the sidebar tree');
  const state0 = await localDbState(page);
  same(state0.folders.length, 1, 'one folder link stored');
  same(state0.folders[0].mode, 'fallback', 'fallback mode is recorded');
  check(state0.files.length === 3, 'three file rows stored');
  check(state0.documents.length === 0, 'no document row before the first open');
  check(state0.documents.every((row) => !row.hasBlob), 'linking a folder copies no file bytes into IndexedDB');

  // Opening reads the file from the folder and records a document without a blob.
  await page.locator('#localDocsList tr', { hasText: 'makale.pdf' }).locator('button', { hasText: 'Aç' }).click();
  await page.waitForSelector('#reader:not([hidden])', { timeout: 20000 });
  await page.waitForTimeout(1500);
  check(await page.locator('#pageWrap canvas, #canvas').count() > 0, 'the PDF opens in the existing reader');
  await page.waitForSelector('#textLayer span', { timeout: 20000 });
  const line = page.locator('#textLayer span').first();
  await line.click({ clickCount: 3, delay: 80 });
  await page.waitForSelector('#hlBar:not([hidden])', { timeout: 10000 });
  await page.locator('#hlSave').click();
  await page.waitForTimeout(600);
  const state1 = await localDbState(page);
  same(state1.documents.length, 1, 'one document row after opening');
  check(!state1.documents[0].hasBlob, 'the document row holds no blob for a folder file');
  check(state1.documents[0].hash === true, 'the content hash is stored on first open');
  check(state1.annotations.length >= 1, 'a note was saved against the folder document');
  check(Boolean(state1.documents[0].folderId), 'the document is attached to the folder');
  await page.locator('#closeReader').click();
  await page.waitForTimeout(300);
  check(await page.locator('#documentsPage').isVisible(), 'closing the reader returns to the same page');
  check(await page.locator('#docSearch').inputValue() === '', 'the page comes back with its own state');
  await page.locator('#docSearch').fill('makale');
  check((await rowText(page)).includes('makale.pdf'), 'search filters the list');
  await page.locator('#docSearch').fill('');
  check((await page.locator('#lrFolderPanel').innerText()).includes('Kitaplar'), 'the linked folder stays in the sidebar after reading');

  // A missing file keeps its notes and offers a re-link.
  await rm(path.join(library, 'kitap.epub'));
  await refreshFolderLink(page, 'Kitaplar', library);
  text = await rowText(page);
  check(text.includes('kitap.epub') && text.includes('Dosya bulunamadı'), 'a missing file is reported and stays listed');
  const state2 = await localDbState(page);
  check(state2.annotations.length >= 1, 'the note survives a missing file');
  check(state2.files.some((row) => row.present === 0 || row.present === false), 'the missing file is marked absent');

  // A changed file is not opened with the old notes.
  await writeFile(path.join(library, 'makale.pdf'), await readFile(samplePdf).then((bytes) => Buffer.concat([bytes, Buffer.from('\n% changed\n')])));
  await refreshFolderLink(page, 'Kitaplar', library);
  text = await rowText(page);
  check(text.includes('İçerik değişti'), 'a changed file is reported as changed');
  check(await page.locator('#changedHint').isVisible(), 'the page explains that changed files are not opened with old notes');
  same(await page.locator('#localDocsList tr', { hasText: 'makale.pdf' }).locator('button', { hasText: 'Aç' }).count(), 0, 'a changed file offers no plain open action');
  same(await page.locator('#localDocsList tr', { hasText: 'makale.pdf' }).locator('button', { hasText: 'Yeniden bağla' }).count(), 1, 'a changed file offers re-linking instead');
  const state3 = await localDbState(page);
  check(state3.annotations.length >= 1, 'old notes are not deleted by a changed file');
  check(state3.documents[0].hash, 'the old content hash is still recorded for the old file');

  // Removing the folder link keeps notes; deleting local notes is a separate action.
  await page.locator('.lr-folder-tree button', { hasText: 'Kitaplar' }).click();
  await page.locator('#lrFolderPanel button', { hasText: 'Bağlantıyı kaldır' }).click();
  await page.waitForTimeout(800);
  const state4 = await localDbState(page);
  same(state4.folders.length, 0, 'the folder link is removed');
  check(state4.documents.length === 1 && state4.documents[0].detachedAt, 'the document stays as a detached record');
  check(state4.annotations.length >= 1, 'notes stay after the link is removed');
  check((await rowText(page)).includes('Bağlantı kaldırıldı'), 'the detached record is visible in the list');
  await page.locator('#localDocsList tr', { hasText: 'makale.pdf' }).locator('button', { hasText: 'Yerel notları sil' }).click();
  await page.waitForTimeout(800);
  const state5 = await localDbState(page);
  same(state5.documents.length, 0, 'deleting local notes removes the detached record');
  same(state5.annotations.length, 0, 'deleting local notes removes the note rows');
  check(!(await page.locator('#documentsPage').innerText()).includes('makale'), 'deleted record leaves the list');

  // Privacy: the folder contents, names and paths never went to the server or a third party.
  const escaped = [...new Set(requests.filter((url) => /makale|kitap|bolum|Kitaplar|alt%20klasör|alt klasör/.test(decodeURIComponent(url))))];
  same(escaped, [], 'no request carries a local file name or path');
  same([...new Set(requests.filter((url) => !url.startsWith(base)))], [], 'no third-party request during local operations');

  // Account isolation: another reader sees nothing of the first reader's documents or links.
  await openAccountMenu(page);
  await page.locator('#logoutBtn').click();
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === false, { timeout: 15000 });
  await login(page, 'librarian@example.edu.tr');
  await page.goto(base + '/documents', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  const otherText = await page.locator('#documentsPage').innerText();
  check(otherText.includes('Henüz belge yok'), 'another account sees no local documents');
  check(!(await page.locator('#lrFolderPanel').innerText()).includes('Kitaplar'), 'another account sees no linked folder');
  await context.close();

  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await rm(temp, { recursive: true, force: true }).catch(() => {});
}



