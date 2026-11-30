import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  normalizeLocalDocsSetting,
  createLocalDocsSettings,
  LOCAL_DOCS_SETTINGS_KEY,
} from '../local-docs-settings.mjs';

test('local documents default to disabled and only a literal true enables them', () => {
  assert.deepEqual(normalizeLocalDocsSetting(undefined), { enabled: false });
  assert.deepEqual(normalizeLocalDocsSetting(null), { enabled: false });
  assert.deepEqual(normalizeLocalDocsSetting({ enabled: 'true' }), { enabled: false });
  assert.deepEqual(normalizeLocalDocsSetting({ enabled: 1 }), { enabled: false });
  assert.deepEqual(normalizeLocalDocsSetting({ enabled: true }), { enabled: true });
});

test('a missing setting reads as disabled', async () => {
  const store = createLocalDocsSettings({
    withPlain: async fn => fn({ query: async () => ({ rows: [] }) }),
    withDb: async fn => fn({ query: async () => ({ rows: [] }) }),
  });
  assert.deepEqual(await store.get(), { enabled: false });
});

test('save writes the setting and one audit row with before/after', async () => {
  const calls = [];
  const client = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (/select value from app_settings/i.test(sql)) return { rows: [{ value: { enabled: false } }] };
      return { rows: [] };
    },
  };
  const store = createLocalDocsSettings({
    withPlain: async fn => fn(client),
    withDb: async fn => fn(client),
  });
  const result = await store.save('admin-1', { enabled: true });
  assert.deepEqual(result, { before: { enabled: false }, after: { enabled: true } });
  assert.ok(calls.some(call => /insert into app_settings/i.test(call.sql)
    && call.params[0] === LOCAL_DOCS_SETTINGS_KEY
    && JSON.parse(call.params[1]).enabled === true
    && call.params[2] === 'admin-1'));
  const audit = calls.find(call => /insert into admin_audit_log/i.test(call.sql));
  assert.ok(audit, 'audit row was not written');
  assert.equal(audit.params[0], 'admin-1');
  assert.equal(audit.params[1], 'local_documents.settings.update');
  assert.deepEqual(JSON.parse(audit.params[2]), { before: { enabled: false }, after: { enabled: true } });
});
