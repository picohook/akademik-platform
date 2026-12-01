// Bounded Gemma 4 translation pilot over the existing 48 synthetic examples.
// Fixed instruction is in gemma-adapter.mjs. No automatic retries.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GEMMA_MODEL, translateWithGemma } from './gemma-adapter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = JSON.parse(await readFile(path.join(here, 'examples.json'), 'utf8')).examples;
const long = JSON.parse(await readFile(path.join(here, 'long-examples.json'), 'utf8')).examples;
const all = [...core, ...long];
const PILOT_MAX_CALLS = 48;
const PILOT_MAX_TOTAL_CHARS = 11_000;
const selected = all.slice(0, PILOT_MAX_CALLS);
const selectedChars = selected.reduce((sum, example) => sum + example.text.length, 0);
if (selectedChars > PILOT_MAX_TOTAL_CHARS) {
  console.error(JSON.stringify({ error: 'pilot_character_cap_exceeded', max: PILOT_MAX_TOTAL_CHARS, selectedChars }));
  process.exit(2);
}
const accountId = process.env.TRANSLATION_CLOUDFLARE_ACCOUNT_ID || process.env.LIBREAD_AI_ACCOUNT_ID || '';
const token = process.env.TRANSLATION_CLOUDFLARE_API_TOKEN || process.env.LIBREAD_AI_API_TOKEN || '';
if (!accountId || !token) {
  console.error(JSON.stringify({ error: 'missing_cloudflare_credentials' }));
  process.exit(2);
}

const results = [];
const started = Date.now();
for (const example of selected) {
  try {
    const result = await translateWithGemma({
      text: example.text,
      sourceLang: example.direction === 'tr-en' ? 'tr' : 'en',
      targetLang: example.direction === 'tr-en' ? 'en' : 'tr',
      accountId,
      token,
    });
    results.push({
      id: example.id, kind: example.kind, direction: example.direction,
      ok: true, translation: result.text, finishReason: result.finishReason,
      inputChars: result.inputChars, outputChars: result.outputChars,
      latencyMs: result.latencyMs, usage: result.usage,
    });
  } catch (error) {
    results.push({
      id: example.id, kind: example.kind, direction: example.direction,
      ok: false, error: error.code || 'unknown_error',
      finishReason: error.details?.finishReason ?? null,
      outputChars: error.details?.outputChars ?? null,
      latencyMs: null,
    });
  }
}
const ok = results.filter((row) => row.ok);
const output = {
  provider: 'cloudflare',
  model: GEMMA_MODEL,
  systemPrompt: 'fixed translation-only instruction (see gemma-adapter.mjs)',
  maxCompletionTokens: 4096,
  startedAt: new Date(started).toISOString(),
  finishedAt: new Date().toISOString(),
  callsRequested: selected.length,
  callsSucceeded: ok.length,
  callsFailed: results.length - ok.length,
  errorRate: results.length ? (results.length - ok.length) / results.length : 0,
  averageLatencyMs: ok.length ? Math.round(ok.reduce((sum, row) => sum + row.latencyMs, 0) / ok.length) : null,
  totalInputChars: ok.reduce((sum, row) => sum + row.inputChars, 0),
  totalOutputChars: ok.reduce((sum, row) => sum + row.outputChars, 0),
  usageTotal: {
    prompt_tokens: ok.reduce((sum, row) => sum + (row.usage?.prompt_tokens || 0), 0),
    completion_tokens: ok.reduce((sum, row) => sum + (row.usage?.completion_tokens || 0), 0),
    neurons: ok.reduce((sum, row) => sum + (row.usage?.neurons || 0), 0),
  },
  results,
  human_evaluation: 'NOT RUN. Do not mark quality passed from this file.',
};
const dir = path.join(here, 'pilot-output');
await mkdir(dir, { recursive: true });
const file = path.join(dir, `cloudflare-gemma-${new Date(started).toISOString().replace(/[:.]/g, '-')}.json`);
await writeFile(file, JSON.stringify(output, null, 2), 'utf8');
console.log(JSON.stringify({
  provider: output.provider, model: output.model,
  callsRequested: output.callsRequested, callsSucceeded: output.callsSucceeded, callsFailed: output.callsFailed,
  errorRate: output.errorRate, averageLatencyMs: output.averageLatencyMs,
  totalInputChars: output.totalInputChars, totalOutputChars: output.totalOutputChars,
  usageTotal: output.usageTotal, resultsFile: path.relative(process.cwd(), file),
  human_evaluation: output.human_evaluation,
}));
