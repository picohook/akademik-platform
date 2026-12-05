// db/setup.mjs against a real PostgreSQL.
//
//   node --test db/setup.test.mjs
//
// Uses a throwaway postgres:16-alpine container. Where Docker images are not
// available, point it at a disposable server instead (it creates and drops its own
// databases there, and changes the password of the akademik_app role):
//   SETUP_TEST_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';

const exec = promisify(execFile);
const dbDir = path.dirname(fileURLToPath(import.meta.url));
const pg = createRequire(path.join(dbDir, '../spike/app/package.json'))('pg');

const runId = randomBytes(4).toString('hex');
const container = `setup-test-${runId}`;
const databases = [];
let serverUrl = process.env.SETUP_TEST_ADMIN_URL || '';
let startedContainer = false;

const urlFor = (database, base = serverUrl) => {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
};

async function query(database, text, params) {
  const client = new pg.Client({ connectionString: urlFor(database) });
  await client.connect();
  try {
    return (await client.query(text, params)).rows;
  } finally {
    await client.end().catch(() => {});
  }
}

async function newDatabase() {
  const name = `setup_${runId}_${databases.length}`;
  await query('postgres', `create database ${name}`);
  databases.push(name);
  return name;
}

const settings = () => ({
  APP_DB_PASSWORD: randomBytes(16).toString('hex'),
  SESSION_SECRET: randomBytes(32).toString('hex'),
  INSTITUTION_NAME: 'Test Üniversitesi',
  ADMIN_EMAIL: 'Admin@Example.test',
  ADMIN_PASSWORD: randomBytes(12).toString('hex'),
});

async function setup(database, env) {
  // Only what the case passes in: nothing leaks from the caller's environment.
  const clean = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE_ADMIN_URL: urlFor(database), ...env };
  try {
    const { stdout, stderr } = await exec(process.execPath, [path.join(dbDir, 'setup.mjs')], { env: clean, timeout: 120_000 });
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    return { code: error.code ?? 1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
}

const tableCount = async (database) =>
  (await query(database, "select count(*)::int as n from pg_tables where schemaname = 'public'"))[0].n;

test.before(async () => {
  if (serverUrl) return;
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const password = randomBytes(18).toString('hex');
  await exec('docker', ['run', '-d', '--name', container, '-e', `POSTGRES_PASSWORD=${password}`,
    '-p', `127.0.0.1:${port}:5432`, 'postgres:16-alpine'], { timeout: 90_000 });
  startedContainer = true;
  serverUrl = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await query('postgres', 'select 1');
      break;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
});

test.after(async () => {
  if (startedContainer) {
    await exec('docker', ['rm', '-f', container]).catch(() => {});
    return;
  }
  for (const name of databases) await query('postgres', `drop database if exists ${name} with (force)`).catch(() => {});
});

test('a new installation has every migration, one administrator and no demo data', async () => {
  const database = await newDatabase();
  const env = settings();
  const result = await setup(database, env);
  assert.equal(result.code, 0, result.out);

  const files = (await import('./migrate.mjs')).loadFiles;
  const recorded = await query(database, 'select filename from schema_migrations order by filename');
  assert.deepEqual(recorded.map((row) => row.filename), (await files()).map((file) => file.name));

  const users = await query(database, 'select email, role, password_hash from users');
  assert.equal(users.length, 1);
  assert.equal(users[0].email, 'admin@example.test');
  assert.equal(users[0].role, 'admin');
  const [scheme, salt, hash] = users[0].password_hash.split('$');
  assert.equal(scheme, 'scrypt');
  assert.equal(scryptSync(env.ADMIN_PASSWORD, salt, 64).toString('hex'), hash);

  assert.equal((await query(database, 'select 1 from works')).length, 0);
  const grants = await query(database, 'select subject_type, scope_type, status from grants');
  assert.deepEqual(grants, [{ subject_type: 'tenant', scope_type: 'all', status: 'active' }]);

  const [role] = await query(database,
    "select has_table_privilege('akademik_app', 'install_info', 'select') as reads_marker");
  assert.equal(role.reads_marker, false);
});

test('running again keeps the administrator, their password and a revoked grant', async () => {
  const database = await newDatabase();
  const env = settings();
  assert.equal((await setup(database, env)).code, 0);
  const before = await query(database, 'select id, password_hash from users');
  await query(database, "update grants set status = 'revoked'");

  const again = await setup(database, { ...env, ADMIN_PASSWORD: randomBytes(12).toString('hex') });
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /up to date/);
  assert.deepEqual(await query(database, 'select id, password_hash from users'), before);
  assert.deepEqual(await query(database, 'select status from grants'), [{ status: 'revoked' }]);

  // The administrator settings may be removed after the first start.
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ...rest } = env;
  const without = await setup(database, rest);
  assert.equal(without.code, 0, without.out);
});

