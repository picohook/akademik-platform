// Build a provider-blind A/B comparison CSV. Source text and direction are
// visible; provider names are not. A/B order is randomized per sample. The
// separate key file is for the study coordinator only and is untracked.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = JSON.parse(await readFile(path.join(here, 'examples.json'), 'utf8')).examples;
const long = JSON.parse(await readFile(path.join(here, 'long-examples.json'), 'utf8')).examples;
const all = [...core, ...long];
const args = process.argv.slice(2);
const template = args.includes('--template');

const quote = (value) => {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const blindTablePath = path.join(here, template ? 'blind-comparison.template.csv' : path.join('pilot-output', 'blind-comparison.csv'));

if (template) {
  await writeFile(blindTablePath, [
    ['sample_id', 'source', 'direction', 'kind', 'translation_A', 'translation_B', 'pair_complete'].join(','),
    ...all.map((example) => [example.id, example.text, example.direction, example.kind, '', '', ''].map(quote).join(',')),
  ].join('\n') + '\n', 'utf8');
  console.log(JSON.stringify({ template: true, rows: all.length, file: path.relative(process.cwd(), blindTablePath) }));
  process.exit(0);
}

const cloudflareFile = args[0];
const googleFile = args[1];
if (!cloudflareFile || !googleFile) {
  console.error('usage: node build-blind-table.mjs <cloudflare-results.json> <google-results.json> | --template');
  process.exit(2);
}
const cloudflare = JSON.parse(await readFile(cloudflareFile, 'utf8')).results;
const google = JSON.parse(await readFile(googleFile, 'utf8')).results;
const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
const cf = byId(cloudflare);
const gg = byId(google);
const rows = [];
const key = [];
for (const example of all) {
  const a = cf.get(example.id);
  const b = gg.get(example.id);
  // A failed pair stays visible as a technical gap; the table does not claim a
  // translation exists. Provider identity remains hidden.
  const at = a?.ok ? a.translation : '[ÇEVİRİ ALINAMADI]';
  const bt = b?.ok ? b.translation : '[ÇEVİRİ ALINAMADI]';
  const pairComplete = Boolean(a?.ok && b?.ok);
  // Independent randomized A/B order per sample; provider labels stay out of CSV.
  const swap = randomInt(0, 2) === 1;
  const translationA = swap ? bt : at;
  const translationB = swap ? at : bt;
  rows.push([example.id, example.text, example.direction, example.kind, translationA, translationB, pairComplete]);
  key.push({
    sample_id: example.id,
    source: example.text,
    direction: example.direction,
    kind: example.kind,
    pair_complete: pairComplete,
    provider_A: swap ? 'google' : 'cloudflare-m2m100',
    provider_B: swap ? 'cloudflare-m2m100' : 'google',
    provider_A_ok: swap ? Boolean(b?.ok) : Boolean(a?.ok),
    provider_B_ok: swap ? Boolean(a?.ok) : Boolean(b?.ok),
  });
}
await mkdir(path.join(here, 'pilot-output'), { recursive: true });
await writeFile(blindTablePath, [
  ['sample_id', 'source', 'direction', 'kind', 'translation_A', 'translation_B', 'pair_complete'].join(','),
  ...rows.map((row) => row.map(quote).join(',')),
].join('\n') + '\n', 'utf8');
const keyPath = path.join(here, 'pilot-output', 'blind-key.coordinator.json');
await writeFile(keyPath, JSON.stringify({ notice: 'Coordinator-only. Not for evaluators.', key }, null, 2), 'utf8');
console.log(JSON.stringify({ rows: rows.length, file: path.relative(process.cwd(), blindTablePath), coordinator_key: path.relative(process.cwd(), keyPath) }));

