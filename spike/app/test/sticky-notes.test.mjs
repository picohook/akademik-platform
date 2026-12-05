import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { memoryAnnotationMutations } from '../annotation-sync.mjs';
import { annotationChanges } from '../public/offline.mjs';

// The demo API shares the same validation and CAS semantics as the SQL path.
// These tests keep sticky-note data inside the existing anchor JSON and prove
// that older clients, which only PATCH note/color/tags, cannot drop it.
const tenantId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const assetId = '33333333-3333-4333-8333-333333333333';
const sticky = { v: 1, x: 0.2, y: 0.25, w: 0.28, h: 0.22, pinned: false, translucent: false };

const call = (mutate, method, id, body) => mutate({ method, id, body, tenantId, userId });

test('a sticky note is created in the existing anchor JSON with all six colours', () => {
  const rows = [];
  const mutate = memoryAnnotationMutations(rows);
  for (const color of ['yellow', 'green', 'blue', 'pink', 'lavender', 'cream']) {
    const response = call(mutate, 'POST', null, {
      operationId: randomUUID(), assetId, anchor: { type: 'pdf', page: 1, rects: [], sticky }, color, note: 'Sticky',
    });
    assert.equal(response.status, 201, color);
    assert.deepEqual(response.body.anchor.sticky, sticky, color);
    assert.equal(response.body.color, color);
  }
  assert.equal(rows.length, 6);
});

test('PATCH updates sticky flags but keeps the anchor bound and old clients preserve it', () => {
  const rows = [];
  const mutate = memoryAnnotationMutations(rows);
  const created = call(mutate, 'POST', null, {
    operationId: randomUUID(), assetId,
    anchor: { type: 'epub', cfi: 'epubcfi(/6/2)', sticky }, color: 'lavender', note: 'Bound',
  }).body;
  const patched = call(mutate, 'PATCH', created.id, {
    operationId: randomUUID(), baseVersion: created.version,
    sticky: { ...sticky, pinned: true, translucent: true }, note: 'Updated',
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.anchor.cfi, 'epubcfi(/6/2)');
  assert.equal(patched.body.anchor.sticky.pinned, true);
  assert.equal(patched.body.anchor.sticky.translucent, true);
  assert.equal(patched.body.note, 'Updated');

  // An old cached client sends only the fields it knows. The server must merge,
  // not replace, the anchor.
  const oldClient = call(mutate, 'PATCH', created.id, {
    operationId: randomUUID(), baseVersion: patched.body.version, note: 'old client edit',
  });
  assert.equal(oldClient.status, 200);
  assert.equal(oldClient.body.note, 'old client edit');
  assert.equal(oldClient.body.color, 'lavender');
  assert.equal(oldClient.body.anchor.sticky.pinned, true);
  assert.equal(oldClient.body.anchor.cfi, 'epubcfi(/6/2)');
});

test('invalid sticky geometry, unknown keys, colours and missing flags are rejected', () => {
  const rows = [];
  const mutate = memoryAnnotationMutations(rows);
  const base = { operationId: randomUUID(), assetId, anchor: { type: 'pdf', page: 1, rects: [], sticky }, note: 'x' };
  for (const bad of [
    { ...sticky, x: 0.9 },
    { ...sticky, w: 0.01 },
    { ...sticky, extra: true },
    { ...sticky, pinned: 'yes' },
    { ...sticky, x: '0.2' },
    { ...sticky, y: '' },
    { ...sticky, w: null },
    { ...sticky, h: '0.22' },
  ]) {
    const response = call(mutate, 'POST', null, { ...base, operationId: randomUUID(), anchor: { ...base.anchor, sticky: bad } });
    assert.equal(response.status, 400, JSON.stringify(bad));
  }
  assert.equal(call(mutate, 'POST', null, { ...base, operationId: randomUUID(), color: 'orange' }).status, 400);
});

test('a sticky note is never accepted without explicit pin and translucency booleans', () => {
  const rows = [];
  const mutate = memoryAnnotationMutations(rows);
  const response = call(mutate, 'POST', null, {
    operationId: randomUUID(), assetId, anchor: { type: 'pdf', page: 1, rects: [], sticky: { ...sticky, pinned: undefined } }, note: 'x',
  });
  assert.equal(response.status, 400);
  assert.equal(rows.length, 0);
});

test('the offline change queue carries sticky fields and all six colours', () => {
  const changed = annotationChanges({ note: 'offline', color: 'cream', sticky: { ...sticky, pinned: true } });
  assert.equal(changed.color, 'cream');
  assert.equal(changed.note, 'offline');
  assert.equal(changed.sticky.pinned, true);
  assert.deepEqual(changed.sticky, { ...sticky, pinned: true });
  assert.equal(Object.hasOwn(annotationChanges({ note: 'old note' }), 'sticky'), false, 'old notes do not gain a sticky field');
  assert.throws(() => annotationChanges({ color: 'orange' }), /invalid annotation color/);
  assert.throws(() => annotationChanges({ sticky: { ...sticky, x: 0.9 } }), /invalid annotation sticky/);
  assert.throws(() => annotationChanges({ sticky: { ...sticky, x: '0.2' } }), /invalid annotation sticky/);
  assert.throws(() => annotationChanges({ sticky: { ...sticky, y: '' } }), /invalid annotation sticky/);
  assert.throws(() => annotationChanges({ sticky: { ...sticky, w: null } }), /invalid annotation sticky/);
});
