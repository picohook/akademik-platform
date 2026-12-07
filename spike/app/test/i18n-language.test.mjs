import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { tn, translateString } from '../public/i18n.mjs';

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
  ]) {
    assert.ok(app.includes(call), `missing localized direct assignment: ${call}`);
  }
});

// Source-scanning guard for the toast contract: toast(message) itself translates.
test('toast translates its message internally', () => {
  const toastBody = app.match(/function toast\(message\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.match(toastBody, /toastEl\.textContent = t\(message\)/);
});


// A counted sentence reads right for one, two and many in English, and unchanged in Turkish.
test('counted sentences use the English singular for one', () => {
  for (const [key, one, many] of [
    ['{n} eser kapsamda', '1 work in scope', '2 works in scope'],
    ['{n} eserin ayarı değişecek', '1 work will change', '2 works will change'],
    ['{n} ortak katalog kaydı atlanacak (kuruma ait değil, değiştirilemez).', '1 shared-catalogue record will be skipped (not owned by this institution, cannot be changed).', '2 shared-catalogue records will be skipped (not owned by this institution, cannot be changed).'],
    ['{n} eser bulunamadı veya kaldırılmış, atlanacak.', '1 work was not found or is withdrawn and will be skipped.', '2 works not found or withdrawn will be skipped.'],
    ['{n} eserin izin ayarı güncellendi.', '1 work updated.', '2 works updated.'],
    ['{n} eser seçili: izinleri toplu ayarla', '1 work selected: set access in bulk', '2 works selected: set access in bulk'],
    ['Uygula ({n} eser)', 'Apply (1 work)', 'Apply (2 works)'],
  ]) {
    assert.equal(tn(1, key, 'en'), one, key);
    assert.equal(tn(2, key, 'en'), many, key);
    assert.equal(tn(0, key, 'en').includes('{n}'), false, key);
    assert.equal(tn(1, key, 'tr'), key.replace('{n}', '1'), key);
    assert.equal(tn(5, key, 'tr'), key.replace('{n}', '5'), key);
  }
});
