// Wording of the admin panel: the dictionary has no key defined twice by the access-rule wording, and
// no visible text in the admin files still says "grant". (pure source checks, no browser)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (name) => readFileSync(fileURLToPath(new URL(`../public/${name}`, import.meta.url)), 'utf8');
const dict = () => { const src = read('i18n.mjs'); return src.slice(src.indexOf('const DICT = {'), src.indexOf('const PATTERNS')); };

test('the access-rule keys are defined once, in English as "access rule(s)"', () => {
  const source = dict();
  for (const key of ['Erişim tanımları', 'Aktif erişim tanımı', 'Kime verildi?', 'Erişim tanımı ekle', 'Erişim tanımı eklendi.', 'Erişim tanımı silindi.', 'Aktif erişim tanımı yok']) {
    const found = [...source.matchAll(new RegExp(`^\\s*["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']\\s*:\\s*["']([^"']*)["']`, 'gm'))];
    assert.equal(found.length, 1, `"${key}" appears ${found.length} times in the dictionary`);
    assert.ok(/access rule|granted to/i.test(found[0][1]), `"${key}" is "${found[0][1]}"`);
  }
});

test('no visible Turkish or English text in the admin files says "grant"', () => {
  const offenders = [];
  for (const file of ['admin-panel.mjs', 'admin-users.mjs']) {
    const source = read(file);
    for (const match of source.matchAll(/(['"`])((?:\\.|(?!\1).)*?)\1/g)) {
      const text = match[2];
      if (!/grant/i.test(text)) continue;
      // class names, API paths, field names and code inside template strings are not visible text
      if (/^adm-|^\/api\/|^grant\.|[_.]grant|grant[_.]|\$\{[^}]*grant/i.test(text) && !/[A-Za-zÇĞİÖŞÜçğıöşü]{3,} [A-Za-zÇĞİÖŞÜçğıöşü]{3,}.*grant|grant.*[A-Za-zÇĞİÖŞÜçğıöşü]{3,} [A-Za-zÇĞİÖŞÜçğıöşü]{3,}/i.test(text.replace(/\$\{[^}]*\}/g, ''))) continue;
      // a lone capitalised "Grant"/"Grants" is a button or column label, not a code token (code uses lower case: 'grant', grant_id ...)
      if (text.includes(' ') || /[^\x00-\x7f]/.test(text) || /^Grants?$/.test(text)) offenders.push(`${file}: ${text.slice(0, 80)}`);
    }
  }
  // Template strings that only interpolate state ("${grants.length} / ${all.length}") have no words.
  assert.deepEqual(offenders.filter((line) => !/\$\{/.test(line) || /[a-zçğıöşü]{4,}[^$]*grant|grant[^$]*[a-zçğıöşü]{4,}/i.test(line.replace(/\$\{[^}]*\}/g, ''))), []);
});

// The dictionary is a JS object: a key written twice silently keeps the later value, so a new entry can
// override an older one without any error. Six old keys already disagree; no new one may be added.
test('no dictionary key is defined twice with a different English text (beyond the six known ones)', () => {
  const KNOWN = new Set(['Çok hızlı istek gönderdiniz; biraz bekleyin.', 'Deneme', 'Kopyalama', 'Yazdırma', 'İndirme', 'Bitiş']);
  const seen = new Map();
  const clashes = [];
  const entry = /^\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*,?\s*$/gm;
  for (const match of dict().matchAll(entry)) {
    const key = match[1] ?? match[2];
    const value = match[3] ?? match[4];
    if (seen.has(key) && seen.get(key) !== value && !KNOWN.has(key)) clashes.push(`${key}: "${seen.get(key)}" / "${value}"`);
    if (!seen.has(key)) seen.set(key, value);
  }
  assert.ok(seen.size > 1000, `the scan read the dictionary (${seen.size} keys)`);
  assert.deepEqual(clashes, []);
});
