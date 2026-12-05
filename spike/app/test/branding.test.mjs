// The two faces of the deployment (branding.mjs), as a unit and over HTTP against server.mjs in demo
// mode (no database). The point of the first HTTP block: with BRAND_MODE unset the page, the manifest
// and the LibEdge routes are what they were before this module existed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { versionShellAssets } from '../asset-version.mjs';
import { brandingFrom, institutionHtml, institutionManifest, readLogo } from '../branding.mjs';

const appDir = fileURLToPath(new URL('../', import.meta.url));
const publicFile = (name) => readFile(path.join(appDir, 'public', name), 'utf8');
// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('unset BRAND_MODE keeps the previous name and tagline defaults', () => {
  assert.deepEqual(brandingFrom({}), { institution: false, name: 'Akademik Platform', tagline: 'spike', logoFile: '' });
  assert.equal(brandingFrom({ BRAND_NAME: 'LibEdge', BRAND_MODE: 'libedge' }).name, 'LibEdge');
});

test('a mistyped mode or a nameless institution is refused', () => {
  assert.throws(() => brandingFrom({ BRAND_MODE: 'instituton', BRAND_NAME: 'X' }), /BRAND_MODE/);
  assert.throws(() => brandingFrom({ BRAND_MODE: 'institution' }), /BRAND_NAME/);
  assert.throws(() => brandingFrom({ BRAND_MODE: 'institution', BRAND_NAME: 'a'.repeat(121) }), /longer/);
  assert.deepEqual(brandingFrom({ BRAND_MODE: ' Institution ', BRAND_NAME: ' Örnek Üniversitesi ' }),
    { institution: true, name: 'Örnek Üniversitesi', tagline: '', logoFile: '' });
});

test('the institution page has no LibEdge trace and keeps the sign-in elements', async () => {
  const html = institutionHtml(await publicFile('index.html'), { name: 'Örnek Üniversitesi', logoUrl: '/brand/logo?v=abc' });
  assert.doesNotMatch(html, /libedge/i);
  for (const id of ['loginForm', 'adminLogin', 'loginEmail', 'loginPassword', 'loginError', 'loginBrand', 'brandName', 'brandTag', 'footerBrand']) {
    assert.equal(html.split(`id="${id}"`).length, 2, id);
  }
  assert.match(html, /<details class="admin-login admin-login-direct" id="adminLogin" open>/);
  assert.match(html, /<img class="institution-logo" src="\/brand\/logo\?v=abc"/);
  assert.match(html, /<title>LibRead — Örnek Üniversitesi<\/title>/);
  assert.doesNotMatch(institutionHtml(await publicFile('index.html'), { name: 'X' }), /<img class="institution-logo"/);
});

test('an institution name is text, never markup or a replacement pattern', async () => {
  const name = '"><script>alert(1)</script> $& $\' A&B';
  const html = institutionHtml(await publicFile('index.html'), { name });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt; \$&amp; \$&#39; A&amp;B/);
  assert.equal(html.split('<!doctype html>').length, 2);
});

test('a drifted index.html is an error, not a half-branded page', async () => {
  const drifted = (await publicFile('index.html')).replace('BY LIBEDGE</small></a>', 'BY LIBEDGE!</small></a>');
  assert.throws(() => institutionHtml(drifted, { name: 'X' }), /no longer contains/);
});

test('the manifest takes the institution name', async () => {
  const manifest = JSON.parse(institutionManifest(await publicFile('manifest.webmanifest'), { name: 'Örnek' }));
  assert.equal(manifest.name, 'Örnek');
  assert.equal(manifest.short_name, 'LibRead');
  assert.equal(manifest.icons.length, 3);
});

