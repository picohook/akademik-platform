import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTree, collectFileListEntries, collectHandleEntries, formatOf, MAX_DEPTH, MAX_FILES } from '../public/local-folders.mjs';

// A directory handle is anything with `kind` and `values()`; the scan only uses those plus
// `getFile()` on files, so it can be exercised without a browser.
function file(name, size = 10, lastModified = 1000) {
  return { kind: 'file', name, getFile: async () => ({ name, size, lastModified }) };
}
function dir(name, entries) {
  return { kind: 'directory', name, values: async function* values() { for (const entry of entries) yield entry; } };
}

test('the recognised formats are PDF and EPUB, in any case', () => {
  assert.equal(formatOf('a.PDF'), 'pdf');
  assert.equal(formatOf('b.epub'), 'epub');
  assert.equal(formatOf('c.docx'), '');
  assert.equal(formatOf(''), '');
});

test('a folder scan lists supported files, recurses and keeps the relative path', async () => {
  const root = dir('Kitaplar', [
    file('makale.pdf', 12, 2000),
    file('notlar.txt'),
    dir('alt', [file('bolum.pdf', 34, 3000), dir('daha', [file('derin.epub', 56, 4000)])]),
  ]);
  const entries = await collectHandleEntries(root, { includeSubfolders: true });
  assert.deepEqual(entries.map((entry) => entry.relativePath), ['makale.pdf', 'alt/bolum.pdf', 'alt/daha/derin.epub']);
  assert.deepEqual(entries.map((entry) => entry.format), ['pdf', 'pdf', 'epub']);
  assert.equal(entries[1].size, 34, 'size is read from the file');
  assert.equal(entries[1].lastModified, 3000);
});

test('subfolders can be excluded', async () => {
  const root = dir('Kitaplar', [file('a.pdf'), dir('alt', [file('b.pdf')])]);
  const entries = await collectHandleEntries(root, { includeSubfolders: false });
  assert.deepEqual(entries.map((entry) => entry.relativePath), ['a.pdf']);
});

test('the scan stops at the file cap and the depth cap', async () => {
  const many = dir('many', Array.from({ length: MAX_FILES + 5 }, (_, index) => file(`f${index}.pdf`)));
  const capped = await collectHandleEntries(many, { limit: 5 });
  assert.equal(capped.length, 5);
  let deep = dir('leaf', [file('deep.pdf')]);
  for (let level = 0; level < MAX_DEPTH + 2; level += 1) deep = dir(`d${level}`, [deep]);
  const entries = await collectHandleEntries(deep, { includeSubfolders: true });
  assert.deepEqual(entries, [], 'a path deeper than the cap is not walked');
});

test('a webkitdirectory FileList loses the selected root and keeps the inner folders', () => {
  const make = (path, size) => ({ name: path.split('/').pop(), size, lastModified: 1, webkitRelativePath: path });
  const files = [make('Kitaplar/a.pdf', 1), make('Kitaplar/alt/b.epub', 2), make('Kitaplar/readme.txt', 3)];
  const entries = collectFileListEntries(files);
  assert.deepEqual(entries.map((entry) => entry.relativePath), ['a.pdf', 'alt/b.epub']);
  assert.deepEqual(entries.map((entry) => entry.format), ['pdf', 'epub']);
});

test('a FileList without a common root keeps the given names', () => {
  const files = [{ name: 'x.pdf', size: 1, lastModified: 1 }, { name: 'y.epub', size: 2, lastModified: 2 }];
  assert.deepEqual(collectFileListEntries(files).map((entry) => entry.relativePath), ['x.pdf', 'y.epub']);
});

test('the sidebar tree groups files by directory and counts them', () => {
  const tree = buildTree([
    { relativePath: 'a.pdf', name: 'a.pdf', format: 'pdf' },
    { relativePath: 'alt/b.pdf', name: 'b.pdf', format: 'pdf' },
    { relativePath: 'alt/daha/c.epub', name: 'c.epub', format: 'epub' },
  ]);
  assert.equal(tree.files.length, 1);
  assert.deepEqual([...tree.dirs.keys()], ['alt']);
  const alt = tree.dirs.get('alt');
  assert.equal(alt.files.length, 1);
  assert.deepEqual([...alt.dirs.keys()], ['daha']);
  assert.equal(alt.dirs.get('daha').files[0].name, 'c.epub');
});
