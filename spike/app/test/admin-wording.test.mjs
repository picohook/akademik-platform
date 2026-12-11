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
      if (text.includes(' ') || /[^\x00-\x7f]/.test(text)) offenders.push(`${file}: ${text.slice(0, 80)}`);
    }
  }
  // Template strings that only interpolate state ("${grants.length} / ${all.length}") have no words.
  assert.deepEqual(offenders.filter((line) => !/\$\{/.test(line) || /[a-zçğıöşü]{4,}[^$]*grant|grant[^$]*[a-zçğıöşü]{4,}/i.test(line.replace(/\$\{[^}]*\}/g, ''))), []);
});
