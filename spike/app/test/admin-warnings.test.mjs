import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_WARNINGS, warningForRoute } from '../public/admin-warnings.mjs';
import { parseRoute } from '../public/router.mjs';

const works = [
  { id: 'no-file', assets: [], collection_ids: ['c'] },
  { id: 'broken-file', assets: [{ storage_key: '' }], collection_ids: ['c'] },
  { id: 'no-collection', assets: [{ storage_key: 'book.pdf' }], collection_ids: [] },
  { id: 'complete', assets: [{ storage_key: 'book.epub' }], collection_ids: ['c'] },
];

test('each overview warning URL selects exactly its affected records', () => {
  const examples = {
    'no-assets': [works, [works[0]]],
    'missing-storage': [works.flatMap(w => w.assets), [works[1].assets[0]]],
    'no-collection': [works, [works[2]]],
    'empty-collection': [[{ item_count: 0 }, { item_count: '0', archived_at: '2026-12-01' }, { item_count: 2 }], [{ item_count: 0 }, { item_count: '0', archived_at: '2026-12-01' }]],
  };
  for (const [key, [records, expected]] of Object.entries(examples)) {
    const warning = ADMIN_WARNINGS[key];
    const url = new URL(`${warning.path}?warning=${key}`, 'https://example.test');
    const destination = warningForRoute(parseRoute(url.pathname, url.search));
    assert.deepEqual(records.filter(destination.matches), expected, key);
    assert.equal(records.filter(warning.matches).length, expected.length, `${key} overview count`);
  }
});

test('unfiltered, unknown, inherited and wrong-page query values do not filter records', () => {
  for (const query of ['', '?warning=unknown', '?warning=__proto__', '?warning=constructor', '?warning=missing-storage']) {
    assert.equal(warningForRoute(parseRoute('/admin/works', query)), null);
  }
  assert.equal(warningForRoute(parseRoute('/admin/users', '?warning=no-assets')), null);
});

test('empty or repaired lists produce zero matches without substituting other records', () => {
  assert.equal([].filter(ADMIN_WARNINGS['no-assets'].matches).length, 0);
  assert.equal([works[3]].filter(ADMIN_WARNINGS['no-assets'].matches).length, 0);
  assert.equal([works[3]].filter(ADMIN_WARNINGS['no-collection'].matches).length, 0);
});
