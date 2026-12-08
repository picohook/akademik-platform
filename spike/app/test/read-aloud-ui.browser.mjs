import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// "Sesli oku" in a real Chromium against the shipped server.mjs (demo mode).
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

  async function open(context, kind, { width = 1280, height = 900, lang, login = true } = {}) {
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
    if (login) {
      await page.locator('#adminLogin > summary').click();
      await page.fill('#loginEmail', 'librarian@example.edu.tr');
      await page.fill('#loginPassword', 'demo1234');
      await page.locator('#adminLogin button[type=submit]').click();
    }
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

  // =========================== PDF ===========================
  const ctx = await browser.newContext();
  const { page, errors } = await open(ctx, 'pdf');
  check(await page.locator('#raBtn').isVisible(), 'the "Sesli oku" button is shown when the browser can speak');
  same((await page.locator('#raBtn').innerText()).trim(), 'Sesli oku', 'button text (Turkish)');
  same(await page.locator('#raPlayer').isHidden(), true, 'the player is not shown until asked for');

  await page.evaluate(() => { window.__speechMs = 250; });
  await page.locator('#raBtn').click();
  await page.locator('#raPlayer').waitFor({ state: 'visible' });
  await waitSpoken(page, 1);
  same((await spoken(page))[0], 'Opening Title.', 'it starts with the title of the page: the running header above it is skipped');
  await waitSpoken(page, 2);
  same((await spoken(page))[1], PDF_PAGES[0][0], 'then the first sentence of the page, whole');
  await page.waitForFunction(() => window.__hl.some(([name, text]) => name === 'ra-sentence' && text.includes('first page opens')));
  same(await page.evaluate(() => CSS.highlights.has('ra-sentence')), true, 'the sentence being read is marked in the page');
  same(await page.locator('#textLayer .ra-active').count(), 0, 'the Highlight API is used, so no class was put on the PDF text layer');
  same(await page.locator('#raPlay').getAttribute('aria-label'), 'Duraklat', 'play button offers Pause while reading');
  same(await page.locator('#raBtn').getAttribute('aria-pressed'), 'true', 'toolbar button reflects the open player');
  const playerIcons = () => page.evaluate(() => {
    const play = document.querySelector('#raPlay');
    const shown = [...play.querySelectorAll('svg')].filter((svg) => getComputedStyle(svg).display !== 'none').map((svg) => (svg.classList.contains('ra-ic-pause') ? 'pause' : 'play'));
    const sizes = ['#raPrev', '#raPlay', '#raNext', '#raClose'].map((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return Math.round(Math.min(r.width, r.height)); });
    const glyphs = /[\u23EE\u23ED\u23F8\u25B6\u2715]/.test(document.querySelector('#raPlayer .ra-row').textContent);
    return { shown: shown.join(), state: play.dataset.state, sizes, glyphs, prevSvg: document.querySelectorAll('#raPrev svg, #raNext svg, #raClose svg').length };
  });
  const icons = await playerIcons();
  check(icons.shown === 'pause' && icons.state === 'pause', 'the play button shows the drawn pause icon while reading: ' + JSON.stringify(icons));
  check(icons.sizes.every((size) => size >= 44) && icons.prevSvg === 3 && !icons.glyphs, 'player buttons are drawn icons, at least 44 px: ' + JSON.stringify(icons));
  await shoot(page, 'pdf-reading');

  // one sentence at a time is lit, the next one takes over
  await waitSpoken(page, 3);
  await shoot(page, 'pdf-word');
  await page.waitForFunction(() => window.__hl.some(([name, text]) => name === 'ra-sentence' && text.includes('second sentence')));
  // the mark list is a history: on a slow machine the voice may already be past the second sentence, so check the order marks were set in, not only the last one
  const sentenceMarksSeen = await page.evaluate(() => window.__hl.filter(([name]) => name === 'ra-sentence').map(([, text]) => text));
  const firstAt = sentenceMarksSeen.findIndex((text) => text.includes('first page opens'));
  const secondAt = sentenceMarksSeen.findIndex((text) => text.includes('second sentence'));
  check(firstAt >= 0 && secondAt > firstAt, 'the mark moved on with the voice: ' + JSON.stringify(sentenceMarksSeen));

  // pause / resume repeats the same sentence
  await page.locator('#raPlay').click();
  await page.waitForFunction(() => true);
  const pausedAt = (await spoken(page)).length;
  same(await status(page), 'Duraklatıldı', 'status says paused');
  const pausedIcons = await playerIcons();
  check(pausedIcons.shown === 'play' && pausedIcons.state === 'play', 'the play button shows the drawn play icon while paused');
  await page.waitForTimeout(500);
  same((await spoken(page)).length, pausedAt, 'nothing is spoken while paused');
  await page.locator('#raPlay').click();
  await waitSpoken(page, pausedAt + 1);
  const afterResume = await spoken(page);
  same(afterResume[afterResume.length - 1], afterResume[pausedAt - 1], 'resume repeats the sentence that was interrupted');

  // night mode: the speed list and the in-book search read as light ink on a dark field, not white boxes
  await page.evaluate(() => { document.getElementById('reader').dataset.theme = 'dark'; });
  const night = await page.evaluate(() => ['#raRate', '#bookSearch'].map((sel) => { const c = getComputedStyle(document.querySelector(sel)); return { sel, fg: c.color, bg: c.backgroundColor }; }));
  const lum = (css) => { const [r, g, b] = css.match(/[0-9.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  check(night.every(({ fg, bg }) => (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05) >= 4.5), 'night mode controls are readable: ' + JSON.stringify(night));
  await page.evaluate(() => { delete document.getElementById('reader').dataset.theme; });

  // speed change restarts the sentence at the new rate
  await page.selectOption('#raRate', '2');
  await page.waitForFunction(() => window.__spoken.at(-1).rate === 2);
  same(await page.evaluate(() => window.__spoken.at(-1).rate), 2, 'new rate reaches the voice');

  // voice choice: a device voice is picked by default, a chosen one is used
  await page.locator('#raMoreLabel').click();
  same(await page.locator('#raVoice option').allInnerTexts(), ['Otomatik (cihaz sesi)', 'Test Natural English (çevrimiçi)', 'Test Plain English'], 'only voices of the book language are offered, with online voices marked');
  // Make the sentence under test long enough that it cannot end by itself during the check: the length
  // is read when a sentence starts, so step back one sentence and wait for that new, long one to begin.
  await page.evaluate(() => { window.__speechMs = 3000; });
  const startedAt = await page.evaluate(() => window.__spoken.length);
  await page.locator('#raPrev').click();
  await page.waitForFunction((n) => window.__spoken.length > n, startedAt);
  const beforeVoice = await page.evaluate(() => window.__spoken.map((item) => item.text));
  await page.selectOption('#raVoice', 'en-plain');
  await page.waitForTimeout(400);
  same(await page.evaluate(() => window.__spoken.length), beforeVoice.length, 'choosing a voice does not start the sentence being read over');
  await page.waitForFunction((n) => window.__spoken.length > n, beforeVoice.length);
  same(await page.evaluate(() => window.__spoken.at(-1).voice), 'en-plain', 'the chosen voice is used from the next sentence');
  const afterVoice = await page.evaluate(() => window.__spoken.map((item) => item.text));
  check(afterVoice.length > beforeVoice.length && afterVoice[beforeVoice.length] !== beforeVoice[beforeVoice.length - 1], 'the next sentence follows, the same one is not repeated: ' + JSON.stringify(afterVoice.slice(beforeVoice.length - 1)));

  // an online voice needs a clear confirmation, and consent can be withdrawn
  const dialogs = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });
  await page.evaluate(() => { window.__speechMs = 3000; });
  const startedNatural = await page.evaluate(() => window.__spoken.length);
  await page.locator('#raPrev').click();
  await page.waitForFunction((n) => window.__spoken.length > n, startedNatural);
  const beforeNatural = await page.evaluate(() => window.__spoken.map((item) => item.text));
  await page.selectOption('#raVoice', 'en-natural');
  await page.waitForTimeout(400);
  same(await page.evaluate(() => window.__spoken.length), beforeNatural.length, 'switching to the online voice does not start the sentence over either');
  await page.waitForFunction(() => window.__spoken.at(-1).voice === 'en-natural');
  const afterNatural = await page.evaluate(() => window.__spoken.map((item) => item.text));
  check(afterNatural[beforeNatural.length] !== beforeNatural[beforeNatural.length - 1], 'the online voice takes over with the next sentence, not a repeat of the current one');
  check(dialogs.length === 1 && /sağlayıcı/.test(dialogs[0]), 'selecting an online voice asks for consent: ' + dialogs.join(' | '));
  check(await page.locator('#raConsentRow').isVisible(), 'the consent control is visible for an online voice');
  check(await page.locator('#raConsent').isChecked(), 'an accepted online voice is checked');
  check(await page.evaluate(() => Boolean(JSON.parse(localStorage.getItem('readAloudRemoteVoiceConsent') || '{}').voices?.['en-natural'])), 'consent is stored separately for that voice');
  await page.locator('#raConsent').uncheck();
  await page.waitForFunction(() => window.__spoken.at(-1).voice === 'en-plain');
  check(await page.locator('#raConsentRow').isHidden(), 'withdrawing consent hides the online consent control');
  check(await page.evaluate(() => !JSON.parse(localStorage.getItem('readAloudRemoteVoiceConsent') || '{}').voices?.['en-natural']), 'withdrawn consent is removed');
  await page.evaluate(() => { window.__speechMs = 40; });

  // it turns the page by itself and reads on, then finishes
  await waitText(page, PDF_PAGES[1][0]);
  await page.waitForFunction(() => document.querySelector('#pageInput').value === '2');
  same(await page.locator('#pageInput').inputValue(), '2', 'the reader turned to page 2 on its own');
  check(await page.locator('#raPlayer').isVisible(), 'the player stays open across the page turn');
  await waitText(page, 'Short one.');
  await page.waitForFunction(() => document.querySelector('#raStatus').textContent === 'Okuma bitti.', null, { timeout: 15000 });
  same(await page.locator('#pageInput').inputValue(), '3', 'it stopped on the last page');
  same(await page.evaluate(() => [CSS.highlights.has('ra-sentence'), CSS.highlights.has('ra-word')]), [false, false], 'no mark is left after the last sentence');
  const all = await spoken(page);
  for (const sentence of PDF_SENTENCES) check(all.includes(sentence), 'was read: ' + sentence);

  // sentence and word highlights, from what the page was told to mark
  const marks = await page.evaluate(() => window.__hl);
  const sentenceMarks = marks.filter(([name]) => name === 'ra-sentence').map(([, text]) => text);
  const wordMarks = marks.filter(([name]) => name === 'ra-word').map(([, text]) => text);
  // the two lines are separate boxes with no space between them in the page's own text (the space is added for the voice only)
  check(sentenceMarks.includes('Then a sentence that wrapsonto the second line.'), 'the sentence mark covers exactly the sentence, across two lines: ' + JSON.stringify(sentenceMarks.slice(-6)));
  check(!sentenceMarks.some((text) => text.includes('Short one.') && text.includes('Then a sentence')), 'the sentence before it on the same line is not swept in');
  check(sentenceMarks.every((text) => !/^\s|\s$/.test(text)), 'a sentence mark has no stray space at its ends');
  check(inOrder(wordMarks, ['Then', 'a', 'sentence', 'that', 'wraps', 'onto', 'the', 'second', 'line']), 'the words were followed one by one, onto the second line: ' + JSON.stringify(wordMarks.slice(-14)));
  check(inOrder(wordMarks, ['It', 'continues', 'with', 'a', 'second', 'sentence', 'here']), 'and on the first page too');
  check(wordMarks.every((text) => /^[\p{L}\p{N}'’-]+$/u.test(text)), 'every word mark is a single word: ' + JSON.stringify(wordMarks.filter((text) => !/^[\p{L}\p{N}'’-]+$/u.test(text))));

  // page furniture: a running header, a running footer and page numbers are left out; a title that
  // appears once in the top band is not; the switch brings them back
  const skipped = await spoken(page);
  check(!skipped.some((s) => s.includes(RUNNING_HEAD) || s.includes('Annual Review')), 'the running header and footer were not read');
  check(!skipped.some((s) => /^\s*\d+\s*$/.test(s)), 'page numbers were not read: ' + JSON.stringify(skipped.filter((s) => /^\s*\d+\s*$/.test(s))));
  check(skipped.includes('Opening Title.'), 'a title that appears only once in the top band is still read');
  await page.evaluate(() => { document.querySelector('.ra-more').open = true; });
  same(await page.locator('#raSkip').isChecked(), true, 'skipping is on by default');
  await page.locator('#raSkip').uncheck();
  await page.locator('#pageInput').fill('1');
  await page.locator('#pageInput').press('Enter');
  await page.waitForFunction(() => document.querySelector('#pageInput').value === '1');
  await page.evaluate(() => { window.__spoken.length = 0; window.__speechMs = 40; });
  await page.locator('#raPlay').click();
  await waitText(page, RUNNING_FOOT);
  const unskipped = await spoken(page);
  check(unskipped.some((s) => s.includes(RUNNING_HEAD)) && unskipped.some((s) => s.includes('Annual Review')) && unskipped.some((s) => /Annual Review of Testing 2026 1$/.test(s)), 'with the switch off the header, footer and page number are read: ' + JSON.stringify(unskipped.slice(0, 6)));
  await page.locator('#raSkip').check();
  await page.locator('#raPlay').click();

  // a voice that reports no word boundaries: the words are paced from the speed of speech instead
  await page.evaluate(() => { window.__boundaries = false; window.__speechMs = 2600; window.__hl.length = 0; });
  await page.locator('#raPlay').click();
  await page.waitForFunction(() => new Set(window.__hl.filter(([name]) => name === 'ra-word').map(([, text]) => text)).size >= 3, null, { timeout: 12000 });
  const paced = await page.evaluate(() => window.__hl.filter(([name]) => name === 'ra-word').map(([, text]) => text));
  check(new Set(paced).size >= 3, 'with no boundary events the words still advance: ' + JSON.stringify(paced));
  await page.locator('#raPlay').click();
  await page.evaluate(() => { window.__boundaries = true; window.__speechMs = 300; });

  // starting from a selection
  await page.locator('#pageInput').fill('1');
  await page.locator('#pageInput').press('Enter');
  await page.waitForFunction(() => document.querySelector('#pageInput').value === '1');
  await page.locator('#raClose').click();
  same(await page.locator('#raPlayer').isHidden(), true, 'closing hides the player');
  await page.evaluate(() => { window.__spoken.length = 0; window.__speechMs = 4000; });
  await page.waitForFunction(() => [...document.querySelectorAll('#textLayer span')].some((s) => s.textContent.includes('second sentence')));
  await page.evaluate(() => {
    const spans = [...document.querySelectorAll('#textLayer span')].filter((s) => s.textContent.includes('second sentence'));
    const range = document.createRange();
    range.selectNodeContents(spans[0]);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    spans[0].dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  check(await page.locator('#hlListen').isVisible(), '"Dinle" is in the selection bar');
  await page.locator('#hlListen').click();
  await waitSpoken(page, 1);
  same((await spoken(page))[0], PDF_PAGES[0][1], 'reading starts at the selected sentence, not at the top of the page');
  same(await page.locator('#hlBar').isHidden(), true, 'the selection bar closes');

  // the player is a thin strip on the bottom edge of the reading area, just above the page controls; the page
  // area leaves room for it, and it stays visible while it reads
  const dock = await page.evaluate(() => {
    const p = document.querySelector('#raPlayer').getBoundingClientRect();
    const a = document.querySelector('#pageArea').getBoundingClientRect();
    const f = document.querySelector('#readerFooter').getBoundingClientRect();
    return { playerTop: p.top, playerBottom: p.bottom, areaBottom: a.bottom, footerTop: f.top, height: p.height, opacity: getComputedStyle(document.querySelector('#raPlayer')).opacity, position: getComputedStyle(document.querySelector('#raPlayer')).position, pad: getComputedStyle(document.querySelector('#pageArea')).paddingBottom };
  });
  check(Math.abs(dock.playerBottom - dock.areaBottom) <= 1 && dock.playerBottom <= dock.footerTop + 1, 'the player sits on the bottom edge of the reading area, above the page controls: ' + JSON.stringify(dock));
  check(dock.height < 100 && dock.opacity === '1' && dock.position === 'absolute' && parseFloat(dock.pad) >= dock.height, 'a thin strip that stays visible, with room left for the last lines');
  await shoot(page, 'pdf-reading-docked');

  // a selection is read to its end and then the voice stops: it does not go on through the rest of the page
  await page.waitForTimeout(4600);
  same((await spoken(page)).length, 1, 'reading a selection stops when the selection is done');
  await page.locator('#raPlay').click();
  await waitSpoken(page, 2);

  // turning the page yourself pauses the reading (it must not talk over you); the page moves the reader made
  // itself while starting are not the reader's own, so let those settle first
  await page.waitForTimeout(4500);
  await page.locator('#nextPage').click();
  await page.waitForFunction(() => document.querySelector('#raStatus').textContent === 'Duraklatıldı');
  same(await status(page), 'Duraklatıldı', 'a page turn by the reader pauses the voice');
  const before = (await spoken(page)).length;
  await page.waitForTimeout(600);
  same((await spoken(page)).length, before, 'and it stays quiet');

  // playing on afterwards reads the page now on screen, not the place that was left behind
  await page.locator('#raPlay').click();
  await waitSpoken(page, before + 1);
  same((await spoken(page))[before], PDF_PAGES[1][0], 'play after the reader turned the page starts on the page now shown');
  same(await page.locator('#pageInput').inputValue(), '2', 'and the reader is not taken back to the old page');

  // turning the screen draws the page again at the new size (a new text layer): the mark of the sentence being
  // read has to follow it
  await page.evaluate(() => { window.__speechMs = 8000; });
  const turnFrom = await page.evaluate(() => window.__spoken.length);
  await page.locator('#raNext').click();
  await page.waitForFunction((n) => window.__spoken.length > n, turnFrom);
  const markNow = () => page.evaluate(() => {
    const highlight = CSS.highlights.get('ra-sentence');
    const range = highlight ? [...highlight][0] : null;
    const layer = document.querySelector('#textLayer');
    if (!range) return { text: '', inLayer: false, onScreen: false };
    const box = range.getBoundingClientRect();
    const area = layer.getBoundingClientRect();
    return { text: range.toString(), inLayer: layer.contains(range.startContainer), onScreen: box.width > 0 && box.left >= area.left - 1 && box.right <= area.right + 1 && box.top >= area.top - 1 && box.bottom <= area.bottom + 1 };
  });
  // the old text layer is thrown away when the page is drawn again: the mark must be on the new one, not just still valid on the old one
  const rememberMark = () => page.evaluate(() => { window.__oldMarkNode = [...CSS.highlights.get('ra-sentence')][0].startContainer; });
  const markBack = (text) => page.waitForFunction((value) => { const h = CSS.highlights.get('ra-sentence'); const r = h ? [...h][0] : null; return Boolean(r && !window.__oldMarkNode.isConnected && r.toString() === value && document.querySelector('#textLayer').contains(r.startContainer) && r.getBoundingClientRect().width > 0); }, text, { timeout: 8000 });
  const sentenceBefore = (await markNow()).text;
  check(sentenceBefore.length > 5, 'a sentence is marked before the screen is turned: ' + sentenceBefore);
  await rememberMark();
  await page.setViewportSize({ width: 768, height: 1024 });
  await markBack(sentenceBefore);
  const turned = await markNow();
  check(turned.text === sentenceBefore && turned.inLayer && turned.onScreen, 'the mark follows the page after the screen is turned: ' + JSON.stringify(turned));
  await rememberMark();
  await page.setViewportSize({ width: 1280, height: 900 });
  await markBack(sentenceBefore);
  check((await markNow()).onScreen, 'and again when it is turned back');

  // keyboard shortcut and leaving the book
  await page.locator('#raClose').click();
  same(await page.evaluate(() => ['ra-sentence', 'ra-word'].reduce((n, name) => n + (CSS.highlights.get(name)?.size || 0), 0)), 0, 'closing the player leaves no reading mark in the page');
  await page.keyboard.press('Alt+Shift+L');
  await page.locator('#raPlayer').waitFor({ state: 'visible' });
  await page.locator('#closeReader').click();
  await page.locator('#raPlayer').waitFor({ state: 'hidden' });
  const afterClose = (await spoken(page)).length;
  await page.waitForTimeout(500);
  same((await spoken(page)).length, afterClose, 'closing the book stops the reading for good');
  same(await page.evaluate(() => ['ra-sentence', 'ra-word'].reduce((n, name) => n + (CSS.highlights.get(name)?.size || 0), 0)), 0, 'closing the book leaves no reading mark in the page');
  same(errors, [], 'no page errors on the PDF path');

  // ---- a page drawn again (page layout, zoom): no mark may stay on text elements that are thrown away ----
  // iPad Safari paints the whole page when the Highlight registry holds a Range whose text is no longer in the page.
  {
    const { page: sp } = await open(ctx, 'pdf', { width: 820, height: 1180, login: false });
    await sp.evaluate(() => { window.__speechMs = 6000; });
    await sp.locator('#raBtn').click();
    await sp.locator('#raPlayer').waitFor({ state: 'visible' });
    await waitSpoken(sp, 2);
    await sp.evaluate(() => {
      window.__stale = 0;
      const tick = () => {
        for (const name of ['ra-sentence', 'ra-word']) { const h = CSS.highlights.get(name); if (h) for (const r of h) { const el = r.startContainer.parentElement; if (!r.startContainer.isConnected || !r.endContainer.isConnected || !el || !el.checkVisibility()) window.__stale += 1; } }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    // the first switch into continuous scroll (the old page is only hidden, not removed), then every other way to redraw
    for (const id of ['scrollBtn', 'zoomIn', 'fitToggle', 'scrollBtn', 'spreadBtn', 'scrollBtn', 'spreadBtn']) {
      await sp.evaluate((x) => document.getElementById(x).click(), id);
      await sp.waitForTimeout(1300);
    }
    same(await sp.evaluate(() => window.__stale), 0, 'redrawing the page (layout, zoom, switching to or from continuous scroll) never leaves a reading mark on text that is gone or hidden');
    // The double-page view pauses the reading and draws no mark (also true before this change): go back to the plain
    // single-page view and resume.
    for (const id of ['scrollBtn', 'spreadBtn']) {
      if (await sp.evaluate((x) => document.getElementById(x).getAttribute('aria-pressed') === 'true', id)) {
        await sp.evaluate((x) => document.getElementById(x).click(), id);
        await sp.waitForTimeout(800);
      }
    }
    if (await sp.evaluate(() => document.getElementById('raPlay').dataset.state === 'play')) await sp.locator('#raPlay').click();
    const markBack = await sp.waitForFunction(() => { const h = CSS.highlights.get('ra-sentence'); return Boolean(h && [...h].some((r) => r.startContainer.isConnected && r.toString().length > 0)); }, null, { timeout: 14000 }).then(() => true, () => false);
    check(markBack, 'the sentence mark is back on the new text afterwards');
    await sp.close();
  }

  await ctx.close();

  // =========================== EPUB ===========================
  const ectx = await browser.newContext();
  const epub = await open(ectx, 'epub');
  const ep = epub.page;
  await ep.evaluate(() => { window.__speechMs = 50; });
  await ep.locator('#raBtn').click();
  await waitSpoken(ep, 3);
  const first = await spoken(ep);
  same(first[0], 'Chapter One Heading', 'the EPUB heading is its own sentence, read first');
  same(first[1], EPUB_CH1[0], 'then the first paragraph');
  check(!first.some((s) => s.includes('NEVER READ')), 'script content is never read');
  await ep.waitForFunction(() => document.querySelector('#epubView iframe') && true);
  const epubLit = await Promise.all(ep.frames().map((frame) => frame.evaluate(() => (window.CSS && CSS.highlights && CSS.highlights.has('ra-sentence')) || false).catch(() => false)));
  check(epubLit.some(Boolean), 'the sentence being read is highlighted in the EPUB');
  await shoot(ep, 'epub-reading');

  // every chapter is a new iframe, so what was marked is read while chapter 1 is still the one on screen
  await waitText(ep, 'sentence number 5');
  const early = (await Promise.all(ep.frames().map((frame) => frame.evaluate(() => window.__hl || []).catch(() => [])))).flat();
  const epubSentenceMarks = early.filter(([name]) => name === 'ra-sentence').map(([, text]) => text);
  const epubWordMarks = early.filter(([name]) => name === 'ra-word').map(([, text]) => text);
  check(epubSentenceMarks.includes(EPUB_CH1[1]) && epubSentenceMarks.includes(EPUB_CH1[2]), 'the EPUB sentence mark is exactly the sentence: ' + JSON.stringify(epubSentenceMarks.slice(0, 4)));
  check(inOrder(epubWordMarks, ['Chapter', 'one', 'sentence', 'number', '2', 'fills', 'the', 'page']), 'EPUB words were followed one by one: ' + JSON.stringify(epubWordMarks.slice(0, 12)));
  same((await ep.locator('g.ra-sentence').count()), 0, 'no page-overlay highlight is used when the Highlight API is there');
  const labelAtStart = await ep.locator('#pageLabel').innerText();
  await waitText(ep, 'sentence number 30', 30000);
  const labelLater = await ep.locator('#pageLabel').innerText();
  check(labelLater !== labelAtStart, `it turned EPUB pages while reading (${labelAtStart} -> ${labelLater})`);
  check((await Promise.all(ep.frames().map((frame) => frame.evaluate(() => (window.CSS && CSS.highlights && CSS.highlights.has('ra-sentence')) || false).catch(() => false)))).some(Boolean), 'the highlight follows onto the new page');

  await waitText(ep, EPUB_CH2[0], 40000);
  const body = await ep.locator('#epubView iframe').first().contentFrame().locator('body').innerText();
  check(body.includes('Chapter Two'), 'it moved on to chapter two by itself');
  await ep.waitForFunction(() => document.querySelector('#raStatus').textContent === 'Okuma bitti.', null, { timeout: 20000 });
  const epubAll = await spoken(ep);
  check(epubAll.includes(EPUB_CH2[1]) && epubAll.includes('Chapter Two Heading'), 'the last chapter was read to its end');
  same((await Promise.all(ep.frames().map((frame) => frame.evaluate(() => (window.CSS && CSS.highlights && CSS.highlights.has('ra-sentence')) || false).catch(() => false)))).some(Boolean), false, 'no EPUB highlight is left at the end');
  check(!epubAll.some((s) => s.includes('footnote text')), 'the footnote was not read');
  check(!epubAll.some((s) => s.trim() === '12' || s.trim() === '7'), 'the page-break marker and the note reference were not read');
  check(epubAll.includes('A reference sits in a sentence.'), 'the sentence around the note reference reads cleanly');
  check(epubAll.includes('Chapter One Heading'), 'a chapter title in a plain <header> is still read');
  await ep.locator('#raMoreLabel').click();
  await ep.locator('#raSkip').uncheck();
  await ep.evaluate(() => { window.__spoken.length = 0; });
  await ep.locator('#raPlay').click();
  await waitText(ep, 'footnote text', 20000);
  check((await spoken(ep)).some((s) => s.includes('The footnote text must not be read.')), 'with the switch off the footnote is read');
  // turning the screen lays the chapter out again in a new document: the mark has to follow there too
  // (a fresh start on slow sentences: the reading above may already have run to the end of the chapter)
  await ep.locator('#raClose').click();
  await ep.evaluate(() => { window.__speechMs = 8000; window.__spoken.length = 0; });
  await ep.locator('#raBtn').click();
  await ep.waitForFunction(() => window.__spoken.length >= 1);
  const epubMarks = () => Promise.all(ep.frames().map((frame) => frame.evaluate(() => {
    const highlight = window.CSS && CSS.highlights && CSS.highlights.get('ra-sentence');
    const range = highlight ? [...highlight][0] : null;
    return range ? { text: range.toString(), width: range.getBoundingClientRect().width, old: window.__oldEpubDoc === true } : null;
  }).catch(() => null)));
  const epubSentence = (await epubMarks()).find(Boolean)?.text || '';
  check(epubSentence.length > 5, 'an EPUB sentence is marked before the screen is turned: ' + epubSentence);
  for (const frame of ep.frames()) await frame.evaluate(() => { window.__oldEpubDoc = true; }).catch(() => {});
  await ep.setViewportSize({ width: 768, height: 1024 });
  await ep.waitForFunction(async () => true);
  const followed = async () => {
    for (let i = 0; i < 80; i += 1) {
      if ((await epubMarks()).some((m) => m && !m.old && m.text === epubSentence && m.width > 0)) return true;
      await ep.waitForTimeout(100);
    }
    return false;
  };
  check(await followed(), 'the EPUB mark follows the chapter after the screen is turned: ' + JSON.stringify(await epubMarks()));
  await ep.setViewportSize({ width: 1280, height: 900 });
  await ep.evaluate(() => { window.__speechMs = 50; });

  // a selection in the EPUB is read to its end and then the voice stops, as in a PDF (the reading above ended in chapter two)
  await ep.locator('#raClose').click();
  await ep.evaluate(() => { window.__spoken.length = 0; });
  await ep.locator('#epubView iframe').first().contentFrame().locator('p', { hasText: 'Chapter two starts here' }).click({ clickCount: 3, delay: 80 });
  await ep.locator('#hlBar').waitFor({ state: 'visible' });
  await ep.locator('#hlListen').click();
  await waitSpoken(ep, 1);
  await ep.waitForTimeout(2000);
  same(await spoken(ep), [EPUB_CH2[0]], 'an EPUB selection is read to its end and the voice then stops');
  same(epub.errors, [], 'no page errors on the EPUB path');
  await ectx.close();

  // =========================== phone width, English UI ===========================
  const pctx = await browser.newContext();
  const phone = await open(pctx, 'pdf', { width: 390, height: 800 });
  await phone.page.evaluate(() => { window.__speechMs = 400; });
  await phone.page.locator('#raBtn').click();
  await phone.page.locator('#raPlayer').waitFor({ state: 'visible' });
  const box = await phone.page.locator('#raPlayer').boundingBox();
  check(box.x >= 0 && box.x + box.width <= 390 + 1, 'the player fits inside a 390px screen');
  same(await phone.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways page scroll with the player open');
  await shoot(phone.page, 'phone-player');
  // phone: one row of controls; the everyday status stays for screen readers only, an ending is shown above the buttons
  const strip = await phone.page.evaluate(() => {
    const centre = (id) => { const r = document.querySelector(id).getBoundingClientRect(); return r.top + r.height / 2; };
    const st = document.getElementById('raStatus').getBoundingClientRect();
    const more = document.getElementById('raMoreLabel').getBoundingClientRect();
    return { rows: ['#raPrev', '#raPlay', '#raNext', '#raRate', '#raMoreLabel', '#raClose'].map(centre), status: [st.width, st.height], more: [more.width, more.height], text: document.getElementById('raStatus').textContent, name: document.getElementById('raMoreLabel').textContent.trim() };
  });
  check(Math.max(...strip.rows) - Math.min(...strip.rows) < 6, `the strip is one row ${JSON.stringify(strip.rows)}`);
  check(strip.status[0] <= 2 && strip.status[1] <= 2 && strip.text.length > 0, `reading is not shown as text but is still in the page for screen readers ${JSON.stringify(strip)}`);
  check(strip.more[0] >= 44 && strip.more[1] >= 44 && strip.name.length > 3, `the settings button is an icon, 44 px, still named "${strip.name}"`);
  await phone.page.waitForFunction(() => document.querySelector('#raStatus').textContent === 'Reading finished.' || document.querySelector('#raStatus').classList.contains('ra-notice'), null, { timeout: 20000 });
  const notice = await phone.page.evaluate(() => { const st = document.getElementById('raStatus').getBoundingClientRect(); const play = document.getElementById('raPlay').getBoundingClientRect(); return { w: st.width, above: st.bottom <= play.top + 1, text: document.getElementById('raStatus').textContent }; });
  check(notice.w > 100 && notice.above, `an ending is shown in full above the buttons ${JSON.stringify(notice)}`);
  await shoot(phone.page, 'phone-player-done');
  // the settings panel stays on the screen at phone width, wherever the button sits in the wrapped row
  await phone.page.locator('#raMoreLabel').click();
  const panel = await phone.page.locator('.ra-more-panel').boundingBox();
  check(panel && panel.x >= 0 && panel.x + panel.width <= 390 + 1 && panel.y >= 0, `the settings panel fits inside a 390px screen ${JSON.stringify(panel)}`);
  for (const id of ['raLang', 'raVoice', 'raSleep']) {
    const field = await phone.page.locator(`#${id}`).boundingBox();
    check(field && field.x >= 0 && field.x + field.width <= 390 + 1, `${id} is on the screen ${JSON.stringify(field)}`);
  }
  await shoot(phone.page, 'phone-settings');
  await pctx.close();

  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  console.error(serverLog.split('\n').slice(-8).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
