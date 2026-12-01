import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { MAX_CHARS, GoogleTranslationError, translateSelectionGoogle, validateSelection } from './google-adapter.mjs';
import { googleTranslationEnvConfig } from './settings.mjs';

const long = JSON.parse(await readFile(new URL('./long-examples.json', import.meta.url), 'utf8'));

test('Google adapter validates language, direction and the same 2,000-char app limit', () => {
  assert.deepEqual(validateSelection({ text: ' ölçek ', sourceLang: 'tr', targetLang: 'en' }), {
    text: 'ölçek', sourceLang: 'tr', targetLang: 'en',
  });
  assert.throws(() => validateSelection({ text: 'x', sourceLang: 'tr', targetLang: 'tr' }), (e) => e.code === 'same_source_and_target');
  assert.throws(() => validateSelection({ text: 'x', sourceLang: 'de', targetLang: 'en' }), (e) => e.code === 'unsupported_source_lang');
  assert.throws(() => validateSelection({ text: 'x'.repeat(MAX_CHARS + 1), sourceLang: 'en', targetLang: 'tr' }), (e) => e.code === 'selection_too_long');
});

test('Google adapter sends only text/languages and no extra document metadata', async () => {
  let seen;
  const result = await translateSelectionGoogle({
    text: 'Ölçüm hatası', sourceLang: 'tr', targetLang: 'en',
    projectId: 'demo-project', location: 'global', accessToken: 'oauth-token',
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return {
        ok: true, status: 200,
        json: async () => ({ translations: [{ translatedText: 'Measurement error', detectedLanguageCode: 'tr' }] }),
      };
    },
  });
  assert.equal(result.text, 'Measurement error');
  assert.equal(result.detectedLanguageCode, 'tr');
  assert.equal(result.outputChars, 17);
  assert.equal(seen.url, 'https://translation.googleapis.com/v3/projects/demo-project/locations/global:translateText');
  assert.equal(seen.options.headers.authorization, 'Bearer oauth-token');
  assert.equal(seen.options.headers['x-goog-user-project'], 'demo-project');
  assert.deepEqual(JSON.parse(seen.options.body), {
    contents: ['Ölçüm hatası'], mimeType: 'text/plain',
    sourceLanguageCode: 'tr', targetLanguageCode: 'en',
  });
  assert.ok(!JSON.stringify(result).includes('oauth-token'));
});

test('Google adapter maps provider errors, timeouts and empty responses', async () => {
  await assert.rejects(
    translateSelectionGoogle({
      text: 'x', sourceLang: 'en', targetLang: 'tr', projectId: 'p', accessToken: 't',
      fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    }),
    (e) => e instanceof GoogleTranslationError && e.code === 'provider_error' && e.details.status === 403,
  );
  await assert.rejects(
    translateSelectionGoogle({
      text: 'x', sourceLang: 'en', targetLang: 'tr', projectId: 'p', accessToken: 't',
      fetchImpl: async () => { const error = new Error('abort'); error.name = 'AbortError'; throw error; },
    }),
    (e) => e.code === 'provider_timeout',
  );
  await assert.rejects(
    translateSelectionGoogle({
      text: 'x', sourceLang: 'en', targetLang: 'tr', projectId: 'p', accessToken: 't',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ translations: [] }) }),
    }),
    (e) => e.code === 'provider_error',
  );
});

test('long fixtures: eight passages, 250/500/1000/2000, both directions, final critical sentence', () => {
  assert.equal(long.examples.length, 8);
  assert.deepEqual(long.examples.map((x) => x.target_chars).sort((a, b) => a - b), [250, 250, 500, 500, 1000, 1000, 2000, 2000]);
  assert.equal(long.examples.filter((x) => x.direction === 'tr-en').length, 4);
  assert.equal(long.examples.filter((x) => x.direction === 'en-tr').length, 4);
  for (const example of long.examples) {
    assert.ok(example.text.length <= MAX_CHARS, `${example.id} under app limit`);
    assert.ok(example.critical.numbers.length > 0, `${example.id} number in final check`);
    assert.equal(example.critical.negation, true, `${example.id} negation required`);
    assert.equal(example.critical.conclusion, true, `${example.id} conclusion required`);
    assert.match(example.text.split(/(?<=[.!?])\s+/).at(-1), /\d/, `${example.id} final sentence number`);
  }
});

test('Google settings are separate from Explain/Summarise credentials', () => {
  const env = googleTranslationEnvConfig({
    TRANSLATION_PROVIDER: 'google',
    TRANSLATION_GOOGLE_PROJECT: 'project-id',
    TRANSLATION_GOOGLE_LOCATION: 'europe-west1',
    TRANSLATION_GOOGLE_ACCESS_TOKEN: 'google-token',
    LIBREAD_AI_API_TOKEN: 'must-not-leak',
    LIBREAD_AI_ACCOUNT_ID: 'must-not-leak',
  });
  assert.equal(env.provider, 'google');
  assert.equal(env.projectId, 'project-id');
  assert.equal(env.location, 'europe-west1');
  assert.equal(env.accessToken, 'google-token');
  assert.equal(env.token, '');
  assert.equal(env.accountId, '');
  assert.equal(env.switchedOn, false);
});

