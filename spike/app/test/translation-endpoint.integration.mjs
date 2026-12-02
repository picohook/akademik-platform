import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { copyServerFiles } from './helpers/server-files.mjs';

// Real PostgreSQL + real HTTP server. The provider is a local HTTP double;
// no production or Cloudflare request is made by this test.
const exec = promisify(execFile);
const appDir = fileURLToPath(new URL('../', import.meta.url));
const repoDir = path.resolve(appDir, '../..');
const container = `libread-translation-${randomUUID()}`;
const A = 'a1111111-1111-4111-8111-111111111111';
const B = 'b2222222-2222-4222-8222-222222222222';
const dbPassword = randomBytes(18).toString('hex');
const appPassword = randomBytes(18).toString('hex');
const userPassword = randomBytes(18).toString('hex');
const token = `test-token-${randomBytes(12).toString('hex')}`;
let tempDir, admin, child, provider, providerPort;
let checks = 0;
const check = (value, message) => { assert.ok(value, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };
const docker = (...args) => exec('docker', args, { timeout: 90_000, maxBuffer: 1024 * 1024 }).then((r) => r.stdout.trim());
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function freePort() { const s = net.createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }
async function eventually(label, fn, timeout = 45_000) { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { if (await fn()) return; } catch (e) { last = e; } await pause(200); } throw new Error(`${label}: ${last?.message || 'timeout'}`); }
async function request(base, route, session, { method = 'GET', body, csrf = true, signal } = {}) {
  const headers = {};
  if (session) { headers.cookie = session.cookie; if (csrf) headers['x-csrf-token'] = session.csrf; }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal });
  const text = await response.text(); let data; try { data = JSON.parse(text); } catch {}
  return { status: response.status, data, text, cookies: response.headers.getSetCookie().map((c) => c.split(';')[0]) };
}
async function login(base, email) {
  const r = await request(base, '/api/login', null, { method: 'POST', body: { email, password: userPassword } });
  assert.equal(r.status, 200, `${email} login: ${r.text}`);
  const csrf = r.cookies.find((c) => c.startsWith('akademik_csrf='));
  return { cookie: r.cookies.join('; '), csrf: decodeURIComponent(csrf.slice('akademik_csrf='.length)) };
}

function providerDouble() {
  const state = { calls: 0, active: 0, aborted: 0, closed: 0 };
  const server = http.createServer((req, res) => {
    state.calls += 1;
    state.active += 1;
    let finished = false;
    const done = () => { if (!finished) { finished = true; state.active -= 1; state.closed += 1; } };
    req.on('aborted', () => { state.aborted += 1; done(); });
    res.on('close', done);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
      const text = body?.messages?.[1]?.content || '';
      const send = (status, payload, delay = 20) => {
        setTimeout(() => {
          if (res.destroyed || res.writableEnded) return;
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(payload));
          done();
        }, delay);
      };
      if (text.includes('__FAIL__')) return send(500, { success: false, error: 'mock provider failure' });
      if (text.includes('__TIMEOUT__')) return setTimeout(() => { if (!res.destroyed) send(200, { success: true, result: { choices: [{ message: { content: 'late' }, finish_reason: 'stop' }] } }); }, 5000);
      if (text.includes('__SLOW__')) return send(200, { success: true, result: { choices: [{ message: { content: 'SLOW_OK' }, finish_reason: 'stop' }] } }, 500);
      return send(200, {
        success: true,
        result: {
          choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          provider_debug_raw: 'RAW_PROVIDER_SENTINEL',
        },
      });
    });
  });
  return { server, state };
}

