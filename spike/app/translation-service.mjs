// Default-off translation endpoint service. Separate from Explain/Summarise:
// distinct settings key, daily counter table and environment credentials.
// Selected text is sent only to the provider and is never logged or stored.

import { MAX_CHARS, GemmaTranslationError, translateWithGemma } from './gemma-translation.mjs';
import { applyTranslationSettings } from './translation-settings.mjs';

export const DEFAULT_LIMITS = Object.freeze({ perMinute: 3, perUserDay: 20, perGlobalDay: 60 });
const ALLOWED_FIELDS = new Set(['text', 'sourceLang', 'targetLang']);
const FORBIDDEN_FIELDS = ['document', 'fullDocument', 'fileName', 'filename', 'path', 'notes', 'note'];

function intFrom(value, fallback, min, max) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function readTranslationEnv(env = process.env) {
  const perUserDay = intFrom(env.TRANSLATION_USER_PER_DAY, DEFAULT_LIMITS.perUserDay, 1, 100);
  const perGlobalDay = intFrom(env.TRANSLATION_GLOBAL_PER_DAY, DEFAULT_LIMITS.perGlobalDay, 1, 300);
  return {
    switchedOn: String(env.TRANSLATION_ENABLED || '0') === '1',
    accountId: String(env.TRANSLATION_CLOUDFLARE_ACCOUNT_ID || '').trim(),
    token: String(env.TRANSLATION_CLOUDFLARE_API_TOKEN || '').trim(),
    model: String(env.TRANSLATION_MODEL || '@cf/google/gemma-4-26b-a4b-it').trim(),
    // This override exists only for the isolated HTTP test harness. Production
    // always uses the fixed Cloudflare origin.
    apiBaseUrl: env.NODE_ENV === 'test'
      ? String(env.TRANSLATION_CLOUDFLARE_API_BASE || 'https://api.cloudflare.com').trim()
      : 'https://api.cloudflare.com',
    perMinute: intFrom(env.TRANSLATION_USER_PER_MINUTE, DEFAULT_LIMITS.perMinute, 1, 10),
    perUserDay,
    perGlobalDay,
    // Attempts are independent of completed-use refunds. They must be at least
    // the completed-use limit so a legitimate success is always possible.
    perUserAttemptsDay: Math.max(perUserDay, intFrom(env.TRANSLATION_USER_ATTEMPTS_PER_DAY, Math.max(perUserDay, 40), 1, 200)),
    perGlobalAttemptsDay: Math.max(perGlobalDay, intFrom(env.TRANSLATION_GLOBAL_ATTEMPTS_PER_DAY, Math.max(perGlobalDay, 120), 1, 600)),
    timeoutMs: intFrom(env.TRANSLATION_TIMEOUT_MS, 60_000, 1_000, 120_000),
  };
}

export function createLimiter({ perMinute, now = Date.now } = {}) {
  const hits = new Map();
  const busy = new Set();
  return {
    take(userId, limit = perMinute) {
      const t = now();
      if (busy.has(userId)) return { ok: false, code: 'busy', retryAfter: 2 };
      const recent = (hits.get(userId) || []).filter((stamp) => t - stamp < 60_000);
      if (recent.length >= limit) {
        return { ok: false, code: 'rate_limited', retryAfter: Math.max(1, Math.ceil((60_000 - (t - recent[0])) / 1000)) };
      }
      recent.push(t);
      hits.set(userId, recent);
      busy.add(userId);
      return { ok: true };
    },
    release(userId) { busy.delete(userId); },
  };
}

const RESERVE_SQL = `
  insert into translation_usage_daily (day, scope, subject, used, attempts)
  values ((now() at time zone 'utc')::date, $1, $2, 1, 1)
  on conflict (day, scope, subject)
  do update set
    used = translation_usage_daily.used + 1,
    attempts = translation_usage_daily.attempts + 1
  where translation_usage_daily.used + 1 <= $3
    and translation_usage_daily.attempts + 1 <= $4
  returning used, attempts`;

