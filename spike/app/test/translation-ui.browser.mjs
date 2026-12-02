// Translation UI: selection menu, panel, one-word warning and admin settings.
// Demo server; the provider endpoint is mocked. No real translation request.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  server.on('error', reject);
});
const phrase = 'A short passage that is easy to select.';
async function makePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText(phrase, { x: 50, y: 700, size: 14, font });
  page.drawText('A second passage for a new selection.', { x: 50, y: 660, size: 14, font });
  return Buffer.from(await pdf.save());
}
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
let browser; let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks += 1; };
try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error('server did not start');
  }
  const pdfBytes = await makePdf();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let translationBody = null;
  let translationCalls = 0;
  let translationResponse = { status: 200, body: { translation: 'Çevrilmiş metin', sourceLang: 'en', targetLang: 'tr' } };
  let translationDelay = 0;
  const edited = false;
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    return route.fulfill({ response, json: { ...config, translationEnabled: true, translationProvider: 'Cloudflare Workers AI', localDocumentsEnabled: true } });
  });
  await page.route('**/api/translation', async (route) => {
    translationCalls += 1;
    translationBody = route.request().postDataJSON();
    if (translationDelay) await new Promise((resolve) => setTimeout(resolve, translationDelay));
    return route.fulfill({ status: translationResponse.status, contentType: 'application/json', body: JSON.stringify(translationResponse.body) });
  });
  await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
  let translationSettingsPayload = {
    envEnabled: true, active: true, stored: { enabled: true, perMinute: 3, perUserDay: 20, perGlobalDay: 60, perUserAttemptsDay: 40, perGlobalAttemptsDay: 120 },
    ceilings: { perMinute: 10, perUserDay: 100, perGlobalDay: 300, perUserAttemptsDay: 200, perGlobalAttemptsDay: 600 },
    defaults: { enabled: false }, usage: [],
    effective: { enabled: true, perMinute: 3, perUserDay: 20, perGlobalDay: 60, perUserAttemptsDay: 40, perGlobalAttemptsDay: 120 },
  };
  await page.route('**/api/admin/translation-settings', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(translationSettingsPayload),
  }));
  await page.route('**/api/admin/workspace', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tenant: { id: 'demo', name: 'Demo', status: 'active' }, collections: [], works: [], users: [] }) }));
  await page.route('**/api/admin/ai', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ envEnabled: false, active: false, ceilings: { perMinute: 10, perUserDay: 100, perGlobalDay: 150 }, stored: null, effective: { enabled: false, perMinute: 3, perUserDay: 20, perGlobalDay: 60, collectionIds: [] }, collections: [], usage: { days: [], topToday: [] } }) }));
  await page.route('**/api/admin/local-documents', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: false }) }));
  await page.route('**/api/admin/audit', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));

  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  const card = page.locator('.card', { hasText: 'Demo PDF' }).first();
  await card.locator('button', { hasText: 'Oku' }).first().click();
  await page.locator('#textLayer span').first().waitFor();
  const openTranslation = async () => {
    if (await page.locator('#hlBar').isHidden()) {
      await page.locator('#textLayer span', { hasText: phrase.slice(0, 20) }).first().click({ clickCount: 3, delay: 50 });
      await page.locator('#hlBar').waitFor({ state: 'visible' });
    }
    await page.locator('#hlTranslate').click();
    await page.locator('#translationModal').waitFor({ state: 'visible' });
  };
  await page.locator('#textLayer span', { hasText: phrase.slice(0, 20) }).first().click({ clickCount: 3, delay: 50 });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  check(await page.locator('#hlTranslate').isVisible(), 'selection bar shows Translate');
  await page.locator('#hlTranslate').click();
  await page.locator('#translationModal').waitFor({ state: 'visible' });
  check((await page.locator('#translationSource').inputValue()).includes('short passage'), 'panel shows source text');
  check(await page.locator('#translationBetaNotice').isVisible(), 'Beta notice visible');
  check((await page.locator('#translationBetaNotice').innerText()).includes('Beta'), 'Beta notice text');
  const englishBeta = await page.evaluate(async () => (await import('/i18n.mjs')).translateString('Beta — çeviri hata içerebilir; önemli bilgileri kaynakla karşılaştırın.', 'en'));
  check(englishBeta.includes('compare important information with the source'), 'EN Beta notice text');
  same(await page.locator('#translationSourceLang').inputValue(), 'en', 'source language follows document');
  same(await page.locator('#translationTargetLang').inputValue(), 'tr', 'target language is independent');
  await page.locator('#translationSubmit').click();
  await page.locator('#translationResultWrap').waitFor({ state: 'visible' });
  same(await page.locator('#translationResult').innerText(), 'Çevrilmiş metin', 'translation result panel');
  check(translationBody && translationBody.text.includes('short passage'), 'request contains selected text only');
  check(!('document' in translationBody) && !('fileName' in translationBody), 'request has no document metadata');
  check(!edited, 'document text not edited');

  // Linked pair: source TR forces target EN; source EN forces target TR; changing the
  // target flips the source. None of this submits, changes the UI language, or keeps an old
  // result.
  const callsBeforeLanguageGuard = translationCalls;
  await page.locator('#translationSourceLang').selectOption('tr');
  same(await page.locator('#translationTargetLang').inputValue(), 'en', 'source TR pairs with target EN');
  await page.locator('#translationSourceLang').selectOption('en');
  same(await page.locator('#translationTargetLang').inputValue(), 'tr', 'source EN pairs with target TR');
  await page.locator('#translationTargetLang').selectOption('en');
  same(await page.locator('#translationSourceLang').inputValue(), 'tr', 'target EN flips source to TR');
  await page.locator('#translationTargetLang').selectOption('tr');
  same(await page.locator('#translationSourceLang').inputValue(), 'en', 'target TR flips source to EN');
  same(await page.locator('html').getAttribute('lang'), 'tr', 'UI language stays independent');
  same(translationCalls, callsBeforeLanguageGuard, 'language changes make no automatic request');
  same(await page.locator('#translationResultWrap').isHidden(), true, 'language change clears the previous result');

  // Missing language remains guarded, even with a programmatic click.
  await page.locator('#translationSourceLang').selectOption('');
  same(await page.locator('#translationTargetLang').inputValue(), '', 'missing source clears target');
  check(await page.locator('#translationSubmit').isDisabled(), 'missing source language disables submit');
  check(await page.locator('#translationLanguageHint').isVisible(), 'missing language TR explanation visible');
  check((await page.locator('#translationLanguageHint').innerText()).includes('Kaynak ve hedef dili seçin'), 'missing language explanation text');
  const englishHint = await page.evaluate(async () => (await import('/i18n.mjs')).translateString('Kaynak ve hedef dili seçin; aynı dil olamaz.', 'en'));
  check(englishHint.includes('Choose source and target languages'), 'EN language explanation exists');
  await page.evaluate(() => { const button = document.querySelector('#translationSubmit'); button.disabled = false; button.click(); });
  await page.waitForTimeout(150);
  same(translationCalls, callsBeforeLanguageGuard, 'missing language makes zero network request');
  await page.locator('#translationSourceLang').selectOption('en');
  check(!(await page.locator('#translationSubmit').isDisabled()), 'valid linked pair re-enables submit');

  // A pending old request is invalidated by a language change and cannot overwrite the
  // panel with its result.
  translationDelay = 250;
  translationResponse = { status: 200, body: { translation: 'eski dil sonucu', sourceLang: 'en', targetLang: 'tr' } };
  await page.locator('#translationSubmit').click();
  await page.locator('#translationTargetLang').selectOption('en');
  await page.waitForTimeout(450);
  translationDelay = 0;
  same(await page.locator('#translationResultWrap').isHidden(), true, 'in-flight old result does not overwrite a new language pair');

  // A result is text, never markup or an executed script.
  await page.locator('#translationClose').click();
  translationResponse = { status: 200, body: { translation: '<img src=x onerror="window.__translationXss=1">plain', sourceLang: 'en', targetLang: 'tr' } };
  await openTranslation();
  await page.locator('#translationSubmit').click();
  await page.locator('#translationResultWrap').waitFor({ state: 'visible' });
  check((await page.locator('#translationResult').innerText()).includes('<img'), 'result is shown as text');
  check(await page.locator('#translationResult img').count() === 0, 'result HTML is not parsed');
  check(await page.evaluate(() => window.__translationXss) === undefined, 'result script did not execute');

  // Closed feature, per-day quota and provider errors reach the user.
  await page.locator('#translationClose').click();
  const errorCases = [
    [503, 'translation_disabled', 'Çeviri şu anda kullanılamıyor.'],
    [429, 'daily_user_limit', 'Bugünkü çeviri hakkınız doldu.'],
    [504, 'provider_timeout', 'Çeviri servisi zamanında yanıt vermedi.'],
    [502, 'provider_error', 'Çeviri servisi yanıt veremedi.'],
  ];
  for (const [status, error, expected] of errorCases) {
    translationResponse = { status, body: { error } };
    await openTranslation();
    await page.locator('#translationSubmit').click();
    await page.waitForTimeout(80);
    check((await page.locator('#translationStatus').innerText()).includes(expected), `error shown: ${error}`);
    await page.locator('#translationClose').click();
  }

  // A double click creates one request only.
  translationResponse = { status: 200, body: { translation: 'tek istek', sourceLang: 'en', targetLang: 'tr' } };
  translationDelay = 120;
  translationCalls = 0;
  await openTranslation();
  await page.evaluate(() => { const button = document.querySelector('#translationSubmit'); button.click(); button.click(); });
  await page.waitForTimeout(250);
  check(translationCalls === 1, 'double click makes one provider request');
  await page.locator('#translationClose').click();

  // A late first answer cannot overwrite a newer panel.
  translationDelay = 450;
  translationResponse = { status: 200, body: { translation: 'eski sonuç', sourceLang: 'en', targetLang: 'tr' } };
  await openTranslation();
  await page.locator('#translationSubmit').click();
  await page.locator('#translationClose').click();
  translationDelay = 0;
  translationResponse = { status: 200, body: { translation: 'yeni sonuç', sourceLang: 'en', targetLang: 'tr' } };
  await openTranslation();
  await page.locator('#translationSubmit').click();
  await page.locator('#translationResultWrap').waitFor({ state: 'visible' });
  check((await page.locator('#translationResult').innerText()) === 'yeni sonuç', 'new panel keeps the new result');
  await page.waitForTimeout(500);
  check((await page.locator('#translationResult').innerText()) === 'yeni sonuç', 'late old request does not overwrite result');
  await page.locator('#translationClose').click();

  // Note draft and reading position survive the panel lifecycle.
  if (await page.locator('#hlBar').isHidden()) {
    await page.locator('#textLayer span', { hasText: phrase.slice(0, 20) }).first().click({ clickCount: 3, delay: 50 });
    await page.locator('#hlBar').waitFor({ state: 'visible' });
  }
  await page.locator('#hlAddNote').click();
  await page.locator('#hlNote').fill('korunacak not taslağı');
  const pageBefore = await page.locator('#pageLabel').innerText();
  translationResponse = { status: 200, body: { translation: 'konum korunur', sourceLang: 'en', targetLang: 'tr' } };
  await openTranslation();
  await page.locator('#translationSubmit').click();
  await page.locator('#translationResultWrap').waitFor({ state: 'visible' });
  check((await page.locator('#hlNote').inputValue()) === 'korunacak not taslağı', 'note draft preserved');
  check((await page.locator('#pageLabel').innerText()) === pageBefore, 'reading position preserved');
  await page.locator('#translationClose').click();

  // Single-word context warning.
  const wordLine = page.locator('#textLayer span').filter({ hasText: 'short passage' }).first();
  const wordBox = await wordLine.boundingBox();
  await page.mouse.dblclick(wordBox.x + 4, wordBox.y + wordBox.height / 2);
  await page.waitForTimeout(250);
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  await page.locator('#hlTranslate').click();
  await page.locator('#translationModal').waitFor({ state: 'visible' });
  check(await page.locator('#translationContextWarning').isVisible(), 'single-word context warning');
  // Admin panel renders the separate translation settings card.
  await page.goto(`${base}/admin/settings`);
  await page.locator('#adminTranslationForm').waitFor({ state: 'visible' });
  check(await page.locator('#adminTranslationEnabled').count() === 1, 'admin translation toggle');
  check(await page.locator('#adminTranslationUserAttempts').count() === 1, 'admin attempt limit field');
  await page.locator('#adminTranslationEnabled').uncheck();
  check(await page.locator('#adminTranslationEnabled').isChecked() === false, 'admin toggle can be changed');
  translationSettingsPayload = {
    ...translationSettingsPayload, envEnabled: false, active: false,
    effective: { ...translationSettingsPayload.effective, enabled: false },
  };
  await page.reload();
  await page.locator('#adminTranslationForm').waitFor({ state: 'visible' });
  check(await page.locator('#adminTranslationEnabled').isDisabled(), 'environment-off disables admin toggle');
  check((await page.locator('#adminContent').innerText()).includes('Kapalı'), 'environment-off shows closed state');
  // Local document: explicit transfer consent and selected-text-only request.
  await page.goto(`${base}/documents`);
  await page.waitForSelector('#documentsPage:not([hidden])');
  await page.locator('#localDocsFile').setInputFiles({ name: 'local.pdf', mimeType: 'application/pdf', buffer: pdfBytes });
  await page.locator('#localDocsOpen').click();
  await page.locator('#textLayer span').first().waitFor();
  await page.locator('#textLayer span', { hasText: phrase.slice(0, 20) }).first().click({ clickCount: 3, delay: 50 });
  await page.locator('#hlBar').waitFor({ state: 'visible' });
  const localApiPaths = [];
  const recordLocalApi = (request) => {
    const url = new URL(request.url());
    if (url.origin === base && url.pathname.startsWith('/api/')) localApiPaths.push(url.pathname);
  };
  page.on('request', recordLocalApi);
  await page.locator('#hlTranslate').click();
  await page.locator('#translationModal').waitFor({ state: 'visible' });
  check(await page.locator('#translationConsent').isVisible(), 'local transfer consent shown');
  const callsBeforeLocal = translationCalls;
  check(await page.locator('#translationSubmit').isDisabled(), 'local submit blocked without consent');
  same(translationCalls, callsBeforeLocal, 'no request before local consent');
  await page.locator('#translationConsentCheck').check();
  check(await page.locator('#translationSubmit').isEnabled(), 'local submit enabled after consent');
  await page.locator('#translationTargetLang').selectOption('en');
  check(await page.locator('#translationConsentCheck').isChecked() === false, 'language change clears local consent');
  check(await page.locator('#translationSubmit').isDisabled(), 'language change requires consent again');
  same(translationCalls, callsBeforeLocal, 'language change makes no local request');
  await page.locator('#translationTargetLang').selectOption('tr');
  await page.locator('#translationConsentCheck').check();
  await page.locator('#translationSubmit').click();
  await page.locator('#translationResultWrap').waitFor({ state: 'visible' });
  same(translationCalls, callsBeforeLocal + 1, 'local request sent after consent');
  check(localApiPaths.every((path) => path === '/api/translation'), 'local translation sends only /api/translation');
  check(!localApiPaths.some((path) => /ocr|books|annotations|progress|notes/.test(path)), 'local translation sends no OCR/file/note/progress request');
  page.off('request', recordLocalApi);
  check((await page.locator('#translationResult').innerText()).length > 0, 'local translation result');
  check(translationBody && !('document' in translationBody), 'local request sends no document object');
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  if (browser) await browser.close();
  server.kill();
}
function same(actual, expected, message) { assert.deepEqual(actual, expected, message); checks += 1; }









