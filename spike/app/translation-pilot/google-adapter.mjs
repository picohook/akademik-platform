// Google Cloud Translation Advanced (v3) adapter for the comparison pilot.
// NOT imported by the production server. Requires an OAuth access token from an
// authorised development account; no API key, billing change or quota increase.
// Only selected text and language codes are sent. No content is logged.

export const MAX_CHARS = 2000;
export const SUPPORTED_LANGS = Object.freeze(['tr', 'en']);
export const MODEL_LABEL = 'translation-advanced-v3';

export class GoogleTranslationError extends Error {
  constructor(code, message = code, details = {}) {
    super(message);
    this.name = 'GoogleTranslationError';
    this.code = code;
    this.details = details;
  }
}

export function validateSelection({ text, sourceLang, targetLang }) {
  const clean = String(text ?? '').trim();
  if (!clean) throw new GoogleTranslationError('empty_selection');
  if (!SUPPORTED_LANGS.includes(sourceLang)) throw new GoogleTranslationError('unsupported_source_lang');
  if (!SUPPORTED_LANGS.includes(targetLang)) throw new GoogleTranslationError('unsupported_target_lang');
  if (sourceLang === targetLang) throw new GoogleTranslationError('same_source_and_target');
  if (clean.length > MAX_CHARS) {
    throw new GoogleTranslationError('selection_too_long', 'selection exceeds application limit', {
      maxChars: MAX_CHARS, actualChars: clean.length,
    });
  }
  return { text: clean, sourceLang, targetLang };
}

function decodeText(value) {
  return String(value)
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

function abortAfter(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  return { controller, clear: () => clearTimeout(timer) };
}

export async function translateSelectionGoogle({
  text,
  sourceLang,
  targetLang,
  projectId,
  quotaProjectId = projectId,
  location = 'global',
  accessToken,
  fetchImpl = fetch,
  timeoutMs = 20_000,
  now = Date.now,
} = {}) {
  const request = validateSelection({ text, sourceLang, targetLang });
  if (!projectId) throw new GoogleTranslationError('missing_project_id');
  if (!accessToken) throw new GoogleTranslationError('missing_access_token');
  if (!/^[a-z0-9-]+$/i.test(location)) throw new GoogleTranslationError('invalid_location');

  const started = now();
  const abort = abortAfter(timeoutMs);
  let response;
  try {
    response = await fetchImpl(
      `https://translation.googleapis.com/v3/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(location)}:translateText`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          ...(quotaProjectId ? { 'x-goog-user-project': quotaProjectId } : {}),
        },
        body: JSON.stringify({
          contents: [request.text],
          mimeType: 'text/plain',
          sourceLanguageCode: request.sourceLang,
          targetLanguageCode: request.targetLang,
        }),
        signal: abort.controller.signal,
      },
    );
  } catch (error) {
    if (error?.name === 'AbortError') throw new GoogleTranslationError('provider_timeout');
    throw new GoogleTranslationError('provider_error', 'provider request failed');
  } finally {
    abort.clear();
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new GoogleTranslationError('provider_error', 'provider returned non-2xx', { status: response.status });
  }
  const translation = data?.translations?.[0];
  if (!translation || typeof translation.translatedText !== 'string' || !translation.translatedText.trim()) {
    throw new GoogleTranslationError('provider_error', 'provider returned empty translation');
  }
  return {
    text: decodeText(translation.translatedText).trim(),
    provider: 'google',
    model: MODEL_LABEL,
    detectedLanguageCode: translation.detectedLanguageCode ?? null,
    inputChars: request.text.length,
    outputChars: decodeText(translation.translatedText).trim().length,
    latencyMs: Math.max(0, now() - started),
  };
}

