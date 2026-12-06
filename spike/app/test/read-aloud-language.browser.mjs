import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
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

const TURKISH_FULL = [
  'Kütüphanelerin tarihi, yazının gelişimiyle yakından ilgilidir ve onu kullanan insanların ihtiyaçlarıyla şekillenmiştir.',
  'İlk dönemlerde koleksiyonlar küçüktü ve rahipler tarafından korunuyordu, ancak zamanla bilginin halkla paylaşılabileceği fikri daha önemli hale geldi.',
  'Bu nedenle büyük kütüphanelerin çoğu, topladıklarıyla anılmak isteyen hükümdarlar tarafından yaptırılmıştır ve bir kısmı bugün de ziyaret edilebilir.',
  'Bu bir deneme metnidir, ama her cümle bir şeyi anlatır.',
];
const GERMAN = [
  'Die Geschichte der Bibliothek ist eng mit der Entwicklung der Schrift verbunden und wurde von den Bedürfnissen der Menschen geprägt, die sie nutzten.',
  'In der frühesten Zeit waren die Sammlungen klein und wurden von Priestern verwahrt, aber mit der Zeit wurde die Idee, dass Wissen mit der Öffentlichkeit geteilt werden kann, wichtiger als sie es vorher war.',
  'Deshalb wurden viele der großen Bibliotheken von Herrschern gebaut, die für das in Erinnerung bleiben wollten, was sie gesammelt hatten.',
];
// A one-chapter EPUB whose chapter carries `lang` (or none) as its own language label.
async function makeEpub(file, lang, sentences, opfLang = lang && lang !== 'und' ? lang : 'en') {
  const attr = lang ? ` lang="${lang}"` : '';
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">ra-lang-${lang || 'none'}</dc:identifier><dc:title>Language test ${lang || 'none'}</dc:title><dc:language>${opfLang}</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`);
  zip.file('OEBPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav></body></html>');
  zip.file('OEBPS/c1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"${attr}><head><title>One</title></head><body><p>${sentences.join('</p><p>')}</p></body></html>`);
  const target = path.join(tmp, file);
  await writeFile(target, await zip.generateAsync({ type: 'nodebuffer' }));
  return target;
}

const FAKE_SPEECH = () => {
  const voices = [
    { name: 'Voice Turkce', lang: 'tr-TR', voiceURI: 'tr-1', localService: true, default: true },
    { name: 'Voice English One', lang: 'en-US', voiceURI: 'en-1', localService: true },
    { name: 'Voice English Two', lang: 'en-GB', voiceURI: 'en-2', localService: true },
    { name: 'Voice English Online', lang: 'en-US', voiceURI: 'en-remote', localService: false },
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
      setTimeout(() => { if (current === u) { current = null; u.onend?.({}); } }, window.__speechMs || 400);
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
  // an EPUB reports its first location a moment after it is drawn; reading that starts before it would be paused by it
  const isEpub = file.endsWith('.epub');
  const ready = isEpub ? page.locator('#epubView iframe').first() : page.locator('#textLayer span').first();
  try { await ready.waitFor({ timeout: 20000 }); } catch (error) {
    console.error('reader visible:', await page.locator('#reader').isVisible(), '| error:', await page.locator('#localDocsError').textContent().catch(() => ''), '| url:', page.url());
    await page.screenshot({ path: path.join(tmp, 'open-failed.png') });
    throw error;
  }
  if (isEpub) await page.waitForTimeout(3500);
}
const voiceOptions = (page) => page.locator('#raVoice option').evaluateAll((nodes) => nodes.filter((n) => n.value).map((n) => n.value));
const langOptions = (page) => page.locator('#raLang option').evaluateAll((nodes) => nodes.map((n) => n.value));
const spoken = (page) => page.evaluate(() => window.__spoken);
const waitSpoken = (page, count) => page.waitForFunction((n) => window.__spoken.length >= n, count, { timeout: 15000 });

// The dev server limits logins per address, so the first session signs in and the others reuse its cookie.
let authState = null;
async function session(lang, file, run) {
  const context = await browser.newContext(authState ? { storageState: authState } : {});
  const page = await context.newPage();
  await page.addInitScript(FAKE_SPEECH);
  await page.addInitScript((value) => { try { localStorage.setItem('akademikLang', value); } catch { /* noop */ } }, lang);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  if (authState) {
    await page.goto(`${base}/?lang=${lang}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#loginScreen')?.hidden === true, { timeout: 30000 });
    await page.waitForTimeout(600);
  } else {
    await login(page, lang);
    authState = await context.storageState();
  }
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
    same(await voiceOptions(page), ['en-1', 'en-2', 'en-remote'], 'the voice list shows the English voices (the online one too, which is never chosen by itself), and no Turkish one');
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
    same(await voiceOptions(page), ['en-1', 'en-2', 'en-remote'], 'back to Automatic: English again');
    same(await page.locator('#raVoice').inputValue(), '', 'the voice stays on Automatic');
    // an online voice is still only used after the reader agreed: declining keeps Automatic, and nothing was spoken with it
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.locator('#raVoice').selectOption('en-remote');
    same(await page.locator('#raVoice').inputValue(), '', 'declining the online voice keeps Automatic');
    await page.locator('#raLang').selectOption('de');
    await page.locator('#raLang').selectOption('');
    same(await page.locator('#raVoice').inputValue(), '', 'changing the language never selects the online voice');
    const mark = (await spoken(page)).length;
    await waitSpoken(page, mark + 1);
    check((await spoken(page)).every((u) => u.voice !== 'en-remote'), 'no sentence was spoken with the online voice');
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

  // EPUB: the language label of a chapter is only a fallback. The reader rewrites that label to its own language
  // ('tr' for a document of the reader's own, see labelEpubFrames), so the text has to decide, and the reader's pick
  // wins over both. Each EPUB below carries a different label in its file; what reaches the speech is judged.
  const labelledEn = await makeEpub('wrong-label.epub', 'en', TURKISH_FULL);
  await session('en', labelledEn, async (page) => {
    await page.locator('#raBtn').click();
    await waitSpoken(page, 1);
    const first = (await spoken(page))[0];
    check(first.lang.toLowerCase().startsWith('tr') && first.voice === 'tr-1', `a Turkish EPUB whose file says "en" is read in Turkish (got ${first.lang}/${first.voice})`);
    same(await voiceOptions(page), ['tr-1'], 'its voice list is Turkish');
  });
  const undLabel = await makeEpub('und-label.epub', 'und', ENGLISH);
  await session('tr', undLabel, async (page) => {
    await page.locator('#raBtn').click();
    await waitSpoken(page, 1);
    const first = (await spoken(page))[0];
    check(first.lang.toLowerCase().startsWith('en') && ['en-1', 'en-2'].includes(first.voice), `an English EPUB whose file says "und" (and which the reader labels Turkish) is read in English (got ${first.lang}/${first.voice})`);
    check((await voiceOptions(page)).length > 0, 'its voice list is not empty');
  });
  const rightLabel = await makeEpub('right-label.epub', 'de', GERMAN);
  await session('tr', rightLabel, async (page) => {
    await page.evaluate(() => { window.__speechMs = 3000; });
    await page.locator('#raBtn').click();
    await waitSpoken(page, 1);
    check((await spoken(page))[0].voice === 'de-1', 'a German EPUB is read with the German voice');
    await page.locator('#raMoreLabel').click();
    await page.locator('#raLang').selectOption('en');
    const before = (await spoken(page)).length;
    await waitSpoken(page, before + 1);
    check((await spoken(page)).slice(before).some((u) => u.lang.toLowerCase().startsWith('en')), 'the reader\'s pick wins over the text and the chapter label');
  });

  // A chapter too short for the text to tell: the publisher's own labels are all there is (the reader's rewritten
  // 'tr'/'en' label is not one of them): the chapter's own label first, then the language of the whole book.
  const SHORT_DE = ['Das ist ein kurzer Satz.', 'Er hat nur wenige Wörter.'];
  const shortChapterLabel = await makeEpub('short-chapter-label.epub', 'de', SHORT_DE, 'en');
  await session('tr', shortChapterLabel, async (page) => {
    await page.locator('#raBtn').click();
    await waitSpoken(page, 1);
    const first = (await spoken(page))[0];
    check(first.lang.toLowerCase().startsWith('de') && first.voice === 'de-1', `a short chapter whose file says "de" is read in German, not in the reader's Turkish (got ${first.lang}/${first.voice})`);
    same(await voiceOptions(page), ['de-1'], 'its voice list is German');
  });
  const shortBookLabel = await makeEpub('short-book-label.epub', '', SHORT_DE, 'de');
  await session('tr', shortBookLabel, async (page) => {
    await page.locator('#raBtn').click();
    await waitSpoken(page, 1);
    const first = (await spoken(page))[0];
    check(first.lang.toLowerCase().startsWith('de') && first.voice === 'de-1', `a short chapter without a label takes the language of the book file (got ${first.lang}/${first.voice})`);
  });
  const shortNothing = await makeEpub('short-no-label.epub', '', ['This sentence is short.', 'It has very few words.'], 'und');
  await session('en', shortNothing, async (page) => {
    await page.locator('#raBtn').click();
    await waitSpoken(page, 1);
    const first = (await spoken(page))[0];
    check(first.lang.toLowerCase().startsWith('en'), `with no label anywhere the interface language is used (got ${first.lang})`);
  });

  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
}
