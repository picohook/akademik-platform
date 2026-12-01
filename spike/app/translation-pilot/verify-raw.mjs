// Compare the raw Cloudflare response with the adapter/user-facing string for
// the passages where the pilot observed missing final sentences.
// No source or translated text is printed or written to a general log.
import { readFile } from 'node:fs/promises';
import { translateSelection } from './adapter.mjs';

const examples = JSON.parse(await readFile(new URL('./examples.json', import.meta.url), 'utf8')).examples;
const ids = new Set(['passage-tr-03', 'passage-tr-04', 'passage-tr-05']);
const accountId = process.env.TRANSLATION_ACCOUNT_ID || process.env.LIBREAD_AI_ACCOUNT_ID || '';
const token = process.env.TRANSLATION_API_TOKEN || process.env.LIBREAD_AI_API_TOKEN || '';
const model = process.env.TRANSLATION_MODEL || '@cf/meta/m2m100-1.2b';
if (!accountId || !token) throw new Error('missing credentials');

const sentences = (text) => (text.match(/[.!?…]+(?=\s|$)/g) || []).length;
for (const example of examples.filter((item) => ids.has(item.id))) {
  const sourceLang = example.direction === 'tr-en' ? 'tr' : 'en';
  const targetLang = example.direction === 'tr-en' ? 'en' : 'tr';
  const rawResponse = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ text: example.text, source_lang: sourceLang, target_lang: targetLang }),
  });
  const rawJson = await rawResponse.json().catch(() => null);
  const raw = String(rawJson?.result?.translated_text ?? '').trim();
  const adapter = await translateSelection({
    text: example.text, sourceLang, targetLang, accountId, token, model,
  });
  console.log(JSON.stringify({
    id: example.id,
    rawStatus: rawResponse.status,
    rawChars: raw.length,
    adapterChars: adapter.outputChars,
    exactMatch: raw === adapter.text,
    rawSentenceCount: sentences(raw),
    adapterSentenceCount: sentences(adapter.text),
    sourceSentenceCount: sentences(example.text),
    finalSentencePresent: sentences(raw) >= sentences(example.text),
  }));
}
