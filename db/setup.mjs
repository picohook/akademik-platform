#!/usr/bin/env node
// Install or upgrade a self-hosted (turnkey) LibRead database.
//
// One command for both, safe to run again:
//   - empty database: schema.sql, the migration registry, then pending migrations,
//     then the institution tenant and its first administrator;
//   - database this script created: pending migrations only.
//
// No demo content, no demo accounts, and the app role never keeps the scaffold
// password schema.sql creates it with.
//
// It refuses any database that has tables but was not created by it. In particular
// it must never be pointed at LibEdge's own production database.
//
// Env (see .env.turnkey.example):
//   DATABASE_ADMIN_URL, APP_DB_PASSWORD, SESSION_SECRET, INSTITUTION_NAME   always
//   ADMIN_EMAIL, ADMIN_PASSWORD (+ ADMIN_NAME)          until an administrator exists
//   DEMO_TENANT_ID   optional; the server's name for "this installation's tenant"

import { spawnSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFiles, REGISTRY_DDL } from './migrate.mjs';

const dbDir = path.dirname(fileURLToPath(import.meta.url));
const pg = createRequire(path.join(dbDir, '../spike/app/package.json'))('pg');

// Different from the migration runner's key: that runner is a child of this process
// and takes its own lock while this one is still held.
const SETUP_LOCK_KEY = 8_026_071_002;
const DEFAULT_TENANT_ID = '11111111-1111-1111-1111-111111111111';
// Written into install_info; only a database carrying it is upgraded.
const PRODUCT = 'libread-turnkey';
// The same shape the panel accepts (spike/app/user-admin.mjs): an address the sign-in
// form rejects would leave an installation with no usable administrator.
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

// 001-017 predate the runner and are already part of schema.sql.
const IN_SCHEMA_THROUGH = 17;
// Migrations that only move LibEdge's own production data. They cannot run on any
// other database (023 stops because LibEdge's tenant is missing). A new migration of
// this kind has to be added here (one that stops on a new database fails db/setup.test.mjs).
const LIBEDGE_ONLY = ['023-oa-global-catalog.sql'];

const KNOWN_DEFAULTS = [
  'akademik_app_dev', 'demo1234', 'change-me-in-production',
  'dev-only-session-secret-change-me',
];

