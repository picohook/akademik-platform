import assert from 'node:assert/strict';
import test from 'node:test';
import { describeBookEdit, describeCollectionEdit } from '../audit-changes.mjs';

const parseAuthors = (value) => (Array.isArray(value) ? value : String(value || '').split(';')).map((a) => String(a).trim()).filter(Boolean);
const book = {
  title: 'Eski Başlık', subtitle: null, language: 'tr', publisher: 'Yayınevi', publication_year: 2019,
  subjects: ['tarih', 'edebiyat'], metadata: { authors: ['Ayşe Yılmaz'] },
  allow_copy: true, allow_download: false, allow_print: true, watermark: false,
};

test('records old and new values of the fields that really changed', () => {
  const edit = describeBookEdit(book, { title: 'Yeni Başlık', language: 'EN', year: '2020', allow_download: true, publisher: 'Yayınevi' }, parseAuthors);
  assert.deepEqual(edit.fields, ['title', 'language', 'publication_year', 'allow_download']);
  assert.deepEqual(edit.changes.title, { from: 'Eski Başlık', to: 'Yeni Başlık' });
  assert.deepEqual(edit.changes.language, { from: 'tr', to: 'en' });
  assert.deepEqual(edit.changes.publication_year, { from: 2019, to: 2020 });
  assert.deepEqual(edit.changes.allow_download, { from: false, to: true });
  assert.equal(edit.changes.publisher, undefined, 'an unchanged value is not logged');
});

test('a form saved without changes produces no record', () => {
  assert.equal(describeBookEdit(book, { title: 'Eski Başlık', allow_copy: 'true', subjects: 'tarih, edebiyat' }, parseAuthors), null);
});

test('subjects and authors are named, their values are not copied into the log', () => {
  const edit = describeBookEdit(book, { subjects: ['yeni'], authors: ['Başka Yazar'] }, parseAuthors);
  assert.deepEqual(edit.fields, ['subjects', 'authors']);
  assert.deepEqual(edit.changes, {});
  assert.equal(JSON.stringify(edit).includes('Başka Yazar'), false);
});

test('only known catalogue fields are recorded; nothing else in the body is copied', () => {
  const edit = describeBookEdit(book, { title: 'X', password: 'gizli', token: 'abc', email: 'a@b.c' }, parseAuthors);
  assert.equal(JSON.stringify(edit).includes('gizli'), false);
  assert.equal(JSON.stringify(edit).includes('abc'), false);
  assert.deepEqual(Object.keys(edit.changes), ['title']);
});

test('very long text is cut', () => {
  const edit = describeBookEdit(book, { title: 'a'.repeat(5000) }, parseAuthors);
  assert.equal(edit.changes.title.to.length, 200);
});

test('missing input does not throw', () => {
  assert.equal(describeBookEdit(null, {}, parseAuthors), null);
  assert.equal(describeBookEdit(book, null, parseAuthors), null);
  assert.equal(describeCollectionEdit(null, null), null);
});

test('collection edit: title and visibility before/after, description only flagged', () => {
  const changes = describeCollectionEdit(
    { title: 'A', description: 'uzun açıklama', visibility: 'private' },
    { title: 'B', description: 'başka açıklama', visibility: 'private' },
  );
  assert.deepEqual(changes, { title: { from: 'A', to: 'B' }, description: { changed: true } });
  assert.equal(describeCollectionEdit({ title: 'A', description: null, visibility: 'x' }, { title: 'A', description: '', visibility: 'x' }), null);
});
