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

// The platform-wide local-documents switch on the real server and a real database.
// Runs Docker PostgreSQL; starts no production server.
const exec = promisify(execFile);
const appDir = fileURLToPath(new URL('../', import.meta.url));
const repoDir = path.resolve(appDir, '../..');
const runId = randomUUID();
const container = `libread-local-docs-${runId}`;
const PLATFORM = '5799f2a5-3d90-41b1-90de-9da07d776052';
const OTHER = '33333333-3333-3333-3333-333333333333';
const adminPassword = randomBytes(24).toString('hex');
const appPassword = randomBytes(24).toString('hex');
const userPassword = randomBytes(18).toString('hex');
const sessionSecret = randomBytes(32).toString('hex');
let tempDir;
let admin;
let child;
let browser;
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };
const docker = (...args) => exec('docker', args, { timeout: 90_000, maxBuffer: 1024 * 1024 }).then(r => r.stdout.trim());
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() { const s = net.createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
async function eventually(label, fn, timeout = 30_000) { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { if (await fn()) return; } catch (e) { last = e; } await pause(200); } throw new Error(`${label}: ${last?.message || 'timeout'}`); }
async function request(base, route, session, { method = 'GET', body, csrf = true } = {}) {
  const headers = {};
  if (session) { headers.cookie = session.cookie; if (csrf) headers['x-csrf-token'] = session.csrf; }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch {}
  return { status: response.status, text, data, cookies: response.headers.getSetCookie().map(c => c.split(';')[0]) };
}
async function login(base, email) {
  const r = await request(base, '/api/login', null, { method: 'POST', body: { email, password: userPassword } });
  assert.equal(r.status, 200, r.text);
  const csrf = r.cookies.find(c => c.startsWith('akademik_csrf='));
  return { cookie: r.cookies.join('; '), csrf: decodeURIComponent(csrf.slice('akademik_csrf='.length)) };
}
async function setup() {
  await docker('version', '--format', '{{.Server.Version}}');
  const tempParent = path.join(appDir, 'tmp'); await mkdir(tempParent, { recursive: true });
  tempDir = await mkdtemp(path.join(tempParent, 'localdocs-'));
  const sandboxApp = path.join(tempDir, 'app'); await mkdir(path.join(sandboxApp, 'public', 'seed'), { recursive: true });
  await copyServerFiles(appDir, sandboxApp);
  await docker('run', '--detach', '--rm', '--name', container,
    '--tmpfs', '/var/lib/postgresql/data', '--publish', '127.0.0.1::5432',
    '--env', 'POSTGRES_USER=local_admin', '--env', 'POSTGRES_DB=local_test', '--env', `POSTGRES_PASSWORD=${adminPassword}`, 'postgres:16-alpine');
  const port = Number((await docker('port', container, '5432/tcp')).match(/:(\d+)\s*$/)?.[1]);
  await eventually('db ready', async () => {
    const probe = new pg.Client({ connectionString: `postgres://local_admin:${adminPassword}@127.0.0.1:${port}/local_test`, connectionTimeoutMillis: 1000 });
    try { await probe.connect(); return true; } finally { await probe.end().catch(() => {}); }
  }, 60_000);
  admin = new pg.Client({ connectionString: `postgres://local_admin:${adminPassword}@127.0.0.1:${port}/local_test` });
  await admin.connect();
  await admin.query(await readFile(path.join(repoDir, 'db/schema.sql'), 'utf8'));
  await admin.query(`alter role akademik_app password '${appPassword}'`);
  for (const file of ['018-tenant-for-login.sql', '028-ai-usage.sql', '029-admin-settings.sql', '030-ai-usage-labels.sql']) {
    await admin.query(await readFile(path.join(repoDir, 'db/migrations', file), 'utf8'));
  }
  const salt = randomBytes(16).toString('hex');
  const hash = `scrypt$${salt}$${scryptSync(userPassword, salt, 64).toString('hex')}`;
  await admin.query(`insert into tenants (id,name,slug) values ($1,'LibEdge','libedge'),($2,'Other','other')`, [PLATFORM, OTHER]);
  for (const [tenant, email, role] of [[PLATFORM, 'boss@libedge.test', 'admin'], [PLATFORM, 'librarian@libedge.test', 'librarian'], [PLATFORM, 'reader@libedge.test', 'reader'], [OTHER, 'admin@other.test', 'admin']]) {
    await admin.query('insert into users (tenant_id,email,display_name,role,password_hash) values ($1,$2,$2,$3,$4)', [tenant, email, role, hash]);
  }
  const appPort = await freePort();
  child = spawn(process.execPath, ['server.mjs'], { cwd: sandboxApp, env: { ...process.env, DATABASE_URL: `postgres://akademik_app:${appPassword}@127.0.0.1:${port}/local_test`, PORT: String(appPort), DEMO_TENANT_ID: PLATFORM, SESSION_SECRET: sessionSecret }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
  await eventually('app ready', async () => { assert.equal(child.exitCode, null, log); return (await fetch(`http://127.0.0.1:${appPort}/api/health`)).ok; }, 60_000);
  return { base: `http://127.0.0.1:${appPort}` };
}
async function main() {
  const { base } = await setup();
  const boss = await login(base, 'boss@libedge.test');
  const librarian = await login(base, 'librarian@libedge.test');
  const reader = await login(base, 'reader@libedge.test');
  const other = await login(base, 'admin@other.test');
  same((await request(base, '/api/admin/local-documents', boss)).data, { enabled: false, prototype: false }, 'default is off');
  // Not signed in is authentication (401); signed in without platform-admin authority is 403.
  same((await request(base, '/api/admin/local-documents', null)).status, 401, 'anonymous read is 401');
  same((await request(base, '/api/admin/local-documents', null, { method: 'PUT', body: { enabled: true }, csrf: false })).status, 401, 'anonymous write is 401');
  for (const [who, session] of [['librarian', librarian], ['reader', reader], ['other tenant admin', other]]) {
    same((await request(base, '/api/admin/local-documents', session)).status, 403, `${who} cannot read`);
    same((await request(base, '/api/admin/local-documents', session, { method: 'PUT', body: { enabled: true } })).status, 403, `${who} cannot write`);
  }
  same((await request(base, '/api/config')).data.localDocumentsEnabled, false, 'config stays off after refused writes');
  same((await request(base, '/api/admin/local-documents', boss, { method: 'PUT', body: { enabled: true }, csrf: false })).status, 403, 'missing CSRF');
  same((await request(base, '/api/admin/local-documents', boss, { method: 'PUT', body: { enabled: true } })).status, 200, 'platform admin enables');
  same((await request(base, '/api/config')).data.localDocumentsEnabled, true, 'public config follows');
  same((await admin.query("select value from app_settings where key='local_documents'")).rows[0].value, { enabled: true }, 'stored globally');
  const audit = (await admin.query("select actor, action, detail from admin_audit_log where action='local_documents.settings.update' order by id desc limit 1")).rows[0];
  check(Boolean(audit), 'audit row written');
  same(audit.detail, { before: null, after: { enabled: true } }, 'audit before/after');
  same((await request(base, '/api/admin/local-documents', boss, { method: 'PUT', body: { enabled: false } })).status, 200, 'admin disables');
  same((await request(base, '/api/config')).data.localDocumentsEnabled, false, 'public config follows off');
  same((await admin.query("select count(*)::int as n from app_settings where key='local_documents' and value->>'enabled'='false'")).rows[0].n, 1, 'off persisted');
  // All tenants read the same public platform switch; only the platform admin can change it.
  same((await request(base, '/api/config')).data.localDocumentsEnabled, false, 'other tenants share the global off state');
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
}
try {
  await main();
} finally {
  if (child) child.kill();
  if (admin) await admin.end().catch(() => {});
  await docker('stop', container).catch(() => {});
  await docker('rm', '--force', container).catch(() => {});
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
}

