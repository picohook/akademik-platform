// Platform-wide switch for local documents. Default is off; a missing or unreadable
// setting must never enable the feature. Only the deployment's platform admin may change
// it; the store writes an audit row and never accepts document content.
export const LOCAL_DOCS_SETTINGS_KEY = 'local_documents';
const DEFAULT = Object.freeze({ enabled: false });

export function normalizeLocalDocsSetting(value) {
  return { enabled: value?.enabled === true };
}

export function createLocalDocsSettings({ withDb, withPlain }) {
  let cache = { at: -Infinity, value: DEFAULT };
  async function get() {
    if (!withPlain) return cache.value;
    if (Date.now() - cache.at < 5000) return cache.value;
    try {
      const rows = await withPlain(async (client) => (await client.query('select value from app_settings where key = $1', [LOCAL_DOCS_SETTINGS_KEY])).rows);
      cache = { at: Date.now(), value: normalizeLocalDocsSetting(rows[0]?.value) };
    } catch {
      cache = { at: Date.now(), value: cache.value };
    }
    return cache.value;
  }
  async function save(actorId, value) {
    const next = normalizeLocalDocsSetting(value);
    return withDb(async (client) => {
      await client.query('begin');
      try {
        const before = (await client.query('select value from app_settings where key = $1 for update', [LOCAL_DOCS_SETTINGS_KEY])).rows[0]?.value ?? null;
        await client.query(
          `insert into app_settings (key, value, updated_at, updated_by) values ($1, $2::jsonb, now(), $3)
           on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
          [LOCAL_DOCS_SETTINGS_KEY, JSON.stringify(next), actorId],
        );
        await client.query(
          'insert into admin_audit_log (actor, action, detail) values ($1, $2, $3::jsonb)',
          [actorId, 'local_documents.settings.update', JSON.stringify({ before, after: next })],
        );
        await client.query('commit');
        cache = { at: Date.now(), value: next };
        return { before, after: next };
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      }
    });
  }
  return { get, save };
}
