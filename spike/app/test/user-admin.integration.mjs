import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { copyServerFiles } from './helpers/server-files.mjs';

// Institution user management (user-admin.mjs): an administrator manages the accounts
// of their own institution and of no other, nobody else manages anything, and the
// accounts LibEdge owns cannot be touched here. Run: node test/user-admin.integration.mjs

const exec = promisify(execFile);
const appDir = fileURLToPath(new URL('../', import.meta.url));
const repoDir = path.resolve(appDir, '../..');
const tempParent = path.join(appDir, 'tmp');
const runId = randomUUID();
const container = `akademik-users-${runId}`;
const dbPassword = randomBytes(24).toString('hex');
const appPassword = randomBytes(24).toString('hex');
const userPassword = randomBytes(18).toString('hex');
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const L = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

let containerCreated = false;
let tempDir;
let admin;
let child;
let appEnv;
let appCwd;
let base;
let log = '';
let checks = 0;
const users = {};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const docker = async (...args) => (await exec('docker', args, { timeout: 90_000 })).stdout.trim();
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };

async function eventually(label, fn, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  do {
    try { if (await fn()) return; } catch (error) { lastError = error; }
    await pause(200);
  } while (Date.now() < deadline);
  throw new Error(`${label} timed out: ${lastError?.message || ''}\n${log}`);
}

async function freePort() {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

async function request(route, session, { method = 'GET', body, raw, csrf = true } = {}) {
  const headers = {};
  if (session) {
    headers.cookie = session.cookie;
    if (csrf) headers['x-csrf-token'] = session.csrf;
  }
  if (body !== undefined || raw !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + route, {
    method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)), signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
  return { status: response.status, data, text, cookies };
}

async function login(email, password = userPassword, expected = 200) {
  // The login rate limit counts failures per address; each expected failure here is
  // far below it.
  const result = await request('/api/login', null, { method: 'POST', body: { email, password } });
  assert.equal(result.status, expected, `login ${email}: ${result.status} ${result.text}`);
  checks++;
  const csrf = result.cookies.find((cookie) => cookie.startsWith('akademik_csrf='));
  return { cookie: result.cookies.join('; '), csrf: csrf ? decodeURIComponent(csrf.slice('akademik_csrf='.length)) : '' };
}

const dbUser = async (id) => (await admin.query(
  'select tenant_id, email, display_name, role, password_hash, session_version from users where id = $1', [id])).rows[0];
const userCount = async () => (await admin.query('select count(*)::int as n from users')).rows[0].n;

async function setup() {
  await mkdir(tempParent, { recursive: true });
  tempDir = await mkdtemp(path.join(tempParent, 'users-'));
  const sandbox = path.join(tempDir, 'app');
  await mkdir(path.join(sandbox, 'public'), { recursive: true });
  await copyServerFiles(appDir, sandbox);

  await docker('run', '--detach', '--rm', '--name', container,
    '--label', `akademik.users-test=${runId}`,
    '--tmpfs', '/var/lib/postgresql/data', '--publish', '127.0.0.1::5432',
    '--env', 'POSTGRES_USER=users_admin', '--env', 'POSTGRES_DB=users_test',
    '--env', `POSTGRES_PASSWORD=${dbPassword}`, 'postgres:16-alpine');
  containerCreated = true;
  const port = Number((await docker('port', container, '5432/tcp')).match(/:(\d+)\s*$/)?.[1]);
  const adminUrl = `postgres://users_admin:${dbPassword}@127.0.0.1:${port}/users_test`;
  await eventually('PostgreSQL', async () => {
    const probe = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 1000 });
    try { await probe.connect(); return true; } finally { await probe.end().catch(() => {}); }
  });
  admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const sql = async (file) => admin.query(await readFile(path.join(repoDir, file), 'utf8'));
  await sql('db/schema.sql');
  await sql('db/migrations/018-tenant-for-login.sql');
  await sql('db/migrations/021-libedge-identity-and-subscriptions.sql');
  await admin.query(`alter role akademik_app password '${appPassword}'`);

  await admin.query(
    `insert into tenants (id, name, slug, libedge_kind, libedge_ref) values
       ($1, 'Kurum A', 'a', null, null), ($2, 'Kurum B', 'b', null, null), ($3, 'LibEdge Kurumu', 'l', 'institution', '42')`,
    [A, B, L]);
  const salt = randomBytes(16).toString('hex');
  const hash = `scrypt$${salt}$${scryptSync(userPassword, salt, 64).toString('hex')}`;
  for (const [key, tenant, email, role] of [
    ['adminA', A, 'admin@a.test', 'admin'],
    ['librarianA', A, 'kutuphane@a.test', 'librarian'],
    ['readerA', A, 'okur@a.test', 'reader'],
    ['publisherA', A, 'yayinci@a.test', 'publisher'],
    ['adminB', B, 'admin@b.test', 'admin'],
    ['readerB', B, 'gizli@b.test', 'reader'],
    ['adminL', L, 'admin@l.test', 'admin'],
    ['readerL', L, 'okur@l.test', 'reader'],
  ]) {
    const id = randomUUID();
    await admin.query(
      `insert into users (id, tenant_id, email, display_name, role, password_hash, max_sessions)
       values ($1, $2, $3, $3, $4, $5, 20)`, [id, tenant, email, role, hash]);
    users[key] = { id, email };
  }

  const appPort = await freePort();
  base = `http://127.0.0.1:${appPort}`;
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: sandbox,
    env: {
      ...process.env,
      DATABASE_URL: `postgres://akademik_app:${appPassword}@127.0.0.1:${port}/users_test`,
      PORT: String(appPort),
      DEMO_TENANT_ID: A,
      SESSION_SECRET: randomBytes(32).toString('hex'),
      LOCAL_USER_ADMIN: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  appEnv = { ...process.env, DATABASE_URL: `postgres://akademik_app:${appPassword}@127.0.0.1:${port}/users_test`,
    PORT: String(appPort), DEMO_TENANT_ID: A, SESSION_SECRET: randomBytes(32).toString('hex') };
  appCwd = sandbox;
  await started();
}

