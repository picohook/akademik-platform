// Admin panel, package 3a: the audit feed asks the server for scope=changes, the old and new values of an
// edit are shown (older records say that details were not recorded), and a file's storage record can be
// checked on demand (found / not found / storage did not answer / too many checks).
// Real Chromium and demo server, one librarian sign-in; the audit feed and the check answers are fixtures
// where the demo cannot produce them. The real check endpoint is covered by admin-asset-check.http.mjs.
//
//   PLAYWRIGHT_MODULE=<path> node test/admin-package3a.browser.mjs
//
// NOT covered: database-backed audit rows, R2, a platform-administrator account, iPad/phone.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const shotsDir = process.env.SHOTS_DIR || '';
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });

const iso = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString();
let browser;
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('dialog', (dialog) => (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()));

  await page.goto(`${base}/?lang=tr`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });

  const workspace = await page.evaluate(async () => (await fetch('/api/admin/workspace')).json());
  const work = workspace.works.find((row) => (row.assets || []).some((asset) => asset.storage_key)) || workspace.works[0];
  check(work && work.assets?.[0], 'the demo has a work with a file');
  const asset = work.assets[0];

  const auditUrls = [];
  const EVENTS = [
    { id: '4', action: 'work.update', object_type: 'work', object_id: work.id, actor_email: 'librarian@example.edu.tr', payload: { fields: ['title', 'allow_download', 'language'], changes: { title: { from: 'Eski Başlık', to: 'Yeni Başlık' }, allow_download: { from: false, to: true }, language: { from: null, to: 'tr' }, subjects: { changed: true } } }, created_at: iso(0) },
    { id: '3', action: 'catalog.work.update', object_type: 'work', object_id: work.id, actor_email: 'librarian@example.edu.tr', payload: { fields: ['title', 'publisher'] }, created_at: iso(-1) },
    { id: '2', action: 'collection.update', object_type: 'collection', object_id: workspace.collections[0]?.id, actor_email: 'librarian@example.edu.tr', payload: { title: 'B', visibility: 'private', changes: { title: { from: 'A', to: 'B' } } }, created_at: iso(-2) },
    { id: '1', action: 'work.update', object_type: 'work', object_id: work.id, actor_email: 'librarian@example.edu.tr', payload: {}, created_at: iso(-3) },
  ];
  let serverFilters = true;
  let longReads = false;
  await page.route('**/api/admin/activity**', (route) => {
    const url = new URL(route.request().url());
    auditUrls.push(url);
    if (longReads) {
      // pages p1..p12 hold only reading events (more than the skip limit); page p13 holds a change
      const n = Number((url.searchParams.get('cursor') || 'p1').slice(1));
      const readPage = [{ id: `r${n}`, action: 'book.view', object_type: 'work', object_id: work.id, actor_email: 'reader@example.edu.tr', payload: {}, created_at: iso(-n) }];
      if (n < 13) return route.fulfill({ json: { events: readPage, nextCursor: `p${n + 1}` } });
      return route.fulfill({ json: { events: [EVENTS[0]], nextCursor: null } });
    }
    // a server that understands scope=changes would already have left reading events out; an old one returns them
    const reads = serverFilters && url.searchParams.get('scope') === 'changes' ? [] : [{ id: '9', action: 'book.view', object_type: 'work', object_id: work.id, actor_email: 'reader@example.edu.tr', payload: {}, created_at: iso(0) }];
    return route.fulfill({ json: { events: [...reads, ...EVENTS], nextCursor: null } });
  });

  const checkCalls = [];
  let checkAnswer = { status: 200, json: { status: 'ok', size: 13264, checked_at: new Date().toISOString() } };
  await page.route('**/api/admin/assets/*/check', (route) => {
    checkCalls.push({ method: route.request().method(), url: route.request().url() });
    return route.fulfill(checkAnswer);
  });

  const open = async (url) => { await page.goto(`${base}${url}`, { waitUntil: 'domcontentloaded' }); await page.locator('#adminContent .adm-page, #adminContent .adm-empty').first().waitFor(); };
  const text = () => page.locator('#adminContent').innerText();

  // ---------- audit: the server is asked for scope=changes ----------
  await open('/admin/audit');
  await page.waitForFunction(() => document.querySelectorAll('#adminContent table.adm-table tbody tr').length > 0);
  check(auditUrls.at(-1).searchParams.get('scope') === 'changes', 'the default view asks the server for scope=changes');
  check(!auditUrls.at(-1).searchParams.get('action'), 'without an action prefix');
  let auditText = await text();
  check(!auditText.includes('Kitap görüntülendi'), 'no reading events by default');
  await page.selectOption('#adminAuditAction', '');
  await page.locator('#adminAuditFilters button[type="submit"]').click();
  await page.waitForFunction(() => /Kitap görüntülendi/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(auditUrls.at(-1).searchParams.get('scope') === null, '"Tüm kayıtlar" does not send the scope');
  await page.selectOption('#adminAuditAction', 'work.');
  await page.locator('#adminAuditFilters button[type="submit"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#adminContent table.adm-table tbody tr').length > 0);
  check(auditUrls.at(-1).searchParams.get('scope') === null && auditUrls.at(-1).searchParams.get('action') === 'work.', 'a type filter sends the prefix, not the scope');

  // ---------- audit: old and new values ----------
  await open('/admin/audit');
  await page.waitForFunction(() => /Eski Başlık/.test(document.querySelector('#adminContent')?.innerText || ''));
  auditText = await text();
  check(auditText.includes('Başlık: Eski Başlık → Yeni Başlık'), 'a text change shows old and new: ' + auditText);
  check(auditText.includes('İndirme: Hayır → Evet'), 'a switch shows Hayır → Evet');
  check(auditText.includes('Dil: boş → tr'), 'an empty old value is said in words');
  check(auditText.includes('Konular: değişti'), 'a long field is only said to have changed');
  check(auditText.includes('Başlık: A → B'), 'a collection edit shows old and new');
  check(auditText.includes('Değişen alanlar: Başlık, Yayıncı (Ayrıntı kaydedilmemiş)'), 'an older record names the fields and says details were not recorded: ' + auditText);
  check(auditText.includes('Ortak katalog kaydı güncellendi') && !auditText.includes('catalog.work.update'), 'the shared-catalogue edit has a readable name');
  check((auditText.match(/Ayrıntı kaydedilmemiş/g) || []).length === 2, 'an older record without fields says so too');
  check(!/allow_download|publication_year|subject_type|\{|\}/.test(auditText), 'no internal names or JSON are printed');

  // ---------- an older server: reading events are still hidden here ----------
  serverFilters = false;
  await open('/admin/audit');
  await page.waitForFunction(() => /Eski Başlık/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(!(await text()).includes('Kitap görüntülendi'), 'an older server that ignores scope still gets reads hidden by the client');
  serverFilters = true;

  // ---------- skip limit: "Önceki sayfa" must not come back to the same page ----------
  longReads = true;
  await open('/admin/audit');
  await page.locator('#adminAuditSkipNote').waitFor();
  check(await page.locator('#adminContent button', { hasText: 'Önceki sayfa' }).isDisabled(), 'the first (limit) page has no previous page');
  await page.locator('#adminContent button', { hasText: 'Sonraki sayfa' }).click();
  await page.waitForFunction(() => /Eski Başlık/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(!(await page.locator('#adminAuditSkipNote').count()), 'the next run reaches the page with a change');
  check(!(await page.locator('#adminContent button', { hasText: 'Önceki sayfa' }).isDisabled()), 'and offers a previous page');
  await page.locator('#adminContent button', { hasText: 'Önceki sayfa' }).click();
  await page.locator('#adminAuditSkipNote').waitFor();
  check(!(await text()).includes('Eski Başlık'), 'Önceki sayfa returns to the read-only run, not to the same page with the change');
  check(await page.locator('#adminContent button', { hasText: 'Önceki sayfa' }).isDisabled(), 'and there is nothing before it');
  await page.locator('#adminContent button', { hasText: 'Sonraki sayfa' }).click();
  await page.waitForFunction(() => /Eski Başlık/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(true, 'going forward again works');
  longReads = false;

  // ---------- on-demand file check ----------
  await open(`/admin/works/${work.id}`);
  await page.locator('#adminContent .adm-tab', { hasText: 'Dosyalar' }).click();
  const button = page.locator(`#adminContent button.adm-file-check[data-asset-id="${asset.id}"]`);
  await button.waitFor();
  check((await button.innerText()).includes('Şimdi denetle'), 'the button is labelled');
  check(checkCalls.length === 0, 'nothing is checked until the button is pressed (no automatic scan)');
  await button.click();
  await page.waitForFunction(() => /Dosya depoda bulundu/.test(document.querySelector('#adminContent')?.innerText || ''));
  let result = await page.locator('#adminContent .adm-file-check-result').innerText();
  check(result.includes('13 KB'), 'size is shown: ' + result);
  check(checkCalls.length === 1 && checkCalls[0].method === 'POST' && checkCalls[0].url.includes(asset.id), 'exactly one POST for that file');
  check((await text()).includes('Depolama kaydı var'), 'the stored-record state stays');

  checkAnswer = { status: 200, json: { status: 'missing', size: null, checked_at: new Date().toISOString() } };
  await page.locator(`#adminContent button.adm-file-check`).first().click();
  await page.waitForFunction(() => /Dosya depoda bulunamadı/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(checkCalls.length === 2, 'a second press checks again');

  checkAnswer = { status: 200, json: { status: 'unreadable', size: null, checked_at: new Date().toISOString() } };
  await page.locator(`#adminContent button.adm-file-check`).first().click();
  await page.waitForFunction(() => /Depo yanıt vermedi/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(true, 'an unanswered storage is not reported as a missing file');

  checkAnswer = { status: 429, headers: { 'retry-after': '30' }, json: { error: 'too many requests' } };
  await page.locator(`#adminContent button.adm-file-check`).first().click();
  await page.waitForFunction(() => /Çok sık denetlendi/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(true, 'too many checks say to wait');

  checkAnswer = { status: 500, json: { error: 'internal error' } };
  await page.locator(`#adminContent button.adm-file-check`).first().click();
  await page.waitForFunction(() => /Depo yanıt vermedi/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(true, 'a server error is shown as "did not answer", not as a missing file');

  // the file list pages have no button (single-asset check only)
  await open('/admin/files');
  check((await page.locator('#adminContent button.adm-file-check').count()) === 0, 'the file list has no check buttons: no bulk scan');

  // ---------- English + phone width ----------
  await open(`/admin/works/${work.id}`);
  await page.locator('#adminContent .adm-tab', { hasText: 'Dosyalar' }).click();
  await page.locator('#adminLangToggle').click();
  await page.waitForFunction(() => /Check now/.test(document.querySelector('#adminContent')?.innerText || ''), null, { timeout: 15000 });
  checkAnswer = { status: 200, json: { status: 'ok', size: 2 * 1024 * 1024, checked_at: new Date().toISOString() } };
  await page.locator('#adminContent button.adm-file-check').first().click();
  await page.waitForFunction(() => /File found in storage/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(!/Şimdi denetle|Dosya depoda/.test(await text()), 'no Turkish left on the English page');
  await open('/admin/audit');
  await page.waitForFunction(() => document.querySelectorAll('#adminContent table.adm-table tbody tr').length > 0);
  const englishAudit = await text();
  check(englishAudit.includes('Downloading: No → Yes'), 'English values: ' + englishAudit.slice(-900));
  check(englishAudit.includes('Shared catalogue record updated') && englishAudit.includes('Details were not recorded'), 'English action and note');
  check(!/Hayır → Evet|Değişen alanlar/.test(englishAudit), 'no Turkish change wording on the English audit page');

  await page.setViewportSize({ width: 390, height: 844 });
  for (const url of [`/admin/works/${work.id}`, '/admin/audit']) {
    await open(url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 0, `${url} has no sideways page scroll at 390 px (overflow ${overflow})`);
  }

  same(errors, [], 'no page errors');
  console.log(`admin-package3a: ${checks} checks passed`);
} catch (error) {
  console.error('FAILED', error.stack || error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
