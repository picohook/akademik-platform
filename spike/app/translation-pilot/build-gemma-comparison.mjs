// Build a provider-blind Google vs Cloudflare Gemma comparison CSV for human evaluation.
// Source and direction are visible; provider names are not. A/B is randomized per sample.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = JSON.parse(await readFile(path.join(here, 'examples.json'), 'utf8')).examples;
const long = JSON.parse(await readFile(path.join(here, 'long-examples.json'), 'utf8')).examples;
const all = [...core, ...long];
const [googleFile, gemmaFile] = process.argv.slice(2);
if (!googleFile || !gemmaFile) throw new Error('usage: build-gemma-comparison.mjs <google-results.json> <gemma-results.json>');
const google = JSON.parse(await readFile(googleFile, 'utf8')).results;
const gemma = JSON.parse(await readFile(gemmaFile, 'utf8')).results;
const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
const g = byId(google);
const m = byId(gemma);
const quote = (value) => {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const rows = [];
const key = [];
for (const example of all) {
  const a = g.get(example.id);
  const b = m.get(example.id);
  if (!a?.ok || !b?.ok) throw new Error(`missing successful pair for ${example.id}`);
  const swap = randomInt(0, 2) === 1;
  const translationA = swap ? b.translation : a.translation;
  const translationB = swap ? a.translation : b.translation;
  rows.push([example.id, example.text, example.direction, example.kind, translationA, translationB, 'true']);
  key.push({
    sample_id: example.id, source: example.text, direction: example.direction, kind: example.kind,
    provider_A: swap ? 'cloudflare-gemma' : 'google-advanced',
    provider_B: swap ? 'google-advanced' : 'cloudflare-gemma',
  });
}
await mkdir(path.join(here, 'pilot-output'), { recursive: true });
const file = path.join(here, 'blind-comparison-gemma-vs-google.csv');
await writeFile(file, [
  ['sample_id', 'source', 'direction', 'kind', 'translation_A', 'translation_B', 'pair_complete'].join(','),
  ...rows.map((row) => row.map(quote).join(',')),
].join('\n') + '\n', 'utf8');
const keyFile = path.join(here, 'pilot-output', 'blind-key-gemma-vs-google.coordinator.json');
await writeFile(keyFile, JSON.stringify({ notice: 'Coordinator-only. Not for evaluators.', key }, null, 2));
console.log(JSON.stringify({ rows: rows.length, file: path.relative(process.cwd(), file), coordinator_key: path.relative(process.cwd(), keyFile) }));
