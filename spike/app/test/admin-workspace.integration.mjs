import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { copyServerFiles } from './helpers/server-files.mjs';
import { openAccountMenu } from './helpers/account-menu.mjs';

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
// The seed a section needs is only paid for by the section that needs it: the 5003-row bulk
// seed is the slow part of setup(), and a failed run should not wait for it to prove a point
// that has nothing to do with collection items. `COLLECTION_TEST_SECTION` picks the section;
// every section runs the shared checks that come before it.
const SECTION = process.env.COLLECTION_TEST_SECTION || 'all';
const section = (...names) => SECTION === 'all' || names.includes(SECTION);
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
// One file as multipart/form-data (the real upload path); csrf:false leaves the token out.
async function uploadFile(base, route, session, filePath, { csrf = true, fileName } = {}) {
  const form = new FormData();
  form.set('file', new Blob([await readFile(filePath)]), fileName || path.basename(filePath));
  const headers = {};
  if (session) { headers.cookie = session.cookie; if (csrf) headers['x-csrf-token'] = session.csrf; }
  const response = await fetch(base + route, { method: 'POST', headers, body: form, redirect: 'manual' });
  const text = await response.text(); let data; try { data = JSON.parse(text); } catch {}
  return { status: response.status, data, text };
}
async function login(base, email) {
  const r = await request(base, '/api/login', null, { method: 'POST', body: { email, password: userPassword } });
  assert.equal(r.status, 200, r.text);
  const csrf = r.cookies.find(c => c.startsWith('akademik_csrf='));
  return { cookie: r.cookies.join('; '), csrf: decodeURIComponent(csrf.slice('akademik_csrf='.length)) };
}
// Reused by every section: run a set of writes (or a query) with an audit trigger in place and
// remove it afterwards, whether the block passed or threw. The trigger name is per call, so two
// blocks can never collide, and the drop runs in `finally` - a failed assertion must not leave
// the trigger behind for the sections that follow.
const auditTriggers = new Set();
function auditTriggerName(label) {
  const name = `audit_events_fail_${label}_${randomUUID().slice(0, 8)}`;
  auditTriggers.add(name);
  return name;
}
async function withFailingAudit(label, run) {
  const name = auditTriggerName(label);
  await admin.query(`create or replace function ${name}() returns trigger language plpgsql as $$
    begin
      raise exception 'audit unavailable';
    end $$`);
  await admin.query(`create trigger ${name} before insert on audit_events
    for each row execute function ${name}()`);
  try {
    return await run();
  } finally {
    await admin.query(`drop trigger if exists ${name} on audit_events`);
    await admin.query(`drop function if exists ${name}()`);
    auditTriggers.delete(name);
  }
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
  // 025 defines app.libedge_tenant_by_ref, which canEditGlobalCatalogue (shared collections, global work edits) calls.
  await admin.query(await readFile(path.join(repoDir, 'db/migrations/025-libedge-tenant-provisioning.sql'), 'utf8'));
  await admin.query(await readFile(path.join(repoDir, 'db/migrations/032-translation-usage.sql'), 'utf8'));
  await admin.query(await readFile(path.join(repoDir, 'db/migrations/033-collection-lifecycle-activity.sql'), 'utf8'));
  await admin.query(await readFile(path.join(repoDir, 'db/migrations/034-translation-metrics.sql'), 'utf8'));
  const combinedColumns = (await admin.query("select column_name from information_schema.columns where table_name='translation_usage_daily' order by ordinal_position")).rows.map((row) => row.column_name);
  check(['failures', 'timeouts', 'latency_ms', 'samples'].every((name) => combinedColumns.includes(name)), '033 then 034 migration columns combined');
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
  const collections = { a: randomUUID(), b: randomUUID(), global: randomUUID(), full: randomUUID() };
  await admin.query(`insert into works(id,tenant_id,title,language,subjects) values ($1,null,'Global Work','en','{Science}'),($2,$3,'Private A','tr','{Medicine}'),($4,$5,'Private B','en','{Law}')`, [works.global, works.privateA, A, works.privateB, B]);
  await admin.query(`insert into editions(id,tenant_id,work_id,publisher) values ($1,null,$2,'Global Publisher'),($3,$4,$5,'A Publisher'),($6,$7,$8,'B Publisher')`, [editions.global, works.global, editions.privateA, A, works.privateA, editions.privateB, B, works.privateB]);
  await admin.query(`insert into assets(id,tenant_id,edition_id,format,storage_key,access_status) values ($1,null,$2,'pdf','test/global.pdf','open'),($3,$4,$5,'pdf','test/a.pdf','open'),($6,$7,$8,'epub','test/b.epub','open')`, [randomUUID(), editions.global, randomUUID(), A, editions.privateA, randomUUID(), B, editions.privateB]);
  await admin.query(`insert into collections(id,tenant_id,title,slug) values ($1,$2,'A Collection','a-collection'),($3,$4,'B Collection','b-collection'),($5,null,'Global Collection','global-collection'),($6,$2,'Full Collection','full-collection')`, [collections.a, A, collections.b, B, collections.global, collections.full]);
  if (section('limits', 'all')) {
    // 5003 rows: three past the 5000-item cap the server is expected to enforce. The works
    // carry each asset's storage_key on purpose, so a leaked 5xx body would have something
    // recognisable to leak; the items belong to tenant A's own collection.
    await admin.query(`insert into works(id,tenant_id,title,language)
      select gen_random_uuid(), $1, 'Bulk item ' || g, 'tr' from generate_series(1, 5003) g`, [A]);
    await admin.query(`insert into editions(id,tenant_id,work_id) select gen_random_uuid(), $1, id from works where tenant_id = $1 and title like 'Bulk item %'`, [A]);
    await admin.query(`insert into assets(id,tenant_id,edition_id,format,storage_key) select gen_random_uuid(), $1, ed.id, 'pdf', 'test/bulk-' || ed.work_id || '.pdf' from editions ed where ed.tenant_id = $1`, [A]);
    await admin.query(`insert into collection_items(collection_id,work_id,tenant_id,position)
      select $1, w.id, $2, 0 from works w where w.tenant_id = $2 and w.title like 'Bulk item %'`, [collections.full, A]);
  }
  await admin.query("insert into grants(tenant_id,subject_type,subject_id,scope_type,scope_id,source,status) values ($1,'user',$2,'collection',$3,'manual','active')", [A, users.readerA, collections.a]);
  const appPort = await freePort();
  child = spawn(process.execPath, ['server.mjs'], { cwd: sandbox, env: { ...process.env, DATABASE_URL: `postgres://akademik_app:${appPassword}@127.0.0.1:${port}/admin_ws`, PORT: String(appPort), DEMO_TENANT_ID: A, SESSION_SECRET: randomBytes(32).toString('hex') }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; for (const s of [child.stdout, child.stderr]) s.on('data', c => { log += c; });
  await eventually('app ready', async () => { assert.equal(child.exitCode, null, log); return (await fetch(`http://127.0.0.1:${appPort}/api/health`)).ok; }, 60_000);
  return { base: `http://127.0.0.1:${appPort}`, users, works, collections, log: () => log };
}
async function main() {
  const { base, users, works, collections, log } = await setup();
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
  // The shared collection is listed (read-only) so an administrator sees the collection the shared works belong to,
  // but it is not this institution's: its membership is changed only by a platform administrator on the catalogue pool.
  same(workspaceA.collections.find(c => c.id === collections.global)?.shared, true, 'A sees the global collection, marked shared');
  same(workspaceA.collections.find(c => c.id === collections.a)?.shared, false, 'and its own collection is not marked shared');
  same(workspaceA.scope.shared_collections_editable, false, 'an institution administrator may not change shared collections');
  same((await request(base, `/api/admin/collections/${collections.global}/items`, adminA, { method: 'POST', body: { workId: works.global } })).status, 409, 'A cannot add a work to the global collection');
  same((await request(base, `/api/admin/collections/${collections.global}/items/${works.global}`, adminA, { method: 'DELETE' })).status, 409, 'A cannot remove one from it');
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

  // Archive is reversible and does not delete works or grant rows.
  same((await request(base, `/api/admin/collections/${cid}/archive`, adminA, { method: 'POST', body: { archived: true } })).status, 200, 'archive collection');
  const archivedWorkspace = (await request(base, '/api/admin/workspace', adminA)).data.collections.find((row) => row.id === cid);
  check(Boolean(archivedWorkspace?.archived_at), 'workspace shows archived collection');
  same((await request(base, `/api/admin/collections/${cid}/archive`, adminA, { method: 'POST', body: { archived: false } })).status, 200, 'unarchive collection');
  same((await admin.query('select count(*)::int as n from works where id=$1', [works.privateA])).rows[0].n, 1, 'archive does not delete work');
  const cidArchivedGrant = (await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'Archived Grant Target' } })).data.id;
  await request(base, `/api/admin/collections/${cidArchivedGrant}/archive`, adminA, { method: 'POST', body: { archived: true } });
  const archivedGrant = await request(base, '/api/grants', adminA, {
    method: 'POST', body: { subjectType: 'tenant', scopeType: 'collection', scopeId: cidArchivedGrant },
  });
  same(archivedGrant.status, 409, 'archived collection cannot receive a new grant');

  // Permanent delete: empty/unreferenced only; server rechecks in a transaction.
  const cidEmpty = (await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'Empty Delete A' } })).data.id;
  same((await request(base, `/api/admin/collections/${cidEmpty}`, adminA, { method: 'DELETE' })).status, 200, 'delete empty unreferenced collection');
  same((await request(base, `/api/admin/collections/${cidEmpty}`, adminA, { method: 'DELETE' })).status, 404, 'deleted collection is gone');
  const cidNonEmpty = (await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'Non Empty A' } })).data.id;
  await request(base, `/api/admin/collections/${cidNonEmpty}/items`, adminA, { method: 'POST', body: { workId: works.privateA } });
  same((await request(base, `/api/admin/collections/${cidNonEmpty}`, adminA, { method: 'DELETE' })).status, 409, 'non-empty collection cannot be deleted');
  same((await admin.query('select count(*)::int as n from works where id=$1', [works.privateA])).rows[0].n, 1, 'delete refusal does not delete work');
  const cidGranted = (await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'Granted A' } })).data.id;
  await admin.query("insert into grants (tenant_id,subject_type,subject_id,scope_type,scope_id,source,status) values ($1,'tenant',$1,'collection',$2,'manual','active')", [A, cidGranted]);
  same((await request(base, `/api/admin/collections/${cidGranted}`, adminA, { method: 'DELETE' })).status, 409, 'grant-referenced collection cannot be deleted');

  // Activity filters and keyset pagination: no overlap between the two pages.
  const firstPage = (await request(base, '/api/admin/activity?limit=1&action=collection.', adminA)).data;
  check(firstPage.events.length === 1 && Boolean(firstPage.nextCursor), 'activity first page has cursor');
  const secondPage = (await request(base, `/api/admin/activity?limit=1&action=collection.&cursor=${encodeURIComponent(firstPage.nextCursor)}`, adminA)).data;
  check(secondPage.events.length === 1, 'activity second page');
  check(String(firstPage.events[0].id) !== String(secondPage.events[0].id), 'keyset pages do not repeat rows');
  const filtered = (await request(base, '/api/admin/activity?limit=5&action=collection.archive', adminA)).data.events;
  check(filtered.every((row) => row.action.startsWith('collection.archive')), 'activity action filter');
  same((await request(base, `/api/admin/activity?from=not-a-date`, adminA)).status, 400, 'invalid date filter rejected');
  same((await request(base, `/api/admin/activity?actorId=not-a-uuid`, adminA)).status, 400, 'invalid actor filter rejected');

  // --- package 3a: on-demand file check, tenant isolation, scope=changes, audit old/new values ---
  const assetOf = async (workId) => (await admin.query('select a.id from assets a join editions e on e.id = a.edition_id where e.work_id = $1', [workId])).rows[0].id;
  const assetA = await assetOf(works.privateA);
  const assetB = await assetOf(works.privateB);
  const assetGlobal = await assetOf(works.global);
  const checkPath = (id) => `/api/admin/assets/${id}/check`;
  const missingA = await request(base, checkPath(assetA), adminA, { method: 'POST' });
  same([missingA.status, missingA.data?.status], [200, 'missing'], 'own asset whose file is not in storage is reported as missing');
  check(!JSON.stringify(missingA.data).includes('test/a.pdf'), 'the storage key is not in the check answer');
  await mkdir(path.join(tempDir, 'app', 'public', 'test'), { recursive: true });
  await writeFile(path.join(tempDir, 'app', 'public', 'test', 'a.pdf'), 'x'.repeat(1234));
  const presentA = await request(base, checkPath(assetA), adminA, { method: 'POST' });
  same([presentA.status, presentA.data?.status, presentA.data?.size], [200, 'ok', 1234], 'own asset whose file exists is found, with its size');
  same((await request(base, checkPath(assetB), adminA, { method: 'POST' })).status, 404, 'tenant A cannot check tenant B\'s file');
  same((await request(base, checkPath(assetA), adminB, { method: 'POST' })).status, 404, 'tenant B cannot check tenant A\'s file');
  same((await request(base, checkPath(assetGlobal), adminA, { method: 'POST' })).status, 200, 'a shared-catalogue file can be checked');
  same((await request(base, checkPath(assetA), librarianA, { method: 'POST' })).status, 200, 'a librarian can check');
  same((await request(base, checkPath(assetA), readerA, { method: 'POST' })).status, 403, 'a reader cannot check');
  same((await request(base, checkPath(assetA), adminA, { method: 'POST', csrf: false })).status, 403, 'the check needs the CSRF token');

  await admin.query("insert into audit_events (tenant_id, actor_id, action, object_type, object_id, payload) values ($1, $2, 'book.view', 'work', $3, '{}'::jsonb), ($1, $2, 'book.download', 'work', $3, '{}'::jsonb)", [A, users.readerA, works.privateA]);
  const everything = (await request(base, '/api/admin/activity?limit=50', adminA)).data.events;
  check(everything.some((row) => row.action === 'book.view') && everything.some((row) => row.action === 'book.download'), 'without scope the reading events are listed');
  const changesOnly = await request(base, '/api/admin/activity?limit=50&scope=changes', adminA);
  same(changesOnly.status, 200, 'scope=changes is accepted');
  check(changesOnly.data.events.length > 0 && changesOnly.data.events.every((row) => row.action !== 'book.view' && row.action !== 'book.download'), 'scope=changes leaves reading events out');
  same((await request(base, '/api/admin/activity?scope=bogus', adminA)).status, 400, 'an unknown scope is rejected');

  const edited = await request(base, `/api/books/${works.privateA}`, adminA, { method: 'PATCH', body: { title: 'Private A renamed', language: 'EN', password: 'must-not-be-logged' } });
  same(edited.status, 200, 'a tenant work can be edited');
  const editEvent = (await admin.query("select payload from audit_events where tenant_id = $1 and action = 'work.update' and object_id = $2 order by id desc limit 1", [A, works.privateA])).rows[0];
  check(editEvent, 'an edit of a tenant\'s own work is now recorded');
  same(editEvent.payload.changes.title, { from: 'Private A', to: 'Private A renamed' }, 'the record carries the old and new title');
  same(editEvent.payload.changes.language, { from: 'tr', to: 'en' }, 'and the old and new language');
  check(!JSON.stringify(editEvent.payload).includes('must-not-be-logged'), 'fields outside the catalogue form are not copied into the record');
  const unchanged = (await admin.query("select count(*)::int as n from audit_events where tenant_id = $1 and action = 'work.update' and object_id = $2", [A, works.privateA])).rows[0].n;
  await request(base, `/api/books/${works.privateA}`, adminA, { method: 'PATCH', body: { title: 'Private A renamed' } });
  same((await admin.query("select count(*)::int as n from audit_events where tenant_id = $1 and action = 'work.update' and object_id = $2", [A, works.privateA])).rows[0].n, unchanged, 'saving the same values again writes no record');

  // --- package 3b: add a file to an existing work ---
  const fixtures = { epub: path.join(appDir, 'public/seed/sample.epub'), pdf: path.join(appDir, 'public/seed/sample.pdf'),
    epub2: path.join(appDir, 'public/demo/earth-at-night.epub'), pdf2: path.join(appDir, 'public/demo/earth-as-art.pdf') };
  const uploadsDir = path.join(tempDir, 'app', 'public', 'uploads');
  const uploadedFiles = async () => (await readdir(uploadsDir)).length;
  const addPath = (id) => `/api/admin/works/${id}/assets`;
  const assetRows = async (workId) => (await admin.query('select a.id, a.format, a.edition_id, a.access_status, a.allow_copy, a.allow_download, a.allow_print, a.watermark, a.storage_key from assets a join editions e on e.id = a.edition_id where e.work_id = $1 order by a.created_at', [workId])).rows;
  const addAudit = async (workId) => (await admin.query("select payload from audit_events where action = 'work.asset.add' and object_id = $1 order by id", [workId])).rows;

  // a work of its own for these checks (so the other sections' fixtures stay as they were), with a restricted PDF:
  // the file added to it must not open it up
  const targetWork = randomUUID(); const targetEdition = randomUUID();
  await admin.query("insert into works(id, tenant_id, title, language) values ($1, $2, 'Add Target', 'tr')", [targetWork, A]);
  await admin.query("insert into editions(id, tenant_id, work_id, publisher) values ($1, $2, $3, 'Target Publisher')", [targetEdition, A, targetWork]);
  await admin.query("insert into assets(id, tenant_id, edition_id, format, storage_key, access_status, allow_download, allow_copy, watermark) values ($1, $2, $3, 'pdf', 'test/target.pdf', 'restricted', false, false, false)", [randomUUID(), A, targetEdition]);
  const filesBefore = await uploadedFiles();
  const added = await uploadFile(base, addPath(targetWork), adminA, fixtures.epub);
  same(added.status, 201, 'an EPUB can be added to a work that has a PDF: ' + added.text);
  same(added.data.format, 'epub', 'the answer names the format');
  check(!JSON.stringify(added.data).includes('uploads/'), 'the answer does not contain the storage key');
  const rowsA = await assetRows(targetWork);
  same(rowsA.map((row) => row.format).sort(), ['epub', 'pdf'], 'the work now has both formats');
  const newAsset = rowsA.find((row) => row.format === 'epub');
  same(newAsset.edition_id, targetEdition, 'it joined the work\'s existing edition');
  same([newAsset.access_status, newAsset.allow_download, newAsset.allow_copy, newAsset.watermark], ['restricted', false, false, false], 'it took over the access settings of the existing file');
  same(await uploadedFiles(), filesBefore + 1, 'one file was stored');
  const addEvents = await addAudit(targetWork);
  same(addEvents.length, 1, 'exactly one audit record');
  same([addEvents[0].payload.format, addEvents[0].payload.asset_id, addEvents[0].payload.inherited_access], ['epub', newAsset.id, true], 'the record names the format, the new file and that access was inherited');
  check(!JSON.stringify(addEvents[0].payload).includes('uploads/'), 'the record does not contain the storage key');
  const checkNew = await request(base, checkPath(newAsset.id), adminA, { method: 'POST' });
  same([checkNew.status, checkNew.data?.status], [200, 'ok'], 'the new file is really in storage (file check)');

  // refusals: nothing stored, nothing written
  const rowCount = async () => (await admin.query('select count(*)::int as n from assets')).rows[0].n;
  const eventCount = async () => (await admin.query("select count(*)::int as n from audit_events where action = 'work.asset.add'")).rows[0].n;
  const snapshot = async () => [await rowCount(), await eventCount(), await uploadedFiles()];
  const before3b = await snapshot();
  const sameFormat = await uploadFile(base, addPath(targetWork), adminA, fixtures.epub2);
  same([sameFormat.status, sameFormat.data?.error], [409, 'format_exists'], 'a second EPUB on the same work is refused');
  const pdfAgain = await uploadFile(base, addPath(targetWork), adminA, fixtures.pdf2);
  same([pdfAgain.status, pdfAgain.data?.error], [409, 'format_exists'], 'a second PDF on the same work is refused');
  const sharedWork = await uploadFile(base, addPath(works.global), adminA, fixtures.epub2);
  same([sharedWork.status, sharedWork.data?.error], [409, 'shared_record'], 'a shared-catalogue work cannot be changed from here');
  same((await uploadFile(base, addPath(works.privateB), adminA, fixtures.epub2)).status, 404, 'tenant A cannot add to tenant B\'s work');
  same((await uploadFile(base, addPath(works.privateA), adminB, fixtures.pdf2)).status, 404, 'tenant B cannot add to tenant A\'s work');
  same((await uploadFile(base, addPath(randomUUID()), adminA, fixtures.pdf2)).status, 404, 'an unknown work is a 404');
  same((await uploadFile(base, addPath('not-a-uuid'), adminA, fixtures.pdf2)).status, 400, 'a malformed id is a 400');
  same((await uploadFile(base, addPath(works.privateA), readerA, fixtures.pdf2)).status, 403, 'a reader cannot add files');
  same((await uploadFile(base, addPath(works.privateA), adminA, fixtures.pdf2, { csrf: false })).status, 403, 'adding a file needs the CSRF token');
  const notAFile = path.join(tempDir, 'not-a-book.pdf'); await writeFile(notAFile, 'this is plain text, not a PDF');
  same((await uploadFile(base, addPath(works.privateA), adminA, notAFile)).status, 400, 'a file that is not a PDF/EPUB is refused');
  same(await snapshot(), before3b, 'none of the refusals stored a file or wrote a record');

  // a work without an edition: one is created; a repeated file (same bytes) is reported, not duplicated
  const bareWork = randomUUID();
  await admin.query("insert into works(id, tenant_id, title, language) values ($1, $2, 'Bare Work', 'tr')", [bareWork, A]);
  const bare = await uploadFile(base, addPath(bareWork), adminA, fixtures.pdf2);
  same(bare.status, 201, 'a work without any file gets its first one: ' + bare.text);
  const bareRows = await assetRows(bareWork);
  same([bareRows.length, bareRows[0].access_status, bareRows[0].allow_download], [1, 'open', true], 'the first file has the default (open) access');
  same((await admin.query('select count(*)::int as n from editions where work_id = $1', [bareWork])).rows[0].n, 1, 'one edition was created');
  const secondBare = randomUUID();
  await admin.query("insert into works(id, tenant_id, title, language) values ($1, $2, 'Bare Work 2', 'tr')", [secondBare, A]);
  const sameBytes = await uploadFile(base, addPath(secondBare), adminA, fixtures.pdf2);
  same([sameBytes.status, sameBytes.data?.error], [409, 'already uploaded'], 'the same bytes are reported as already uploaded');
  same((await assetRows(secondBare)).length, 0, 'and nothing was stored for it');

  // the audit record and the file are one unit: no audit, no file
  const guarded = randomUUID();
  await admin.query("insert into works(id, tenant_id, title, language) values ($1, $2, 'Guarded Work', 'tr')", [guarded, A]);
  const beforeFail = await snapshot();
  const failedAdd = await withFailingAudit('addasset', () => uploadFile(base, addPath(guarded), adminA, fixtures.epub2));
  same(failedAdd.status, 500, 'a failed audit turns the add into a 500');
  same(await snapshot(), beforeFail, 'a failed audit rolled the file and the record back');
  same((await admin.query('select count(*)::int as n from editions where work_id = $1', [guarded])).rows[0].n, 0, 'and the edition that would have been created');
  const retried = await uploadFile(base, addPath(guarded), adminA, fixtures.epub2);
  same(retried.status, 201, 'the same add succeeds once the audit can be written');
  // leave the other sections' data as it was (this also frees the test files' checksums for the blocks below)
  await admin.query('delete from works where id = any($1::uuid[])', [[targetWork, bareWork, secondBare, guarded]]);
  const retriedWork = (await admin.query("select id from works where id = any($1::uuid[]) limit 1", [[guarded]])).rows[0];
  check(!retriedWork, 'test works are removed again (their files\' checksums are free for the next checks)');

  // works that carry several editions (imported catalogues keep one edition per file): the checks look at ALL of them,
  // not only the first edition
  const mkEdition = async (workId, tenant) => { const id = randomUUID(); await admin.query('insert into editions(id, tenant_id, work_id) values ($1, $2, $3)', [id, tenant, workId]); return id; };
  const mkAsset = (editionId, tenant, format, key, access = 'open', open = true) => admin.query(
    'insert into assets(id, tenant_id, edition_id, format, storage_key, access_status, allow_copy, allow_download, allow_print) values ($1, $2, $3, $4, $5, $6, $7, $7, $7)',
    [randomUUID(), tenant, editionId, format, key, access, open]);

  // (1) the first edition is empty, the PDF (restricted) sits in the second edition
  const multiA = randomUUID();
  await admin.query("insert into works(id, tenant_id, title, language) values ($1, $2, 'Multi Edition A', 'tr')", [multiA, A]);
  const multiA1 = await mkEdition(multiA, A);
  const multiA2 = await mkEdition(multiA, A);
  await mkAsset(multiA2, A, 'pdf', 'test/multi-a.pdf', 'restricted', false);
  const multiBefore = await snapshot();
  const pdfElsewhere = await uploadFile(base, addPath(multiA), adminA, fixtures.pdf2);
  same([pdfElsewhere.status, pdfElsewhere.data?.error], [409, 'format_exists'], 'a PDF is refused when ANOTHER edition of the work already has one');
  same(await snapshot(), multiBefore, 'and nothing was stored for that refusal');
  const epubMulti = await uploadFile(base, addPath(multiA), adminA, fixtures.epub);
  same(epubMulti.status, 201, 'an EPUB can be added: ' + epubMulti.text);
  const multiRowsA = await assetRows(multiA);
  const epubRowA = multiRowsA.find((row) => row.format === 'epub');
  same([epubRowA.access_status, epubRowA.allow_download, epubRowA.allow_copy, epubRowA.allow_print], ['restricted', false, false, false],
    'it took over the restriction of the PDF that sits in the SECOND edition (it is not opened by default)');
  same(epubRowA.edition_id, multiA1, 'it joined the first edition');

  // (2) two PDFs in two editions, one open, one restricted: the stricter one wins, whichever edition comes first
  const multiB = randomUUID();
  await admin.query("insert into works(id, tenant_id, title, language) values ($1, $2, 'Multi Edition B', 'tr')", [multiB, A]);
  const multiB1 = await mkEdition(multiB, A);
  const multiB2 = await mkEdition(multiB, A);
  await mkAsset(multiB1, A, 'pdf', 'test/multi-b1.pdf', 'open', true);
  await mkAsset(multiB2, A, 'pdf', 'test/multi-b2.pdf', 'restricted', false);
  const epubMultiB = await uploadFile(base, addPath(multiB), adminA, fixtures.epub2);
  same(epubMultiB.status, 201, 'an EPUB can be added to a work with two PDFs: ' + epubMultiB.text);
  const epubRowB = (await assetRows(multiB)).find((row) => row.format === 'epub');
  same([epubRowB.access_status, epubRowB.allow_download, epubRowB.allow_copy], ['restricted', false, false], 'the most restrictive of the existing files wins');

  // (3) the file is indexed under the institution that owns the work, not under the server's default tenant
  const indexedWork = randomUUID();
  await admin.query("insert into works(id, tenant_id, title, language) values ($1, $2, 'Indexed Work B', 'en')", [indexedWork, B]);
  const indexedAdd = await uploadFile(base, addPath(indexedWork), adminB, fixtures.pdf);
  same(indexedAdd.status, 201, 'tenant B can add a file to its own work: ' + indexedAdd.text);
  let pageTenants = [];
  for (let attempt = 0; attempt < 60 && !pageTenants.length; attempt += 1) {
    pageTenants = (await admin.query('select distinct tenant_id from asset_pages where asset_id = $1', [indexedAdd.data.asset_id])).rows.map((row) => row.tenant_id);
    if (!pageTenants.length) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  same(pageTenants, [B], 'the page index of the new file belongs to tenant B (the work\'s institution)');
  await admin.query('delete from works where id = any($1::uuid[])', [[multiA, multiB, indexedWork]]);

  // (4) a brand-new work uploaded by tenant B (POST /api/upload) is indexed under tenant B as well
  const newUpload = await uploadFile(base, '/api/upload', adminB, fixtures.pdf);
  same(newUpload.status, 201, 'tenant B can upload a new work: ' + newUpload.text);
  let uploadTenants = [];
  for (let attempt = 0; attempt < 60 && !uploadTenants.length; attempt += 1) {
    uploadTenants = (await admin.query('select distinct tenant_id from asset_pages where asset_id = $1', [newUpload.data.asset_id])).rows.map((row) => row.tenant_id);
    if (!uploadTenants.length) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  same(uploadTenants, [B], 'the page index of a newly uploaded work belongs to tenant B');
  await admin.query('delete from works where id = $1', [newUpload.data.id]);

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
  // Every 4xx here has to leave the database untouched, so the assertions after each block
  // read the rows back rather than trusting the status code alone.
  if (section('scope', 'all')) {
    same((await request(base, `/api/admin/collections/${collections.a}`, adminA, { method: 'PATCH', body: { title: 'No Csrf' }, csrf: false })).status, 403, 'PATCH without CSRF is rejected');
    same((await request(base, `/api/admin/collections/${collections.a}/items`, adminA, { method: 'POST', body: { workId: works.privateA }, csrf: false })).status, 403, 'item add without CSRF is rejected');
    same((await request(base, `/api/admin/collections/${collections.a}/items/${works.privateA}`, adminA, { method: 'DELETE', csrf: false })).status, 403, 'item remove without CSRF is rejected');
    same((await admin.query('select title from collections where id=$1', [collections.a])).rows[0].title, 'A Collection', 'CSRF-less PATCH changed nothing');
    // Tenant leakage: B's collection is invisible to A on every write route, and the answer is
    // 404 (not 403) so the existence of B's rows is not confirmed either way.
    same((await request(base, `/api/admin/collections/${collections.b}`, adminA, { method: 'PATCH', body: { title: 'Hijack B' } })).status, 404, 'A cannot PATCH B collection');
    same((await request(base, `/api/admin/collections/${collections.b}/items`, adminA, { method: 'POST', body: { workId: works.global } })).status, 404, 'A cannot add an item to B collection');
    same((await request(base, `/api/admin/collections/${collections.b}/items/${works.privateB}`, adminA, { method: 'DELETE' })).status, 404, 'A cannot remove an item from B collection');
    same((await admin.query('select title from collections where id=$1', [collections.b])).rows[0].title, 'B Collection', 'B collection untouched by A');
    same((await admin.query('select count(*)::int n from collection_items where collection_id=$1', [collections.b])).rows[0].n, 0, 'B collection still has no items');
    // A global collection is not A's to edit either: it is listed (read-only), and changing it is refused with 409 shared_record.
    same((await request(base, `/api/admin/collections/${collections.global}/items`, adminA, { method: 'POST', body: { workId: works.global } })).status, 409, 'A cannot add an item to a global collection');
    same((await request(base, `/api/admin/collections/${collections.global}/items/${works.global}`, adminA, { method: 'DELETE' })).status, 409, 'A cannot remove an item from a global collection');
    same((await admin.query('select count(*)::int n from collection_items where collection_id=$1', [collections.global])).rows[0].n, 0, 'global collection still has no items');
    // The reader role writes nothing, on every write route.
    same((await request(base, '/api/admin/collections', readerA, { method: 'POST', body: { title: 'Reader Made This' } })).status, 403, 'reader cannot create');
    same((await request(base, `/api/admin/collections/${collections.a}`, readerA, { method: 'PATCH', body: { title: 'Reader Renamed' } })).status, 403, 'reader cannot rename');
    same((await request(base, `/api/admin/collections/${collections.a}/items`, readerA, { method: 'POST', body: { workId: works.privateA } })).status, 403, 'reader cannot add an item');
    same((await request(base, `/api/admin/collections/${collections.a}/items/${works.privateA}`, readerA, { method: 'DELETE' })).status, 403, 'reader cannot remove an item');
    same((await admin.query("select count(*)::int n from collections where title='Reader Made This'")).rows[0].n, 0, 'reader created nothing');
    // Anonymous writes never reach the handler at all.
    same((await request(base, '/api/admin/collections', null, { method: 'POST', body: { title: 'Anon' } })).status, 401, 'anonymous create is 401');
    same((await request(base, `/api/admin/collections/${collections.a}`, null, { method: 'PATCH', body: { title: 'Anon' } })).status, 401, 'anonymous PATCH is 401');
    same((await request(base, `/api/admin/collections/${collections.a}/items`, null, { method: 'POST', body: { workId: works.privateA } })).status, 401, 'anonymous item add is 401');
    same((await request(base, `/api/admin/collections/${collections.a}/items/${works.privateA}`, null, { method: 'DELETE' })).status, 401, 'anonymous item remove is 401');
    same((await admin.query('select title from collections where id=$1', [collections.a])).rows[0].title, 'A Collection', 'nothing renamed by an anonymous request');
  }
  // Row/user counts over every tenant: the 5xx attempts below have to leave them unchanged.
  const totalRows = async () => (await admin.query(`select (select count(*)::int from collections) c,
    (select count(*)::int from collection_items) i, (select count(*)::int from audit_events) a`)).rows[0];

  if (section('limits', 'all')) {
    // Server-side input limits. 200 title characters and 2000 description characters pass;
    // one more than that is a 400 that names the limit and changes nothing.
    const longestTitle = 'T'.repeat(200);
    const longestDescription = 'D'.repeat(2000);
    const atLimit = await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: longestTitle, description: longestDescription } });
    same(atLimit.status, 201, 'title 200 + description 2000 are accepted');
    same(atLimit.data.title.length, 200, 'title stored at the limit');
    same(atLimit.data.description.length, 2000, 'description stored at the limit');
    const tooLongTitle = await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'T'.repeat(201) } });
    same(tooLongTitle.status, 400, 'title 201 is 400');
    check(/title too long/i.test(String(tooLongTitle.data?.error)), 'title 201 says why');
    const tooLongDescription = await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'Limit Description', description: 'D'.repeat(2001) } });
    same(tooLongDescription.status, 400, 'description 2001 is 400');
    check(/description too long/i.test(String(tooLongDescription.data?.error)), 'description 2001 says why');
    same((await request(base, `/api/admin/collections/${cid}`, adminA, { method: 'PATCH', body: { title: 'X'.repeat(201) } })).status, 400, 'rename past the title limit is 400');
    same((await admin.query('select title from collections where id=$1', [cid])).rows[0].title, 'Renamed A', 'a rejected rename changed nothing');
    same((await admin.query("select count(*)::int n from collections where title='Limit Description'")).rows[0].n, 0, 'a rejected create wrote nothing');
    // The item cap: the collection seeded with 5003 rows refuses a new member with 409, and a
    // member it already holds is still a no-op 201 (idempotent add), not a 409.
    const fullItems = (await admin.query('select count(*)::int n from collection_items where collection_id=$1', [collections.full])).rows[0].n;
    check(fullItems > 5000, `seed is over the cap (${fullItems})`);
    same((await request(base, `/api/admin/collections/${collections.full}/items`, adminA, { method: 'POST', body: { workId: works.privateA } })).status, 409, 'item cap is 409');
    same((await admin.query('select count(*)::int n from collection_items where collection_id=$1', [collections.full])).rows[0].n, fullItems, 'a capped add wrote nothing');
    const memberWork = (await admin.query('select work_id from collection_items where collection_id=$1 limit 1', [collections.full])).rows[0].work_id;
    same((await request(base, `/api/admin/collections/${collections.full}/items`, adminA, { method: 'POST', body: { workId: memberWork } })).status, 201, 're-adding an existing member is still 201');
    same((await admin.query('select count(*)::int n from collection_items where collection_id=$1', [collections.full])).rows[0].n, fullItems, 're-adding a member added nothing');
  }

  if (section('failure', 'all')) {
    // F1: the mutation and its audit row are one transaction. The audit write is made to fail
    // inside the database (a BEFORE INSERT trigger on audit_events that raises), so the server
    // runs unmodified production code: a mutation that survived the failure would be a
    // mutation with no trail.
    const auditRowsFor = async (action, objectId) => (await admin.query('select count(*)::int n from audit_events where action=$1 and object_id=$2', [action, objectId])).rows[0].n;
    const createFailed = await withFailingAudit('create', () => request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'Atomic Create' } }));
    same(createFailed.status, 500, 'a failed audit turns the create into a 500');
    same(createFailed.data, { error: 'internal error' }, 'the 500 body is the fixed message');
    same((await admin.query("select count(*)::int n from collections where title='Atomic Create'")).rows[0].n, 0, 'a failed audit rolled the created collection back');
    const atomicCollection = await request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'Atomic Survivor' } });
    same(atomicCollection.status, 201, 'the same create succeeds once the audit can be written');
    same(await auditRowsFor('collection.create', atomicCollection.data.id), 1, 'the succeeded create has its audit row');
    const renameFailed = await withFailingAudit('rename', () => request(base, `/api/admin/collections/${collections.a}`, adminA, { method: 'PATCH', body: { title: 'Rename Rolled Back' } }));
    same(renameFailed.status, 500, 'a failed audit turns the rename into a 500');
    same((await admin.query('select title from collections where id=$1', [collections.a])).rows[0].title, 'A Collection', 'a failed audit rolled the rename back');
    const addFailed = await withFailingAudit('add', () => request(base, `/api/admin/collections/${atomicCollection.data.id}/items`, adminA, { method: 'POST', body: { workId: works.privateA } }));
    same(addFailed.status, 500, 'a failed audit turns the item add into a 500');
    same((await admin.query('select count(*)::int n from collection_items where collection_id=$1', [atomicCollection.data.id])).rows[0].n, 0, 'a failed audit rolled the item add back');
    const addBack = await request(base, `/api/admin/collections/${atomicCollection.data.id}/items`, adminA, { method: 'POST', body: { workId: works.privateA } });
    same(addBack.status, 201, 'the item add succeeds once the audit can be written');
    same(await auditRowsFor('collection.item.add', atomicCollection.data.id), 1, 'the succeeded add has exactly one audit row');
    const removeFailed = await withFailingAudit('remove', () => request(base, `/api/admin/collections/${atomicCollection.data.id}/items/${works.privateA}`, adminA, { method: 'DELETE' }));
    same(removeFailed.status, 500, 'a failed audit turns the item remove into a 500');
    same((await admin.query('select count(*)::int n from collection_items where collection_id=$1', [atomicCollection.data.id])).rows[0].n, 1, 'a failed audit rolled the item remove back');
    same((await admin.query("select count(*)::int n from pg_trigger where tgname like 'audit_events_fail_%' and not tgisinternal")).rows[0].n, 0, 'the audit trigger is gone after the rollback blocks');

    // An unexpected failure must not hand the client the driver's message: the request carries
    // a string that would be recognisable if the body were the raw message, and the row counts
    // prove the failed request wrote nothing on any table.
    const beforeLeak = await totalRows();
    const leak = await withFailingAudit('leak', () => request(base, '/api/admin/collections', adminA, { method: 'POST', body: { title: 'Leak Probe', description: 'test/global.pdf' } }));
    same(leak.status, 500, 'an unexpected failure is a 500');
    same(leak.data, { error: 'internal error' }, 'an unexpected failure has a fixed body');
    check(!/duplicate|constraint|audit_events|relation|select|insert|storage_key|test\/global/i.test(leak.text), `the 500 body leaked detail: ${leak.text}`);
    same(await totalRows(), beforeLeak, 'the 500 wrote nothing');
    check(/\[admin-collections\] POST \/api\/admin\/collections failed/.test(log()), 'the detail went to the server log');
  }
  if (process.env.PLAYWRIGHT_MODULE) {
    // The admin workspace is a full page with its own address since the panel release; the
    // dialog this block used to drive (#adminWorkspaceBtn / #adminWorkspaceModal) no longer
    // exists, so the browser part walks the collections page instead. The API assertions
    // above are unchanged.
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
      await openAccountMenu(page);
      check(await page.locator('#adminBtn').isVisible(), 'browser admin entry is visible');
      await page.locator('#adminBtn').click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Genel bakış');
      same(new URL(page.url()).pathname, '/admin', 'browser admin entry lands on /admin');
      await page.locator('[data-admin-nav="/admin/collections"]').click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Koleksiyonlar');
      await page.locator('#adminNewCollection').click();
      const createForm = page.locator('#adminContent form').first();
      await createForm.locator('input[name="title"]').fill(' ');
      await createForm.locator('button[type="submit"]').click();
      await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Koleksiyon adı gerekli'));
      check(true, 'browser empty-create error');
      await createForm.locator('input[name="title"]').fill('Browser Flow');
      await createForm.locator('button[type="submit"]').click();
      await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Koleksiyon oluşturuldu'), null, { timeout: 20_000 });
      await page.waitForSelector('#adminContent a.adm-row-title', { hasText: 'Browser Flow' });
      check(true, 'browser collection created');
      // The address opens the collection itself: a reload keeps the screen and the title.
      await page.locator('#adminContent a.adm-row-title', { hasText: 'Browser Flow' }).click();
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Browser Flow');
      const collectionPath = new URL(page.url()).pathname;
      check(/^\/admin\/collections\/[0-9a-f-]{36}$/.test(collectionPath), 'browser collection detail has its own address: ' + collectionPath);
      await page.goto(base + collectionPath, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Browser Flow', null, { timeout: 20_000 });
      check(true, 'browser collection survives reload');
      // Add a work from this collection's own page: the candidate list is the server's, and the
      // membership has to come back from a fresh load rather than from the form that submitted it.
      const added = await request(base, `/api/admin/collections/${collectionPath.split('/').pop()}/items`, adminA, { method: 'POST', body: { workId: works.privateA } });
      same(added.status, 201, 'a work is added to the collection the panel created');
      await page.goto(base + collectionPath, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Browser Flow', null, { timeout: 20_000 });
      check((await page.locator('#adminContent').innerText()).includes('Private A'), 'browser collection shows its member work');
      check(pageErrors.length === 0, 'browser page errors none: ' + pageErrors.join(' | '));
    } finally { await browser.close(); }
  }
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
}
try { await main(); }
finally { if (child) child.kill(); if (admin) { for (const name of auditTriggers) { await admin.query(`drop trigger if exists ${name} on audit_events`).catch(() => {}); await admin.query(`drop function if exists ${name}()`).catch(() => {}); } await admin.end().catch(() => {}); } await docker('stop', container).catch(() => {}); await docker('rm', '--force', container).catch(() => {}); if (tempDir) await rm(tempDir, { recursive: true, force: true }); }
