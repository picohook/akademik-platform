import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// The reading marks while a dialog (Kitap bilgileri) is open over the reader (real Chromium, demo mode).
//
// Chromium cannot make sound here, so `speechSynthesis` is replaced by a fake that records every
// utterance and finishes it after a few milliseconds. What this proves is everything around the
// voice: which text is handed to it, the sentence highlight, the automatic page and chapter
// turns, pause/resume, starting from a selection, speed and voice changes, and the player at phone
// width. It does NOT prove how a real device voice sounds.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS_DIR=<dir>] node test/read-aloud-ui.browser.mjs

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const appDir = fileURLToPath(new URL('../', import.meta.url));
const shotsDir = process.env.SHOTS_DIR || '';
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

// ---- fixtures -----------------------------------------------------------------------------
const PDF_PAGES = [
  ['The first page opens with this sentence.', 'It continues with a second sentence here.', 'A third sentence ends the first page.'],
  ['The second page begins with its own line.', 'Then one more sentence follows on page two.'],
  ['Short one. Then a sentence that wraps', 'onto the second line.'],
];
const PDF_SENTENCES = [...PDF_PAGES[0], ...PDF_PAGES[1], 'Short one.', 'Then a sentence that wraps onto the second line.'];
const inOrder = (haystack, needles) => { let at = 0; for (const word of needles) { at = haystack.indexOf(word, at); if (at < 0) return false; at += 1; } return true; };
const RUNNING_HEAD = 'Running Title of the Test Book';
const RUNNING_FOOT = 'Annual Review of Testing 2026';
async function makePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  PDF_PAGES.forEach((sentences, index) => {
    const page = pdf.addPage([595, 842]);
    page.drawText(RUNNING_HEAD, { x: 50, y: 812, size: 9, font });
    if (index === 0) page.drawText('Opening Title.', { x: 50, y: 790, size: 12, font });
    sentences.forEach((line, i) => page.drawText(line, { x: 50, y: 700 - i * 40, size: 14, font }));
    page.drawText(RUNNING_FOOT, { x: 50, y: 34, size: 9, font });
    page.drawText(String(index + 1), { x: 290, y: 20, size: 10, font });
  });
  return Buffer.from(await pdf.save());
}

const EPUB_CH1 = Array.from({ length: 36 }, (_, i) => `Chapter one sentence number ${i + 1} fills the page with words so that the chapter spans several screens.`);
const EPUB_CH2 = ['Chapter two starts here with its first sentence.', 'It ends with a second sentence.'];
async function makeEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">ra-test</dc:identifier><dc:title>Read aloud EPUB</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>');
  zip.file('OEBPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li><li><a href="c2.xhtml">Two</a></li></ol></nav></body></html>');
  zip.file('OEBPS/c1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><title>One</title></head><body><header><h1>Chapter One Heading</h1></header>${EPUB_CH1.map((s, i) => `<p>${s}</p>${i === 2 ? '<span epub:type="pagebreak" role="doc-pagebreak" id="pb12">12</span>' : ''}`).join('')}<script>window.hidden='NEVER READ THIS SCRIPT'</script></body></html>`);
  zip.file('OEBPS/c2.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><title>Two</title></head><body><h1>Chapter Two Heading</h1>${EPUB_CH2.map((s) => `<p>\n    ${s}\n  </p>`).join('\n  ')}<p>A reference<a epub:type="noteref" href="#fn1">7</a> sits in a sentence.</p><aside epub:type="footnote" id="fn1"><p>The footnote text must not be read.</p></aside></body></html>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const FAKE_SPEECH = () => {
  const voices = [
    { name: 'Test Natural English', lang: 'en-US', voiceURI: 'en-natural', localService: false, default: true },
    { name: 'Test Plain English', lang: 'en-GB', voiceURI: 'en-plain', localService: true },
    { name: 'Test Türkçe', lang: 'tr-TR', voiceURI: 'tr-test', localService: true },
  ];
  window.__spoken = [];
  window.__speechMs = 60;
  let current = null;
  class Utterance { constructor(text) { this.text = text; this.lang = ''; this.rate = 1; this.voice = null; } }
  const synth = {
    getVoices: () => voices,
    speak(u) {
      window.__spoken.push({ text: u.text, lang: u.lang, rate: u.rate, voice: u.voice ? u.voice.voiceURI : null });
      current = u;
      setTimeout(() => {
        if (current !== u) return;
        u.onstart?.({});
        if (window.__boundaries !== false) {
          const words = [...u.text.matchAll(/[\p{L}\p{N}]+/gu)];
          words.forEach((word, i) => setTimeout(() => { if (current === u) u.onboundary?.({ name: 'word', charIndex: word.index, charLength: word[0].length }); }, (i / words.length) * window.__speechMs));
        }
        setTimeout(() => { if (current === u) { current = null; u.onend?.({}); } }, window.__speechMs);
      }, 5);
    },
    cancel() { if (current) { const u = current; current = null; u.onerror?.({ error: 'canceled' }); } },
    addEventListener() {}, removeEventListener() {},
  };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = Utterance;
};

// runs in every frame, the EPUB iframe included: remembers what each highlight was set to
const RECORD_HIGHLIGHTS = () => {
  window.__hl = [];
  const registry = window.CSS && window.CSS.highlights;
  if (!registry) return;
  const set = registry.set.bind(registry);
  registry.set = (name, highlight) => {
    try { window.__hl.push([name, [...highlight].map((range) => range.toString()).join('|')]); } catch { /* noop */ }
    return set(name, highlight);
  };
};

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });

