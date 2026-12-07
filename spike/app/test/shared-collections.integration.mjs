import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

import { addSharedCollectionWork, collectionIsShared, removeSharedCollectionWork } from '../catalog-collections.mjs';

// Membership of the shared (global) collections, against a real PostgreSQL 16 with the shipped schema
// and migrations 021, 022, 024, 025 - so the row-level-security policies under test are the real ones.
//
// What this proves, and a mock could not:
//  - the catalogue role can add and remove a shared work in a shared collection, and the institutions
//    (the app role) see the result;
//  - the app role cannot do it itself (that is why the catalogue role is used at all);
//  - a work owned by one institution cannot be put into a shared collection, a withdrawn work cannot,
//    and a tenant collection is not reachable through this path in either direction;
//  - the item cap holds when two additions race.
//
// Docker (default):          node test/shared-collections.integration.mjs
// An existing server instead: TEST_PG_ADMIN_URL=postgres://user@host:port/postgres node test/shared-collections.integration.mjs
//   (it creates and drops its own database there; the cluster-level roles akademik_app and
//   akademik_catalog are created if missing and get a new password, so use a throwaway cluster).

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const dbDir = path.join(path.resolve(appDir, '../..'), 'db');
const pg = createRequire(path.join(appDir, 'package.json'))('pg');

const adminPassword = randomBytes(18).toString('hex');
const appPassword = randomBytes(18).toString('hex');
const catalogPassword = randomBytes(18).toString('hex');
const container = `libread-shared-collections-${randomUUID()}`;
const external = process.env.TEST_PG_ADMIN_URL || '';
let checks = 0;
let admin; let appPool; let catalogPool; let host; let port; let database;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };

const docker = async (...args) => (await exec('docker', args, { timeout: 90_000 })).stdout.trim();
async function freePort() {
  const socket = net.createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const value = socket.address().port; await new Promise((resolve) => socket.close(resolve)); return value;
}

async function setup() {
  let adminUrl;
  if (external) {
    const url = new URL(external);
    host = url.hostname; port = url.port; database = `sc_${randomBytes(6).toString('hex')}`;
    const root = new pg.Client({ connectionString: external });
    await root.connect(); await root.query(`create database ${database}`); await root.end();
    url.pathname = `/${database}`; adminUrl = url.toString();
  } else {
    await docker('version', '--format', '{{.Server.Version}}');
    host = '127.0.0.1'; port = await freePort(); database = 'mig';
    await docker('run', '--detach', '--rm', '--name', container, '--tmpfs', '/var/lib/postgresql/data',
      '--publish', `127.0.0.1:${port}:5432`, '--env', 'POSTGRES_USER=mig_admin', '--env', 'POSTGRES_DB=mig',
      '--env', `POSTGRES_PASSWORD=${adminPassword}`, 'postgres:16-alpine');
    adminUrl = `postgres://mig_admin:${adminPassword}@127.0.0.1:${port}/mig`;
  }
  for (let attempt = 0; attempt < 60 && !admin; attempt += 1) {
    const candidate = new pg.Client({ connectionString: adminUrl });
    try { await candidate.connect(); admin = candidate; } catch { await candidate.end().catch(() => {}); await new Promise((r) => setTimeout(r, 1000)); }
  }
  if (!admin) throw new Error('postgres did not become reachable');
  await admin.query(await readFile(path.join(dbDir, 'schema.sql'), 'utf8'));
  for (const file of ['021-libedge-identity-and-subscriptions.sql', '022-global-catalogue-boundary.sql', '024-maintenance-tenants.sql', '025-libedge-tenant-provisioning.sql']) {
    await admin.query(await readFile(path.join(dbDir, 'migrations', file), 'utf8'));
  }
  await admin.query(`alter role akademik_app login password '${appPassword}'`);
  await admin.query(`alter role akademik_catalog login password '${catalogPassword}'`);
  appPool = new pg.Pool({ connectionString: `postgres://akademik_app:${appPassword}@${host}:${port}/${database}`, max: 4 });
  catalogPool = new pg.Pool({ connectionString: `postgres://akademik_catalog:${catalogPassword}@${host}:${port}/${database}`, max: 6 });
}

async function teardown() {
  await appPool?.end().catch(() => {});
  await catalogPool?.end().catch(() => {});
  await admin?.end().catch(() => {});
  if (external) {
    const root = new pg.Client({ connectionString: external });
    await root.connect().then(() => root.query(`drop database if exists ${database} with (force)`)).catch(() => {});
    await root.end().catch(() => {});
  } else {
    await docker('stop', container).catch(() => {});
  }
}

// What an institution sees: the app role, bound to its tenant the way server.mjs binds it.
async function institutionSees(tenantId, collectionId) {
  const client = await appPool.connect();
  try {
    await client.query("select set_config('app.tenant_id', $1, false)", [tenantId]);
    return (await client.query('select work_id from collection_items where collection_id = $1 order by work_id', [collectionId])).rows.map((row) => row.work_id);
  } finally { client.release(); }
}