test('a logo is accepted by its bytes: no SVG, nothing over 1 MB', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'brand-'));
  try {
    const file = async (name, body) => { const target = path.join(dir, name); await writeFile(target, body); return target; };
    assert.equal(readLogo(await file('logo.png', PNG)).type, 'image/png');
    assert.equal(readLogo(await file('misnamed.png', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).type, 'image/jpeg');
    assert.equal(readLogo(await file('logo.webp', Buffer.from('RIFF0000WEBPVP8 '))).type, 'image/webp');
    const svg = await file('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    assert.throws(() => readLogo(svg), /PNG, JPEG or WebP/);
    const huge = await file('huge.png', Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]));
    assert.throws(() => readLogo(huge), /1 MB/);
    assert.throws(() => readLogo(path.join(dir, 'absent.png')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

async function withServer(extra, run) {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', ...extra };
  for (const key of ['DATABASE_URL', 'BUILD_SHA']) delete env[key];
  if (!('APP_VERSION' in extra)) delete env.APP_VERSION;
  for (const key of ['BRAND_MODE', 'BRAND_NAME', 'BRAND_TAGLINE', 'BRAND_LOGO_FILE', 'LIBEDGE_BOARD_ORIGINS', 'LIBEDGE_BOARD_INBOX_URL']) {
    if (!(key in extra)) delete env[key];
  }
  const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (chunk) => { log += chunk; });
  server.stderr.on('data', (chunk) => { log += chunk; });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let attempt = 0; ; attempt += 1) {
      try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up yet */ }
      if (attempt === 300 || server.exitCode !== null) throw new Error(`server did not start:\n${log}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await run(base, () => log);
  } finally {
    server.kill();
  }
}

const libedgeOrigin = { origin: 'https://libedge.com' };
const get = (url, options) => fetch(url, { redirect: 'manual', ...options });

test('HTTP, BRAND_MODE unset: the shipped files, byte for byte, and the LibEdge routes', async () => {
  await withServer({ BRAND_NAME: 'LibEdge' }, async (base) => {
    for (const route of ['/', '/index.html', '/favorites']) {
      assert.equal(await (await get(`${base}${route}`)).text(), await publicFile('index.html'), route);
    }
    assert.equal(await (await get(`${base}/manifest.webmanifest`)).text(), await publicFile('manifest.webmanifest'));
    assert.equal((await get(`${base}/demo/`)).status, 200);
    assert.notEqual((await get(`${base}/auth/libedge/start?ctx=individual`)).status, 404);
    assert.equal((await get(`${base}/brand/logo`)).status, 404);
    assert.equal((await get(`${base}/api/books`, { headers: libedgeOrigin })).headers.get('access-control-allow-origin'), 'https://libedge.com');
  });
});

// Production always has a build identity, which takes the other branch of the HTML serving code.
test('HTTP with a release number: LibEdge page only stamped, institution page branded and stamped', async () => {
  const shipped = await publicFile('index.html');
  await withServer({ APP_VERSION: '999' }, async (base) => {
    assert.equal(await (await get(`${base}/`)).text(), versionShellAssets(shipped, '999'));
  });
  await withServer({ APP_VERSION: '999', BRAND_MODE: 'institution', BRAND_NAME: 'Örnek' }, async (base) => {
    assert.equal(await (await get(`${base}/`)).text(), versionShellAssets(institutionHtml(shipped, { name: 'Örnek' }), '999'));
  });
});

test('HTTP, institution mode: branded page and logo, no LibEdge page, routes or cross-site reading', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'brand-'));
  const logo = path.join(dir, 'logo.png');
  await writeFile(logo, PNG);
  const env = {
    BRAND_MODE: 'institution', BRAND_NAME: 'Örnek Üniversitesi', BRAND_LOGO_FILE: logo,
    // even if left over from a copied configuration
    LIBEDGE_BOARD_ORIGINS: 'https://libedge.com', LIBEDGE_BOARD_INBOX_URL: 'https://libedge.com/api/inbox',
  };
  try {
    await withServer(env, async (base) => {
      const first = await get(`${base}/`);
      const html = await first.text();
      assert.doesNotMatch(html, /libedge/i);
      assert.match(html, /Örnek Üniversitesi/);
      assert.equal(first.headers.get('content-security-policy').includes('libedge.com'), false);
      for (const route of ['/index.html', '/favorites', '/admin/users']) assert.equal(await (await get(`${base}${route}`)).text(), html, route);
      assert.equal(JSON.parse(await (await get(`${base}/manifest.webmanifest`)).text()).name, 'Örnek Üniversitesi');

      const url = /<img class="institution-logo" src="([^"]+)"/.exec(html)[1];
      const image = await get(`${base}${url}`);
      assert.equal(image.status, 200);
      assert.equal(image.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);

      for (const route of ['/demo', '/demo/', '/demo/shim.js', '/auth/libedge/start?ctx=individual']) {
        assert.equal((await get(`${base}${route}`)).status, 404, route);
      }
      assert.equal((await get(`${base}/auth/libedge/callback`, { method: 'POST' })).status, 404);
      assert.equal((await get(`${base}/api/books`, { headers: libedgeOrigin })).headers.get('access-control-allow-origin'), null);
      const config = await (await get(`${base}/api/config`)).json();
      assert.equal(config.brandName, 'Örnek Üniversitesi');
      assert.equal(config.brandTagline, '');
      assert.equal(config.boardInbox, null);
    });
    // a broken logo path costs the logo, not the library
    await withServer({ ...env, BRAND_LOGO_FILE: path.join(dir, 'absent.png') }, async (base, log) => {
      const html = await (await get(`${base}/`)).text();
      assert.match(html, /Örnek Üniversitesi/);
      assert.doesNotMatch(html, /institution-logo/);
      assert.match(log(), /BRAND_LOGO_FILE not used/);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the server does not start with a mistyped BRAND_MODE', async () => {
  await assert.rejects(withServer({ BRAND_MODE: 'kurum', BRAND_NAME: 'X' }, async () => {}), /BRAND_MODE must be/);
});