let browser;
try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (attempt === 99) throw new Error(`server did not start:\n${serverLog}`);
  }
  const pdfBytes = await makePdf();
  const epubBytes = await makeEpub();
  browser = await chromium.launch();
  const shoot = async (page, name) => {
    if (!shotsDir) return;
    await mkdir(shotsDir, { recursive: true });
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
  };

  async function open(context, kind, { width = 1280, height = 900, lang } = {}) {
    const page = await context.newPage();
    await page.setViewportSize({ width, height });
    await page.addInitScript(FAKE_SPEECH);
    await page.addInitScript(RECORD_HIGHLIGHTS);
    if (lang) await page.addInitScript((value) => { try { localStorage.setItem('akademikLang', value); } catch { /* noop */ } }, lang);
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    // the demo catalogue has one PDF; add an EPUB entry and serve our own files for both
    await page.route('**/api/books', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const books = await response.json();
      const epub = { ...books[0], id: '44444444-4444-4444-4444-444444444444', title: 'Read aloud EPUB', subtitle: '', format: 'epub', asset_id: '66666666-6666-6666-6666-666666666666', storage_key: 'seed/ra.epub', page_count: null, work_title: 'Read aloud EPUB' };
      return route.fulfill({ response, json: [books[0], epub] });
    });
    await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
    await page.route(/\/api\/books\/66666666-6666-6666-6666-666666666666\/book\.epub/, (route) => route.fulfill({ status: 200, contentType: 'application/epub+zip', body: epubBytes }));
    await page.goto(base);
    await page.locator('#adminLogin > summary').click();
    await page.fill('#loginEmail', 'librarian@example.edu.tr');
    await page.fill('#loginPassword', 'demo1234');
    await page.locator('#adminLogin button[type=submit]').click();
    await page.locator('#loginScreen').waitFor({ state: 'hidden' });
    const card = page.locator('.card', { hasText: kind === 'epub' ? 'Read aloud EPUB' : 'Demo PDF' }).first();
    await card.locator('button', { hasText: 'Oku' }).first().click();
    if (kind === 'pdf') await page.locator('#textLayer span').first().waitFor();
    else await page.locator('#epubView iframe').first().waitFor();
    return { page, errors };
  }
  const spoken = (page) => page.evaluate(() => window.__spoken.map((u) => u.text));
  const waitSpoken = (page, count, timeout = 15000) => page.waitForFunction((n) => window.__spoken.length >= n, count, { timeout });
  const waitText = (page, text, timeout = 15000) => page.waitForFunction((needle) => window.__spoken.some((u) => u.text.includes(needle)), text, { timeout });
  const status = (page) => page.locator('#raStatus').innerText();


  const ctx = await browser.newContext();
  const { page, errors } = await open(ctx, 'pdf');
  const marks = () => page.evaluate(() => ({
    sentence: CSS.highlights.has('ra-sentence') ? [...CSS.highlights.get('ra-sentence')].map((r) => r.toString()).join('|') : '',
    word: CSS.highlights.has('ra-word') ? [...CSS.highlights.get('ra-word')].map((r) => r.toString()).join('|') : '',
  }));
  const menuItem = (id) => page.evaluate((target) => { document.getElementById('moreMenuBtn').click(); document.getElementById(target).click(); }, id);
  await page.evaluate(() => { window.__speechMs = 4000; });
  await page.locator('#raBtn').click();
  await page.locator('#raPlayer').waitFor({ state: 'visible' });
  await waitSpoken(page, 1);
  await page.waitForTimeout(700);
  const before = await marks();
  check(before.sentence === 'Opening Title.', 'the sentence is marked while reading: ' + JSON.stringify(before));

  await menuItem('bookInfoBtn');
  await page.locator('#bookInfoModal').waitFor({ state: 'visible' });
  await page.waitForTimeout(1500); // words keep arriving behind the dialog
  const during = await marks();
  check(during.sentence === '' && during.word === '', 'no reading mark is on the page while the dialog is open: ' + JSON.stringify(during));
  check((await status(page)).length > 0, 'the voice keeps reading behind the dialog');

  await page.locator('#closeBookInfo').click();
  await page.locator('#bookInfoModal').waitFor({ state: 'hidden' });
  await page.waitForTimeout(300);
  const after = await marks();
  check(after.sentence === 'Opening Title.', 'the sentence mark is back when the dialog closes: ' + JSON.stringify(after));

  // a second kind of dialog, and the next sentence is marked normally afterwards
  await menuItem('exportBtn');
  await page.locator('#exportModal').waitFor({ state: 'visible' });
  check((await marks()).sentence === '', 'no mark behind the export dialog');
  await page.locator('#closeExport').click();
  await page.locator('#exportModal').waitFor({ state: 'hidden' });
  await page.waitForTimeout(300);
  check((await marks()).sentence !== '', 'the mark is back after the export dialog');
  await page.locator('#raClose').click();
  check(errors.length === 0, 'no page errors: ' + errors.join('|'));
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  console.error(serverLog.split('\n').slice(-8).join('\n'));
  process.exitCode = 1;
} finally { await browser?.close(); server.kill(); }
