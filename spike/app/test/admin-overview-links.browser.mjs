// Admin overview: every number links to the list it counts, filters live in the address, the
// access-rule wording is plain, and loading / unreadable / empty states are told apart.
// (real Chromium, demo server, one librarian sign-in; /api/grants and a few other reads are
// replaced by fixtures where a state cannot be reached with demo data)
//
//   PLAYWRIGHT_MODULE=<path> [SHOTS_DIR=<dir>] node test/admin-overview-links.browser.mjs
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

const path = (page) => { const url = new URL(page.url()); return `${url.pathname}${url.search}`; };
const iso = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString();
const GRANTS = [
  { id: 'g1', status: 'active', subject_type: 'tenant', subject_id: null, scope_type: 'all', scope_id: null, valid_from: iso(-30), valid_to: null },
  { id: 'g2', status: 'active', subject_type: 'tenant', subject_id: null, scope_type: 'all', scope_id: null, valid_from: iso(-30), valid_to: iso(30) },
  { id: 'g3', status: 'active', subject_type: 'tenant', subject_id: null, scope_type: 'all', scope_id: null, valid_from: iso(-60), valid_to: iso(-1) },
  { id: 'g4', status: 'revoked', subject_type: 'tenant', subject_id: null, scope_type: 'all', scope_id: null, valid_from: iso(-60), valid_to: null },
];

let browser;
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  const dialogs = [];
  let dialogAction = 'dismiss';
  page.on('dialog', async (dialog) => { dialogs.push(dialog.type()); if (dialogAction === 'accept') await dialog.accept(); else await dialog.dismiss(); });
  let grantsMode = 'fixture'; // fixture | fail | empty
  await page.route('**/api/grants', (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (grantsMode === 'fail') return route.fulfill({ status: 500, json: { error: 'boom' } });
    return route.fulfill({ json: grantsMode === 'empty' ? [] : GRANTS });
  });
  await page.goto(`${base}/?lang=tr`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });

  const open = async (url) => { await page.goto(`${base}${url}`, { waitUntil: 'domcontentloaded' }); await page.locator('#adminContent .adm-page, #adminContent .adm-empty').first().waitFor(); };
  const cards = () => page.locator('#adminContent .adm-metric');
  // the one-cell "empty" row is a message, not a record