function required(env, name) {
  const value = String(env[name] || '').trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function secret(env, name, minLength) {
  const value = required(env, name);
  if (KNOWN_DEFAULTS.includes(value)) throw new Error(`${name} is a published default; choose your own`);
  if (value.length < minLength) throw new Error(`${name} must be at least ${minLength} characters`);
  return value;
}

function readConfig(env) {
  const appPassword = secret(env, 'APP_DB_PASSWORD', 16);
  // The password is placed inside a postgres:// URL by the compose file.
  if (!/^[A-Za-z0-9_-]+$/.test(appPassword)) {
    throw new Error('APP_DB_PASSWORD may contain only letters, digits, "-" and "_"');
  }
  secret(env, 'SESSION_SECRET', 32);
  const institution = required(env, 'INSTITUTION_NAME');
  // The web service shows this name on the sign-in page and refuses a longer one
  // (spike/app/branding.mjs): say so here instead of leaving it restarting.
  if (institution.length > 120) throw new Error('INSTITUTION_NAME must be at most 120 characters');
  const tenantId = String(env.DEMO_TENANT_ID || DEFAULT_TENANT_ID).trim();
  return {
    adminUrl: required(env, 'DATABASE_ADMIN_URL'),
    appPassword,
    institution,
    tenantId,
  };
}

function readAdmin(env) {
  const email = required(env, 'ADMIN_EMAIL').toLowerCase();
  // The server lower-cases the typed address with Turkish rules, so a non-ASCII
  // address could be stored in a form that never matches at sign-in.
  if (!EMAIL.test(email)) throw new Error('ADMIN_EMAIL must be a plain ASCII e-mail address such as admin@kurum.edu.tr');
  return {
    email,
    name: String(env.ADMIN_NAME || '').trim() || email,
    password: secret(env, 'ADMIN_PASSWORD', 12),
  };
}

// Same format as hashPassword() in spike/app/server.mjs.
function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(String(password), salt, 64).toString('hex')}`;
}

async function transaction(client, fn) {
  await client.query('begin');
  try {
    const result = await fn();
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  }
}

// ALTER ROLE takes no parameters, hence the literal.
const setAppPassword = (client, password) =>
  client.query(`alter role akademik_app password ${client.escapeLiteral(password)}`);

// A table called install_info proves nothing: another application may have one. Ask for
// our marker, next to the registry and the tables this script builds, before changing anything.
async function isOurInstall(client) {
  const { rows: [{ complete }] } = await client.query(
    `select to_regclass('public.schema_migrations') is not null
        and to_regclass('public.tenants') is not null
        and to_regclass('public.users') is not null
        and exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'install_info'
                       and column_name = 'product') as complete`,
  );
  if (!complete) return false;
  return (await client.query('select 1 from public.install_info where product = $1', [PRODUCT])).rowCount > 0;
}

async function prepareSchema(client, config) {
  if (await isOurInstall(client)) {
    await setAppPassword(client, config.appPassword);
    console.log('  existing installation: applying pending migrations');
    return;
  }
  const { rows: [{ tables }] } = await client.query(
    "select count(*)::int as tables from pg_tables where schemaname = 'public'",
  );
  if (tables > 0) {
    throw new Error('this database already has tables and was not created by db/setup.mjs; nothing was changed');
  }

  const schema = await readFile(path.join(dbDir, 'schema.sql'), 'utf8');
  const recorded = (await loadFiles()).filter((file) =>
    Number(file.name.split('-')[0]) <= IN_SCHEMA_THROUGH || LIBEDGE_ONLY.includes(file.name));

  // All or nothing: a half-built schema, or a committed scaffold password, is never left behind.
  await transaction(client, async () => {
    await client.query(schema);
    await setAppPassword(client, config.appPassword);
    await client.query(REGISTRY_DDL);
    for (const file of recorded) {
      await client.query(
        'insert into schema_migrations (filename, checksum, duration_ms) values ($1, $2, 0)',
        [file.name, file.checksum],
      );
    }
    await client.query(
      'create table install_info (product text not null, installed_at timestamptz not null default now())');
    await client.query('revoke all on install_info from public, akademik_app');
    await client.query('insert into install_info (product) values ($1)', [PRODUCT]);
  });
  console.log(`  new installation: schema created, ${recorded.length} migration(s) recorded without running`);
}

function runMigrations(adminUrl) {
  const result = spawnSync(process.execPath, [path.join(dbDir, 'migrate.mjs')], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_ADMIN_URL: adminUrl },
  });
  if (result.status !== 0) throw new Error('migrations failed (see above)');
}

async function ensureAdmin(client, config, env) {
  const { rows: [{ admins }] } = await client.query(
    `select count(*)::int as admins from users where tenant_id = $1 and role = 'admin'`,
    [config.tenantId],
  );
  // An existing administrator is never touched: re-running must not reset a password.
  if (admins > 0) {
    console.log('  administrator exists: ADMIN_* settings ignored');
    return;
  }
  const admin = readAdmin(env);
  await transaction(client, async () => {
    const tenant = await client.query(
      `insert into tenants (id, name, slug, status) values ($1, $2, 'kurum', 'active')
       on conflict (id) do nothing returning id`,
      [config.tenantId, config.institution],
    );
    await client.query(
      `insert into users (tenant_id, email, display_name, role, password_hash)
       values ($1, $2, $3, 'admin', $4)`,
      [config.tenantId, admin.email, admin.name, hashPassword(admin.password)],
    );
    // Access is fail-closed and an upload joins no collection, so without a
    // tenant-wide grant nobody could open anything. Only for a new tenant: a grant
    // an administrator later revokes stays revoked.
    if (tenant.rowCount) {
      await client.query(
        `insert into grants (tenant_id, subject_type, subject_id, scope_type, source, status)
         values ($1, 'tenant', $1, 'all', 'manual', 'active')`,
        [config.tenantId],
      );
    }
  });
  console.log(`  administrator created: ${admin.email}`);
}

async function main(env) {
  const config = readConfig(env);
  const client = new pg.Client({ connectionString: config.adminUrl });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [SETUP_LOCK_KEY]);
    // Check the administrator settings before building anything, so a typo fails early.
    if (!await isOurInstall(client)) readAdmin(env);
    await prepareSchema(client, config);
    runMigrations(config.adminUrl);
    await ensureAdmin(client, config, env);
    console.log('  setup complete');
  } finally {
    await client.end().catch(() => {});
  }
}

main(process.env).catch((error) => {
  console.error(`\n  setup failed: ${error.message}`);
  process.exitCode = 1;
});
