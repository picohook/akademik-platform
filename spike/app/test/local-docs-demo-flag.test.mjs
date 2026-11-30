import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const appDir = fileURLToPath(new URL('../', import.meta.url));
async function freePort() { const s = net.createServer(); s.listen(0, '127.0.0.1'); await new Promise(r => s.once('listening', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
async function start(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: appDir,
    env: { ...process.env, ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw new Error(log);
    try { if ((await fetch(base + '/api/health')).ok) return { child, base }; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  child.kill();
  throw new Error('server did not start');
}
async function config(env) {
  const { child, base } = await start(env);
  try {
    const response = await fetch(base + '/api/config');
    return (await response.json()).localDocumentsEnabled;
  } finally { child.kill(); }
}

test('prototype flag is ignored in production', async () => {
  assert.equal(await config({ APP_ENV: 'production', NODE_ENV: 'production', LOCAL_DOCUMENTS_PROTOTYPE: '1' }), false);
});

test('prototype flag enables the local feature only outside production', async () => {
  assert.equal(await config({ APP_ENV: 'development', NODE_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' }), true);
});
