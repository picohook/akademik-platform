// The administration screens for shared (global) collections, against the demo server with the
// workspace answer enriched the way the real server answers it (collection.shared, work.shared,
// scope.shared_collections_editable). What the server itself allows is tested in
// shared-collections.integration.mjs; this checks that the screens offer exactly that.
//
//   PLAYWRIGHT_MODULE=<path> node test/admin-shared-collections.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const port = await new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser; let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks += 1; };
const spaGo = (page, href) => page.evaluate((to) => { const a = document.createElement('a'); a.href = to; a.setAttribute('data-link', ''); a.textContent = 'go'; document.body.appendChild(a); a.click(); a.remove(); }, href);

const SHARED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
async function openPage(browser, editable) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const calls = [];
  await page.route('**/api/admin/workspace', async (route) => {
    const data = await (await route.fetch()).json();
    data.collections.push({ id: SHARED, title: 'Ortak Koleksiyon', visibility: 'public', archived_at: null, shared: true, item_count: 1 });
    const work = (id, title, shared, collections) => ({ id, title, subtitle: null, language: 'tr', content_type: 'monograph', shared, subjects: [], collection_ids: collections, assets: [] });
    data.works = [work('11111111-1111-4111-8111-111111111111', 'Ortak Birinci', true, [SHARED]),
      work('22222222-2222-4222-8222-222222222222', 'Ortak İkinci', true, []),
      work('33333333-3333-4333-8333-333333333333', 'Kuruma Ait Eser', false, [])];
    data.scope = { ...(data.scope || {}), shared_collections_editable: editable };
    await route.fulfill({ json: data });
  });
  await page.route(`**/api/admin/collections/${SHARED}/items**`, async (route) => {
    const request = route.request();
    calls.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postData() });
    await route.fulfill({ status: request.method() === 'POST' ? 201 : 200, json: { ok: true } });
  });
  await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
  const status = await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  assert.equal(status, 200, 'login');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  return { page, calls };
}

try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });

  // ---- a platform administrator ----
  {
    const { page, calls } = await openPage(browser, true);
    await spaGo(page, '/admin/collections');
    const row = page.locator('tr', { hasText: 'Ortak Koleksiyon' });
    await row.waitFor({ timeout: 15000 });
    check(await row.locator('.adm-pill', { hasText: 'Ortak katalog' }).count() === 1, 'the list marks the shared collection');
    same(await row.locator('button').count(), 0, 'the list offers no archive/delete for a shared collection');
    const other = page.locator('tr').filter({ hasNot: page.locator('.adm-pill', { hasText: 'Ortak katalog' }) }).filter({ has: page.locator('.adm-row-title') }).first();
    check(await other.locator('button', { hasText: /Arşivle|Arşivden çıkar/ }).count() === 1, 'an institution collection still has its archive button');

    await spaGo(page, `/admin/collections/${SHARED}`);
    await page.locator('#sharedCollectionNote').waitFor({ timeout: 15000 });
    check((await page.locator('#sharedCollectionNote').textContent()).includes('yalnız ortak katalogdaki eserler eklenebilir'), 'the note says only shared works can be added');
    same(await page.locator('input[name="title"]').count(), 0, 'no rename form for a shared collection');
    same(await page.getByRole('button', { name: /Arşivle|Arşivden çıkar|Kalıcı sil/ }).count(), 0, 'no archive / delete for a shared collection');
    same(await page.locator('#permPanel').count(), 0, 'no bulk permission panel (the works are shared and cannot change)');
    const options = await page.locator('select[aria-label="Eser seç"] option').allTextContents();
    same(options, ['Ortak İkinci'], 'only a shared work that is not yet a member is offered (not the institution\'s own work)');
    await page.locator('button', { hasText: /^Ekle$/ }).click();
    await page.waitForFunction(() => true);
    await page.waitForTimeout(300);
    same(calls.filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body).workId), ['22222222-2222-4222-8222-222222222222'], 'Ekle sends the chosen work to the shared collection');
    await page.locator('li', { hasText: 'Ortak Birinci' }).locator('button', { hasText: 'Çıkar' }).click();
    await page.waitForTimeout(300);
    same(calls.filter((c) => c.method === 'DELETE').map((c) => c.path.split('/').pop()), ['11111111-1111-4111-8111-111111111111'], 'Çıkar removes that member');

    // an institution's own work is not offered the shared collection; a shared work is
    await spaGo(page, '/admin/works/33333333-3333-4333-8333-333333333333');
    await page.getByRole('tab', { name: 'Koleksiyonlar' }).click();
    const own = await page.locator('select[aria-label="Koleksiyon seç"] option').allTextContents();
    check(!own.includes('Ortak Koleksiyon'), 'an institution\'s own work cannot be added to a shared collection');
    await spaGo(page, '/admin/works/22222222-2222-4222-8222-222222222222');
    await page.getByRole('tab', { name: 'Koleksiyonlar' }).click();
    const shared = await page.locator('select[aria-label="Koleksiyon seç"] option').allTextContents();
    check(shared.includes('Ortak Koleksiyon'), 'a shared work can be added to the shared collection');
    await page.context().close();
  }

  // ---- anyone else: a librarian, an institution administrator ----
  {
    const { page, calls } = await openPage(browser, false);
    await spaGo(page, `/admin/collections/${SHARED}`);
    await page.locator('#sharedCollectionNote').waitFor({ timeout: 15000 });
    check((await page.locator('#sharedCollectionNote').textContent()).includes('yalnız platform yöneticisi yapabilir'), 'the note names who can change it');
    check(await page.locator('li', { hasText: 'Ortak Birinci' }).count() === 1, 'the members are listed');
    same(await page.locator('button', { hasText: 'Çıkar' }).count(), 0, 'no remove buttons');
    same(await page.locator('select[aria-label="Eser seç"]').count(), 0, 'no add form');
    same(await page.locator('input[name="title"]').count(), 0, 'no rename form');
    await spaGo(page, '/admin/works/22222222-2222-4222-8222-222222222222');
    await page.getByRole('tab', { name: 'Koleksiyonlar' }).click();
    const options = await page.locator('select[aria-label="Koleksiyon seç"] option').allTextContents();
    check(!options.includes('Ortak Koleksiyon'), 'the shared collection is not offered to someone who cannot change it');
    same(calls.length, 0, 'nothing was sent to the server');
    await page.context().close();
  }
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