async function setup() {
  const parent = path.join(appDir, 'tmp'); await mkdir(parent, { recursive: true });
  tempDir = await mkdtemp(path.join(parent, 'translation-http-'));
  const sandbox = path.join(tempDir, 'app'); await mkdir(sandbox, { recursive: true });
  await copyServerFiles(appDir, sandbox);
  await docker('run', '--detach', '--rm', '--name', container, '--tmpfs', '/var/lib/postgresql/data',
    '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_USER=translation_admin', '--env', 'POSTGRES_DB=translation_test', '--env', `POSTGRES_PASSWORD=${dbPassword}`, 'postgres:16-alpine');
  const port = Number((await docker('port', container, '5432/tcp')).match(/:(\d+)\s*$/)?.[1]);
  await eventually('db ready', async () => {
    const c = new pg.Client({ connectionString: `postgres://translation_admin:${dbPassword}@127.0.0.1:${port}/translation_test`, connectionTimeoutMillis: 1000 });
    try { await c.connect(); return true; } finally { await c.end().catch(() => {}); }
  }, 60_000);
  admin = new pg.Client({ connectionString: `postgres://translation_admin:${dbPassword}@127.0.0.1:${port}/translation_test` }); await admin.connect();
  await admin.query(await readFile(path.join(repoDir, 'db/schema.sql'), 'utf8'));
  // Apply the existing SQL tail used by this harness: login/settings/usage,
  // favorites (031), then 032 on top. Migration 017 contains psql meta-commands
  // and is not a normal SQL migration for the app role.
  for (const file of ['018-tenant-for-login.sql', '028-ai-usage.sql', '029-admin-settings.sql', '030-ai-usage-labels.sql', '031-book-favorites.sql', '032-translation-usage.sql', '034-translation-metrics.sql']) {
    await admin.query(await readFile(path.join(repoDir, 'db/migrations', file), 'utf8'));
  }
  const migrationFiles = ['018-tenant-for-login.sql', '028-ai-usage.sql', '029-admin-settings.sql', '030-ai-usage-labels.sql', '031-book-favorites.sql', '032-translation-usage.sql', '034-translation-metrics.sql'];
  check(migrationFiles.at(-1) === '034-translation-metrics.sql', '034 is applied after 032');
  await admin.query(`alter role akademik_app password '${appPassword}'`);
  const salt = randomBytes(16).toString('hex');
  const hash = `scrypt$${salt}$${scryptSync(userPassword, salt, 64).toString('hex')}`;
  await admin.query(`insert into tenants(id,name,slug,status) values ($1,'Tenant A','tenant-a','active'),($2,'Tenant B','tenant-b','active')`, [A, B]);
  const users = {
    adminA: randomUUID(), readerA: randomUUID(), librarianA: randomUUID(), readerB: randomUUID(), adminB: randomUUID(), readerC: randomUUID(),
  };
  const insert = (id, tenant, email, name, role) => admin.query('insert into users(id,tenant_id,email,display_name,role,password_hash) values ($1,$2,$3,$4,$5,$6)', [id, tenant, email, name, role, hash]);
  await insert(users.adminA, A, 'admin-a@test', 'Admin A', 'admin');
  await insert(users.readerA, A, 'reader-a@test', 'Reader A', 'reader');
  await insert(users.librarianA, A, 'librarian-a@test', 'Librarian A', 'librarian');
  await insert(users.readerC, A, 'reader-c@test', 'Reader C', 'reader');
  await insert(users.adminB, B, 'admin-b@test', 'Admin B', 'admin');
  await insert(users.readerB, B, 'reader-b@test', 'Reader B', 'reader');
  const providerPortValue = await freePort();
  const p = providerDouble();
  await new Promise((resolve) => p.server.listen(providerPortValue, '127.0.0.1', resolve));
  provider = p.server; providerPort = providerPortValue;
  const appPort = await freePort();
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: sandbox,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: `postgres://akademik_app:${appPassword}@127.0.0.1:${port}/translation_test`,
      PORT: String(appPort), DEMO_TENANT_ID: A, SESSION_SECRET: randomBytes(32).toString('hex'),
      TRANSLATION_ENABLED: '1', TRANSLATION_CLOUDFLARE_ACCOUNT_ID: 'test-account',
      TRANSLATION_CLOUDFLARE_API_TOKEN: token, TRANSLATION_CLOUDFLARE_API_BASE: `http://127.0.0.1:${providerPort}`,
      TRANSLATION_TIMEOUT_MS: '1000', TRANSLATION_USER_PER_MINUTE: '10', TRANSLATION_USER_PER_DAY: '20', TRANSLATION_GLOBAL_PER_DAY: '50',
    },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let logs = '';
  child.stdout.on('data', (c) => { logs += c; });
  child.stderr.on('data', (c) => { logs += c; });
  await eventually('app ready', async () => {
    assert.equal(child.exitCode, null, logs);
    return (await fetch(`http://127.0.0.1:${appPort}/api/health`)).ok;
  }, 60_000);
  return { base: `http://127.0.0.1:${appPort}`, users, logs: () => logs, provider: p.state };
}

