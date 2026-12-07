// Bulk access settings (copy / download / print / watermark) from the admin panel and the API behind it.
//
// Demo mode (no database): the endpoint has an in-memory path, so the panel flow, the preview-before-apply rule,
// the role check and the input validation can all be exercised. The SQL path (tenant scoping, shared-catalogue
// records, the audit row) needs Postgres and is NOT covered here.
//
//   PLAYWRIGHT_MODULE=<path> CHROME_PATH=<chrome> node test/admin-bulk-permissions.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, readdir, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const uploadsDir = path.join(appDir, 'public', 'uploads');
const beforeUploads = new Set(await readdir(uploadsDir).catch(() => []));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  server.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser;
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };

try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  const page = await context.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));

  const post = (body) => page.evaluate(async (payload) => {
    const response = await fetch('/api/admin/works/permissions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  }, body);
  const flags = () => page.evaluate(async () => {
    const data = await (await fetch('/api/admin/workspace')).json();
    return Object.fromEntries(data.works.map((work) => [work.id, { ...work.assets[0] }]));
  });
  const loginAs = (email) => page.evaluate(async (address) => (await fetch('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: address, password: 'demo1234' }),
  })).status, email);

  await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });

  // a reader may not change access settings
  same(await loginAs('reader@example.edu.tr'), 200, 'reader login');
  const readerTry = await post({ work_ids: ['33333333-3333-3333-3333-333333333333'], set: { allow_download: false }, apply: true });
  same(readerTry.status, 403, 'a reader is refused');

  same(await loginAs('librarian@example.edu.tr'), 200, 'librarian login');
  // the demo catalogue holds one work; a second one shows that works outside the selection stay untouched
  const sample = (await readFile(path.join(appDir, 'public/seed/sample.pdf'))).toString('base64');
  const uploaded = await page.evaluate(async (encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const data = new FormData();
    data.append('file', new File([bytes], 'second-work.pdf', { type: 'application/pdf' }));
    data.append('title', 'Second work'); data.append('language', 'en'); data.append('contentType', 'monograph');
    const response = await fetch('/api/upload', { method: 'POST', body: data });
    return `${response.status} ${(await response.text()).slice(0, 120)}`;
  }, sample);
  check(/^20[01] /.test(uploaded), 'a second work is uploaded: ' + uploaded);
  const before = await flags();
  const ids = Object.keys(before);
  check(ids.length >= 2, 'the demo catalogue has at least two works: ' + ids.length);
  check(Object.values(before).every((asset) => asset.allow_download === true && asset.allow_copy === true), 'every demo work starts with downloads and copying allowed');

  // input validation
  same((await post({ set: { allow_download: false } })).status, 400, 'neither work_ids nor collection_id');
  same((await post({ work_ids: [ids[0]], collection_id: 'x', set: { allow_download: false } })).status, 400, 'both work_ids and collection_id');
  same((await post({ work_ids: [ids[0]], set: {} })).status, 400, 'an empty set');
  same((await post({ work_ids: [ids[0]], set: { allow_download: 'no' } })).status, 400, 'a non-boolean value');
  same((await post({ work_ids: [ids[0]], set: { is_admin: true } })).status, 400, 'an unknown setting');
  same((await post({ work_ids: [], set: { allow_download: false } })).status, 400, 'no works');
  same((await post({ collection_id: 'nope', set: { allow_download: false } })).status, 404, 'unknown collection');

  // without apply: true the call only previews
  const preview = await post({ work_ids: [ids[0]], set: { allow_download: false } });
  same([preview.status, preview.body.applied, preview.body.will_change, preview.body.changed], [200, false, 1, 0], 'a call without apply only previews');
  same((await flags())[ids[0]].allow_download, true, 'the preview changed nothing');

  // the panel: select, choose, preview, apply
  await page.goto(base + '/admin/works', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.work-select');
  check(await page.locator('#permPanel').count() === 0, 'no access panel before anything is selected');
  await page.locator('.work-select').first().check();
  await page.waitForSelector('#permPanel');
  check((await page.locator('#permPanel h2').innerText()).startsWith('1 eser seçili'), 'the panel says how many works are selected: ' + await page.locator('#permPanel h2').innerText());
  check(await page.locator('#permPreview').isDisabled(), 'the summary button waits for a choice');
  await page.locator('#permPanel select[name=allow_download]').selectOption('off');
  await page.locator('#permPanel select[name=allow_print]').selectOption('off');
  await page.locator('#permPreview').click();
  await page.waitForSelector('#permSummary');
  const summary = await page.locator('#permSummary').innerText();
  check(summary.includes('1 eser kapsamda') && summary.includes('1 eserin ayarı değişecek'), 'the summary counts the works: ' + summary);
  check(summary.includes('İndirme: kapatılacak') && summary.includes('Yazdırma: kapatılacak'), 'the summary names the settings: ' + summary);
  same((await flags())[ids[0]].allow_download, true, 'nothing is written before the confirmation');
  await page.locator('#permApply').click();
  await page.waitForFunction(() => !document.getElementById('permPanel'), null, { timeout: 10000 });
  const after = await flags();
  same([after[ids[0]].allow_download, after[ids[0]].allow_print, after[ids[0]].allow_copy], [false, false, true], 'the confirmed change is written, copying is left alone');
  same(ids.slice(1).every((id) => after[id].allow_download === true), true, 'the other works are untouched');
  check(await page.locator('.work-select').first().isChecked() === false, 'the selection is cleared after applying');

  // applying the same change again changes nothing and the panel says so
  await page.locator('.work-select').first().check();
  await page.locator('#permPanel select[name=allow_download]').selectOption('off');
  await page.locator('#permPreview').click();
  await page.waitForSelector('#permSummary');
  check((await page.locator('#permSummary').innerText()).includes('değişecek bir ayar yok'), 'an unchanged selection says nothing would change');
  check(await page.locator('#permApply').count() === 0, 'there is nothing to apply');
  await page.locator('#permClear').click();
  check(await page.locator('#permPanel').count() === 0, 'clearing the selection removes the panel');

  // a collection: every work in it
  const collectionId = await page.evaluate(async () => (await (await fetch('/api/admin/workspace')).json()).collections[0].id);
  await page.goto(base + '/admin/collections/' + collectionId, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#permPanel');
  await page.locator('#permPanel select[name=allow_copy]').selectOption('off');
  await page.locator('#permPreview').click();
  await page.waitForSelector('#permSummary');
  const collectionSummary = await page.locator('#permSummary').innerText();
  check(collectionSummary.includes('Kopyalama: kapatılacak'), 'the collection summary names the setting: ' + collectionSummary);
  await page.locator('#permApply').click();
  await page.waitForFunction(() => !document.getElementById('permSummary'), null, { timeout: 10000 });
  const members = await page.evaluate(async (id) => (await (await fetch('/api/admin/workspace')).json()).works.filter((work) => work.collection_ids.includes(id)).map((work) => work.id), collectionId);
  const afterCollection = await flags();
  check(members.length >= 1 && members.every((id) => afterCollection[id].allow_copy === false), 'every work in the collection has copying turned off');
  check(ids.filter((id) => !members.includes(id)).every((id) => afterCollection[id].allow_copy === true), 'works outside the collection are untouched');

  // English: singular for one, plural for the rest, mixed in one sentence
  await page.goto(base + '/admin/works?lang=en', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.work-select');
  await page.locator('.work-select').nth(0).check();
  await page.waitForSelector('#permPanel');
  check((await page.locator('#permPanel h2').innerText()).startsWith('1 work selected: set access in bulk'), 'EN: one selected work is singular: ' + await page.locator('#permPanel h2').innerText());
  await page.locator('#permPanel select[name=watermark]').selectOption('off');
  await page.locator('#permPreview').click();
  await page.waitForSelector('#permSummary');
  const enOne = await page.locator('#permSummary').innerText();
  check(enOne.includes('1 work in scope · 1 work will change.'), 'EN: summary for one work: ' + enOne);
  check(!/\b1 works\b/.test(enOne), 'EN: no "1 works": ' + enOne);
  check((await page.locator('#permApply').innerText()).trim() === 'Apply (1 work)', 'EN: apply button for one work: ' + await page.locator('#permApply').innerText());
  await page.locator('#permApply').click();
  await page.waitForFunction(() => !document.getElementById('permPanel'), null, { timeout: 10000 });
  check((await page.locator('body').innerText()).includes('1 work updated.'), 'EN: the confirmation says "1 work updated."');
  await page.locator('.work-select').nth(0).check();
  await page.locator('.work-select').nth(1).check();
  await page.waitForFunction(() => document.querySelector('#permPanel h2')?.textContent.startsWith('2 works selected'), null, { timeout: 5000 });
  check((await page.locator('#permPanel h2').innerText()).startsWith('2 works selected: set access in bulk'), 'EN: two selected works are plural');
  await page.locator('#permPanel select[name=watermark]').selectOption('off');
  await page.locator('#permPreview').click();
  await page.waitForSelector('#permSummary');
  const enMixed = await page.locator('#permSummary').innerText();
  check(enMixed.includes('2 works in scope · 1 work will change.'), 'EN: plural and singular in one sentence: ' + enMixed);
  check((await page.locator('#permApply').innerText()).trim() === 'Apply (1 work)', 'EN: apply button counts the works that change');
  await page.locator('#permClear').click();

  // a body over the limit is 413 and malformed JSON is 400, neither is a 500
  const raw = (text) => page.evaluate(async (payload) => {
    const response = await fetch('/api/admin/works/permissions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  }, text);
  same((await raw(JSON.stringify({ work_ids: [], set: { allow_print: true }, pad: 'x'.repeat(150000) }))).status, 413, 'a body over 100 KB is 413');
  same((await raw('{"set":')).status, 400, 'malformed JSON is 400');
  same((await post({ work_ids: [ids[0]], set: { allow_print: true } })).status, 200, 'a normal request still works after the rejected ones');

  check(errors.length === 0, 'no page errors: ' + errors.join('|'));
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
  for (const name of await readdir(uploadsDir).catch(() => [])) if (!beforeUploads.has(name)) await rm(path.join(uploadsDir, name), { force: true, recursive: true });
}
