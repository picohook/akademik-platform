import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readOpsStatus } from '../ops-status.mjs';

const exec = promisify(execFile);
const scripts = fileURLToPath(new URL('../../../scripts/', import.meta.url));
const now = Date.parse('2026-12-02T12:00:00Z');
const sha = 'a'.repeat(64);
const backup = { status: 'success', scope: 'offsite', completedAt: '2026-12-02T10:00:00Z', archiveSha256: sha };
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'libread-ops-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function put(dir, name, value) { await writeFile(path.join(dir, `${name}.json`), JSON.stringify(value)); }

test('unconfigured and absent records never report success', async t => {
  assert.equal((await readOpsStatus('')).configured, false);
  const result = await readOpsStatus(await fixture(t), now);
  assert.equal(result.backup.state, 'missing');
  assert.equal(result.restore.state, 'missing');
  assert.equal(result.restoreMatchesLatestBackup, false);
});
test('only allowlisted metadata is returned, and archive identity is explicit', async t => {
  const dir = await fixture(t);
  await put(dir, 'backup', { ...backup, token: 'private', path: '/private/archive' });
  await put(dir, 'restore', { ...backup, scope: 'production' });
  const result = await readOpsStatus(dir, now);
  assert.equal(result.restoreMatchesLatestBackup, true);
  assert.equal(result.backup.stale, false);
  assert.equal(JSON.stringify(result).includes('private'), false);
  await put(dir, 'restore', { ...backup, scope: 'generic', archiveSha256: 'b'.repeat(64) });
  const other = await readOpsStatus(dir, now);
  assert.equal(other.restoreMatchesLatestBackup, false);
  assert.equal(other.restore.scope, 'generic');
});
test('failed restore remains failed even for the latest archive', async t => {
  const dir = await fixture(t);
  await put(dir, 'backup', backup);
  await put(dir, 'restore', { ...backup, status: 'failed', scope: 'production' });
  const result = await readOpsStatus(dir, now);
  assert.equal(result.restore.status, 'failed');
  assert.equal(result.restoreMatchesLatestBackup, true);
});
test('old backup and restore dates are independently marked stale', async t => {
  const dir = await fixture(t);
  await put(dir, 'backup', { ...backup, completedAt: '2026-11-30T00:00:00Z' });
  await put(dir, 'restore', { ...backup, scope: 'production', completedAt: '2026-10-01T00:00:00Z' });
  const result = await readOpsStatus(dir, now);
  assert.equal(result.backup.stale, true);
  assert.equal(result.restore.stale, true);
});
test('future, malformed and oversized records cannot appear healthy', async t => {
  const dir = await fixture(t);
  for (const value of [{ ...backup, completedAt: '2099-01-01T00:00:00Z' }, { ...backup, scope: 'unknown' }, { ...backup, archiveSha256: '../private' }, null]) {
    await put(dir, 'backup', value);
    assert.notEqual((await readOpsStatus(dir, now)).backup.state, 'recorded');
  }
  await writeFile(path.join(dir, 'backup.json'), '{');
  assert.notEqual((await readOpsStatus(dir, now)).backup.state, 'recorded');
  await writeFile(path.join(dir, 'backup.json'), ' '.repeat(5000));
  assert.equal((await readOpsStatus(dir, now)).backup.state, 'invalid');
});
test('symlink records are not followed', async t => {
  const dir = await fixture(t);
  await put(dir, 'secret', backup);
  await symlink(path.join(dir, 'secret.json'), path.join(dir, 'backup.json'));
  assert.equal((await readOpsStatus(dir, now)).backup.state, 'unavailable');
});
test('shell publisher produces a consumable status without copying secrets', async t => {
  const dir = await fixture(t);
  await exec('bash', ['-c', 'source "$1"; write_ops_status backup success offsite "$2"', 'test', path.join(scripts, 'ops-status.sh'), sha], {
    env: { ...process.env, LIBREAD_OPS_STATUS_DIR: dir },
  });
  const result = await readOpsStatus(dir);
  assert.equal(result.backup.status, 'success');
  assert.equal(result.backup.archiveSha256, sha);
});
test('restore preflight failure publishes failure and keeps its failing exit code', async t => {
  const dir = await fixture(t);
  await assert.rejects(exec('bash', [path.join(scripts, 'restore-test-oracle.sh'), path.join(dir, 'missing.age'), path.join(dir, 'missing.key')], {
    env: { ...process.env, LIBREAD_OPS_STATUS_DIR: dir, RESTORE_SKIP_PROD_CHECKS: '1' },
  }), error => error.code === 2);
  const record = JSON.parse(await readFile(path.join(dir, 'restore.json'), 'utf8'));
  assert.equal(record.status, 'failed');
  assert.equal(record.scope, 'generic');
  assert.equal(record.archiveSha256, '');
});
