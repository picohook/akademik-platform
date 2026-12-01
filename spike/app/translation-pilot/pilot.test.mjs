import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { MAX_CHARS, TranslationError, translateSelection, validateSelection } from './adapter.mjs';
import {
  TRANSLATION_CEILINGS, TRANSLATION_DEFAULTS, TRANSLATION_SETTINGS_KEY,
  applyTranslationSettings, translationEnvConfig, validateTranslationSettings,
} from './settings.mjs';
import { TransferPolicyError, buildExplicitTranslationTransfer } from './transfer-policy.mjs';

const examples = JSON.parse(await readFile(new URL('./examples.json', import.meta.url), 'utf8'));

test('fixtures: 40 synthetic examples, 10/10/20, 20 per direction', () => {
  assert.equal(examples.license, 'synthetic');
  assert.equal(examples.examples.length, 40);
  assert.deepEqual(
    Object.fromEntries(['word', 'term', 'passage'].map((kind) => [kind, examples.examples.filter((x) => x.kind === kind).length])),
    { word: 10, term: 10, passage: 20 },
  );
  assert.equal(examples.examples.filter((x) => x.direction === 'tr-en').length, 20);
  assert.equal(examples.examples.filter((x) => x.direction === 'en-tr').length, 20);
  assert.equal(examples.examples.filter((x) => x.kind === 'word' && x.context_insufficient === true).length, 10);
});

test('fixtures: every example has a reference and critical metadata', () => {
  for (const example of examples.examples) {
    assert.ok(example.reference?.trim(), `${example.id} reference`);
    assert.ok(Array.isArray(example.focus) && example.focus.length, `${example.id} focus`);
    assert.equal(typeof example.critical.negation, 'boolean', `${example.id} negation`);
    for (const key of ['numbers', 'units', 'abbreviations', 'terms']) {
      assert.ok(Array.isArray(example.critical[key]), `${example.id} ${key}`);
    }
    assert.ok(example.text.length <= MAX_CHARS, `${example.id} max chars`);
  }
});

test('adapter accepts only tr/en, distinct directions, and non-empty selection', () => {
  assert.deepEqual(validateSelection({ text: ' ölçek ', sourceLang: 'tr', targetLang: 'en' }), {
    text: 'ölçek', sourceLang: 'tr', targetLang: 'en',
  });
  assert.throws(() => validateSelection({ text: 'x', sourceLang: 'tr', targetLang: 'tr' }), (error) => error.code === 'same_source_and_target');
  assert.throws(() => validateSelection({ text: 'x', sourceLang: 'de', targetLang: 'en' }), (error) => error.code === 'unsupported_source_lang');
  assert.throws(() => validateSelection({ text: ' ', sourceLang: 'en', targetLang: 'tr' }), (error) => error.code === 'empty_selection');
});

test('adapter rejects over-limit before any network call (no silent truncation)', async () => {
  let called = false;
  await assert.rejects(
    translateSelection({
      text: 'x'.repeat(MAX_CHARS + 1), sourceLang: 'en', targetLang: 'tr',
      accountId: 'account', token: 'token', fetchImpl: async () => { called = true; },
    }),
    (error) => error instanceof TranslationError && error.code === 'selection_too_long' && error.details.actualChars === 2001,
  );
  assert.equal(called, false);
});

test('adapter sends only text and languages, and returns provider output without extra metadata', async () => {
  let seen;
  const result = await translateSelection({
    text: 'Ölçüm hatası', sourceLang: 'tr', targetLang: 'en',
    accountId: 'acct', token: 'secret-token',
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return { ok: true, status: 200, json: async () => ({ success: true, result: { translated_text: 'Measurement error' } }) };
    },
  });
  assert.equal(result.text, 'Measurement error');
  assert.equal(result.inputChars, 12);
  assert.equal(result.outputChars, 17);
  assert.ok(result.latencyMs >= 0);
  assert.ok(seen.url.endsWith('/accounts/acct/ai/run/@cf/meta/m2m100-1.2b'));
  assert.equal(seen.options.headers.authorization, 'Bearer secret-token');
  assert.deepEqual(JSON.parse(seen.options.body), {
    text: 'Ölçüm hatası', source_lang: 'tr', target_lang: 'en',
  });
  assert.ok(!JSON.stringify(result).includes('secret-token'));
});

test('adapter reports provider failures, timeouts and empty output distinctly', async () => {
  await assert.rejects(
    translateSelection({
      text: 'x', sourceLang: 'en', targetLang: 'tr', accountId: 'a', token: 't',
      fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }),
    }),
    (error) => error.code === 'provider_error' && error.details.status === 429,
  );
  await assert.rejects(
    translateSelection({
      text: 'x', sourceLang: 'en', targetLang: 'tr', accountId: 'a', token: 't',
      fetchImpl: async () => { const error = new Error('aborted'); error.name = 'AbortError'; throw error; },
    }),
    (error) => error.code === 'provider_timeout',
  );
  await assert.rejects(
    translateSelection({
      text: 'x', sourceLang: 'en', targetLang: 'tr', accountId: 'a', token: 't',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ success: true, result: { translated_text: ' ' } }) }),
    }),
    (error) => error.code === 'provider_error',
  );
});

test('translation settings are a separate key and default off', () => {
  assert.equal(TRANSLATION_SETTINGS_KEY, 'translation');
  assert.equal(TRANSLATION_DEFAULTS.enabled, false);
  assert.equal(validateTranslationSettings({ ...TRANSLATION_DEFAULTS }).ok, true);
  assert.equal(validateTranslationSettings({ ...TRANSLATION_DEFAULTS, collectionIds: [] }).ok, false);
  assert.equal(validateTranslationSettings({ ...TRANSLATION_DEFAULTS, perGlobalDay: TRANSLATION_CEILINGS.perGlobalDay + 1 }).ok, false);
  const env = translationEnvConfig({ TRANSLATION_ENABLED: '0', LIBREAD_AI_ENABLED: '1', LIBREAD_AI_API_TOKEN: 'must-not-leak' });
  assert.equal(env.switchedOn, false);
  assert.equal(env.token, '');
  assert.equal(env.accountId, '');
  const applied = applyTranslationSettings({ ...env, perMinute: 3 }, { enabled: true, perMinute: 2 });
  assert.equal(applied.enabled, false); // outer env switch wins
});

test('local transfer requires explicit action, consent and selected text only', () => {
  const base = { text: 'Seçili cümle.', sourceLang: 'tr', targetLang: 'en', explicitAction: true, consent: true };
  assert.deepEqual(buildExplicitTranslationTransfer(base), { text: 'Seçili cümle.', sourceLang: 'tr', targetLang: 'en' });
  assert.throws(() => buildExplicitTranslationTransfer({ ...base, consent: false }), (e) => e instanceof TransferPolicyError && e.code === 'consent_required');
  for (const field of ['document', 'fullDocument', 'fileName', 'path', 'notes', 'note']) {
    assert.throws(() => buildExplicitTranslationTransfer({ ...base, [field]: 'forbidden' }), (e) => e.code === 'document_metadata_forbidden', field);
  }
  assert.throws(() => buildExplicitTranslationTransfer({ ...base, text: 'x'.repeat(2001) }), (e) => e.code === 'selection_too_long');
});