const rows = () => page.locator('#adminContent table.adm-table tbody tr:not(:has(td[colspan]))');
  const cardValue = async (index) => Number(await cards().nth(index).locator('.adm-metric-value').innerText());

  // ---------- overview ----------
  await open('/admin');
  same(await cards().count(), 6, 'six cards');
  const mains = page.locator('#adminContent a.adm-metric-main');
  same(await mains.count(), 6, 'every card is a link');
  check(!(await page.locator('#adminContent').innerText()).includes('Bölümler'), 'the duplicate Bölümler box is gone');
  same(await page.locator('#adminContent .adm-quick-link').count(), 3, 'three quick actions');
  const columns = await page.evaluate(() => getComputedStyle(document.querySelector('.adm-metrics')).gridTemplateColumns.split(' ').length);
  same(columns, 3, 'six cards sit in a 3 x 2 grid');
  const tops = await cards().evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
  same([...new Set(tops)].length, 2, 'two card rows, no lone sixth card');
  // Only real problems are listed.
  const problemRows = await page.locator('#adminContent .adm-row-link').allInnerTexts();
  check(problemRows.every((text) => !/^\s*0\s/.test(text)), `no zero-count problem rows (${problemRows.length} shown)`);
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/overview-1440.png` });

  const works = await cardValue(0);
  const files = await cardValue(2);
  const activeRules = await cardValue(5);
  same(activeRules, 2, 'active access rules counts only rules in effect now (2 of 4)');

  // Eser -> all works
  await mains.nth(0).click();
  await page.waitForURL('**/admin/works');
  same(await rows().count(), works, 'the Eser number is the number of works listed');

  // Works without files: the sub link carries the warning filter
  await open('/admin');
  const noFilesLink = cards().nth(0).locator('a.adm-metric-sublink');
  const noFiles = Number((await noFilesLink.innerText()).split(' ')[0]);
  await noFilesLink.click();
  await page.waitForURL('**/admin/works?warning=no-assets');
  same(await rows().count(), noFiles, 'works without files: list matches the number');
  check(await page.locator('#adminContent [role="status"]').first().isVisible(), 'the filter is announced on the page');

  // Files: PDF filter in the address, chip state, reload, back/forward, keyboard
  await open('/admin');
  const pdfLink = cards().nth(2).locator('a.adm-metric-sublink').first();
  const pdfCount = Number((await pdfLink.innerText()).replace(/\D/g, ''));
  const epubLink = cards().nth(2).locator('a.adm-metric-sublink').nth(1);
  const epubCount = Number((await epubLink.innerText()).replace(/\D/g, ''));
  await pdfLink.click();
  await page.waitForURL('**/admin/files?format=pdf');
  same(await rows().count(), pdfCount, 'PDF link lists exactly the PDF files');
  same(await page.locator('#adminContent .adm-chip.active').getAttribute('aria-pressed'), 'true', 'the PDF chip is pressed');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await rows().first().waitFor();
  same(path(page), '/admin/files?format=pdf', 'reload keeps the filter in the address');
  same(await rows().count(), pdfCount, 'reload keeps the filtered list');
  const epubChip = page.locator('#adminContent .adm-chip', { hasText: 'EPUB' });
  await epubChip.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL('**/admin/files?format=epub');
  same(await rows().count(), epubCount, 'keyboard on the EPUB chip filters EPUB files');
  await page.goBack();
  await page.waitForURL('**/admin/files?format=pdf');
  same(await rows().count(), pdfCount, 'back restores the PDF filter');
  await page.goForward();
  await page.waitForURL('**/admin/files?format=epub');
  same(await rows().count(), epubCount, 'forward restores the EPUB filter');
  await open('/admin/files?format=nonsense');
  same(await rows().count(), files, 'an unknown filter value is ignored');
  // Works page: the format select follows the address too
  await open('/admin/works?format=pdf');
  same(await page.locator('#adminContent .adm-select select').inputValue(), 'pdf', 'works page reads the format from the address');
  await page.locator('#adminContent .adm-select select').selectOption('epub');
  await page.waitForURL('**/admin/works?format=epub');
  await page.goBack();
  await page.waitForURL('**/admin/works?format=pdf');

  // The search text survives a format change (the format lives in the address, the search does not)
  await open('/admin/works');
  const search = page.locator('#adminContent input[type="search"]');
  await search.fill('zzzz-no-such-work');
  same(await rows().count(), 0, 'a search with no match lists nothing');
  await page.locator('#adminContent .adm-select select').selectOption('pdf');
  await page.waitForURL('**/admin/works?format=pdf');
  same(await search.inputValue(), 'zzzz-no-such-work', 'changing the format keeps the search text');
  same(await rows().count(), 0, 'and the search still applies');

  // A tab or filter control asks before it throws away an edited form, like a link does
  await open('/admin/users?tab=groups');
  const groupName = page.locator('#adminContent form input[name="name"]');
  await groupName.fill('Yarım kalan grup');
  await groupName.dispatchEvent('input');
  dialogs.length = 0; dialogAction = 'dismiss';
  await page.locator('#adminContent .adm-tab', { hasText: 'Erişim tanımları' }).click();
  same(dialogs, ['confirm'], 'the tab asks once when a form has unsaved text');
  same(path(page), '/admin/users?tab=groups', 'staying keeps the address');
  same(await groupName.inputValue(), 'Yarım kalan grup', 'staying keeps the text');
  dialogs.length = 0; dialogAction = 'accept';
  await page.locator('#adminContent .adm-tab', { hasText: 'Erişim tanımları' }).click();
  await page.waitForURL('**/admin/users?tab=grants');
  same(dialogs, ['confirm'], 'leaving asks once');
  // after leaving, an untouched page asks nothing
  dialogs.length = 0;
  await page.locator('#adminContent .adm-tab', { hasText: 'Gruplar' }).click();
  await page.waitForURL('**/admin/users?tab=groups');
  same(dialogs, [], 'a clean page changes tab without a question');
  dialogAction = 'dismiss';

  // Keyboard on a card
  await open('/admin');
  await mains.nth(1).focus();
  await page.keyboard.press('Enter');
  await page.waitForURL('**/admin/collections');
  check(true, 'Enter on the Koleksiyon card opens collections');

  // Users: groups tab and active rules
  await open('/admin');
  await cards().nth(4).locator('a.adm-metric-sublink').click();
  await page.waitForURL('**/admin/users?tab=groups');
  same(await page.locator('#adminContent .adm-tab.active').innerText(), 'Gruplar', 'the group link opens the Gruplar tab');
  await open('/admin');
  await mains.nth(5).click();
  await page.waitForURL('**/admin/users?tab=grants&status=active');
  same(await rows().count(), activeRules, 'active-rule link lists exactly the active rules');
  check((await page.locator('#adminContent').innerText()).includes('Yalnız şu an geçerli erişim tanımları gösteriliyor'), 'the active filter is announced');
  await page.locator('#adminContent a', { hasText: 'Tümünü göster' }).click();
  await page.waitForURL('**/admin/users?tab=grants');
  same(await rows().count(), GRANTS.length, 'Tümünü göster lists every rule');
  const grantsText = await page.locator('#adminContent').innerText();
  check(!/Özne|diagnoseAccess/.test(grantsText), 'no "Özne" or diagnoseAccess on the access tab');
  check(grantsText.toLocaleLowerCase('tr').includes('kime verildi?'), 'column says "Kime verildi?"');
  check(!/\bgrant/i.test(grantsText), 'no "grant" word on the access tab');
  await page.goBack();
  await page.waitForURL('**/admin/users?tab=grants&status=active');
  same(await rows().count(), activeRules, 'back restores the active-rule filter');

  // Unreadable rules are not "none"
  grantsMode = 'fail';
  await open('/admin');
  same(await cards().nth(5).locator('.adm-metric-value').innerText(), '—', 'unreadable rules show a dash, not 0');
  check((await cards().nth(5).innerText()).includes('okunamadı'), 'the card says they could not be read');
  await open('/admin/users?tab=grants');
  check(await page.locator('#adminContent [role="alert"]').first().isVisible(), 'the access tab warns that rules could not be read');
  grantsMode = 'empty';
  await open('/admin/users?tab=grants');
  check((await page.locator('#adminContent').innerText()).includes('Henüz erişim tanımı yok.'), 'a real empty list says so');
  grantsMode = 'fixture';

  // ---------- English ----------
  await open('/admin?lang=en');
  const english = (await page.locator('#adminContent').innerText()).toLowerCase();
  check(english.includes('active access rule') && english.includes('quick actions'), `overview is translated: ${english.slice(0, 200)}`);
  check(!/bölümler|hızlı işlemler|erişim tanımı/.test(english), 'no Turkish left on the English overview');
  await open('/admin/users?tab=grants&lang=en');
  const englishGrants = await page.locator('#adminContent').innerText();
  check(englishGrants.toLowerCase().includes('granted to') && !/grant\b/i.test(englishGrants), 'English access tab uses "access rule"');
  await open('/admin?lang=tr');

  // ---------- work with no file: no link that would create a duplicate ----------
  const workId = 'bbbbbbbb-0000-0000-0000-000000000001';
  await page.route('**/api/admin/workspace', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.works = [{ id: workId, title: 'Dosyasız Deneme', assets: [], collection_ids: [], subjects: [], authors: [] }, ...json.works];
    await route.fulfill({ response, json });
  });
  await open(`/admin/works/${workId}`);
  await page.locator('#adminContent .adm-tab', { hasText: 'Dosya' }).first().click();
  const emptyCard = await page.locator('#adminContent .adm-empty').first().innerText();
  // Package 3b: a file-less work can now take a file here (it used to say that an upload always makes a new work).
  check(emptyCard.includes('Aşağıdan bir PDF veya EPUB ekleyebilirsiniz'), 'the empty-file card points to the add-file form below');
  check(!emptyCard.includes('yeni bir eser olarak kaydedilir'), 'and no longer says that an upload makes a new work');
  same(await page.locator('#adminAddFile #adminAddFileInput').count(), 1, 'the add-file form is on the page');
  same(await page.locator('#adminContent .adm-empty a[href*="/admin/works/new"]').count(), 0, 'no link from a file-less work to the new-work form');
  await page.unroute('**/api/admin/workspace');

  // ---------- settings: which day, in UTC ----------
  const utcToday = new Date().toISOString().slice(0, 10);
  const aiData = (days) => ({ envEnabled: true, active: true, ceilings: { perMinute: 30, perUserDay: 200, perGlobalDay: 150 },
    stored: null, effective: { enabled: true, perMinute: 5, perUserDay: 30, perGlobalDay: 100, collectionIds: [] }, collections: [], usage: { days, topToday: [] } });
  let aiDays = [{ day: '2020-02-02', total: 9, users: 2 }];
  await page.route('**/api/admin/ai', (route) => route.fulfill({ json: aiData(aiDays) }));
  const usageText = async () => { await open('/admin/settings?tab=usage'); await page.locator('#adminUsageDay').waitFor(); return page.locator('#adminUsageDay').innerText(); };
  let text = await usageText();
  check(text.includes(`UTC ${utcToday}`) && text.includes('kullanım kaydı yok') && text.includes('2020-02-02'), `an older row is not called today: ${text}`);
  aiDays = [];
  text = await usageText();
  check(text.includes(`UTC ${utcToday}`) && text.includes('kullanım kaydı yok') && !text.includes('Son kayıt'), `no rows: ${text}`);
  aiDays = [{ day: utcToday, total: 7, users: 3 }];
  text = await usageText();
  check(text.includes(`UTC ${utcToday}`) && text.includes('7 istek') && !text.includes('kullanım kaydı yok'), `today's row is shown as today: ${text}`);
  await page.unroute('**/api/admin/ai');

  // ---------- system: loading is not "Demo / no response" ----------
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/health', async (route) => { await gate; await route.continue(); });
  await page.goto(`${base}/admin/system`, { waitUntil: 'domcontentloaded' });
  await page.locator('#adminContent .adm-card').first().waitFor();
  const loadingText = await page.locator('#adminContent').innerText();
  check(loadingText.includes('Yükleniyor') && !/Yanıt yok|Çalışma modu\s+Demo/.test(loadingText), `while loading, the system page shows Yükleniyor, not Demo / Yanıt yok: ${JSON.stringify(loadingText.slice(0, 400))}`);
  release();
  await page.waitForFunction(() => document.querySelector('#adminContent')?.innerText.includes('Yanıt veriyor'));
  await page.unroute('**/api/health');
  await page.route('**/api/health', (route) => route.fulfill({ status: 503, json: {} }));
  await page.route('**/api/config', (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto(`${base}/admin/system`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => /Okunamadı/.test(document.querySelector('#adminContent')?.innerText || ''));
  check(!/Yükleniyor/.test(await page.locator('#adminContent .adm-card').first().innerText()), 'unreadable values stop saying loading');

  // ---------- platform administrator scope (the server answers are replaced; no platform account exists in demo) ----------
  await page.unroute('**/api/health');
  await page.unroute('**/api/config');
  await page.route('**/api/admin/workspace', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.scope = { ...json.scope, platform: true, role: 'admin' };
    await route.fulfill({ response, json });
  });
  await page.route('**/api/admin/ops-status', (route) => route.fulfill({ json: { configured: false } }));
  await page.goto(`${base}/admin/system`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => /Yedek durum kaynağı bağlı değil/.test(document.querySelector('#adminContent')?.innerText || ''));
  const backup = await page.locator('#adminContent').innerText();
  check(backup.includes('yedeğin başarısız olduğu anlamına gelmez'), 'an unconnected backup source is not presented as a failed backup');
  check(!backup.includes('Yedek durum bilgisi alınamadı'), 'not connected and could-not-read are different messages');
  await page.goto(`${base}/admin`, { waitUntil: 'domcontentloaded' });
  await page.locator('#adminContent .adm-metrics').waitFor();
  same(await page.locator('#adminRole').innerText(), 'Platform yöneticisi', 'the platform scope is shown in the sidebar');
  same(await cards().count(), 6, 'the overview is the same six cards for a platform administrator');
  await page.unroute('**/api/admin/workspace');
  await page.unroute('**/api/admin/ops-status');

  // ---------- narrow screen ----------
  await page.setViewportSize({ width: 390, height: 900 });
  await open('/admin');
  same(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'no sideways scrolling on a phone');
  same(await page.evaluate(() => getComputedStyle(document.querySelector('.adm-metrics')).gridTemplateColumns.split(' ').length), 2, 'two cards per row on a phone');
  const small = await mains.evaluateAll((nodes) => nodes.map((node) => { const box = node.getBoundingClientRect(); return Math.min(box.width, box.height); }));
  check(small.every((size) => size >= 40), `card links are comfortable touch targets (${Math.min(...small)} px)`);
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/overview-390.png` });

  same(errors, [], 'no page errors');
  console.log(`admin-overview-links: ${checks} checks passed`);
} finally {
  await browser?.close();
  server.kill();
}