async function reserveScope(client, scope, subject, usageLimit, attemptLimit, usageCode, attemptCode) {
  const result = await client.query(RESERVE_SQL, [scope, subject, usageLimit, attemptLimit]);
  if (result.rowCount) return { ok: true, used: result.rows[0].used, attempts: result.rows[0].attempts };
  // The conditional upsert did not fire. Read the current row to say which
  // quota blocked it; the transaction is rolled back immediately by the caller.
  const current = (await client.query(
    `select used, attempts from translation_usage_daily
      where day = (now() at time zone 'utc')::date and scope = $1 and subject = $2`,
    [scope, subject],
  )).rows[0] || { used: 0, attempts: 0 };
  return { ok: false, code: current.used >= usageLimit ? usageCode : attemptCode, current };
}

export async function reserveTranslationBudget(withDb, userId, config) {
  return withDb(async (client) => {
    await client.query('begin');
    try {
      const global = await reserveScope(client, 'global', '-', config.perGlobalDay, config.perGlobalAttemptsDay,
        'daily_budget_exhausted', 'attempt_global_limit');
      if (!global.ok) { await client.query('rollback'); return global; }
      const user = await reserveScope(client, 'user', String(userId), config.perUserDay, config.perUserAttemptsDay,
        'daily_user_limit', 'attempt_user_limit');
      if (!user.ok) { await client.query('rollback'); return user; }
      await client.query('commit');
      return { ok: true, globalUsed: global.used, userUsed: user.used, globalAttempts: global.attempts, userAttempts: user.attempts };
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    }
  });
}

const RELEASE_SQL = `
  update translation_usage_daily
     set used = used - 1
   where day = (now() at time zone 'utc')::date
     and scope = $1 and subject = $2 and used > 0`;

// Content-free aggregate: counts and cumulative latency only. This deliberately has no
// text, translation, token, file name or path. A metrics write failure must not turn a
// successful translation into an error, so callers swallow it.
export async function recordTranslationMetrics(withDb, userId, {
  failed = false, timeout = false, latencyMs = 0,
} = {}) {
  if (!withDb) return;
  await withDb(async (client) => {
    await client.query(
      `update translation_usage_daily
          set failures = failures + $2,
              timeouts = timeouts + $3,
              latency_ms = latency_ms + $4,
              samples = samples + 1
        where day = (now() at time zone 'utc')::date
          and ((scope = 'global' and subject = '-') or (scope = 'user' and subject = $1))`,
      [String(userId || ''), failed ? 1 : 0, timeout ? 1 : 0, Math.max(0, Math.round(Number(latencyMs) || 0))],
    );
  });
}

// A provider error, timeout or client cancellation is not a completed
// translation. Release the pair reserved before the call. Failure to release
// is logged only as a count-free quota error and never exposes the text.
export async function releaseTranslationBudget(withDb, userId) {
  return withDb(async (client) => {
    await client.query('begin');
    try {
      await client.query(RELEASE_SQL, ['global', '-']);
      await client.query(RELEASE_SQL, ['user', String(userId)]);
      await client.query('commit');
      return { ok: true };
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    }
  });
}

const STATUS = {
  translation_disabled: 503,
  invalid_input: 400,
  document_metadata_forbidden: 400,
  selection_too_long: 413,
  unsupported_language: 400,
  rate_limited: 429,
  busy: 429,
  daily_user_limit: 429,
  daily_budget_exhausted: 429,
  attempt_user_limit: 429,
  attempt_global_limit: 429,
  translation_unavailable: 503,
  provider_error: 502,
  provider_timeout: 504,
  provider_truncated: 502,
  client_aborted: 499,
};

function validateBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid_input' };
  for (const key of FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) return { error: 'document_metadata_forbidden' };
  }
  if (Object.keys(body).some((key) => !ALLOWED_FIELDS.has(key))) return { error: 'invalid_input' };
  const text = String(body.text ?? '').trim();
  if (!text) return { error: 'invalid_input' };
  if (text.length > MAX_CHARS) return { error: 'selection_too_long', maxChars: MAX_CHARS, actualChars: text.length };
  if (!['tr', 'en'].includes(body.sourceLang) || !['tr', 'en'].includes(body.targetLang)) return { error: 'unsupported_language' };
  if (body.sourceLang === body.targetLang) return { error: 'unsupported_language' };
  return { text, sourceLang: body.sourceLang, targetLang: body.targetLang };
}

