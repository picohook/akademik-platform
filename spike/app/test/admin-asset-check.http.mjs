// Package 3a, real HTTP against the demo server (no database): the on-demand file check
// (POST /api/admin/assets/:id/check) and the scope parameter of the audit feed.
//   node test/admin-asset-check.http.mjs
// NOT covered: tenant isolation (needs the database), R2, and the 'unreadable' answer (a storage error other
// than not-found cannot be produced on a local disk; the UI side is covered by admin-package3a.browser).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = fileURLToPath(new URL('../', import.meta.url));
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks += 1; };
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

async function signIn(email) {
  const response = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'demo1234' }) });
  const cookies = response.headers.getSetCookie().map((line) => line.split(';')[0]);
  const csrf = decodeURIComponent((cookies.find((c) => c.startsWith('akademik_csrf=')) || '').split('=')[1] || '');
  return { cookie: cookies.join('; '), csrf };
}
const call = (who, path, { method = 'GET', csrf = true } = {}) => fetch(`${base}${path}`, {
  method, headers: { cookie: who.cookie, ...(csrf ? { 'x-csrf-token': who.csrf } : {}) },
});
const ASSET = '55555555-5555-5555-5555-555555555555';

try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
  const librarian = await signIn('librarian@example.edu.tr');
  const reader = await signIn('reader@example.edu.tr');

  let response = await call(librarian, `/api/admin/assets/${ASSET}/check`, { method: 'POST' });
  const found = await response.json();
  check(response.status === 200 && found.status === 'ok' && found.size > 0, 'a stored file is found, with its size');
  check(!JSON.stringify(found).includes('seed/'), 'the storage key is not returned');
  check(!Number.isNaN(Date.parse(found.checked_at)), 'the answer says when it was checked');

  response = await call(librarian, '/api/admin/assets/not-a-uuid/check', { method: 'POST' });
  check(response.status === 400, 'a malformed id is a 400');
  response = await call(librarian, '/api/admin/assets/00000000-0000-4000-8000-000000000000/check', { method: 'POST' });
  check(response.status === 404, 'an unknown asset is a 404');
  response = await call(reader, `/api/admin/assets/${ASSET}/check`, { method: 'POST' });
  check(response.status === 403, 'a reader may not check files');
  response = await call(librarian, `/api/admin/assets/${ASSET}/check`, { method: 'POST', csrf: false });
  check(response.status === 403, 'a POST without the CSRF token is refused');
  response = await call(librarian, `/api/admin/assets/${ASSET}/check`);
  check(response.status !== 200, 'a GET does not perform the check');

  response = await call(librarian, '/api/admin/activity?scope=changes');
  check(response.status === 200 && Array.isArray((await response.json()).events), 'scope=changes is accepted');
  response = await call(librarian, '/api/admin/activity?scope=everything');
  check(response.status === 400, 'an unknown scope is a 400');
  response = await call(reader, '/api/admin/activity?scope=changes');
  check(response.status === 403, 'a reader cannot read the audit feed');

  // a stored file that has gone from the storage: upload one, remove it from the disk, check it
  const uploadsDir = path.join(appDir, 'public', 'uploads');
  const before = new Set(await readdir(uploadsDir).catch(() => []));
  const sample = await readFile(path.join(appDir, 'public/seed/sample.pdf'));
  const form = new FormData();
  form.set('title', `check-test-${process.pid}`);
  form.set('file', new Blob([sample, Buffer.from(`\n%${process.pid}-${Date.now()}`)], { type: 'application/pdf' }), 'check-test.pdf');
  response = await fetch(`${base}/api/upload`, { method: 'POST', headers: { cookie: librarian.cookie, 'x-csrf-token': librarian.csrf }, body: form });
  const uploaded = await response.json();
  const created = (await readdir(uploadsDir)).filter((name) => !before.has(name));
  try {
    check(response.status < 300 && created.length === 1, `the upload created one file (status ${response.status})`);
    const assetId = uploaded.asset_id || uploaded.book?.asset_id || uploaded.id;
    response = await call(librarian, `/api/admin/assets/${assetId}/check`, { method: 'POST' });
    const present = await response.json();
    check(present.status === 'ok' && present.size > 0, 'the uploaded file is found: ' + JSON.stringify(present));
    await rm(path.join(uploadsDir, created[0]));
    response = await call(librarian, `/api/admin/assets/${assetId}/check`, { method: 'POST' });
    const gone = await response.json();
    check(response.status === 200 && gone.status === 'missing' && gone.size === null, 'a removed file is reported as missing, not as an error: ' + JSON.stringify(gone));
  } finally {
    for (const name of created) await rm(path.join(uploadsDir, name), { force: true });
  }

  // the budget: 30 checks a minute per person, then 429 with retry-after
  let limited = null;
  for (let i = 0; i < 40 && !limited; i += 1) {
    const r = await call(librarian, `/api/admin/assets/${ASSET}/check`, { method: 'POST' });
    if (r.status === 429) limited = r;
  }
  check(limited && Number(limited.headers.get('retry-after')) > 0, 'too many checks get a 429 with retry-after');
  response = await call(reader, `/api/admin/assets/${ASSET}/check`, { method: 'POST' });
  check(response.status === 403, 'the limit of one person does not change another person\'s answer');
  console.log(`admin-asset-check: ${checks} checks passed`);
} catch (error) {
  console.error('FAILED', error.stack || error);
  process.exitCode = 1;
} finally {
  server.kill();
}
