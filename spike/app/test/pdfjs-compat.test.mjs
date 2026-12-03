import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// PDF.js calls these APIs unconditionally. iPadOS 17.x has neither.
// Run the compatibility module with the native methods removed, in this process,
// and check that it installs only the missing pieces with URL.parse semantics.
const compat = new URL('../public/vendor/pdfjs/compat.mjs', import.meta.url);
const worker = fileURLToPath(new URL('../public/vendor/pdfjs/pdf.worker.compat.mjs', import.meta.url));

async function importCompat(tag) {
  const url = new URL(compat.href);
  url.searchParams.set('test', tag);
  await import(url.href);
}

test('URL.parse fallback accepts absolute and relative URLs and returns null for invalid input', async () => {
  const original = URL.parse;
  try {
    delete URL.parse;
    await importCompat('url-fallback');
    assert.equal(typeof URL.parse, 'function');
    assert.equal(URL.parse('https://example.com/a?b=1').href, 'https://example.com/a?b=1');
    assert.equal(URL.parse('../b', 'https://example.com/a/c').href, 'https://example.com/b');
    assert.equal(URL.parse('/root', 'https://example.com/a/c').href, 'https://example.com/root');
    assert.equal(URL.parse('not a url'), null);
    assert.equal(URL.parse('relative/without/base'), null);
    assert.equal(URL.parse('http://[invalid'), null);
    assert.equal(URL.parse(''), null);
  } finally {
    if (original) URL.parse = original; else delete URL.parse;
  }
});

test('URL.parse is not replaced when the browser already provides it', async () => {
  const original = URL.parse;
  assert.equal(typeof original, 'function', 'this Node runtime provides URL.parse');
  const before = URL.parse;
  await importCompat('url-native');
  assert.equal(URL.parse, before);
});

test('Promise.withResolvers fallback resolves and rejects, and stays separate from native', async () => {
  const original = Promise.withResolvers;
  try {
    delete Promise.withResolvers;
    await importCompat('promise-fallback');
    assert.equal(typeof Promise.withResolvers, 'function');
    const yes = Promise.withResolvers();
    assert.ok(yes.promise instanceof Promise);
    assert.equal(typeof yes.resolve, 'function');
    assert.equal(typeof yes.reject, 'function');
    yes.resolve(42);
    assert.equal(await yes.promise, 42);
    const no = Promise.withResolvers();
    const reason = new Error('expected');
    no.reject(reason);
    await assert.rejects(no.promise, reason);
  } finally {
    if (original) Promise.withResolvers = original; else delete Promise.withResolvers;
  }
});

test('Promise.withResolvers is not replaced when native', async () => {
  assert.equal(typeof Promise.withResolvers, 'function', 'this Node runtime provides Promise.withResolvers');
  const before = Promise.withResolvers;
  await importCompat('promise-native');
  assert.equal(Promise.withResolvers, before);
});

test('the worker entry point loads compat before pdf.worker.mjs and re-exports its handler', async () => {
  const source = await readFile(worker, 'utf8');
  const compatAt = source.indexOf("import './compat.mjs';");
  const workerAt = source.indexOf("import './pdf.worker.mjs';");
  const exportAt = source.indexOf("export * from './pdf.worker.mjs';");
  assert.ok(compatAt >= 0, 'compat import is present');
  assert.ok(workerAt >= 0, 'pdf.worker import is present');
  assert.ok(compatAt < workerAt, 'compat is imported before pdf.worker');
  assert.ok(exportAt > workerAt, 'WorkerMessageHandler is re-exported after both imports');
  assert.equal((source.match(/import '\.\/(?:compat|pdf\.worker)\.mjs';/g) || []).length, 2, 'exactly the two intended imports');
});
