// m2m100 comparison outputs for the eight length-controlled passages.
// Research-only; no production import. No content is printed.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateSelection } from './adapter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const long = JSON.parse(await readFile(path.join(here, 'long-examples.json'), 'utf8')).examples;
const accountId = process.env.TRANSLATION_ACCOUNT_ID || '';
const token = process.env.TRANSLATION_API_TOKEN || '';
if (!accountId || !token) throw new Error('missing credentials');

const results = [];
for (const example of long) {
  try {
    const result = await translateSelection({
      text: example.text,
      sourceLang: example.direction === 'tr-en' ? 'tr' : 'en',
      targetLang: example.direction === 'tr-en' ? 'en' : 'tr',
      accountId, token,
    });
    results.push({ id: example.id, kind: example.kind, direction: example.direction, ok: true, translation: result.text, inputChars: result.inputChars, outputChars: result.outputChars, latencyMs: result.latencyMs });
  } catch (error) {
    results.push({ id: example.id, kind: example.kind, direction: example.direction, ok: false, error: error.code || 'unknown_error', status: error.details?.status ?? null });
  }
}
const dir = path.join(here, 'pilot-output');
await mkdir(dir, { recursive: true });
const file = path.join(dir, `cloudflare-m2m100-long-${Date.now()}.json`);
await writeFile(file, JSON.stringify({ provider: 'cloudflare', model: '@cf/meta/m2m100-1.2b', results, human_evaluation: 'NOT RUN' }, null, 2));
console.log(JSON.stringify({ calls: results.length, ok: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, file: path.relative(process.cwd(), file) }));