test('the scaffold app password from schema.sql does not survive', async () => {
  const database = await newDatabase();
  const env = settings();
  assert.equal((await setup(database, env)).code, 0);
  // Compare against the stored verifier, so the check does not depend on pg_hba.
  const [{ rolpassword }] = await query(database, "select rolpassword from pg_authid where rolname = 'akademik_app'");
  const [, iterations, saltB64, storedKey] = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):/.exec(rolpassword);
  const { pbkdf2Sync, createHmac, createHash } = await import('node:crypto');
  const keyFor = (password) => {
    const salted = pbkdf2Sync(password, Buffer.from(saltB64, 'base64'), Number(iterations), 32, 'sha256');
    const client = createHmac('sha256', salted).update('Client Key').digest();
    return createHash('sha256').update(client).digest('base64');
  };
  assert.equal(keyFor(env.APP_DB_PASSWORD), storedKey);
  assert.notEqual(keyFor('akademik_app_dev'), storedKey);
});

for (const [label, change, message] of [
  ['the scaffold database password', { APP_DB_PASSWORD: 'akademik_app_dev' }, /published default/],
  ['a short database password', { APP_DB_PASSWORD: 'short' }, /at least 16/],
  ['a password that would break the URL', { APP_DB_PASSWORD: 'abcdefgh@ijklmnop:q' }, /only letters/],
  ['the development session secret', { SESSION_SECRET: 'dev-only-session-secret-change-me' }, /published default/],
  ['the demo administrator password', { ADMIN_PASSWORD: 'demo1234' }, /published default/],
  ['no administrator password', { ADMIN_PASSWORD: '' }, /ADMIN_PASSWORD is required/],
  ['a non-ASCII administrator address', { ADMIN_EMAIL: 'yönetici@example.test' }, /plain ASCII/],
  ['an address with two @ signs', { ADMIN_EMAIL: 'admin@@example.test' }, /plain ASCII/],
  ['an address without a domain ending', { ADMIN_EMAIL: 'admin@example' }, /plain ASCII/],
  ['an address with a space', { ADMIN_EMAIL: 'ad min@example.test' }, /plain ASCII/],
  ['an institution name the sign-in page cannot take', { INSTITUTION_NAME: 'A'.repeat(121) }, /at most 120/],
]) {
  test(`refuses ${label} and creates nothing`, async () => {
    const database = await newDatabase();
    const result = await setup(database, { ...settings(), ...change });
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, message);
    assert.equal(await tableCount(database), 0);
  });
}

test('refuses a database it did not create and changes nothing', async () => {
  const database = await newDatabase();
  await query(database, await readFile(path.join(dbDir, 'schema.sql'), 'utf8'));
  const tables = await tableCount(database);
  const [before] = await query(database, "select rolpassword from pg_authid where rolname = 'akademik_app'");

  const result = await setup(database, settings());
  assert.equal(result.code, 1, result.out);
  assert.match(result.out, /not created by db\/setup\.mjs/);
  assert.equal(await tableCount(database), tables);
  const [after] = await query(database, "select rolpassword from pg_authid where rolname = 'akademik_app'");
  assert.equal(after.rolpassword, before.rolpassword);
  assert.equal((await query(database, 'select 1 from users')).length, 0);
});

// Someone else's database may well have a table called install_info.
for (const [label, prepare] of [
  ['only a table of that name', ['create table install_info (installed_at timestamptz not null default now())']],
  ['the LibRead schema and an unmarked install_info', ['schema',
    'create table schema_migrations (filename text primary key, checksum text, duration_ms int, applied_at timestamptz default now())',
    'create table install_info (installed_at timestamptz not null default now())']],
  ['a marker of another product', ['schema',
    'create table schema_migrations (filename text primary key, checksum text, duration_ms int, applied_at timestamptz default now())',
    'create table install_info (product text, installed_at timestamptz default now())',
    "insert into install_info (product) values ('something-else')"]],
]) {
  test(`refuses a foreign database with ${label}`, async () => {
    const database = await newDatabase();
    for (const statement of prepare) {
      await query(database, statement === 'schema' ? await readFile(path.join(dbDir, 'schema.sql'), 'utf8') : statement);
    }
    // The role is shared by the whole server and may not exist yet when this runs first.
    const password = async () => (await query(database, "select rolpassword from pg_authid where rolname = 'akademik_app'"))[0]?.rolpassword;
    const before = await password();
    const tables = await tableCount(database);

    const result = await setup(database, settings());
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /not created by db\/setup\.mjs/);
    assert.equal(await password(), before);
    assert.equal(await tableCount(database), tables);
  });
}

test('the turnkey web service runs as the institution’s own library', async () => {
  const compose = await readFile(path.join(dbDir, '../docker-compose.turnkey.yml'), 'utf8');
  const web = compose.slice(compose.indexOf('\n  web:'), compose.indexOf('\n  caddy:'));
  for (const line of [
    'BRAND_MODE: institution', 'BRAND_NAME: ${INSTITUTION_NAME:?set INSTITUTION_NAME}',
    'BRAND_LOGO_FILE: ${BRAND_LOGO_FILE:-}', 'LOCAL_USER_ADMIN: "1"', '- ./brand:/app/brand:ro',
  ]) assert.ok(web.includes(line), line);
  assert.ok(!/LIBEDGE_/.test(compose), 'no LibEdge connection');
});
