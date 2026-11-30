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

  if (process.env.PLAYWRIGHT_MODULE) {
    const pw = await import(process.env.PLAYWRIGHT_MODULE);
    const chromium = pw.chromium || pw.default?.chromium;
    const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(String(error).slice(0, 200)));
    try {
      await page.goto(base + '/?lang=tr', { waitUntil: 'domcontentloaded' });
      const loginStatus = await page.evaluate(async ({ email, password }) => (await fetch('/api/login', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
      })).status, { email: 'admin-a@test', password: userPassword });
      same(loginStatus, 200, 'browser admin login');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 20_000 });
      check(await page.locator('#adminWorkspaceBtn').isVisible(), 'browser workspace button');
      await page.locator('#adminWorkspaceBtn').click();
      await page.waitForSelector('#adminWorkspaceModal:not([hidden])');
      await page.waitForTimeout(500);
      await page.locator('[data-aw-new-title]').fill(' ');
      await page.locator('#awCollections form button[type=submit]').click();
      await page.waitForTimeout(500);
      check((await page.locator('#toast').innerText()).includes('Koleksiyon adı gerekli'), 'browser empty-create error');
      await page.locator('[data-aw-new-title]').fill('Browser Flow');
      await page.locator('#awCollections form button[type=submit]').click();
      await page.waitForTimeout(700);
      check(await page.locator('#awCollections .grant-row input').evaluateAll(inputs => inputs.some(input => input.value === 'Browser Flow')), 'browser collection created');
      const collectionRows = page.locator('#awCollections .grant-row');
      let collectionIndex = -1;
      for (let i = 0; i < await collectionRows.count(); i += 1) { if (await collectionRows.nth(i).locator('input').inputValue() === 'Browser Flow') { collectionIndex = i; break; } }
      check(collectionIndex >= 0, 'browser created collection row found');
      const collectionRow = collectionRows.nth(collectionIndex);
      await collectionRow.locator('input').fill('Browser Flow Renamed');
      await collectionRow.locator('button').filter({ hasText: 'Adı kaydet' }).click();
      await page.waitForTimeout(700);
      check(await page.locator('#awCollections .grant-row input').evaluateAll(inputs => inputs.some(input => input.value === 'Browser Flow Renamed')), 'browser collection renamed');
      await page.locator('[data-aw-tab="works"]').click();
      await page.waitForTimeout(200);
      const initialWorks = await page.locator('#awWorks').innerText();
      check(initialWorks.includes('PDF var · dosya bağlı'), 'browser PDF file state');
      check(initialWorks.includes('EPUB yok'), 'browser absent EPUB is not an error');
      check(!initialWorks.includes('açılabilir'), 'browser format does not claim openable');
      const workRow = page.locator('#awWorks .admin-table-row').filter({ hasText: 'Private A' });
      await workRow.locator('select').selectOption({ label: 'Browser Flow Renamed' });
      await workRow.locator('button').filter({ hasText: 'Koleksiyona ekle' }).click();
      await page.waitForTimeout(700);
      check((await page.locator('#awWorks').innerText()).includes('Browser Flow Renamed'), 'browser work added');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 20_000 });
      await page.locator('#adminWorkspaceBtn').click();
      await page.waitForSelector('#adminWorkspaceModal:not([hidden])');
      await page.locator('[data-aw-tab="works"]').click();
      await page.waitForTimeout(500);
      check(await page.locator('#awCollections .grant-row input').evaluateAll(inputs => inputs.some(input => input.value === 'Browser Flow Renamed')), 'browser collection survives reload');
      check((await page.locator('#awWorks .admin-table-row').filter({ hasText: 'Private A' }).innerText()).includes('Browser Flow Renamed'), 'browser membership survives reload');
      const workRow2 = page.locator('#awWorks .admin-table-row').filter({ hasText: 'Private A' });
      await workRow2.locator('select').selectOption({ label: 'Browser Flow Renamed' });
      await workRow2.locator('button').filter({ hasText: 'Koleksiyondan çıkar' }).click();
      await page.waitForTimeout(700);
      check((await page.locator('#awWorks').innerText()).includes('Private A'), 'browser work remains after remove');
      await page.locator('#closeAdminWorkspace').click();
      await page.locator('[data-lang-toggle]:visible').first().click();
      await page.waitForTimeout(1000);
      await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 20_000 });
      await page.locator('#adminWorkspaceBtn').click();
      await page.waitForSelector('#adminWorkspaceModal:not([hidden])');
      check((await page.locator('[data-aw-tab="collections"]').innerText()).includes('Collections'), 'browser EN tabs');
      check((await page.locator('[data-aw-tab="works"]').innerText()).includes('Works and formats'), 'browser EN works tab');
      await page.locator('[data-aw-tab="works"]').click();
      check((await page.locator('#awWorks').innerText()).includes('Private A'), 'browser work name unchanged in EN');
      await page.locator('#closeAdminWorkspace').click();
      await page.locator('[data-lang-toggle]:visible').first().click();
      await page.waitForTimeout(1000);
      await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 20_000 });
      check(pageErrors.length === 0, 'browser page errors none');
    } finally { await browser.close(); }
  }
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
}
try { await main(); }
finally { if (child) child.kill(); if (admin) await admin.end().catch(() => {}); await docker('stop', container).catch(() => {}); await docker('rm', '--force', container).catch(() => {}); if (tempDir) await rm(tempDir, { recursive: true, force: true }); }












