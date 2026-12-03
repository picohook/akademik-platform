import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('ops endpoint requires a live platform-admin session and returns only status metadata', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ops-http-'));
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const secret = randomBytes(32).toString('hex');
  const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', SESSION_SECRET: secret, LIBREAD_OPS_STATUS_DIR: dir };
  delete env.DATABASE_URL;
  const child = spawn(process.execPath, ['server.mjs'], { cwd: fileURLToPath(new URL('../', import.meta.url)), env, stdio: 'ignore' });
  t.after(async () => { child.kill(); await once(child, 'exit').catch(() => {}); await rm(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(ready, 'local fixture server started');
  const endpoint = `${base}/api/admin/ops-status`;
  assert.equal((await fetch(endpoint)).status, 401);
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) });
  assert.equal(login.status, 200);
  const token = login.headers.getSetCookie().find(c => c.startsWith('akademik_session=')).split(';')[0].slice('akademik_session='.length);
  const fixture = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
  // Synthetic local sessions only, signed with this test process's random secret.
  const cookie = changes => {
    const body = Buffer.from(JSON.stringify({ ...fixture, ...changes })).toString('base64url');
    return `akademik_session=${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
  };
  for (const changes of [{}, { role: 'reader' }, { role: 'admin', tenant: 'other-institution' }]) {
    assert.equal((await fetch(endpoint, { headers: { cookie: cookie(changes) } })).status, 403);
  }
  assert.equal((await fetch(endpoint, { headers: { cookie: cookie({ role: 'admin', exp: 1 }) } })).status, 401);
  await writeFile(path.join(dir, 'backup.json'), JSON.stringify({ status: 'success', scope: 'local', completedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), archiveSha256: '', token: 'must-not-leak' }));
  const response = await fetch(endpoint, { headers: { cookie: cookie({ role: 'admin' }) } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.backup.status, 'success');
  assert.equal(body.restore.state, 'missing');
  assert.equal(JSON.stringify(body).includes('must-not-leak'), false);
});
