import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';

const MAX_BYTES = 4096;
async function readStatus(directory, kind, now) {
  let file;
  try {
    file = await open(path.join(directory, `${kind}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_BYTES) return { state: 'invalid' };
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > MAX_BYTES) return { state: 'invalid' };
    const value = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
    const scopes = kind === 'backup' ? ['local', 'offsite'] : ['production', 'generic'];
    const statuses = kind === 'backup' ? ['success'] : ['success', 'failed'];
    const timestamp = Date.parse(value?.completedAt);
    if (!scopes.includes(value?.scope) || !statuses.includes(value?.status)
        || typeof value?.completedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value.completedAt)
        || !Number.isFinite(timestamp) || timestamp > now + 300_000
        || !/^(?:[a-f0-9]{64})?$/.test(value?.archiveSha256 ?? '')) return { state: 'invalid' };
    // Allowlist only. Never pass paths, logs, credentials or other JSON fields on.
    return { state: 'recorded', status: value.status, scope: value.scope,
      completedAt: value.completedAt, archiveSha256: value.archiveSha256 || null,
      stale: now - timestamp > (kind === 'backup' ? 36 : 30 * 24) * 3600_000 };
  } catch (error) {
    return { state: error.code === 'ENOENT' ? 'missing' : 'unavailable' };
  } finally { await file?.close(); }
}

export async function readOpsStatus(directory = process.env.LIBREAD_OPS_STATUS_DIR, now = Date.now()) {
  if (!directory) return { configured: false, backup: { state: 'missing' }, restore: { state: 'missing' } };
  const [backup, restore] = await Promise.all(['backup', 'restore'].map(kind => readStatus(directory, kind, now)));
  return { configured: true, backup, restore,
    restoreMatchesLatestBackup: Boolean(backup.archiveSha256 && backup.archiveSha256 === restore.archiveSha256) };
}
