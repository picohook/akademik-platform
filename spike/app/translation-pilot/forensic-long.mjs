// One-off forensic chain for the two long TR→EN examples with numeric errors.
// Two calls total (one per example). No general content logging.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const long = JSON.parse(await readFile(path.join(here, 'long-examples.json'), 'utf8')).examples;
const initialFile = process.argv[2];
if (!initialFile) throw new Error('initial result file required');
const initial = JSON.parse(await readFile(initialFile, 'utf8')).results;
const initialById = new Map(initial.map((row) => [row.id, row]));
const token = process.env.TRANSLATION_GOOGLE_ACCESS_TOKEN || '';
const project = process.env.TRANSLATION_GOOGLE_PROJECT || 'libedge-drive-integration';
const quotaProject = process.env.TRANSLATION_GOOGLE_QUOTA_PROJECT || project;
const location = process.env.TRANSLATION_GOOGLE_LOCATION || 'global';
if (!token) throw new Error('missing token');
const ids = ['long-tr-500', 'long-tr-2000'];
const endpoint = `https://translation.googleapis.com/v3/projects/${project}/locations/${location}:translateText`;

const decode = (value) => String(value)
  .replaceAll('&quot;', '"').replaceAll('&#39;', "'")
  .replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>');

const out = [];
for (const id of ids) {
  const example = long.find((row) => row.id === id);
  if (!example) throw new Error(`fixture missing ${id}`);
  const requestBody = {
    contents: [example.text.trim()],
    mimeType: 'text/plain',
    sourceLanguageCode: 'tr',
    targetLanguageCode: 'en',
  };
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-goog-user-project': quotaProject,
    },
    body: JSON.stringify(requestBody),
  });
  const raw = await response.json().catch(() => null);
  const rawText = raw?.translations?.[0]?.translatedText ?? null;
  out.push({
    id,
    direction: example.direction,
    sourceLang: 'tr',
    targetLang: 'en',
    endpoint,
    adapterModelLabel: 'translation-advanced-v3',
    requestModelField: null,
    requestBody,
    fixtureText: example.text,
    sentText: requestBody.contents[0],
    initialOutput: initialById.get(id)?.translation ?? null,
    initialOutputLength: initialById.get(id)?.outputChars ?? null,
    retryStatus: response.status,
    rawResponse: raw,
    rawText,
    adapterOutput: rawText === null ? null : decode(rawText).trim(),
    numericMarkers: {
      sourceDigits: (example.text.match(/\b\d+(?:[.,]\d+)?\b/g) || []),
      initialHas128: initialById.get(id)?.translation?.includes('128') ?? false,
      initialHas312: initialById.get(id)?.translation?.includes('312') ?? false,
    },
  });
}
const file = path.join(here, 'pilot-output', 'long-chain-forensics.json');
await writeFile(file, JSON.stringify({
  note: 'One retry per example; initial outputs preserved unchanged. Both texts are synthetic.',
  calls: out.length,
  out,
}, null, 2));
console.log(JSON.stringify({
  calls: out.length,
  file: path.relative(process.cwd(), file),
  results: out.map((row) => ({ id: row.id, status: row.retryStatus, initialChars: row.initialOutputLength, retryChars: row.adapterOutput?.length ?? null })),
}));
