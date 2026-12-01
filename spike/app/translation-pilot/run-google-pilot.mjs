// Google Cloud Translation Advanced comparison runner. Research-only.
// Reads the same 40 core examples plus eight length-controlled passages.
// No source text is printed; results are written to an untracked local file.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateSelectionGoogle } from './google-adapter.mjs';
import { googleTranslationEnvConfig } from './settings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = JSON.parse(await readFile(path.join(here, 'examples.json'), 'utf8')).examples;
const long = JSON.parse(await readFile(path.join(here, 'long-examples.json'), 'utf8')).examples;
const all = [...core, ...long];
const PILOT_MAX_CALLS = 48;
const PILOT_MAX_TOTAL_CHARS = 11_000;
const args = new Set(process.argv.slice(2));
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const limit = limitArg ? Math.max(1, Math.min(PILOT_MAX_CALLS, all.length, Number(limitArg.split('=')[1]) || all.length)) : all.length;
const selectedChars = all.slice(0, limit).reduce((sum, example) => sum + example.text.length, 0);
if (selectedChars > PILOT_MAX_TOTAL_CHARS) {
  console.error(JSON.stringify({ error: 'pilot_character_cap_exceeded', max: PILOT_MAX_TOTAL_CHARS, selectedChars }));
  process.exit(2);
}
const dryRun = args.has('--dry-run');
const config = googleTranslationEnvConfig(process.env);

if (!dryRun && (!config.projectId || !config.accessToken)) {
  console.error(JSON.stringify({
    error: 'missing_google_pilot_credentials',
    required: ['TRANSLATION_GOOGLE_PROJECT', 'TRANSLATION_GOOGLE_ACCESS_TOKEN'],
    optional: ['TRANSLATION_GOOGLE_LOCATION'],
    note: 'No calls made. Do not pass tokens on the command line.',
  }));
  process.exit(2);
}

const selected = all.slice(0, limit);
const results = [];
const started = Date.now();
for (const example of selected) {
  if (dryRun) {
    results.push({ id: example.id, kind: example.kind, direction: example.direction, skipped: 'dry_run' });
    continue;
  }
  try {
    const result = await translateSelectionGoogle({
      text: example.text,
      sourceLang: example.direction === 'tr-en' ? 'tr' : 'en',
      targetLang: example.direction === 'tr-en' ? 'en' : 'tr',
      projectId: config.projectId,
      quotaProjectId: config.quotaProjectId,
      location: config.location,
      accessToken: config.accessToken,
    });
    results.push({
      id: example.id, kind: example.kind, direction: example.direction,
      ok: true, translation: result.text, detectedLanguageCode: result.detectedLanguageCode,
      inputChars: result.inputChars, outputChars: result.outputChars, latencyMs: result.latencyMs,
    });
  } catch (error) {
    results.push({
      id: example.id, kind: example.kind, direction: example.direction,
      ok: false, error: error.code || 'unknown_error', status: error.details?.status ?? null,
    });
  }
}
const ok = results.filter((row) => row.ok);
const output = {
  provider: 'google',
  model: 'translation-advanced-v3',
  location: config.location,
  startedAt: new Date(started).toISOString(),
  finishedAt: new Date().toISOString(),
  callsRequested: selected.length,
  callsSucceeded: ok.length,
  callsFailed: results.length - ok.length,
  errorRate: results.length ? (results.length - ok.length) / results.length : 0,
  averageLatencyMs: ok.length ? Math.round(ok.reduce((sum, row) => sum + row.latencyMs, 0) / ok.length) : null,
  totalInputChars: ok.reduce((sum, row) => sum + row.inputChars, 0),
  totalOutputChars: ok.reduce((sum, row) => sum + row.outputChars, 0),
  results,
  human_evaluation: 'NOT RUN. Do not mark quality passed from this file.',
};
const dir = path.join(here, 'pilot-output');
await mkdir(dir, { recursive: true });
const file = path.join(dir, `google-translation-advanced-${new Date(started).toISOString().replace(/[:.]/g, '-')}.json`);
await writeFile(file, JSON.stringify(output, null, 2), 'utf8');
console.log(JSON.stringify({
  provider: output.provider, model: output.model, location: output.location,
  callsRequested: output.callsRequested, callsSucceeded: output.callsSucceeded,
  callsFailed: output.callsFailed, errorRate: output.errorRate,
  averageLatencyMs: output.averageLatencyMs,
  totalInputChars: output.totalInputChars, totalOutputChars: output.totalOutputChars,
  resultsFile: path.relative(process.cwd(), file), human_evaluation: output.human_evaluation,
}));


