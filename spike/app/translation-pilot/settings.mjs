// Translation has its own settings key, environment credentials and quotas.
// It must never read or write the existing Explain/Summarise (`ai`) setting.
// The API token/account/model remain server environment values, not DB fields.

export const TRANSLATION_SETTINGS_KEY = 'translation';
export const TRANSLATION_DEFAULTS = Object.freeze({
  enabled: false,
  perMinute: 3,
  perUserDay: 20,
  perGlobalDay: 60,
});
export const TRANSLATION_CEILINGS = Object.freeze({
  perMinute: 10,
  perUserDay: 100,
  perGlobalDay: 300,
});

const FIELDS = new Set(['enabled', 'perMinute', 'perUserDay', 'perGlobalDay']);

function whole(value, max) {
  return Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

export function validateTranslationSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'invalid_settings' };
  for (const key of Object.keys(input)) if (!FIELDS.has(key)) return { ok: false, error: 'unknown_field', field: key };
  if (typeof input.enabled !== 'boolean') return { ok: false, error: 'invalid_field', field: 'enabled' };
  const value = { enabled: input.enabled };
  for (const key of ['perMinute', 'perUserDay', 'perGlobalDay']) {
    const n = whole(input[key], TRANSLATION_CEILINGS[key]);
    if (n === null) return { ok: false, error: 'invalid_field', field: key, max: TRANSLATION_CEILINGS[key] };
    value[key] = n;
  }
  if (value.perUserDay > value.perGlobalDay) return { ok: false, error: 'invalid_field', field: 'perUserDay' };
  return { ok: true, value };
}

export function applyTranslationSettings(envConfig, stored) {
  if (!stored || typeof stored !== 'object') return envConfig;
  const pick = (key) => {
    const n = whole(stored[key], TRANSLATION_CEILINGS[key]);
    return n === null ? envConfig[key] : n;
  };
  return {
    ...envConfig,
    enabled: envConfig.switchedOn === true && stored.enabled !== false,
    perMinute: pick('perMinute'),
    perUserDay: pick('perUserDay'),
    perGlobalDay: pick('perGlobalDay'),
  };
}

// Separate environment namespace on purpose. Do not fall back to LIBREAD_AI_*.
export function translationEnvConfig(env = process.env) {
  const int = (name, fallback, min, max) => {
    const n = Number(env[name]);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  return {
    provider: String(env.TRANSLATION_PROVIDER || 'cloudflare').trim(),
    model: String(env.TRANSLATION_MODEL || '@cf/meta/m2m100-1.2b').trim(),
    switchedOn: String(env.TRANSLATION_ENABLED || '0') === '1',
    accountId: String(env.TRANSLATION_ACCOUNT_ID || '').trim(),
    token: String(env.TRANSLATION_API_TOKEN || '').trim(),
    perMinute: int('TRANSLATION_USER_PER_MINUTE', 3, 1, 10),
    perUserDay: int('TRANSLATION_USER_PER_DAY', 20, 1, 100),
    perGlobalDay: int('TRANSLATION_GLOBAL_PER_DAY', 60, 1, 300),
    maxChars: 2000,
    timeoutMs: int('TRANSLATION_TIMEOUT_MS', 20_000, 1_000, 60_000),
  };
}

// Google needs a project/location and a short-lived OAuth token. Keep these in
// a separate Google namespace; never fall back to Explain/Summarise credentials.
export function googleTranslationEnvConfig(env = process.env) {
  const base = translationEnvConfig(env);
  return {
    ...base,
    provider: 'google',
    projectId: String(env.TRANSLATION_GOOGLE_PROJECT || '').trim(),
    quotaProjectId: String(env.TRANSLATION_GOOGLE_QUOTA_PROJECT || env.TRANSLATION_GOOGLE_PROJECT || '').trim(),
    location: String(env.TRANSLATION_GOOGLE_LOCATION || 'global').trim(),
    accessToken: String(env.TRANSLATION_GOOGLE_ACCESS_TOKEN || '').trim(),
  };
}