try {
  await setup();
  const tenantA = randomUUID(); const tenantB = randomUUID();
  await admin.query(`insert into tenants (id, name, slug) values ($1, 'Kurum A', 'kurum-a'), ($2, 'Kurum B', 'kurum-b')`, [tenantA, tenantB]);
  const shared = randomUUID(); const ownCollection = randomUUID();
  const w1 = randomUUID(); const w2 = randomUUID(); const w3 = randomUUID(); const ownWork = randomUUID(); const withdrawn = randomUUID(); const staffWork = randomUUID();
  const staff = randomUUID();
  await admin.query(`insert into tenants (id, name, slug, libedge_kind, libedge_ref) values ($1, 'LibEdge', 'libedge', 'staff', 'libedge')`, [staff]);
  await admin.query(`insert into collections (id, tenant_id, title, slug) values ($1, null, 'Ortak Koleksiyon', 'ortak'), ($2, $3, 'Kurum A koleksiyonu', 'a-koleksiyon')`, [shared, ownCollection, tenantA]);
  await admin.query(`insert into works (id, tenant_id, title) values ($1, null, 'Ortak 1'), ($2, null, 'Ortak 2'), ($3, null, 'Ortak 3'), ($4, $5, 'Kuruma ait')`, [w1, w2, w3, ownWork, tenantA]);
  await admin.query(`insert into works (id, tenant_id, title, withdrawn_at) values ($1, null, 'Geri çekilmiş', now())`, [withdrawn]);
  await admin.query(`insert into works (id, tenant_id, title) values ($1, $2, 'Platformun kendi eseri')`, [staffWork, staff]);
  const add = (collectionId, workId, max = 50) => addSharedCollectionWork({ catalogPool, collectionId, workId, max });
  const remove = (collectionId, workId) => removeSharedCollectionWork({ catalogPool, collectionId, workId });

  // the collection is recognised as shared by the app role (it can read it), a tenant collection is not
  const probe = await appPool.connect();
  try {
    await probe.query("select set_config('app.tenant_id', $1, false)", [tenantA]);
    same(await collectionIsShared(probe, shared), true, 'a shared collection is recognised');
    same(await collectionIsShared(probe, ownCollection), false, 'a tenant collection is not');
    same(await collectionIsShared(probe, randomUUID()), false, 'an unknown id is not');
  } finally { probe.release(); }

  // adding a shared work works, and every institution then sees it
  same((await add(shared, w1)).status, 'added', 'a shared work is added');
  same(await institutionSees(tenantA, shared), [w1], 'institution A sees the new member');
  same(await institutionSees(tenantB, shared), [w1], 'institution B sees it too');
  const row = (await admin.query('select tenant_id, position from collection_items where collection_id = $1 and work_id = $2', [shared, w1])).rows;
  same(row, [{ tenant_id: null, position: 0 }], 'the membership row is global (tenant_id null)');
  same((await add(shared, w1)).status, 'exists', 'adding the same work again changes nothing');
  same((await admin.query('select count(*)::int as n from collection_items where collection_id = $1', [shared])).rows[0].n, 1, 'and does not duplicate the row');

  // the app role cannot do this itself: that is why the catalogue role is used
  const direct = await appPool.connect();
  try {
    await direct.query("select set_config('app.tenant_id', $1, false)", [tenantA]);
    let refused = false;
    try { await direct.query('insert into collection_items (collection_id, work_id, tenant_id, position) values ($1, $2, null, 0)', [shared, w2]); } catch { refused = true; }
    check(refused, 'the app role is refused when it writes a shared membership itself');
    let removedByApp = (await direct.query('delete from collection_items where collection_id = $1 and work_id = $2', [shared, w1])).rowCount;
    same(removedByApp, 0, 'and it cannot delete one');
  } finally { direct.release(); }
  same((await admin.query('select count(*)::int as n from collection_items where collection_id = $1', [shared])).rows[0].n, 1, 'the membership is untouched after the app role tried');

  // what may not go in
  same((await add(shared, ownWork)).status, 'work_not_found', 'a work owned by one institution cannot join a shared collection');
  same((await add(shared, staffWork)).status, 'work_not_found', 'a work the platform tenant owns (not published to the shared catalogue) cannot either');
  same((await add(shared, withdrawn)).status, 'work_not_found', 'a withdrawn work cannot');
  same((await add(shared, randomUUID())).status, 'work_not_found', 'an unknown work cannot');
  same((await add(randomUUID(), w2)).status, 'collection_not_found', 'an unknown collection is reported');
  same((await add(ownCollection, w2)).status, 'collection_not_found', 'a tenant collection is not reachable through the shared path');
  same((await remove(ownCollection, w2)).status, 'collection_not_found', 'nor for removal');
  same((await admin.query('select count(*)::int as n from collection_items where collection_id = $1', [ownCollection])).rows[0].n, 0, 'nothing was written to the tenant collection');

  // a tenant collection's own lines are never removed by this path, even when the ids are known
  await admin.query('insert into collection_items (collection_id, work_id, tenant_id, position) values ($1, $2, $3, 0)', [ownCollection, w2, tenantA]);
  same((await remove(shared, w2)).status, 'item_not_found', 'removing a work that is not a member reports it');
  same((await admin.query('select count(*)::int as n from collection_items where collection_id = $1', [ownCollection])).rows[0].n, 1, 'and the tenant line stays');

  // the cap
  same((await add(shared, w2, 2)).status, 'added', 'the second member fits a cap of 2');
  same((await add(shared, w3, 2)).status, 'limit', 'the third is refused at a cap of 2');
  same((await add(shared, w2, 2)).status, 'exists', 're-adding a member never fails on the cap');

  // many additions racing for a few places: exactly as many win as there are places
  await remove(shared, w2);
  const crowd = [];
  for (let i = 0; i < 8; i += 1) {
    const id = randomUUID();
    await admin.query(`insert into works (id, tenant_id, title) values ($1, null, $2)`, [id, `Yarış ${i}`]);
    crowd.push(id);
  }
  await admin.query('delete from collection_items where collection_id = $1', [shared]);
  await add(shared, w1, 4);
  const results = await Promise.all(crowd.map((id) => add(shared, id, 4)));
  same(results.filter((result) => result.status === 'added').length, 3, 'eight additions racing for three free places: three win');
  same(results.filter((result) => result.status === 'limit').length, 5, 'and five are refused');
  same((await admin.query('select count(*)::int as n from collection_items where collection_id = $1', [shared])).rows[0].n, 4, 'the cap holds');
  await admin.query('delete from collection_items where collection_id = $1', [shared]);
  await add(shared, w1);
  await add(shared, w2);

  // removal
  same((await remove(shared, w1)).status, 'removed', 'a member is removed');
  same((await remove(shared, w1)).status, 'item_not_found', 'removing it twice reports it');
  const left = await institutionSees(tenantA, shared);
  check(!left.includes(w1), 'institutions no longer see the removed member');
  same((await admin.query('select count(*)::int as n from works where id = $1', [w1])).rows[0].n, 1, 'the work itself is not deleted');

  // the audit hook: it runs only for a real change, and if it throws the change is rolled back
  let hookCalls = 0;
  const countHook = async () => { hookCalls += 1; };
  const failingHook = async () => { throw new Error('audit down'); };
  const members = async () => (await admin.query('select work_id from collection_items where collection_id = $1', [shared])).rows.map((row) => row.work_id);
  await admin.query('delete from collection_items where collection_id = $1', [shared]);
  await addSharedCollectionWork({ catalogPool, collectionId: shared, workId: w1, max: 10, beforeCommit: countHook });
  same(hookCalls, 1, 'the hook runs once for an addition that changed something');
  await addSharedCollectionWork({ catalogPool, collectionId: shared, workId: w1, max: 10, beforeCommit: countHook });
  await addSharedCollectionWork({ catalogPool, collectionId: shared, workId: randomUUID(), max: 10, beforeCommit: countHook });
  await addSharedCollectionWork({ catalogPool, collectionId: shared, workId: w2, max: 1, beforeCommit: countHook });
  same(hookCalls, 1, 'and not for exists / work_not_found / limit');
  let thrown = null;
  try { await addSharedCollectionWork({ catalogPool, collectionId: shared, workId: w2, max: 10, beforeCommit: failingHook }); } catch (error) { thrown = error; }
  same(thrown?.message, 'audit down', 'a failing hook surfaces its error on addition');
  same(await members(), [w1], 'and the addition is rolled back');
  thrown = null;
  try { await removeSharedCollectionWork({ catalogPool, collectionId: shared, workId: w1, beforeCommit: failingHook }); } catch (error) { thrown = error; }
  same(thrown?.message, 'audit down', 'a failing hook surfaces its error on removal');
  same(await members(), [w1], 'and the removal is rolled back');
  await removeSharedCollectionWork({ catalogPool, collectionId: shared, workId: randomUUID(), beforeCommit: countHook });
  same(hookCalls, 1, 'the hook does not run for item_not_found');
  await removeSharedCollectionWork({ catalogPool, collectionId: shared, workId: w1, beforeCommit: countHook });
  same(hookCalls, 2, 'the hook runs for a removal that changed something');
  same(await members(), [], 'and the removal is committed');
  // the connection is usable again after a rolled-back change (the lock was released)
  same((await add(shared, w1)).status, 'added', 'a rolled-back change leaves the collection unlocked');

  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await teardown();
}
