import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { translateString } from '../public/i18n.mjs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('../public/i18n.mjs', import.meta.url), 'utf8');

// Source-scanning guard: the DOM walker must never enter catalogue metadata.
test('catalogue metadata is protected from the UI dictionary walker', () => {
  const skip = i18n.match(/const SKIP = '([^']+)'/)?.[1] || '';
  for (const selector of ['.card-title', '.card-author', '.card-sub', '.card-subject']) {
    assert.ok(skip.includes(selector), `SKIP must protect ${selector} from UI translation`);
  }
});

// Pure resolver test: no DOM involved.
test('copy feedback has an English dictionary entry', () => {
  for (const [source, expected] of [
    ['Atıf kopyalandı', 'Citation copied'],
    ['Kopyalanamadı; metni seçip kopyalayın.', 'Could not copy; select the text and copy it manually.'],
    ['Bu kitapta kopyalama kapalı', 'Copying is disabled for this title'],
    ['Önce metin seçin', 'Select text first'],
    ['Metin panoya kopyalandı. Ctrl+V ile yapıştırabilirsiniz.', 'Text copied. Paste with Ctrl+V.'],
    ['E-Kütüphane', 'E-Library'],
    ['Özel Kurum Kütüphanesi', 'Özel Kurum Kütüphanesi'],
  ]) {
    assert.equal(translateString(source, 'en'), expected, source);
  }
});

// Source-scanning guards: these write textContent directly, so toast()'s own t()
// would not reach them.
test('directly assigned UI labels call t()', () => {
  for (const call of [
    "brandTag.textContent = t(tag)",
    "uploadSubmitButton.textContent = t('Yükleniyor…')",
    "uploadSubmitButton.textContent = t('Yükle')",
    "grantsList.textContent = t('Grantlar yüklenemedi.')",
  ]) {
    assert.ok(app.includes(call), `missing localized direct assignment: ${call}`);
  }
});

// Source-scanning guard for the toast contract: toast(message) itself translates.
test('toast translates its message internally', () => {
  const toastBody = app.match(/function toast\(message\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.match(toastBody, /toastEl\.textContent = t\(message\)/);
});
