// Sequential, bounded quality-pilot runner. It is not imported by the app and
// it never writes source text or credentials to stdout. Results are written to
// an untracked local file for human scoring.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateSelection, MAX_CHARS } from './adapter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const examples = JSON.parse(await readFile(path.join(here, 'examples.json'), 'utf8')).examples;

function envValue(...names) {
  for (const name of names) {
    const value = String(process.env[name] || '').trim();
    if (value) return { value, name };
  }
  return { value: '', name: '' };
}

const token = envValue('TRANSLATION_API_TOKEN', 'PILOT_CLOUDFLARE_API_TOKEN', 'LIBREAD_AI_API_TOKEN');
const account = envValue('TRANSLATION_ACCOUNT_ID', 'PILOT_CLOUDFLARE_ACCOUNT_ID', 'LIBREAD_AI_ACCOUNT_ID');
const model = process.env.TRANSLATION_MODEL || '@cf/meta/m2m100-1.2b';
const args = new Set(process.argv.slice(2));
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const limit = limitArg ? Math.max(1, Math.min(40, Number(limitArg.split('=')[1]) || 40)) : 40;
const dryRun = args.has('--dry-run');
const boundary = !args.has('--no-boundary');

if (!dryRun && (!token.value || !account.value)) {
  console.error(JSON.stringify({
    error: 'missing_pilot_credentials',
    accepted_names: ['TRANSLATION_API_TOKEN', 'PILOT_CLOUDFLARE_API_TOKEN', 'LIBREAD_AI_API_TOKEN'],
    note: 'No calls made. Do not put tokens in command lines or logs.',
  }));
  process.exit(2);
}

const selected = examples.slice(0, limit);
const results = [];
const started = Date.now();
for (const example of selected) {
  if (dryRun) {
    results.push({ id: example.id, kind: example.kind, direction: example.direction, ok: false, skipped: 'dry_run' });
    continue;
  }
  try {
    const result = await translateSelection({
      text: example.text,
      sourceLang: example.direction === 'tr-en' ? 'tr' : 'en',
      targetLang: example.direction === 'tr-en' ? 'en' : 'tr',
      accountId: account.value,
      token: token.value,
      model,
    });
    results.push({
      id: example.id,
      kind: example.kind,
      direction: example.direction,
      context_insufficient: example.context_insufficient,
      ok: true,
      translation: result.text,
      inputChars: result.inputChars,
      outputChars: result.outputChars,
      latencyMs: result.latencyMs,
      usage: result.usage,
    });
  } catch (error) {
    results.push({
      id: example.id,
      kind: example.kind,
      direction: example.direction,
      context_insufficient: example.context_insufficient,
      ok: false,
      error: error.code || 'unknown_error',
      status: error.details?.status ?? null,
      latencyMs: null,
    });
  }
}

let boundaryResult = null;
if (boundary && !dryRun) {
  const marker = 'FINAL-MARKER-7';
  const filler = 'This is a synthetic boundary test sentence. ';
  const text = (filler.repeat(Math.ceil((MAX_CHARS - marker.length) / filler.length)) + marker).slice(0, MAX_CHARS);
  const over = text + 'X';
  let rejectedOverLimit = false;
  try {
    await translateSelection({ text: over, sourceLang: 'en', targetLang: 'tr', accountId: account.value, token: token.value, model });
  } catch (error) {
    rejectedOverLimit = error.code === 'selection_too_long';
  }
  let observed = null;
  try {
    observed = await translateSelection({ text, sourceLang: 'en', targetLang: 'tr', accountId: account.value, token: token.value, model });
  } catch (error) {
    boundaryResult = { inputChars: text.length, overLimitRejectedLocally: rejectedOverLimit, ok: false, error: error.code || 'unknown_error' };
  }
  if (observed) {
    boundaryResult = {
      inputChars: text.length,
      overLimitRejectedLocally: rejectedOverLimit,
      ok: true,
      outputChars: observed.outputChars,
      latencyMs: observed.latencyMs,
      // This is a conservative marker check, not a quality score. A missing
      // marker means silent truncation is possible and must be investigated.
      markerPresent: /7/.test(observed.text),
      observedTextForReview: observed.text.slice(0, 300),
      note: 'No provider truncation flag exists in this response; a missing marker is inconclusive/failed, not success.',
    };
  }
}

const finished = Date.now();
const ok = results.filter((row) => row.ok);
const output = {
  provider: 'cloudflare',
  model,
  startedAt: new Date(started).toISOString(),
  finishedAt: new Date(finished).toISOString(),
  callsRequested: selected.length,
  callsSucceeded: ok.length,
  callsFailed: results.length - ok.length,
  errorRate: results.length ? (results.length - ok.length) / results.length : 0,
  totalLatencyMs: ok.reduce((sum, row) => sum + row.latencyMs, 0),
  averageLatencyMs: ok.length ? Math.round(ok.reduce((sum, row) => sum + row.latencyMs, 0) / ok.length) : null,
  minLatencyMs: ok.length ? Math.min(...ok.map((row) => row.latencyMs)) : null,
  maxLatencyMs: ok.length ? Math.max(...ok.map((row) => row.latencyMs)) : null,
  inputChars: ok.reduce((sum, row) => sum + row.inputChars, 0),
  outputChars: ok.reduce((sum, row) => sum + row.outputChars, 0),
  credentialSource: dryRun ? 'none' : token.name,
  results,
  boundary: boundaryResult,
  human_evaluation: 'NOT RUN. Do not mark quality passed from this file.',
};
const outDir = path.join(here, 'pilot-output');
await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `cloudflare-m2m100-${new Date(started).toISOString().replace(/[:.]/g, '-')}.json`);
await writeFile(outFile, JSON.stringify(output, null, 2), 'utf8');
console.log(JSON.stringify({
  provider: output.provider,
  model: output.model,
  callsRequested: output.callsRequested,
  callsSucceeded: output.callsSucceeded,
  callsFailed: output.callsFailed,
  errorRate: output.errorRate,
  averageLatencyMs: output.averageLatencyMs,
  minLatencyMs: output.minLatencyMs,
  maxLatencyMs: output.maxLatencyMs,
  inputChars: output.inputChars,
  outputChars: output.outputChars,
  credentialSource: output.credentialSource,
  boundary: output.boundary ? {
    inputChars: output.boundary.inputChars,
    overLimitRejectedLocally: output.boundary.overLimitRejectedLocally,
    ok: output.boundary.ok,
    outputChars: output.boundary.outputChars,
    markerPresent: output.boundary.markerPresent,
  } : null,
  resultsFile: path.relative(process.cwd(), outFile),
  human_evaluation: output.human_evaluation,
}));
