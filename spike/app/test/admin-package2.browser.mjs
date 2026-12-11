// Admin panel, package 2: access reasons in plain language, file and collection search,
// storage-record wording, collection status filter in the address, "Koleksiyon oluştur" button,
// settings tabs, and an audit log that defaults to administrative changes with object names.
// (real Chromium, demo server, one librarian sign-in; /api/grants, the audit feed and the access
// diagnosis are replaced by fixtures where demo data cannot produce them)
//
//   PLAYWRIGHT_MODULE=<path> [SHOTS_DIR=<dir>] node test/admin-package2.browser.mjs
//
// NOT covered: a real platform-administrator account, real production data, iPad/phone.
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
  const work = workspace.works.find((row) => (row.assets || []).length) || workspace.works[0];
  check(work, 'the demo has a work to test with');
  const user = workspace.users[0];

  // Fixtures: one rule given to a group over a collection, and an audit feed with a read event.
  const collectionForRule = workspace.collections[0];
  const groupId = workspace.groups[0]?.id || '00000000-0000-4000-8000-000000000001';
  const GRANTS = [
    { id: 'rule-1', status: 'active', subject_type: 'group', subject_id: groupId, scope_type: 'collection', scope_id: collectionForRule?.id || null, valid_from: iso(-30), valid_to: null },
  ];
  await page.route('**/api/grants', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: GRANTS }) : route.continue()));
  let diagnosisReason = 'NO_MATCHING_GRANT';
  await page.route('**/api/admin/access-diagnosis**', (route) => route.fulfill({
    json: {
      user: { id: user.id, display_name: user.display_name, email: user.email },
      work: { id: work.id, title: work.title },
      decision: { can_open: false, reason: diagnosisReason, hints: [] },
      grants: [{ id: 'rule-1', subject_type: 'group', scope_type: 'collection', scope: collectionForRule?.id, state: 'active', covers_work: false }],
    },
  }));
  const auditUrls = [];
  let auditMode = 'normal';
  const EVENTS = [
    { id: '3', action: 'book.view', object_type: 'work', object_id: work.id, actor_email: 'reader@example.edu.tr', payload: {}, created_at: iso(0) },
    { id: '2', action: 'collection.create', object_type: 'collection', object_id: collectionForRule?.id, actor_email: 'librarian@example.edu.tr', payload: { title: collectionForRule?.title }, created_at: iso(-1) },
    { id: '1', action: 'work.update', object_type: 'work', object_id: work.id, actor_email: 'librarian@example.edu.tr', payload: {}, created_at: iso(-2) },
  ];
  await page.route('**/api/admin/activity**', (route) => {
    const url = new URL(route.request().url());
    auditUrls.push(url);
    const prefix = url.searchParams.get('action');
    if (auditMode === 'reads-first') {
      // pages 1 and 2 hold only reading events; the first administrative change is on page 3
      const at = url.searchParams.get('cursor') || 'p1';
      const readOnly = (n) => [{ id: `r${n}`, action: 'book.view', object_type: 'work', object_id: work.id, actor_email: 'reader@example.edu.tr', payload: {}, created_at: iso(-n) }];
      if (at === 'p1') return route.fulfill({ json: { events: readOnly(1), nextCursor: 'p2' } });
      if (at === 'p2') return route.fulfill({ json: { events: readOnly(2), nextCursor: 'p3' } });
      return route.fulfill({ json: { events: [EVENTS[2]], nextCursor: null } });
    }
    if (auditMode === 'reads-only') {
      const at = Number((url.searchParams.get('cursor') || 'p0').slice(1));
      return route.fulfill({ json: { events: [{ id: `x${at}`, action: 'book.download', object_type: 'work', object_id: work.id, actor_email: 'reader@example.edu.tr', payload: {}, created_at: iso(-at) }], nextCursor: `p${at + 1}` } });
    }
    return route.fulfill({ json: { events: EVENTS.filter((event) => !prefix || event.action.startsWith(prefix)), nextCursor: null } });
  });

  const open = async (url) => { await page.goto(`${base}${url}`, { waitUntil: 'domcontentloaded' }); await page.locator('#adminContent .adm-page, #adminContent .adm-empty').first().waitFor(); };
  const rows = () => page.locator('#adminContent table.adm-table tbody tr:not(:has(td[colspan]))');
  const pathOf = () => { const url = new URL(page.url()); return `${url.pathname}${url.search}`; };
  const text = () => page.locator('#adminContent').innerText();

  // ---------- access reasons in plain language ----------
  await open(`/admin/works/${work.id}`);
  await page.locator('#adminContent .adm-tab', { hasText: 'Erişim' }).click();
  await page.locator('#adminContent select[aria-label="Kullanıcı seç"]').waitFor();
  await page.locator('#adminContent .adm-btn', { hasText: 'Teşhis et' }).click();
  await page.locator('#adminContent .adm-verdict').waitFor();
  const verdict = await page.locator('#adminContent .adm-verdict').innerText();
  check(verdict.includes('Bu eser için eşleşen erişim tanımı yok'), 'the reason is a sentence: ' + verdict);
  check(verdict.includes('eseri, koleksiyonunu veya yayıncısını kapsayan bir tanım ekleyin'), 'the reason says what to do');
  check(verdict.includes('Bu eseri kapsamıyor'), 'whether the rule covers the work is said in words');
  check(!/\bgroup\b|\bcollection\b|subject_type|scope_type/.test(verdict), 'no internal codes are printed: ' + verdict);
  if (collectionForRule) check(verdict.includes(collectionForRule.title), 'the rule names the collection, not an id: ' + verdict);
  check(!new RegExp(collectionForRule?.id || 'zzzz').test(verdict), 'no raw id is shown');

  // ---------- files: search, language, storage-record wording ----------
  await open('/admin/files');
  const allFiles = await rows().count();
  check(allFiles > 0, 'files are listed');
  const headers = await page.locator('#adminContent table.adm-table thead th').allInnerTexts();
  check(headers.map((h) => h.toLocaleLowerCase('tr')).some((h) => h.includes('dil')), 'a language column exists: ' + headers.join('|'));
  check(headers.some((h) => /depolama/i.test(h.toLocaleLowerCase('tr'))), 'the storage column is named Depolama');
  const filesText = await text();
  check(!/Dosya bağlı|Bağlı değil/.test(filesText), 'the old "bağlı" wording is gone');
  check(/Depolama kaydı (var|yok)/.test(filesText), 'a storage record is stated, not a verified file');
  check(filesText.includes('açılıp açılmadığını doğrulamaz'), 'the page says a storage record is not proof the file opens');
  const search = page.locator('input[data-keep-focus="files-search"]');
  await search.click();
  await page.keyboard.type(work.title.slice(0, 4), { delay: 40 });
  check(await page.evaluate(() => document.activeElement?.dataset?.keepFocus === 'files-search'), 'typing keeps the focus in the search box');
  same(await search.inputValue(), work.title.slice(0, 4), 'every typed letter is kept');
  check((await rows().count()) <= allFiles, 'search narrows the list');
  await search.fill('zzzz-yok-boyle-bir-sey');
  same(await rows().count(), 0, 'a search with no match lists nothing');
  check((await text()).includes('Eşleşen dosya yok'), 'and says so');
  await search.fill('');
  same(await rows().count(), allFiles, 'clearing the search restores the list');

  // ---------- collections ----------
  await open('/admin/collections');
  same(await page.locator('form.adm-inline-form').count(), 0, 'the create form is closed at first');
  const newButton = page.locator('#adminNewCollection');
  check(await newButton.isVisible(), 'the "Koleksiyon oluştur" button is there');
  await newButton.click();
  await page.locator('form.adm-inline-form input[name="title"]').waitFor();
  check(await page.locator('form.adm-inline-form input[name="title"]').evaluate((el) => document.activeElement === el), 'opening the form puts the cursor in the title');
  const before = await rows().count();
  await page.fill('form.adm-inline-form input[name="title"]', 'Paket iki deneme koleksiyonu');
  await page.locator('form.adm-inline-form button[type="submit"]').click();
  await page.waitForFunction((n) => document.querySelectorAll('#adminContent table.adm-table tbody tr').length > n, before);
  same(await page.locator('form.adm-inline-form').count(), 0, 'the form closes after a collection is created');

  const search2 = page.locator('input[data-keep-focus="collections-search"]');
  await search2.fill('paket iki');
  same(await rows().count(), 1, 'collection search finds it (case-insensitive)');
  await search2.fill('');

  // Status filter lives in the address.
  const chip = (label) => page.locator('#adminContent .adm-chip', { hasText: label });
  await chip('Arşivde').click();
  await page.waitForURL('**/admin/collections?status=archived');
  const archivedRows = await rows().count();
  check((await chip('Arşivde').getAttribute('aria-pressed')) === 'true', 'the archived chip shows it is on');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#adminContent .adm-chip').first().waitFor();
  same(await rows().count(), archivedRows, 'reload keeps the filter');
  await chip('Aktif').click();
  await page.waitForURL('**/admin/collections?status=active');
  const activeRows = await rows().count();
  check(activeRows >= 1, 'active collections are listed');
  await page.goBack();
  await page.waitForURL('**/admin/collections?status=archived');
  same(await rows().count(), archivedRows, 'back returns to the previous filter');
  await open('/admin/collections?status=bogus');
  check((await chip('Tümü').getAttribute('aria-pressed')) === 'true', 'an unknown status is ignored');
  // Keyboard: a chip is a real button.
  await chip('Aktif').focus();
  await page.keyboard.press('Enter');
  await page.waitForURL('**/admin/collections?status=active');
  check(true, 'a status chip works with the keyboard');
  // Counts open the record they count.
  const itemCount = page.locator('#adminContent table.adm-table tbody tr td:nth-child(3) a').first();
  check(await itemCount.isVisible(), 'the work count is a link');
  await itemCount.click();
  await page.waitForURL(/\/admin\/collections\/[^/?]+$/);
  check(true, 'the count opens the collection');

  // ---------- settings tabs ----------
  await open('/admin/settings');
  same(await page.locator('#adminContent .adm-tab').count(), 3, 'three settings tabs');
  check((await page.locator('#adminContent .adm-tab.active').innerText()).includes('Özellikler'), 'Özellikler is the default tab');
  await page.locator('#adminContent .adm-tab', { hasText: 'Kullanım' }).click();
  await page.waitForURL('**/admin/settings?tab=usage');
  check((await text()).includes('yalnızca platform yöneticisine açık'), 'an institution administrator is told usage is platform-only');
  await page.locator('#adminContent .adm-tab', { hasText: 'Değişiklikler' }).click();
  await page.waitForURL('**/admin/settings?tab=changes');
  await page.goBack();
  await page.waitForURL('**/admin/settings?tab=usage');
  await open('/admin/settings?tab=nonsense');
  check((await page.locator('#adminContent .adm-tab.active').innerText()).includes('Özellikler'), 'an unknown tab falls back to Özellikler');

  // ---------- audit log ----------
  await open('/admin/audit');
  await page.waitForFunction(() => document.querySelectorAll('#adminContent table.adm-table tbody tr').length > 0);
  check(auditUrls.length > 0 && !auditUrls.at(-1).searchParams.get('action'), 'the default asks the server for everything and hides reads here');
  const auditText = await text();
  check(!auditText.includes('Kitap görüntülendi'), 'reading events are hidden by default');
  check(auditText.includes('Koleksiyon oluşturuldu'), 'administrative changes are shown');
  check(auditText.includes(`Eser: ${work.title}`), 'the object is named, not an id: ' + auditText);
  if (collectionForRule) check(auditText.includes(`Koleksiyon: ${collectionForRule.title}`), 'a collection event names the collection');
  check(!new RegExp(`\\b${work.id.slice(0, 8)}\\b`).test(auditText), 'the work id prefix is not shown');
  if (collectionForRule) check((auditText.match(new RegExp(collectionForRule.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 1, 'the collection name is not repeated in the same row');
  check(await page.locator('#adminAuditNote').isVisible(), 'a note says reads are hidden');
  await page.selectOption('#adminAuditAction', '');
  await page.locator('#adminAuditFilters button[type="submit"]').click();
  await page.waitForFunction(() => document.querySelector('#adminContent')?.innerText.includes('Kitap görüntülendi'));
  check(true, '"Tüm kayıtlar" brings the reading events back');
  check(!(await page.locator('#adminAuditNote').count()), 'and the note goes away');

  // A page of only reading events is skipped, never shown as an empty page with a live "next" button.
  auditMode = 'reads-first';
  auditUrls.length = 0;
  await open('/admin/audit');
  await page.waitForFunction(() => document.querySelectorAll('#adminContent table.adm-table tbody tr').length > 0);
  check(!(await text()).includes('Kayıt yok'), 'no empty "Kayıt yok" page when only reads come first');
  check((await text()).includes(`Eser: ${work.title}`) && (await text()).includes('Künye güncellendi'), 'the first page with a change is shown');
  same(auditUrls.length, 3, 'two read-only pages were skipped on the way (3 requests)');
  check(await page.locator('#adminContent button', { hasText: 'Önceki sayfa' }).isDisabled(), 'Önceki sayfa is not offered after skipping from the start');
  check(await page.locator('#adminContent button', { hasText: 'Sonraki sayfa' }).isDisabled(), 'the log really ends there: Sonraki sayfa is off');
  // Only reads for longer than the skip limit: say so and keep "next" working.
  auditMode = 'reads-only';
  await open('/admin/audit');
  await page.locator('#adminAuditSkipNote').waitFor();
  check(!(await page.locator('#adminContent button', { hasText: 'Sonraki sayfa' }).isDisabled()), 'after the skip limit "Sonraki sayfa" stays available');
  check((await page.locator('#adminAuditSkipNote').innerText()).includes('yalnızca kitap görüntüleme ve indirme'), 'and the page says why it looks empty');
  auditMode = 'normal';
  await open('/admin/audit');
  await page.waitForFunction(() => document.querySelectorAll('#adminContent table.adm-table tbody tr').length > 0);

  if (shotsDir) await page.screenshot({ path: `${shotsDir}/admin-audit-1440.png` });

  // ---------- narrow screen: nothing spills sideways ----------
  await page.setViewportSize({ width: 390, height: 844 });
  for (const url of ['/admin/collections?status=active', '/admin/files', '/admin/settings?tab=usage', '/admin/audit']) {
    await open(url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 0, `${url} has no sideways page scroll at 390 px (overflow ${overflow})`);
    if (shotsDir) await page.screenshot({ path: `${shotsDir}/${url.split('?')[0].replace(/\//g, '-').slice(1)}-390.png` });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await open('/admin/collections');
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/admin-collections-1440.png` });

  // ---------- English ----------
  await open('/admin/files');
  await page.locator('#adminLangToggle').click();
  await page.waitForFunction(() => /Storage record|No storage record/.test(document.querySelector('#adminContent')?.innerText || ''), null, { timeout: 15000 });
  const english = await text();
  check(/Storage record exists|No storage record/.test(english), 'English storage wording: ' + english.slice(0, 200));
  check(!/Depolama kaydı/.test(english), 'no Turkish storage wording left in English');

  same(errors, [], 'no page errors');
  console.log(`admin-package2: ${checks} checks passed`);
} catch (error) {
  console.error('FAILED', error.stack || error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
