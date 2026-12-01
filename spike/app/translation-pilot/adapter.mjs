// Bounded Cloudflare m2m100 adapter for the translation quality pilot.
// This module is intentionally NOT imported by the production server.
// It accepts only selected text plus source/target language; no document,
// filename, path, notes or full-document fields are part of the contract.

export const DEFAULT_MODEL = '@cf/meta/m2m100-1.2b';
export const MAX_CHARS = 2000;
export const SUPPORTED_LANGS = Object.freeze(['tr', 'en']);

export class TranslationError extends Error {
  constructor(code, message = code, details = {}) {
    super(message);
    this.name = 'TranslationError';
    this.code = code;
    this.details = details;
  }
}

export function validateSelection({ text, sourceLang, targetLang }) {
  const clean = String(text ?? '').trim();
  if (!clean) throw new TranslationError('empty_selection', 'selected text is empty');
  if (!SUPPORTED_LANGS.includes(sourceLang)) throw new TranslationError('unsupported_source_lang');
  if (!SUPPORTED_LANGS.includes(targetLang)) throw new TranslationError('unsupported_target_lang');
  if (sourceLang === targetLang) throw new TranslationError('same_source_and_target');
  if (clean.length > MAX_CHARS) {
    throw new TranslationError('selection_too_long', 'selection exceeds application limit', {
      maxChars: MAX_CHARS,
      actualChars: clean.length,
    });
  }
  return { text: clean, sourceLang, targetLang };
}

function abortAfter(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  return { controller, clear: () => clearTimeout(timer) };
}

/**
 * Translate one selected passage. The caller must provide an explicitly
 * authorised account/token. This adapter does not read the existing
 * Explain/Summarise settings and does not log the selected text.
 */
export async function translateSelection({
  text,
  sourceLang,
  targetLang,
  accountId,
  token,
  model = DEFAULT_MODEL,
  fetchImpl = fetch,
  timeoutMs = 20_000,
  now = Date.now,
} = {}) {
  const request = validateSelection({ text, sourceLang, targetLang });
  if (!accountId) throw new TranslationError('missing_account_id');
  if (!token) throw new TranslationError('missing_api_token');
  if (!/^@cf\/[a-z0-9][a-z0-9._/-]*$/i.test(model)) throw new TranslationError('invalid_model');

  const started = now();
  const abort = abortAfter(timeoutMs);
  let response;
  try {
    response = await fetchImpl(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          text: request.text,
          source_lang: request.sourceLang,
          target_lang: request.targetLang,
        }),
        signal: abort.controller.signal,
      },
    );
  } catch (error) {
    if (error?.name === 'AbortError') throw new TranslationError('provider_timeout');
    throw new TranslationError('provider_error', 'provider request failed');
  } finally {
    abort.clear();
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new TranslationError('provider_error', 'provider returned non-2xx', { status: response.status });
  }
  if (data?.success === false) {
    throw new TranslationError('provider_error', 'provider rejected request', { errors: data.errors?.length ?? 0 });
  }
  const translated = data?.result?.translated_text ?? data?.result?.response;
  if (typeof translated !== 'string' || !translated.trim()) {
    throw new TranslationError('provider_error', 'provider returned empty translation');
  }
  return {
    text: translated.trim(),
    provider: 'cloudflare',
    model,
    inputChars: request.text.length,
    outputChars: translated.trim().length,
    latencyMs: Math.max(0, now() - started),
    usage: data?.result?.usage ?? null,
  };
}
