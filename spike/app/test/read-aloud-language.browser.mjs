import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// "Sesli oku" on the reader's OWN documents: the language is read from the text, the voice list
// follows it, and the reader can pick another language by hand. Real Chromium against server.mjs
// (demo mode, local documents on); `speechSynthesis` is a fake with voices in four languages, so
// this proves the choice of language and voice, not how a real device voice sounds.
//
//   PLAYWRIGHT_MODULE=<path to playwright> node test/read-aloud-language.browser.mjs

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const tmp = path.join(appDir, 'tmp', `read-aloud-language-${process.pid}`);
await mkdir(tmp, { recursive: true });
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };

// Text lines only use characters Helvetica can draw (no ş, ğ, ı), so the Turkish sample avoids them.
const ENGLISH = [
  'The history of the library is closely tied to the development of writing, and it has been',
  'shaped by the needs of the people who used it. In the earliest period, the collections were',
  'small and they were kept by priests, but over time the idea that knowledge could be shared',
  'with the public became more important than it was before. This is why many of the great',
  'libraries were built by rulers who wanted to be remembered for what they had gathered.',
];
const TURKISH = [
  'Kutuphanelerin tarihi, yazinin gelisimiyle ilgilidir ve onu kullanan insanlarin ihtiyaclariyla',
  'bicimlenmistir. Ilk donemlerde koleksiyonlar kucuktu ve rahipler tarafindan korunuyordu, ancak',
  'zamanla bilginin halkla paylasilabilecegi fikri daha onemli hale geldi. Bu nedenle buyuk',
  'kutuphanelerin cogu, topladiklariyla anilmak isteyen hukumdarlar tarafindan yaptirilmistir ve bir',
  'kismi bugun de ziyaret edilebilir. Bu bir deneme metnidir, ama her cumle bir seyi anlatir.',
];
async function makePdf(lines, file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  lines.forEach((line, i) => page.drawText(line, { x: 40, y: 700 - i * 24, size: 10, font }));
  const target = path.join(tmp, file);
  await writeFile(target, Buffer.from(await pdf.save()));
  return target;
}

const FAKE_SPEECH = () => {
  const voices = [
    { name: 'Voice Turkce', lang: 'tr-TR', voiceURI: 'tr-1', localService: true, default: true },
    { name: 'Voice English One', lang: 'en-US', voiceURI: 'en-1', localService: true },
    { name: 'Voice English Two', lang: 'en-GB', voiceURI: 'en-2', localService: true },
    { name: 'Voice Deutsch', lang: 'de-DE', voiceURI: 'de-1', localService: true },
  ];
  window.__spoken = [];
  let current = null;
  class Utterance { constructor(text) { this.text = text; this.lang = ''; this.rate = 1; this.voice = null; } }
  const synth = {
    getVoices: () => voices,
    speak(u) {
      window.__spoken.push({ text: u.text, lang: u.lang, voice: u.voice ? u.voice.voiceURI : null });
      current = u;
      setTimeout(() => { if (current === u) u.onstart?.({}); }, 5);
      setTimeout(() => { if (current === u) { current = null; u.onend?.({}); } }, 400);
    },
    cancel() { if (current) { const u = current; current = null; u.onerror?.({ error: 'canceled' }); } },
    addEventListener() {}, removeEventListener() {},
  };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = Utterance;
};

const port = await new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let log = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { log += chunk; });
let browser;