async function started() {
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { log = (log + chunk).slice(-8000); });
  await eventually('app startup', async () => (await fetch(`${base}/api/health`)).ok);
}

async function stopApp() {
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
}

// Same database, same server, without LOCAL_USER_ADMIN.
async function offByDefault() {
  await stopApp();
  delete appEnv.LOCAL_USER_ADMIN;
  child = spawn(process.execPath, ['server.mjs'], { cwd: appCwd, env: appEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  await started();
  // The earlier tests may have changed adminB's password or role; B is untouched here.
  const b = await login(users.adminB.email);
  const list = await request('/api/admin/users', b);
  eq([list.status, list.data.managed, list.data.canManage], [200, 'off', false], `list: ${list.text}`);
  const one = await request(`/api/admin/users/${users.readerB.id}`, b);
  eq([one.data.managed, one.data.canManage], ['off', false], `one: ${one.text}`);
  const before = await userCount();
  const original = await dbUser(users.readerB.id);
  for (const [route, method, body] of mutations(users.readerB.id, 'kapali')) {
    const result = await request(route, b, { method, body });
    eq([result.status, result.data?.code], [409, 'USER_ADMIN_OFF'], `${method} ${route}`);
  }
  eq(await userCount(), before, 'no account was added');
  eq(await dbUser(users.readerB.id), original, 'no account was changed');
  const l = await login(users.adminL.email);
  eq((await request('/api/admin/users', l)).data.managed, 'libedge', 'a LibEdge tenant still says so');
  console.log('PASS user management is off unless the deployment turns it on.');
}

const mutations = (userId, tag) => [
  ['/api/admin/users', 'POST', { email: `${tag}@x.test` }],
  ['/api/admin/users/import', 'POST', { csv: `${tag}2@x.test` }],
  [`/api/admin/users/${userId}`, 'PATCH', { role: 'admin' }],
  [`/api/admin/users/${userId}/password`, 'POST', {}],
  [`/api/admin/users/${userId}/disable`, 'POST', {}],
];

// A LibEdge tenant that lost, or never had, its kind is still LibEdge's.
async function partlyMarked() {
  const b = await login(users.adminB.email);
  for (const [label, mark, unmark] of [
    ['libedge_ref only', "update tenants set libedge_ref = '7' where id = $1", 'update tenants set libedge_ref = null where id = $1'],
    ['a LibEdge user only', "update users set libedge_user_id = '900' where tenant_id = $1 and email = 'gizli@b.test'",
      'update users set libedge_user_id = null where tenant_id = $1'],
  ]) {
    await admin.query(mark, [B]);
    const list = await request('/api/admin/users', b);
    eq([list.data.managed, list.data.canManage], ['libedge', false], `${label}: ${list.text}`);
    const result = await request('/api/admin/users', b, { method: 'POST', body: { email: 'isaretli@b.test' } });
    eq([result.status, result.data?.code], [409, 'LIBEDGE_MANAGED'], label);
    await admin.query(unmark, [B]);
  }
  console.log('PASS any LibEdge mark keeps accounts read-only.');
}

// Two institutions, one address, at the same moment. Holding the audit table keeps both
// transactions open past their address check, so the outcome does not depend on timing.
async function oneAddressAcrossInstitutions() {
  const a = await login(users.adminA.email);
  const b = await login(users.adminB.email);
  await admin.query('begin');
  await admin.query('lock table audit_events in exclusive mode');
  const both = Promise.all([a, b].map((session) =>
    request('/api/admin/users', session, { method: 'POST', body: { email: 'ortak@x.test' } })));
  await pause(2000);
  await admin.query('commit');
  eq((await both).map((r) => r.status).sort(), [201, 409], 'one address, one account');
  eq((await admin.query("select count(*)::int as n from users where email = 'ortak@x.test'")).rows[0].n, 1, 'stored once');
  console.log('PASS an address cannot be taken by two institutions at once.');
}

async function createAndList() {
  const a = await login(users.adminA.email);
  const made = await request('/api/admin/users', a, { method: 'POST', body: { email: ' Yeni.Okur@A.test ', name: 'Yeni  Okur', role: 'reader' } });
  eq(made.status, 201, `create: ${made.text}`);
  eq([made.data.email, made.data.name, made.data.role], ['yeni.okur@a.test', 'Yeni Okur', 'reader'], 'address and name are normalised');
  ok(made.data.password.length >= 12, 'a temporary password is returned once');
  const row = await dbUser(made.data.id);
  eq(row.tenant_id, A, 'the account belongs to the administrator’s own institution');
  ok(row.password_hash.startsWith('scrypt$') && !row.password_hash.includes(made.data.password), 'only a hash is stored');
  await login(made.data.email, made.data.password);

  const events = (await admin.query("select action, actor_id, payload::text as payload, tenant_id from audit_events where object_id = $1", [made.data.id])).rows;
  eq(events.map((e) => [e.action, e.actor_id, e.tenant_id]), [['user.create', users.adminA.id, A]], 'creation is audited with the actor');
  ok(!events[0].payload.includes(made.data.password), 'the password is not in the audit trail');

  const list = await request('/api/admin/users', a);
  eq([list.status, list.data.total, list.data.managed, list.data.canManage], [200, 5, 'local', true], `list: ${list.text}`);
  ok(list.data.users.every((u) => u.password_hash === undefined), 'hashes never leave the server');
  eq((await request('/api/admin/users?q=yeni', a)).data.total, 1, 'search narrows the list');
  eq((await request('/api/admin/users?q=%25', a)).data.total, 0, '% is text, not a wildcard');
  eq((await request('/api/admin/users?offset=3', a)).data.users.length, 2, 'offset pages the list');

  eq((await request('/api/admin/users', a, { method: 'POST', body: { email: users.readerA.email } })).status, 409, 'an address in use is refused');
  for (const body of [{ email: 'adres-değil' }, { email: 'ışık@a.test' }, { email: 'x@y.test', role: 'root' }, {}]) {
    eq((await request('/api/admin/users', a, { method: 'POST', body })).status, 400, `refused: ${JSON.stringify(body)}`);
  }
  eq((await request('/api/admin/users', a, { method: 'POST', raw: '{not json' })).status, 400, 'unreadable body');
  eq((await request('/api/admin/users', a, { method: 'POST', raw: JSON.stringify({ email: 'a'.repeat(250_000) }) })).status, 413, 'oversized body');

  const twice = await Promise.all([1, 2].map(() => request('/api/admin/users', a, { method: 'POST', body: { email: 'ayni@a.test' } })));
  eq(twice.map((r) => r.status).sort(), [201, 409], 'two simultaneous creations make one account');
  console.log('PASS create, list, search and audit.');
}

async function whoMay() {
  const before = await userCount();
  eq((await request('/api/admin/users', null)).status, 401, 'no session');
  const a = await login(users.adminA.email);
  eq((await request('/api/admin/users', a, { method: 'POST', body: { email: 'csrf@a.test' }, csrf: false })).status, 403, 'CSRF token is required');

  const target = users.readerA.id;
  const writes = [
    ['/api/admin/users', 'POST', { email: 'sizan@a.test', role: 'admin' }],
    ['/api/admin/users/import', 'POST', { csv: 'sizan2@a.test' }],
    [`/api/admin/users/${target}`, 'PATCH', { role: 'admin' }],
    [`/api/admin/users/${target}/password`, 'POST', {}],
    [`/api/admin/users/${target}/disable`, 'POST', {}],
  ];
  const original = await dbUser(target);
  for (const who of [users.readerA, users.publisherA, users.librarianA]) {
    const session = await login(who.email);
    for (const [route, method, body] of writes) {
      eq((await request(route, session, { method, body })).status, 403, `${who.email} ${method} ${route}`);
    }
    const mayRead = who === users.librarianA;
    const list = await request('/api/admin/users', session);
    eq(list.status, mayRead ? 200 : 403, `${who.email} list`);
    if (mayRead) eq(list.data.canManage, false, 'a librarian is told they may not manage');
    eq((await request(`/api/admin/users/${target}`, session)).status, mayRead ? 200 : 403, `${who.email} read one`);
  }
  eq(await userCount(), before, 'nothing was created');
  eq(await dbUser(target), original, 'the target is unchanged');

  // The cookie still says "admin"; the database no longer does.
  await admin.query("update users set role = 'librarian' where id = $1", [users.adminA.id]);
  for (const [route, method, body] of writes) {
    eq((await request(route, a, { method, body })).status, 403, `demoted administrator ${method} ${route}`);
  }
  await admin.query("update users set role = 'admin' where id = $1", [users.adminA.id]);
  eq(await userCount(), before, 'a demoted administrator creates nothing');
  eq(await dbUser(target), original, 'and changes nothing');
  console.log('PASS only the institution administrator may change accounts.');
}

async function otherInstitution() {
  const a = await login(users.adminA.email);
  const target = users.readerB.id;
  const original = await dbUser(target);
  const list = await request('/api/admin/users?q=gizli', a);
  eq([list.data.total, list.data.users.length], [0, 0], 'another institution’s accounts are not listed');
  eq((await request(`/api/admin/users/${target}`, a)).status, 404, 'cannot read');
  for (const [route, method, body] of [
    [`/api/admin/users/${target}`, 'PATCH', { name: 'Ele geçirildi', role: 'admin' }],
    [`/api/admin/users/${target}/password`, 'POST', {}],
    [`/api/admin/users/${target}/disable`, 'POST', {}],
  ]) {
    eq((await request(route, a, { method, body })).status, 404, `cross-tenant ${method} ${route}`);
  }
  eq(await dbUser(target), original, 'the other institution’s account is unchanged');
  await login(users.readerB.email);
  // The same address elsewhere would shadow this account at sign-in.
  const clash = await request('/api/admin/users', a, { method: 'POST', body: { email: 'GIZLI@b.test' } });
  eq([clash.status, clash.data.code], [409, 'EMAIL_IN_USE'], 'an address of another institution is refused');
  ok(!clash.text.includes('Kurum B') && !clash.text.includes(B), 'without saying where it is');
  console.log('PASS another institution is invisible and untouchable.');
}

async function lifecycle() {
  const a = await login(users.adminA.email);
  const made = (await request('/api/admin/users', a, { method: 'POST', body: { email: 'dongu@a.test', name: 'Döngü' } })).data;
  const path_ = `/api/admin/users/${made.id}`;
  let session = await login(made.email, made.password);
  eq((await request('/api/me', session)).status, 200, 'signed in');

  const reset = await request(`${path_}/password`, a, { method: 'POST' });
  eq(reset.status, 200, `reset: ${reset.text}`);
  eq((await request('/api/me', session)).status, 401, 'reset ends open sessions');
  await login(made.email, made.password, 401);
  session = await login(made.email, reset.data.password);

  const renamed = await request(path_, a, { method: 'PATCH', body: { name: 'Yeni Ad' } });
  eq(renamed.status, 200, 'rename');
  eq((await request('/api/me', session)).status, 200, 'a name change keeps the session');
  const promoted = await request(path_, a, { method: 'PATCH', body: { role: 'librarian' } });
  eq(promoted.status, 200, 'role change');
  eq((await request('/api/me', session)).status, 401, 'a role change ends sessions, because the role is in the cookie');
  session = await login(made.email, reset.data.password);
  eq((await request('/api/me', session)).data.role, 'librarian', 'the new role applies at sign-in');
  eq((await request(path_, a, { method: 'PATCH', body: { role: 'owner' } })).status, 400, 'unknown role');
  eq((await request(path_, a, { method: 'PATCH', body: { name: '   ' } })).status, 400, 'empty name');

  eq((await request(`${path_}/disable`, a, { method: 'POST' })).status, 200, 'disable');
  eq((await request('/api/me', session)).status, 401, 'disable ends open sessions');
  await login(made.email, reset.data.password, 401);
  ok(await dbUser(made.id), 'the account and its work remain');
  eq((await request(path_, a)).data.user.can_sign_in, false, 'shown as closed');
  const reopened = (await request(`${path_}/password`, a, { method: 'POST' })).data;
  await login(made.email, reopened.password);

  const self = `/api/admin/users/${users.adminA.id}`;
  const mine = await dbUser(users.adminA.id);
  eq((await request(self, a, { method: 'PATCH', body: { role: 'reader' } })).status, 409, 'cannot demote oneself');
  eq((await request(`${self}/disable`, a, { method: 'POST' })).status, 409, 'cannot close oneself');
  eq((await request(`${self}/password`, a, { method: 'POST' })).status, 409, 'own password goes through /api/password');
  eq((await request(`${self.toUpperCase().replace('/API/ADMIN/USERS', '/api/admin/users')}/disable`, a, { method: 'POST' })).status, 409,
    'an upper-case id is still oneself');
  eq(await dbUser(users.adminA.id), mine, 'the administrator is unchanged');

  const actions = (await admin.query("select action from audit_events where object_id = $1 order by id", [made.id])).rows.map((r) => r.action);
  eq(actions, ['user.create', 'user.password_reset', 'user.update', 'user.update', 'user.disable', 'user.password_reset'], 'every change is audited');
  console.log('PASS reset, role change and closing sign-in end sessions; self-lockout refused.');
}

async function importList() {
  const a = await login(users.adminA.email);
  const csv = [
    '﻿e-posta;ad soyad;rol',
    'bir@a.test;"Yılmaz; Ayşe";okuyucu',
    'IKI@a.test;İkinci Kişi;KÜTÜPHANECİ',
    'uc@a.test;;',
    'yonetici@a.test;Sahte Yönetici;admin',
    'bir@a.test;Tekrar;reader',
    `${users.readerA.email};Var Olan;reader`,
    `${users.readerB.email};Başka Kurum;reader`,
    'bozuk;Satır;reader',
    '',
  ].join('\r\n');
  const result = await request('/api/admin/users/import', a, { method: 'POST', body: { csv } });
  eq(result.status, 200, `import: ${result.text}`);
  eq(result.data.created.map((u) => [u.email, u.name, u.role]), [
    ['bir@a.test', 'Yılmaz; Ayşe', 'reader'],
    ['iki@a.test', 'İkinci Kişi', 'librarian'],
    ['uc@a.test', 'uc@a.test', 'reader'],
  ], 'good rows are created');
  eq(result.data.skipped.map((s) => [s.line, s.code]), [
    [5, 'INVALID_ROLE'], [6, 'DUPLICATE_ROW'], [7, 'EMAIL_IN_USE'], [8, 'EMAIL_IN_USE'], [9, 'INVALID_EMAIL'],
  ], 'every other row is reported with its line');
  eq(new Set(result.data.created.map((u) => u.password)).size, 3, 'each account has its own password');
  await login('bir@a.test', result.data.created[0].password);
  eq((await admin.query("select count(*)::int as n from users where email = 'yonetici@a.test'")).rows[0].n, 0, 'a list cannot create administrators');

  const before = await userCount();
  const many = Array.from({ length: 501 }, (_, i) => `toplu${i}@a.test`).join('\n');
  eq((await request('/api/admin/users/import', a, { method: 'POST', body: { csv: many } })).status, 400, 'over the limit');
  eq((await request('/api/admin/users/import', a, { method: 'POST', body: { csv: '  \n' } })).status, 400, 'empty file');
  eq(await userCount(), before, 'a refused file creates nothing');
  console.log('PASS CSV import creates only what it may and reports the rest.');
}

async function managedByLibEdge() {
  const l = await login(users.adminL.email);
  const list = await request('/api/admin/users', l);
  eq([list.status, list.data.managed, list.data.canManage, list.data.total], [200, 'libedge', false, 2], `list: ${list.text}`);
  const before = await userCount();
  const original = await dbUser(users.readerL.id);
  for (const [route, method, body] of mutations(users.readerL.id, 'yerel')) {
    const result = await request(route, l, { method, body });
    eq([result.status, result.data?.code], [409, 'LIBEDGE_MANAGED'], `${method} ${route}`);
  }
  eq(await userCount(), before, 'no local account was added');
  eq(await dbUser(users.readerL.id), original, 'no account was changed');
  console.log('PASS accounts managed by LibEdge are read-only here.');
}

async function cleanup() {
  await stopApp();
  await admin?.end().catch(() => {});
  if (containerCreated) {
    const label = await docker('inspect', '--format', '{{ index .Config.Labels "akademik.users-test" }}', container);
    assert.equal(label, runId, 'refusing to remove a container not owned by this test');
    await docker('rm', '--force', container);
  }
  if (tempDir && path.dirname(path.resolve(tempDir)) === path.resolve(tempParent)) {
    await rm(tempDir, { recursive: true, force: true });
  }
}

try {
  await setup();
  await createAndList();
  await whoMay();
  await otherInstitution();
  await lifecycle();
  await importList();
  await managedByLibEdge();
  await partlyMarked();
  await oneAddressAcrossInstitutions();
  await offByDefault();
  console.log(`\nUser administration: passed, ${checks} checks.`);
} catch (error) {
  console.error(error);
  console.error(log);
  process.exitCode = 1;
} finally {
  await cleanup();
}
