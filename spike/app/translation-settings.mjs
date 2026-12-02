// Separate runtime settings and daily counters for the translation endpoint.
// The existing Explain/Summarise `ai` setting and ai_usage_daily table are not
// read or written here. API credentials stay in the environment.

export const SETTINGS_KEY = 'translation';
export const DEFAULTS = Object.freeze({
  enabled: false,
  perMinute: 3,
  perUserDay: 20,
  perGlobalDay: 60,
  perUserAttemptsDay: 40,
  perGlobalAttemptsDay: 120,
});
export const CEILINGS = Object.freeze({
  perMinute: 10,
  perUserDay: 100,
  perGlobalDay: 300,
  perUserAttemptsDay: 200,
  perGlobalAttemptsDay: 600,
});

const FIELDS = new Set(['enabled', 'perMinute', 'perUserDay', 'perGlobalDay', 'perUserAttemptsDay', 'perGlobalAttemptsDay']);
function whole(value, max) {
  return Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

export function validateTranslationSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'invalid_settings' };
  for (const key of Object.keys(input)) if (!FIELDS.has(key)) return { ok: false, error: 'unknown_field', field: key };
  if (typeof input.enabled !== 'boolean') return { ok: false, error: 'invalid_field', field: 'enabled' };
  const value = { enabled: input.enabled };
  for (const key of ['perMinute', 'perUserDay', 'perGlobalDay']) {
    const n = whole(input[key], CEILINGS[key]);
    if (n === null) return { ok: false, error: 'invalid_field', field: key, max: CEILINGS[key] };
    value[key] = n;
  }
  for (const key of ['perUserAttemptsDay', 'perGlobalAttemptsDay']) {
    const n = input[key] === undefined ? DEFAULTS[key] : whole(input[key], CEILINGS[key]);
    if (n === null) return { ok: false, error: 'invalid_field', field: key, max: CEILINGS[key] };
    value[key] = n;
  }
  if (value.perUserDay > value.perGlobalDay) return { ok: false, error: 'invalid_field', field: 'perUserDay' };
  if (value.perUserAttemptsDay < value.perUserDay) return { ok: false, error: 'invalid_field', field: 'perUserAttemptsDay' };
  if (value.perGlobalAttemptsDay < value.perGlobalDay) return { ok: false, error: 'invalid_field', field: 'perGlobalAttemptsDay' };
  return { ok: true, value };
}

export function applyTranslationSettings(envConfig, stored) {
  if (!stored || typeof stored !== 'object') return { ...envConfig, enabled: false };
  const pick = (key) => {
    const n = whole(stored[key], CEILINGS[key]);
    return n === null ? envConfig[key] : n;
  };
  return {
    ...envConfig,
    enabled: envConfig.switchedOn === true && stored.enabled !== false,
    perMinute: pick('perMinute'),
    perUserDay: pick('perUserDay'),
    perGlobalDay: pick('perGlobalDay'),
    perUserAttemptsDay: pick('perUserAttemptsDay'),
    perGlobalAttemptsDay: pick('perGlobalAttemptsDay'),
  };
}

export function createTranslationSettingsStore({ withDb, withPlain = withDb, now = Date.now, ttlMs = 5000 } = {}) {
  let cache = { at: -Infinity, value: null };
  async function get() {
    if (!withPlain) return null;
    if (now() - cache.at < ttlMs) return cache.value;
    try {
      const rows = await withPlain(async (client) => (await client.query('select value from app_settings where key = $1', [SETTINGS_KEY])).rows);
      cache = { at: now(), value: rows[0]?.value ?? null };
    } catch {
      cache = { at: now(), value: cache.value };
    }
    return cache.value;
  }
  async function save(actorId, value, action = 'translation.settings.update') {
    return withDb(async (client) => {
      await client.query('begin');
      try {
        const before = (await client.query('select value from app_settings where key = $1 for update', [SETTINGS_KEY])).rows[0]?.value ?? null;
        await client.query(
          `insert into app_settings (key, value, updated_at, updated_by) values ($1, $2::jsonb, now(), $3)
           on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
          [SETTINGS_KEY, JSON.stringify(value), actorId],
        );
        await client.query(
          'insert into admin_audit_log (actor, action, detail) values ($1, $2, $3::jsonb)',
          [actorId, action, JSON.stringify({ before, after: value })],
        );
        await client.query('commit');
        cache = { at: now(), value };
        return { before, after: value };
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      }
    });
  }
  async function usage(days = 30) {
    const span = Math.min(Math.max(Number(days) || 30, 1), 90);
    return withDb(async (client) => (await client.query(
      `select to_char(day, 'YYYY-MM-DD') as day, scope, subject, used, attempts, failures, timeouts, latency_ms, samples
         from translation_usage_daily
        where day > (now() at time zone 'utc')::date - $1::int
        order by day desc, scope, used desc limit 500`,
      [span],
    )).rows);
  }
  return { get, save, usage };
}

