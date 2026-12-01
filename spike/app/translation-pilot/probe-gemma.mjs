// One-call model availability probe. No source text is printed.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateWithGemma } from './gemma-adapter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const accountId = process.env.TRANSLATION_CLOUDFLARE_ACCOUNT_ID || process.env.LIBREAD_AI_ACCOUNT_ID || '';
const token = process.env.TRANSLATION_CLOUDFLARE_API_TOKEN || process.env.LIBREAD_AI_API_TOKEN || '';
if (!accountId || !token) { console.error(JSON.stringify({ error: 'missing_cloudflare_credentials' })); process.exit(2); }
const started = Date.now();
try {
  const result = await translateWithGemma({ text: 'Bu bir çeviri testidir.', sourceLang: 'tr', targetLang: 'en', accountId, token });
  const file = path.join(here, 'pilot-output', 'gemma-probe.json');
  await writeFile(file, JSON.stringify({ ok: true, model: result.model, finishReason: result.finishReason, usage: result.usage, latencyMs: result.latencyMs, outputChars: result.outputChars }, null, 2));
  console.log(JSON.stringify({ ok: true, model: result.model, finishReason: result.finishReason, usage: result.usage, latencyMs: result.latencyMs, outputChars: result.outputChars, file: path.relative(process.cwd(), file) }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, code: error.code || 'unknown_error', status: error.details?.status ?? null, finishReason: error.details?.finishReason ?? null, message: String(error.message).slice(0, 200), elapsedMs: Date.now() - started }));
  process.exitCode = 1;
}
