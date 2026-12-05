import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAccount, parseCsv, temporaryPassword, IMPORT_ROLES } from '../user-admin.mjs';
import { csvCell, decodeCsvBytes, passwordsCsv } from '../public/admin-users.mjs';

test('CSV: Turkish Excel semicolons, BOM, quotes, header and line numbers', () => {
  assert.deepEqual(parseCsv('﻿e-posta;ad;rol\r\na@x.test;"Soy; Ad ""İsim""";reader\r\n\r\nb@x.test;B'), [
    { line: 2, email: 'a@x.test', name: 'Soy; Ad "İsim"', role: 'reader' },
    { line: 4, email: 'b@x.test', name: 'B', role: '' },
  ]);
});

test('CSV: comma separated, no header, quoted line break keeps later line numbers right', () => {
  assert.deepEqual(parseCsv('a@x.test,"İki\nSatır",librarian\nb@x.test'), [
    { line: 1, email: 'a@x.test', name: 'İki\nSatır', role: 'librarian' },
    { line: 3, email: 'b@x.test', name: '', role: '' },
  ]);
});

test('CSV: only a recognisable header is dropped; a broken first row is kept to be reported', () => {
  for (const header of ['e-posta;ad', 'E-POSTA;Ad', 'EMAIL,name', 'E-Mail Adresi;Ad', 'Mail;Ad', 'eposta']) {
    assert.deepEqual(parseCsv(`${header}\na@x.test`).map((row) => row.line), [2], header);
  }
  for (const first of ['bozuk;Satır;reader', 'mail.ornek.com;Ad', 'Ad Soyad;a@x.test']) {
    assert.deepEqual(parseCsv(`${first}\nb@x.test;B`).map((row) => row.line), [1, 2], first);
  }
});

test('accounts: Turkish role names in any case; imports cannot name an administrator', () => {
  for (const [typed, role] of [['OKUYUCU', 'reader'], ['Kütüphaneci', 'librarian'], ['YAYINCI', 'publisher'], ['ADMIN', 'admin'], ['YÖNETİCİ', 'admin'], ['', 'reader']]) {
    assert.equal(normalizeAccount({ email: 'a@x.test', role: typed }).role, role, typed);
  }
  assert.equal(normalizeAccount({ email: 'a@x.test', role: 'ADMIN' }, { roles: IMPORT_ROLES }).error, 'INVALID_ROLE');
  assert.equal(normalizeAccount({ email: 'a b@x.test' }).error, 'INVALID_EMAIL');
  assert.equal(normalizeAccount({ email: 'a@x' }).error, 'INVALID_EMAIL');
});

test('temporary passwords are long, varied and free of look-alike characters', () => {
  const made = Array.from({ length: 200 }, () => temporaryPassword());
  assert.equal(new Set(made).size, 200);
  assert.ok(made.every((p) => p.length === 14 && !/[0O1lI]/.test(p)));
});

test('the downloaded file cannot run a formula in a spreadsheet', () => {
  for (const value of ['=HYPERLINK("http://x")', '+1', '-1', '@a']) assert.ok(csvCell(value).replace(/^"/, '').startsWith("'"), value);
  assert.equal(csvCell('a;b'), '"a;b"');
  const file = passwordsCsv([{ email: 'a@x.test', name: 'A', role: 'reader', password: 'p' }], ['E', 'Ad', 'Rol', 'Parola']);
  assert.equal(file, '﻿E;Ad;Rol;Parola\r\na@x.test;A;reader;p\r\n');
});

test('a Windows-1254 file from Excel keeps its Turkish letters', () => {
  assert.equal(decodeCsvBytes(new Uint8Array([0x41, 0x79, 0xfe, 0x65, 0x20, 0xdd])), 'Ayşe İ');
  assert.equal(decodeCsvBytes(new TextEncoder().encode('Ayşe')), 'Ayşe');
});