async function main() {
  const { base, users, logs, provider: providerState } = await setup();
  const adminA = await login(base, 'admin-a@test');
  const readerA = await login(base, 'reader-a@test');
  const readerB = await login(base, 'reader-b@test');
  const librarianA = await login(base, 'librarian-a@test');
  const adminB = await login(base, 'admin-b@test');
  const readerC = await login(base, 'reader-c@test');
  const tx = (session, body, opts = {}) => request(base, '/api/translation', session, { method: 'POST', body, ...opts });
  const payload = (text = 'Kısa seçim') => ({ text, sourceLang: 'tr', targetLang: 'en' });

  // Auth/CSRF and default-off behavior.
  same((await tx(null, payload())).status, 401, 'unauthenticated translation 401');
  same((await tx(readerA, payload(), { csrf: false })).status, 403, 'CSRF-less translation 403');
  same((await tx(readerA, payload())).status, 503, 'default-off endpoint 503');
  same(providerState.calls, 0, 'default-off makes no provider call');

  // Admin-only, tenant-bound settings. Reader/librarian/other tenant admin cannot write.
  same((await request(base, '/api/admin/translation-settings', readerA)).status, 403, 'reader settings 403');
  same((await request(base, '/api/admin/translation-settings', librarianA)).status, 403, 'librarian settings 403');
  same((await request(base, '/api/admin/translation-settings', adminB)).status, 403, 'other tenant admin settings 403');
  same((await request(base, '/api/admin/translation-settings', adminA)).status, 200, 'deployment admin settings 200');
  same((await request(base, '/api/admin/translation-settings', readerA, { method: 'PUT', body: { enabled: true }, csrf: false })).status, 403, 'CSRF-less settings 403');
  same((await request(base, '/api/admin/translation-settings', readerA, { method: 'PUT', body: { enabled: true } })).status, 403, 'reader settings write 403');
  same((await request(base, '/api/admin/translation-settings', adminB, { method: 'PUT', body: { enabled: true } })).status, 403, 'other tenant settings write 403');

  const enabled = await request(base, '/api/admin/translation-settings', adminA, {
    method: 'PUT', body: { enabled: true, perMinute: 10, perUserDay: 1, perGlobalDay: 2 },
  });
  same(enabled.status, 200, 'admin enables translation');
  const audit = (await admin.query(
    `select action, detail from admin_audit_log where action = 'translation.settings.update' order by id desc limit 1`,
  )).rows[0];
  check(audit && audit.detail && Object.prototype.hasOwnProperty.call(audit.detail, 'before') && Object.prototype.hasOwnProperty.call(audit.detail, 'after'), 'audit before/after exists');
  same(audit.detail.after.enabled, true, 'audit after enabled');
  check(!JSON.stringify(audit.detail).includes('Kısa seçim'), 'audit has no selected text');
  check(!JSON.stringify(audit.detail).includes(token), 'audit has no API token');

  // Normal call; the success contract has the expected translation field, and
  // never exposes usage counters, raw provider payload or token.
  const success = await tx(readerA, payload('Kısa seçim'));
  same(success.status, 200, 'enabled translation 200');
  same(success.data.translation, 'OK', 'translation field in successful response');
  same(Object.keys(success.data).sort(), ['sourceLang', 'targetLang', 'translation'], 'success contract has only translation/languages');
  check(!('usage' in success.data) && !('used' in success.data), 'successful response exposes no counters');
  check(!success.text.includes('RAW_PROVIDER_SENTINEL') && !success.text.includes(token), 'successful response does not leak provider/token');
  same(providerState.calls, 1, 'one provider call');
  await pause(100);
  console.log(logs());
  const okMetrics = (await admin.query("select samples, failures, timeouts, latency_ms from translation_usage_daily where scope='global' and subject='-' and day=(now() at time zone 'utc')::date")).rows[0];
  same(okMetrics?.samples, 1, 'success records one latency sample');
  same(okMetrics?.failures, 0, 'success records no failure');
  check(Number(okMetrics?.latency_ms) >= 0, 'success records latency without content');

  // Concurrent global quota: two tenants and three users, cap 2.
  await admin.query('truncate translation_usage_daily');
  const beforeGlobal = providerState.calls;
  const slow = (session) => tx(session, payload('__SLOW__'));
  const concurrent = await Promise.all([slow(readerA), slow(readerB), slow(readerC)]);
  const successes = concurrent.filter((r) => r.status === 200);
  const limited = concurrent.filter((r) => r.status === 429);
  same(successes.length, 2, 'concurrent global cap allows exactly two');
  same(limited.length, 1, 'concurrent global cap rejects third');
  check(providerState.calls - beforeGlobal <= 2, 'no provider call past global cap');
  const globalUsed = (await admin.query("select used from translation_usage_daily where scope='global' and subject='-' and day=(now() at time zone 'utc')::date")).rows[0]?.used;
  same(globalUsed, 2, 'global counter is exactly two across tenants');

  // Per-user quota: reset and use readerA twice sequentially.
  await admin.query('truncate translation_usage_daily');
  await request(base, '/api/admin/translation-settings', adminA, { method: 'PUT', body: { enabled: true, perMinute: 10, perUserDay: 1, perGlobalDay: 10 } });
  same((await tx(readerA, payload())).status, 200, 'per-user first success');
  same((await tx(readerA, payload())).status, 429, 'per-user second blocked');

  // Provider failure and timeout refund completed-use quota, but keep attempt counts.
  await admin.query('truncate translation_usage_daily');
  await request(base, '/api/admin/translation-settings', adminA, { method: 'PUT', body: { enabled: true, perMinute: 10, perUserDay: 5, perGlobalDay: 10, perUserAttemptsDay: 10, perGlobalAttemptsDay: 20 } });
  const fail = await tx(readerA, payload('__FAIL__'));
  same(fail.status, 502, 'provider failure 502');
  check(!fail.text.includes('__FAIL__') && !fail.text.includes(token) && !fail.text.includes('RAW_PROVIDER_SENTINEL'), 'error response does not leak content/token/raw');
  const failUsed = (await admin.query("select coalesce(sum(used),0)::int as n from translation_usage_daily where day=(now() at time zone 'utc')::date")).rows[0].n;
  same(failUsed, 0, 'provider failure refunds completed-use quota');
  const failAttempts = (await admin.query("select coalesce(sum(attempts),0)::int as n from translation_usage_daily where day=(now() at time zone 'utc')::date")).rows[0].n;
  same(failAttempts, 2, 'failure remains counted in global+user attempts');
  const timeout = await tx(readerB, payload('__TIMEOUT__'));
  same(timeout.status, 504, 'provider timeout 504');
  const timeoutUsed = (await admin.query("select coalesce(sum(used),0)::int as n from translation_usage_daily where day=(now() at time zone 'utc')::date")).rows[0].n;
  same(timeoutUsed, 0, 'timeout refunds completed-use quota');
  const timeoutAttempts = (await admin.query("select coalesce(sum(attempts),0)::int as n from translation_usage_daily where day=(now() at time zone 'utc')::date")).rows[0].n;
  same(timeoutAttempts, 4, 'timeout remains counted in global+user attempts');
  const failureMetrics = (await admin.query("select failures, timeouts, samples from translation_usage_daily where scope='global' and subject='-' and day=(now() at time zone 'utc')::date")).rows[0];
  same(failureMetrics?.failures, 1, 'provider failure records a failure count');
  same(failureMetrics?.timeouts, 1, 'timeout records a timeout count');
  same(failureMetrics?.samples, 2, 'each provider attempt contributes one latency sample');
  const usageResponse = await request(base, '/api/admin/translation-settings', adminA);
  same(usageResponse.status, 200, 'admin usage summary readable');
  check(Number(usageResponse.data.usageSummary?.failures || 0) >= 1, 'admin summary exposes failure aggregate');
  check(!JSON.stringify(usageResponse.data.usageSummary || {}).includes('__FAIL__'), 'usage summary contains no selected text');
  await pause(1200);
  same(providerState.active, 0, 'no in-flight provider request after timeout');
  provider.closeAllConnections?.();
  await pause(100);
  const openAfterTimeout = await new Promise((resolve) => provider.getConnections((e, n) => resolve(n)));
  same(openAfterTimeout, 0, 'provider sockets closed after timeout');

  // Client cancellation: abort after the request reaches the provider, then check refund and sockets.
  await admin.query('truncate translation_usage_daily');
  const controller = new AbortController();
  const pending = tx(readerC, payload('__SLOW__'), { signal: controller.signal }).catch((e) => ({ aborted: String(e?.name) }));
  await pause(100);
  controller.abort();
  await pending;
  await pause(700);
  const cancelUsed = (await admin.query("select coalesce(sum(used),0)::int as n from translation_usage_daily where day=(now() at time zone 'utc')::date")).rows[0].n;
  same(cancelUsed, 0, 'client cancellation refunds completed-use quota');
  same(providerState.active, 0, 'no in-flight provider request after cancellation');
  provider.closeAllConnections?.();
  await pause(100);
  const openAfterCancel = await new Promise((resolve) => provider.getConnections((e, n) => resolve(n)));
  same(openAfterCancel, 0, 'provider sockets closed after cancellation');

  // Repeated cancellation must hit the independent attempt limit; refunded
  // completed-use quota cannot create unbounded provider calls.
  await admin.query('truncate translation_usage_daily');
  await request(base, '/api/admin/translation-settings', adminA, {
    method: 'PUT', body: { enabled: true, perMinute: 10, perUserDay: 1, perGlobalDay: 2, perUserAttemptsDay: 2, perGlobalAttemptsDay: 10 },
  });
  const beforeAttemptCalls = providerState.calls;
  for (let i = 0; i < 2; i += 1) {
    const ac = new AbortController();
    const p = tx(readerA, payload('__SLOW__'), { signal: ac.signal }).catch(() => null);
    await pause(100);
    ac.abort();
    await p;
    await pause(150);
  }
  const attemptsUsed = (await admin.query("select used, attempts from translation_usage_daily where scope='user' and subject=$1 and day=(now() at time zone 'utc')::date", [users.readerA])).rows[0];
  same(attemptsUsed.used, 0, 'cancelled attempts leave completed use at zero');
  same(attemptsUsed.attempts, 2, 'two cancelled attempts counted independently');
  const attemptLimited = await tx(readerA, payload());
  same(attemptLimited.status, 429, 'third attempt blocked before provider call');
  same(attemptLimited.data.error, 'attempt_user_limit', 'attempt quota error code');
  await pause(200);
  same(providerState.calls, beforeAttemptCalls + 2, 'attempt cap prevents an additional provider call');

  // Migration/role/RLS facts.
  const columns = (await admin.query(
    "select column_name from information_schema.columns where table_name='translation_usage_daily' order by ordinal_position",
  )).rows.map((row) => row.column_name);
  same(columns, ['day', 'scope', 'subject', 'used', 'attempts', 'failures', 'timeouts', 'latency_ms', 'samples'], 'counter table columns');
  const table = (await admin.query("select relrowsecurity from pg_class where relname='translation_usage_daily'")).rows[0];
  same(table.relrowsecurity, false, 'translation counters intentionally have no RLS (global counters, no tenant content)');
  for (const privilege of ['select', 'insert', 'update', 'delete']) {
    same((await admin.query(`select has_table_privilege('akademik_app','translation_usage_daily',$1) as ok`, [privilege])).rows[0].ok, true, `app role ${privilege} permission`);
  }
  const readerSettings = await request(base, '/api/admin/translation-settings', readerA);
  same(readerSettings.status, 403, 'reader cannot read counter usage through settings API');
  check(!readerSettings.text.includes('usage') && !readerSettings.text.includes('attempts'), 'reader response exposes no counters');

  // Logs must not contain selected text, token or raw provider payload.
  const appLog = logs();
  check(!appLog.includes('Kısa seçim'), 'app logs do not contain selected text');
  check(!appLog.includes(token), 'app logs do not contain API token');
  check(!appLog.includes('RAW_PROVIDER_SENTINEL'), 'app logs do not contain raw provider payload');
  console.log(JSON.stringify({ passed: true, checks, providerCalls: providerState.calls }));
}

try { await main(); }
finally {
  if (child) child.kill();
  if (provider) await new Promise((resolve) => provider.close(resolve));
  if (admin) await admin.end().catch(() => {});
  await docker('stop', container).catch(() => {});
  await docker('rm', '--force', container).catch(() => {});
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
}