export function createTranslationService({
  env = process.env,
  withDb,
  settings = null,
  translateImpl = translateWithGemma,
  now = Date.now,
  log = console.log,
} = {}) {
  const envConfig = readTranslationEnv(env);
  const enabled = Boolean(withDb) && envConfig.switchedOn && Boolean(envConfig.accountId && envConfig.token);
  const limiter = createLimiter({ perMinute: envConfig.perMinute, now });

  async function current() {
    const stored = settings ? await settings.get() : null;
    const cfg = applyTranslationSettings(envConfig, stored);
    return { cfg, active: enabled && cfg.enabled === true };
  }
  const isEnabled = async () => enabled && (await current()).active;

  const fail = (code, extra = {}) => ({ status: STATUS[code] || 500, body: { error: code }, ...extra });

  async function handle({ userId, body, signal = null } = {}) {
    const started = now();
    let outcome = 'ok';
    let chars = 0;
    let held = false;
    let reserved = false;
    let providerCalled = false;
    let providerStarted = 0;
    try {
      const { cfg: live, active } = await current();
      if (!active) { outcome = 'translation_disabled'; return fail('translation_disabled'); }
      const parsed = validateBody(body);
      if (parsed.error) { outcome = parsed.error; return fail(parsed.error, parsed); }
      chars = parsed.text.length;
      const slot = limiter.take(userId, live.perMinute);
      if (!slot.ok) { outcome = slot.code; return { ...fail(slot.code), retryAfter: slot.retryAfter }; }
      held = true;
      let budget;
      try { budget = await reserveTranslationBudget(withDb, userId, live); }
      catch { outcome = 'translation_unavailable'; return fail('translation_unavailable'); }
      if (!budget.ok) { outcome = budget.code; return fail(budget.code); }
      reserved = true;
      providerCalled = true;
      providerStarted = now();
      try {
        const result = await translateImpl({
          text: parsed.text,
          sourceLang: parsed.sourceLang,
          targetLang: parsed.targetLang,
          accountId: live.accountId,
          token: live.token,
          model: live.model,
          apiBaseUrl: live.apiBaseUrl,
          signal,
          timeoutMs: live.timeoutMs,
        });
        try {
          await recordTranslationMetrics(withDb, userId, {
            failed: false, timeout: false, latencyMs: now() - providerStarted,
          });
        } catch (metricsError) { log(JSON.stringify({ translation: 'metrics_failed', user: String(userId || ''), reason: metricsError?.code || metricsError?.message || 'unknown' })); }
        return { status: 200, body: { translation: result.text, sourceLang: parsed.sourceLang, targetLang: parsed.targetLang } };
      } catch (error) {
        outcome = error?.code || 'provider_error';
        // Provider failure, timeout and client cancellation are not completed
        // translations: return the reserved global/user pair.
        try {
          await releaseTranslationBudget(withDb, userId);
          reserved = false;
        } catch {
          outcome = 'quota_release_failed';
          log(JSON.stringify({ translation: 'quota_release_failed', user: String(userId || '') }));
        }
        try {
          await recordTranslationMetrics(withDb, userId, {
            failed: outcome !== 'provider_timeout', timeout: outcome === 'provider_timeout', latencyMs: now() - providerStarted,
          });
        } catch (metricsError) { log(JSON.stringify({ translation: 'metrics_failed', user: String(userId || ''), reason: metricsError?.code || metricsError?.message || 'unknown' })); }
        if (error instanceof GemmaTranslationError || error?.name === 'GemmaTranslationError') {
          return fail(outcome === 'quota_release_failed' ? 'translation_unavailable' : error.code);
        }
        return fail('provider_error');
      }
    } finally {
      if (held) limiter.release(userId);
      const elapsed = now() - started;
      // Counts only: never the selected text or translation.
      log(JSON.stringify({ translation: 'selection', user: String(userId || ''), chars, outcome, ms: elapsed, reserved }));
    }
  }

  return { enabled, isEnabled, current, handle, config: envConfig };
}




