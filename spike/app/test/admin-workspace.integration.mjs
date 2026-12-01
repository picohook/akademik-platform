import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { copyServerFiles } from './helpers/server-files.mjs';

// Real PostgreSQL authorization, tenant isolation and collection writes.
const exec = promisify(execFile);
const appDir = fileURLToPath(new URL('../', import.meta.url));
const repoDir = path.resolve(appDir, '../..');
const container = `libread-admin-workspace-${randomUUID()}`;
const A = '5799f2a5-3d90-41b1-90de-9da07d776052';
const B = '33333333-3333-3333-3333-333333333333';
const dbPassword = randomBytes(18).toString('hex');
const appPassword = randomBytes(18).toString('hex');
const userPassword = randomBytes(18).toString('hex');
let tempDir, admin, child;
let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
const same = (a, b, m) => { assert.deepEqual(a, b, m); checks += 1; };
const docker = (...args) => exec('docker', args, { timeout: 90_000, maxBuffer: 1024 * 1024 }).then(r => r.stdout.trim());
const pause = ms => new Promise(r => setTimeout(r, ms));
async function freePort() { const s = net.createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
async function eventually(label, fn, timeout = 45_000) { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { if (await fn()) return; } catch (e) { last = e; } await pause(200); } throw new Error(`${label}: ${last?.message || 'timeout'}`); }
async function request(base, route, session, { method = 'GET', body, csrf = true } = {}) {
  const headers = {};
  if (session) { headers.cookie = session.cookie; if (csrf) headers['x-csrf-token'] = session.csrf; }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await response.text(); let data; try { data = JSON.parse(text); } catch {}
  return { status: response.status, data, text, cookies: response.headers.getSetCookie().map(c => c.split(';')[0]) };
}
async function login(base, email) {
  const r = await request(base, '/api/login', null, { method: 'POST', body: { email, password: userPassword } });
  assert.equal(r.status, 200, r.text);
  const csrf = r.cookies.find(c => c.startsWith('akademik_csrf='));
  return { cookie: r.cookies.join('; '), csrf: decodeURIComponent(csrf.slice('akademik_csrf='.length)) };
}
async function setup() {
  const parent = path.join(appDir, 'tmp'); await mkdir(parent, { recursive: true });
  tempDir = await mkdtemp(path.join(parent, 'admin-ws-'));
  const sandbox = path.join(tempDir, 'app'); await mkdir(sandbox, { recursive: true });
  await copyServerFiles(appDir, sandbox);
  await cp(path.join(appDir, 'public'), path.join(sandbox, 'public'), { recursive: true });
  await docker('run', '--detach', '--rm', '--name', container, '--tmpfs', '/var/lib/postgresql/data',
    '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_USER=admin_ws', '--env', 'POSTGRES_DB=admin_ws', '--env', `POSTGRES_PASSWORD=${dbPassword}`, 'postgres:16-alpine');
  const port = Number((await docker('port', container, '5432/tcp')).match(/:(\d+)\s*$/)?.[1]);
  await eventually('db ready', async () => { const c = new pg.Client({ connectionString: `postgres://admin_ws:${dbPassword}@127.0.0.1:${port}/admin_ws`, connectionTimeoutMillis: 1000 }); try { await c.connect(); return true; } finally { await c.end().catch(() => {}); } }, 60_000);
  admin = new pg.Client({ connectionString: `postgres://admin_ws:${dbPassword}@127.0.0.1:${port}/admin_ws` }); await admin.connect();
  await admin.query(await readFile(path.join(repoDir, 'db/schema.sql'), 'utf8'));
  await admin.query(await readFile(path.join(repoDir, 'db/migrations/018-tenant-for-login.sql'), 'utf8'));
  await admin.query(await readFile(path.join(repoDir, 'db/migrations/021-libedge-identity-and-subscriptions.sql'), 'utf8'));
  await admin.query(await readFile(path.join(repoDir, 'db/migrations/022-global-catalogue-boundary.sql'), 'utf8'));
  await admin.query(`alter role akademik_app password '${appPassword}'`);
  const salt = randomBytes(16).toString('hex'); const hash = `scrypt$${salt}$${scryptSync(userPassword, salt, 64).toString('hex')}`;
  await admin.query(`insert into tenants(id,name,slug,status) values ($1,'Institution A','a','active'),($2,'Institution B','b','active')`, [A, B]);
  const users = {
    adminA: randomUUID(), librarianA: randomUUID(), readerA: randomUUID(), readerNoGrant: randomUUID(), adminB: randomUUID(),
  };
  await admin.query('insert into users(id,tenant_id,email,display_name,role,password_hash) values ($1,$2,$3,$4,$5,$6)',
    [users.adminA, A, 'admin-a@test', 'Admin A', 'admin', hash]);
  await admin.query('insert into users(id,tenant_id,email,display_name,role,password_hash) values ($1,$2,$3,$4,$5,$6)',
    [users.librarianA, A, 'librarian-a@test', 'Librarian A', 'librarian', hash]);
  await admin.query('insert into users(id,tenant_id,email,display_name,role,password_hash) values ($1,$2,$3,$4,$5,$6)',
    [users.readerA, A, 'reader-a@test', 'Reader A', 'reader', hash]);
  await admin.query('insert into users(id,tenant_id,email,display_name,role,password_hash) values ($1,$2,$3,$4,$5,$6)',
    [users.readerNoGrant, A, 'reader-none@test', 'Reader No Grant', 'reader', hash]);
  await admin.query('insert into users(id,tenant_id,email,display_name,role,password_hash) values ($1,$2,$3,$4,$5,$6)',
    [users.adminB, B, 'admin-b@test', 'Admin B', 'admin', hash]);
  const works = { global: randomUUID(), privateA: randomUUID(), privateB: randomUUID() };
  const editions = { global: randomUUID(), privateA: randomUUID(), privateB: randomUUID() };
  const collections = { a: randomUUID(), b: randomUUID(), global: randomUUID() };
  await admin.query(`insert into works(id,tenant_id,title,language,subjects) values ($1,null,'Global Work','en','{Science}'),($2,$3,'Private A','tr','{Medicine}'),($4,$5,'Private B','en','{Law}')`, [works.global, works.privateA, A, works.privateB, B]);
  await admin.query(`insert into editions(id,tenant_id,work_id,publisher) values ($1,null,$2,'Global Publisher'),($3,$4,$5,'A Publisher'),($6,$7,$8,'B Publisher')`, [editions.global, works.global, editions.privateA, A, works.privateA, editions.privateB, B, works.privateB]);
  await admin.query(`insert into assets(id,tenant_id,edition_id,format,storage_key,access_status) values ($1,null,$2,'pdf','test/global.pdf','open'),($3,$4,$5,'pdf','test/a.pdf','open'),($6,$7,$8,'epub','test/b.epub','open')`, [randomUUID(), editions.global, randomUUID(), A, editions.privateA, randomUUID(), B, editions.privateB]);
  await admin.query(`insert into collections(id,tenant_id,title,slug) values ($1,$2,'A Collection','a-collection'),($3,$4,'B Collection','b-collection'),($5,null,'Global Collection','global-collection')`, [collections.a, A, collections.b, B, collections.global]);
  await admin.query("insert into grants(tenant_id,subject_type,subject_id,scope_type,scope_id,source,status) values ($1,'user',$2,'collection',$3,'manual','active')", [A, users.readerA, collections.a]);
  const appPort = await freePort();
  child = spawn(process.execPath, ['server.mjs'], { cwd: sandbox, env: { ...process.env, DATABASE_URL: `postgres://akademik_app:${appPassword}@127.0.0.1:${port}/admin_ws`, PORT: String(appPort), DEMO_TENANT_ID: A, SESSION_SECRET: randomBytes(32).toString('hex') }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; for (const s of [child.stdout, child.stderr]) s.on('data', c => { log += c; });
  await eventually('app ready', async () => { assert.equal(child.exitCode, null, log); return (await fetch(`http://127.0.0.1:${appPort}/api/health`)).ok; }, 60_000);
  return { base: `http://127.0.0.1:${appPort}`, users, works, collections };
}
async function main() {
  const { base, users, works, collections } = await setup();
  const adminA = await login(base, 'admin-a@test');
  const librarianA = await login(base, 'librarian-a@test');
  const readerA = await login(base, 'reader-a@test');
  const readerNo = await login(base, 'reader-none@test');
  const adminB = await login(base, 'admin-b@test');
  same((await request(base, '/api/admin/workspace', null)).status, 401, 'anonymous workspace 401');
  same((await request(base, '/api/admin/access-diagnosis?userId=' + users.readerA + '&workId=' + works.privateA, null)).status, 401, 'anonymous diagnosis 401');
  same((await request(base, '/api/admin/workspace', readerA)).status, 403, 'reader workspace 403');
  same((await request(base, '/api/admin/access-diagnosis?userId=' + users.readerA + '&workId=' + works.privateA, readerA)).status, 403, 'reader diagnosis 403');
  same((await request(base, '/api/admin/workspace', librarianA)).status, 200, 'librarian workspace allowed');
  same((await request(base, '/api/admin/workspace', adminA)).status, 200, 'admin workspace allowed');
  const workspaceA = (await request(base, '/api/admin/workspace', adminA)).data;
  check(workspaceA.works.some(w => w.id === works.global), 'A sees global work');
  check(workspaceA.works.some(w => w.id === works.privateA), 'A sees own work');
  check(!workspaceA.works.some(w => w.id === works.privateB), 'A cannot see B work');
  check(!workspaceA.users.some(u => u.id === users.adminB), 'A cannot see B user');
  check(!workspaceA.collections.some(c => c.title === 'B Collection'), 'A cannot see B collection');
  check(!workspaceA.collections.some(c => c.id === collections.global), 'A cannot see global collection');
  const workspaceB = (await request(base, '/api/admin/workspace', adminB)).data;
  check(!workspaceB.works.some(w => w.id === works.privateA), 'B cannot see A work');
  check(!workspaceB.users.some(u => u.id === users.adminA), 'B cannot see A user');
  same((await request(base, `/api/admin/access-diagnosis?userId=${users.adminB}&workId=${works.privateA}`, adminA)).status, 404, 'A cannot diagnose B user');
  same((await request(base, `/api/admin/access-diagnosis?userId=${users.readerA}&workId=${works.privateB}`, adminA)).status, 404, 'A diagnoses B work as 404');
  same((await request(base, `/api/admin/collections/${collections.global}`, adminA, { method: 'PATCH', body: { title: 'Hijack' } })).status, 404, 'A cannot rename global collection');
  const diagBefore = (await request(base, `/api/admin/access-diagnosis?userId=${users.readerA}&workId=${works.privateA}`, adminA)).data;
  check(diagBefore.decision?.can_open === false, 'collection grant holder cannot open work before item add');
  const booksBefore = (await request(base, '/api/books', readerA)).data;
  check(!booksBefore.some(b => b.id === works.privateA), 'reader cannot see work before collection add');
  same((await request(base, `/api/admin/collections/${collections.a}/items`, adminA, { method: 'POST', body: { workId: works.privateA } })).status, 201, 'add work to granted collection');
  const diagAfterAdd = (await request(base, `/api/admin/access-diagnosis?userId=${users.readerA}&workId=${works.privateA}`, adminA)).data;
  check(diagAfterAdd.decision?.can_open === true, 'collection grant holder opens after item add');
  const booksAfterAdd = (await request(base, '/api/books', readerA)).data;
  check(booksAfterAdd.some(b => b.id === works.privateA), 'reader sees work after collection add');
  same((await request(base, `/api/admin/collections/${collections.a}/items/${works.privateA}`, adminA, { method: 'DELETE' })).status, 200, 'remove work from granted collection');
  const diagAfterRemove = (await request(base, `/api/admin/access-diagnosis?userId=${users.readerA}&workId=${works.privateA}`, adminA)).data;
  check(diagAfterRemove.decision?.can_open === false, 'collection grant holder loses access after item remove');
  const booksAfterRemove = (await request(base, '/api/books', readerA)).data;
  check(!booksAfterRemove.some(b => b.id === works.privateA), 'reader loses work after collection remove');
  const diagNo = (await request(base, `/api/admin/access-diagnosis?userId=${users.readerNoGrant}&workId=${works.privateA}`, adminA)).data;
  check(diagNo.decision?.can_open === false, 'ungranted reader diagnosis blocks');
  const booksNo = (await request(base, '/api/books', readerNo)).data;
  same(diagNo.decision.can_open, booksNo.some(b => b.id === works.privateA), 'diagnosis matches unprivileged reader access');
  // Collection writes: CSRF, create, rename, add/remove, no work deletion.
  same((await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'New A' }, csrf: false })).status, 403, 'collection write needs CSRF');
  const created = await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'New A' } });
  same(created.status, 201, 'create collection');
  const cid = created.data.id;
  const renamed = await request(base, `/api/admin/collections/${cid}`, adminA, { method: 'PATCH', body: { title: 'Renamed A' } });
  same(renamed.status, 200, 'rename collection'); same(renamed.data.title, 'Renamed A', 'renamed title');
  same((await request(base, `/api/admin/collections/${cid}/items`, adminA, { method: 'POST', body: { workId: works.privateA } })).status, 201, 'add own work');
  same((await request(base, `/api/admin/collections/${cid}/items`, adminA, { method: 'POST', body: { workId: works.privateB } })).status, 404, 'cannot add B work');
  same((await request(base, `/api/admin/collections/${cid}/items/${works.privateA}`, adminA, { method: 'DELETE' })).status, 200, 'remove work');
  same((await admin.query('select count(*)::int as n from works where id=$1 and tenant_id=$2', [works.privateA, A])).rows[0].n, 1, 'work not deleted by collection removal');
  same((await request(base, `/api/admin/collections/${cid}`, adminB, { method: 'PATCH', body: { title: 'Hijack' } })).status, 404, 'B cannot rename A collection');
  const audit = (await admin.query("select count(*)::int as n from audit_events where action like 'collection.%' and tenant_id=$1", [A])).rows[0].n;
  check(audit >= 4, 'collection audit rows written');

  // --- groups, tenant name and the activity feed (the panel's data sources) ---
  const group = await request(base, '/api/groups', adminA, { method: 'POST', body: { name: 'Browser Group' } });
  same(group.status, 201, 'group created');
  same((await request(base, `/api/groups/${group.data.id}/members`, adminA, { method: 'POST', body: { email: 'reader-a@test' } })).status, 201, 'group member added');
  const wsAfter = (await request(base, '/api/admin/workspace', adminA)).data;
  check(wsAfter.groups?.some(item => item.id === group.data.id && item.member_count === 1), 'workspace carries groups with member counts');
  check(wsAfter.users.find(item => item.id === users.readerA)?.group_ids?.includes(group.data.id), 'workspace carries each user group membership');
  check(typeof wsAfter.tenant?.name === 'string' && wsAfter.tenant.name.length > 0, 'workspace carries the tenant name for the scope line');
  check(wsAfter.scope?.role === 'admin' && wsAfter.scope?.tenantId === A, 'workspace reports the acting role and tenant');
  // Upload from the panel: the same /api/upload route, now with a content type.
  {
    const sample = await readFile(path.join(appDir, 'public/seed/sample.pdf'));
    const form = new FormData();
    form.append('file', new Blob([sample], { type: 'application/pdf' }), 'panel-makale.pdf');
    form.append('title', 'Panelden Yuklenen Makale');
    form.append('contentType', 'article');
    form.append('language', 'tr');
    const response = await fetch(base + '/api/upload', {
      method: 'POST', headers: { cookie: adminA.cookie, 'x-csrf-token': adminA.csrf }, body: form,
    });
    same(response.status, 201, 'panel upload accepted');
    const uploaded = await response.json();
    const workspaceAfterUpload = (await request(base, '/api/admin/workspace', adminA)).data;
    const record = workspaceAfterUpload.works.find((work) => work.id === uploaded.id);
    check(Boolean(record), 'the uploaded work appears in the workspace');
    same(record?.content_type, 'article', 'the panel content type is stored');
    same(record?.title, 'Panelden Yuklenen Makale', 'the upload title is stored');
    same((await request(base, '/api/upload', readerA, { method: 'POST' })).status, 403, 'a reader cannot reach the upload path');
  }
  check(workspaceB.scope?.platform === false, 'another tenant admin is not the platform admin');
  same((await request(base, '/api/admin/activity', null)).status, 401, 'anonymous activity 401');
  same((await request(base, '/api/admin/activity', readerA)).status, 403, 'reader activity 403');
  const activityA = (await request(base, '/api/admin/activity?limit=100', adminA)).data;
  check(activityA.events.some(event => event.action === 'collection.item.add'), 'activity feed includes collection item changes');
  check(activityA.events.every(event => event.object_type), 'every activity row carries an object type');
  same((await request(base, '/api/admin/activity?objectType=work', adminA)).status, 400, 'object filter requires an id');
  same((await request(base, '/api/admin/activity?objectType=work&objectId=not-a-uuid', adminA)).status, 400, 'object filter validates the id');
  same((await request(base, '/api/admin/activity?objectType=tenant&objectId=' + works.privateA, adminA)).status, 400, 'unknown object type is ignored, not passed to SQL');
  const workActivity = (await request(base, `/api/admin/activity?objectType=work&objectId=${works.privateA}`, adminA)).data;
  check(workActivity.events.some(event => event.action === 'collection.item.add'), 'work filter finds collection membership changes');
  const bSeesA = (await request(base, `/api/admin/activity?objectType=collection&objectId=${cid}`, adminB)).data;
  same(bSeesA.events.length, 0, 'B cannot read A activity through an id');

  if (process.env.PLAYWRIGHT_MODULE) {
    const pw = await import(process.env.PLAYWRIGHT_MODULE);
    const chromium = pw.chromium || pw.default?.chromium;
    const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(String(error).slice(0, 200)));
    page.on('dialog', dialog => dialog.accept().catch(() => {}));
    try {
      await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
      const loginStatus = await page.evaluate(async ({ email, password }) => (await fetch('/api/login', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
      })).status, { email: 'admin-a@test', password: userPassword });
      same(loginStatus, 200, 'browser admin login');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 20_000 });

      // The panel is a page with its own address, not a dialog.
      check(await page.locator('#adminBtn').isVisible(), 'browser admin entry is visible');
      await page.locator('#adminBtn').click();
      await page.waitForSelector('#adminShell:not([hidden])');
      same(new URL(page.url()).pathname, '/admin', 'browser admin entry lands on /admin');
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Genel bakış');
      check((await page.locator('#adminContent').innerText()).includes('Genel bakış'), 'overview rendered');

      // Collections: empty title is refused, a real one is created and renamed.
      await page.locator('[data-admin-nav="/admin/collections"]').click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Koleksiyonlar');
      const createForm = page.locator('#adminContent form').first();
      await createForm.locator('input[name="title"]').fill(' ');
      await createForm.locator('button[type="submit"]').click();
      await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Koleksiyon adı gerekli'));
      await createForm.locator('input[name="title"]').fill('Browser Flow');
      await createForm.locator('button[type="submit"]').click();
      await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Koleksiyon oluşturuldu'));
      await page.waitForSelector('#adminContent a.adm-row-title', { hasText: 'Browser Flow' });
      await page.locator('#adminContent a.adm-row-title', { hasText: 'Browser Flow' }).click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Browser Flow');
      const collectionPath = new URL(page.url()).pathname;
      check(/^\/admin\/collections\/[0-9a-f-]{36}$/.test(collectionPath), 'collection detail has its own address: ' + collectionPath);

      // Add a work from the collection detail; the list and the access note update in place.
      const addForm = page.locator('#adminContent .adm-inline-form').last();
      await addForm.locator('select').selectOption({ label: 'Private A' });
      await addForm.locator('button').filter({ hasText: 'Ekle' }).click();
      await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Eser koleksiyona eklendi'));
      check((await page.locator('#adminContent').innerText()).includes('Private A'), 'work appears in the collection');
      check((await page.locator('#adminContent').innerText()).includes('Erişime etkisi'), 'collection detail shows the access effect');

      // Work detail tabs.
      await page.locator('#adminContent a', { hasText: 'Private A' }).first().click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Private A');
      same(await page.locator('.adm-tab').count(), 5, 'work detail has five tabs');
      await page.locator('.adm-tab', { hasText: 'Dosyalar' }).click();
      await page.waitForTimeout(200);
      check((await page.locator('#adminContent').innerText()).includes('Dosya bağlı'), 'file tab shows the linked PDF');
      check(!(await page.locator('#adminContent').innerText()).includes('EPUB'), 'file tab does not invent an EPUB asset');
      await page.locator('.adm-tab', { hasText: 'Koleksiyonlar' }).click();
      await page.waitForTimeout(200);
      check((await page.locator('#adminContent').innerText()).includes('Browser Flow'), 'work tab shows the collection membership');
      await page.locator('.adm-tab', { hasText: 'Erişim' }).click();
      await page.waitForTimeout(300);
      check((await page.locator('#adminContent').innerText()).includes('Bu eseri kapsayan grant yok'), 'access tab is honest when no grant covers the work');
      await page.locator('.adm-tab', { hasText: 'Erişim' }).click();
      const userSelect = page.locator('#adminContent select').first();
      await userSelect.selectOption({ label: 'Reader A · reader-a@test' });
      await page.locator('#adminContent button', { hasText: 'Teşhis et' }).click();
      await page.waitForSelector('.adm-verdict');
      check((await page.locator('.adm-verdict').innerText()).length > 0, 'diagnosis returns a verdict');
      check(/Açılabilir|eşleşen grant yok|Aktif grant yok/.test(await page.locator('.adm-verdict').innerText()), 'verdict uses the shared reason codes');

      // A deep link reload shows the same collection; back returns to the panel.
      await page.goto(base + collectionPath, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Browser Flow');
      check(true, 'reload of a collection address renders the same collection');
      await page.goBack();
      await page.waitForTimeout(500);

      // Activity page shows the writes just made.
      await page.locator('[data-admin-nav="/admin/audit"]').click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'İşlem geçmişi');
      await page.waitForTimeout(500);
      const auditText = await page.locator('#adminContent').innerText();
      check(auditText.includes('Koleksiyon oluşturuldu'), 'activity page shows the collection creation');
      check(auditText.includes('Eser koleksiyona eklendi'), 'activity page shows the item addition');

      // Users: list, detail, groups and a diagnosis.
      await page.locator('[data-admin-nav="/admin/users"]').click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Kullanıcılar, gruplar ve erişim');
      check((await page.locator('#adminContent').innerText()).includes('Reader A'), 'user list shows the tenant users');
      await page.locator('#adminContent a.adm-row-title', { hasText: 'Reader A' }).first().evaluate((node) => node.click());
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Reader A');
      check((await page.locator('#adminContent').innerText()).includes('Browser Group'), 'user detail shows group membership');
      check((await page.locator('#adminContent').innerText()).includes('Erişim teşhisi'), 'user detail carries the diagnosis section');
      await page.locator('#adminContent select').selectOption({ label: 'Private A' });
      await page.locator('#adminContent button', { hasText: 'Teşhis et' }).click();
      await page.waitForSelector('.adm-verdict');

      // Tenant isolation is visible: B's work and user never appear.
      await page.locator('[data-admin-nav="/admin/works"]').click();
      await page.waitForTimeout(400);
      const worksText = await page.locator('#adminContent').innerText();
      check(worksText.includes('Private A'), 'own work is listed');
      check(!worksText.includes('Private B'), 'another tenant work is not listed');
      check(!worksText.includes('Admin B'), 'another tenant user is not listed');

      // English in place, same address.
      const beforeLang = page.url();
      await page.locator('#adminLangToggle').click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Works');
      same(page.url(), beforeLang, 'language switch keeps the address');
      check((await page.locator('[data-admin-nav="/admin/collections"]').innerText()).includes('Collections'), 'navigation is translated');
      check(pageErrors.length === 0, 'browser page errors none: ' + pageErrors.join(' | '));
    } finally { await browser.close(); }
  }
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
}
try { await main(); }
finally { if (child) child.kill(); if (admin) await admin.end().catch(() => {}); await docker('stop', container).catch(() => {}); await docker('rm', '--force', container).catch(() => {}); if (tempDir) await rm(tempDir, { recursive: true, force: true }); }