async function waitServer() {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start:\n${log}`);
}
async function login(page, lang) {
  await page.goto(`${base}/?lang=${lang}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#loginForm');
  const status = await page.evaluate(async () => (await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'librarian@example.edu.tr', password: 'demo1234' }) })).status);
  if (status !== 200) throw new Error(`login ${status}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
  await page.waitForTimeout(600);
}
async function openOwnDocument(page, file) {
  await page.goto(`${base}/documents`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.waitForTimeout(500);
  await page.locator('#localDocsFile').setInputFiles(file);
  await page.waitForTimeout(300);
  await page.locator('#localDocsMode').selectOption('persist');
  await page.locator('#localDocsOpen').click();
  try { await page.locator('#textLayer span').first().waitFor({ timeout: 20000 }); } catch (error) {
    console.error('reader visible:', await page.locator('#reader').isVisible(), '| error:', await page.locator('#localDocsError').textContent().catch(() => ''), '| url:', page.url());
    await page.screenshot({ path: path.join(tmp, 'open-failed.png') });
    throw error;
  }
}
const voiceOptions = (page) => page.locator('#raVoice option').evaluateAll((nodes) => nodes.filter((n) => n.value).map((n) => n.value));
const langOptions = (page) => page.locator('#raLang option').evaluateAll((nodes) => nodes.map((n) => n.value));
const spoken = (page) => page.evaluate(() => window.__spoken);
const waitSpoken = (page, count) => page.waitForFunction((n) => window.__spoken.length >= n, count, { timeout: 15000 });

async function session(lang, file, run) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(FAKE_SPEECH);
  await page.addInitScript((value) => { try { localStorage.setItem('akademikLang', value); } catch { /* noop */ } }, lang);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await login(page, lang);
  await openOwnDocument(page, file);
  await run(page);
  same(errors, [], 'no page errors');
  await context.close();
}

try {
  await waitServer();
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const english = await makePdf(ENGLISH, 'english.pdf');
  const turkish = await makePdf(TURKISH, 'turkish.pdf');

  // The reported case: an English document of the reader's own, Turkish interface.
  await session('tr', english, async (page) => {
    await page.locator('#raBtn').click();
    await waitSpoken(page, 1);
    const first = (await spoken(page))[0];
    check(first.lang.toLowerCase().startsWith('en'), `English document is spoken in English, not Turkish (got "${first.lang}")`);
    check(['en-1', 'en-2'].includes(first.voice), `an English voice was used (got ${first.voice})`);
    same(await voiceOptions(page), ['en-1', 'en-2'], 'the voice list shows both English voices, and no Turkish one');
    same(await langOptions(page), ['', 'tr', 'en', 'de'], 'the language list: Automatic, then every language the device can speak');
    same(await page.locator('#raLang').inputValue(), '', 'language stays on Automatic');
    const autoLabel = await page.locator('#raLang option').first().textContent();
    check(autoLabel.includes('Otomatik'), `Automatic is labelled in Turkish (got "${autoLabel}")`);
    check((await page.locator('#raLangLabel').textContent()).includes('Okuma dili'), 'the field has a label');

    // a hand-picked language wins over the detected one
    await page.locator('#raMoreLabel').click();
    await page.locator('#raLang').selectOption('de');
    same(await voiceOptions(page), ['de-1'], 'German picked by hand: only the German voice is listed');
    const before = (await spoken(page)).length;
    await waitSpoken(page, before + 1);
    const after = (await spoken(page)).slice(before);
    check(after.some((u) => u.lang.toLowerCase().startsWith('de') && u.voice === 'de-1'), 'the next sentence is spoken with the German voice');
    await page.locator('#raLang').selectOption('');
    same(await voiceOptions(page), ['en-1', 'en-2'], 'back to Automatic: English again');
  });

  // Negative control: a Turkish document of the reader's own is still read in Turkish, English interface.
  await session('en', turkish, async (page) => {
    await page.locator('#raBtn').click();
    await waitSpoken(page, 1);
    const first = (await spoken(page))[0];
    check(first.lang.toLowerCase().startsWith('tr') && first.voice === 'tr-1', `Turkish document keeps its Turkish voice (got ${first.lang}/${first.voice})`);
    same(await voiceOptions(page), ['tr-1'], 'only the Turkish voice is listed');
    check((await page.locator('#raLang option').first().textContent()).includes('Automatic'), 'Automatic is labelled in English');
  });

  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
}
