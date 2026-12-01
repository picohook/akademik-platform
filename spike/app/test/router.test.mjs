import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APP_PATHS, isAdminPath, isAppPath, parseRoute, routePath } from '../public/router.mjs';

test('every declared route can be built and parsed back', () => {
  for (const route of APP_PATHS) {
    const params = route.pattern.includes(':id') ? { id: '7b8e0d1c-2f3a-4b5c-8d9e-0f1a2b3c4d5e' } : {};
    const path = routePath(route.name, params);
    const parsed = parseRoute(path);
    assert.equal(parsed.name, route.name, `${route.name} -> ${path}`);
    assert.equal(parsed.area, route.area);
    if (params.id) assert.equal(parsed.params.id, params.id);
  }
});

test('the workspace and the admin panel are separate areas', () => {
  assert.equal(parseRoute('/').area, 'workspace');
  assert.equal(parseRoute('/documents').area, 'workspace');
  assert.equal(parseRoute('/favorites').area, 'workspace');
  assert.equal(parseRoute('/history').area, 'workspace');
  assert.equal(parseRoute('/notes').area, 'workspace');
  assert.equal(parseRoute('/admin').area, 'admin');
  assert.equal(parseRoute('/admin/works').area, 'admin');
  assert.equal(parseRoute('/admin/collections').area, 'admin');
  assert.equal(parseRoute('/admin/settings').area, 'admin');
  assert.equal(parseRoute('/admin/system').area, 'admin');
  assert.equal(parseRoute('/admin/audit').area, 'admin');
  assert.equal(isAdminPath('/admin/users/abc'), true);
  assert.equal(parseRoute('/admin/works/new').name, 'admin.workNew', 'the upload page is not read as a work id');
  assert.equal(isAdminPath('/documents'), false);
});

test('detail addresses carry a decoded id', () => {
  const work = parseRoute('/admin/works/a%20b');
  assert.equal(work.name, 'admin.work');
  assert.equal(work.params.id, 'a b');
  const collection = parseRoute('/admin/collections/123/');
  assert.equal(collection.name, 'admin.collection');
  assert.equal(collection.params.id, '123');
  const user = parseRoute('/admin/users/9f');
  assert.equal(user.name, 'admin.user');
});

test('unknown addresses are not app routes (so the server still 404s them)', () => {
  for (const path of ['/nope', '/admin/nope', '/admin/works/1/extra', '/documents/extra', '/api/books', '/demo/']) {
    assert.equal(isAppPath(path), false, path);
    assert.equal(parseRoute(path).name, 'not-found', path);
  }
});

test('a built address keeps query parameters', () => {
  const path = routePath('documents') + '?lang=en';
  const parsed = parseRoute('/documents', '?lang=en');
  assert.equal(parsed.name, 'documents');
  assert.equal(parsed.query.get('lang'), 'en');
  assert.equal(path, '/documents?lang=en');
});

