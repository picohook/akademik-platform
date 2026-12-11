import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAccountMenu } from './helpers/account-menu.mjs';

// The platform feature settings, now a page in the full-page admin panel instead of a dialog.
//
// The server runs in demo mode (no database), so the admin endpoints are answered by the test
// through Playwright routes: this file checks what the browser does with them. The endpoints
// themselves are covered with a real database by test/admin-ai.integration.mjs.
//
//   * the entry point exists for admins and librarians, never for a reader;
//   * the page shows the stored settings, the ceilings, the collections, usage and history;
//   * Save sends exactly the edited values (and nothing else, no secret field);
//   * a 400 is shown and the edited values stay in the form; a 403 shows the platform-only notice;
//   * when the server says the environment has the feature off, the switch is disabled;
//   * it works in English, at phone width, and the address bar follows the page.
//
// Screenshots go to SHOTS_DIR when it is set.
//
//   PLAYWRIGHT_MODULE=<path to playwright> [SHOTS_DIR=<dir>] node test/admin-ai-ui.browser.mjs

const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = playwright.chromium || playwright.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const shotsDir = process.env.SHOTS_DIR || '';
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  probe.on('error', reject);
});

const OA = '74149e93-39dd-50ba-b120-a75415d9b0ca';
const PRIVATE = '44444444-4444-4444-4444-444444444444';
const today = new Date().toISOString().slice(0, 10);
const panelData = (over = {}) => ({
  envEnabled: true, active: true,
  ceilings: { perMinute: 30, perUserDay: 200, perGlobalDay: 150 },
  stored: { enabled: true, perMinute: 5, perUserDay: 30, perGlobalDay: 100, collectionIds: [OA] },
  effective: { enabled: true, perMinute: 5, perUserDay: 30, perGlobalDay: 100, collectionIds: [OA] },
  collections: [{ id: OA, title: 'Açık Erişim' }, { id: PRIVATE, title: 'Özel Koleksiyon' }],
  usage: {
    days: [{ day: today, total: 42, users: 6 }, { day: '2026-10-31', total: 17, users: 3 }],
    topToday: [
      { user_id: 'aaaaaaaa-0000-0000-0000-000000000000', used: 11, email: 'ayse@example.edu', display_name: 'Ayşe Yılmaz', tenant_slug: 'libedge-individual' },
      { user_id: 'bbbbbbbb-0000-0000-0000-000000000000', used: 4, email: 'same@example.edu', display_name: 'same@example.edu', tenant_slug: 'libedge' },
      { user_id: 'cccccccc-1111-0000-0000-000000000000', used: 1, email: null, display_name: null, tenant_slug: null },
    ],
  },
  ...over,
});
const auditRows = [{
  at: '2026-11-01T14:00:00Z', actor_id: 'b'.repeat(8) + '-0000-0000-0000-000000000000', actor_email: 'boss@libedge.com', action: 'ai.settings.update',
  detail: { before: { enabled: true, perGlobalDay: 100, collectionIds: [OA] }, after: { enabled: false, perGlobalDay: 60, collectionIds: [OA, PRIVATE] } },
}];

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });

let browser;
try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (attempt === 99) throw new Error(`server did not start:\n${serverLog}`);
  }
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const shoot = async (page, name) => {
    if (!shotsDir) return;
    await mkdir(shotsDir, { recursive: true });
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
  };

  // Sign in with the demo librarian; `asRole` rewrites the role the page receives.
  async function signIn(context, email, asRole) {
    const page = await context.newPage();
    const state = { puts: [], getStatus: 200, putStatus: 200, putBody: { ok: true }, data: panelData() };
    await page.route('**/api/login', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (asRole && response.ok()) json.role = asRole;
      await route.fulfill({ response, json });
    });
    await page.route('**/api/me', async (route) => {
      const response = await route.fetch();
      const json = await response.json().catch(() => null);
      if (asRole && response.ok() && json) json.role = asRole;
      await route.fulfill({ response, json });
    });
    await page.route('**/api/admin/ai', async (route) => {
      if (route.request().method() === 'PUT') {
        state.puts.push(route.request().postDataJSON());
        return route.fulfill({ status: state.putStatus, json: state.putBody });
      }
      return state.getStatus === 200 ? route.fulfill({ json: state.data }) : route.fulfill({ status: state.getStatus, json: { error: 'yetkiniz yok' } });
    });
    await page.route('**/api/admin/audit', (route) => route.fulfill({ json: auditRows }));
    await page.goto(base);
    await page.locator('#adminLogin > summary').click();
    await page.fill('#loginEmail', email);
    await page.fill('#loginPassword', 'demo1234');
    await page.locator('#adminLogin button[type=submit]').click();
    await page.locator('#loginScreen').waitFor({ state: 'hidden' });
    return { page, state };
  }

  async function openSettings(page) {
    await page.goto(base + '/admin/settings', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#adminShell:not([hidden])');
    await page.waitForSelector('#adminContent');
  }

  // --- who gets the entry point -------------------------------------------------------
  const readerCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const reader = await signIn(readerCtx, 'reader@example.edu.tr');
  same(await reader.page.locator('#adminBtn').isVisible(), false, 'a reader has no Yönetim entry');
  await readerCtx.close();
  const librarianCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const librarian = await signIn(librarianCtx, 'librarian@example.edu.tr');
  await openAccountMenu(librarian.page);
  same(await librarian.page.locator('#adminBtn').isVisible(), true, 'a librarian reaches the management panel');
  await librarianCtx.close();

  // --- the administrator ---------------------------------------------------------------
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const { page, state } = await signIn(ctx, 'librarian@example.edu.tr', 'admin');
  await openAccountMenu(page);
  await page.locator('#adminBtn').click();
  await page.waitForSelector('#adminShell:not([hidden])');
  same(new URL(page.url()).pathname, '/admin', 'the entry point has its own address');
  await page.locator('[data-admin-nav="/admin/settings"]').click();
  await page.waitForSelector('#adminAiForm');
  await page.waitForFunction(() => document.querySelector('#adminPerMinute').value === '5');
  same(new URL(page.url()).pathname, '/admin/settings', 'the settings page has its own address');

  same(await page.locator('#adminAiEnabled').isChecked(), true, 'switch shows the stored state');
  same([await page.inputValue('#adminPerMinute'), await page.inputValue('#adminPerUserDay'), await page.inputValue('#adminPerGlobalDay')], ['5', '30', '100'], 'limits show the stored values');
  same(await page.locator('#adminPerGlobalDay').getAttribute('max'), '150', 'the ceiling is the input maximum');
  check((await page.locator('#adminAiForm').innerText()).includes('150'), 'the ceiling is written next to the fields');
  same(await page.locator('#adminCollections input').count(), 2, 'both collections are offered');
  same(await page.locator('#adminCollections input:checked').count(), 1, 'only the allowed one is ticked');
  check((await page.locator('#adminContent .adm-state').first().innerText()).includes('Açık'), 'status says it is on');
  const openTab = async (label, waitFor) => { await page.locator('#adminContent .adm-tab', { hasText: label }).click(); await page.waitForSelector(waitFor); };
  same(await page.locator('#adminUsage').count(), 0, 'usage is not on the features tab');
  await openTab('Kullanım', '#adminUsage');
  check(new URL(page.url()).searchParams.get('tab') === 'usage', 'the open tab is kept in the address');
  check((await page.locator('#adminUsage').innerText()).includes('42 istek'), 'usage shows requests');
  const topText = await page.locator('#adminTop').innerText();
  check(topText.includes('Ayşe Yılmaz · ayse@example.edu · libedge-individual'), 'a person is shown by name, e-mail and tenant: ' + topText);
  check(topText.includes('same@example.edu · libedge') && !topText.includes('same@example.edu · same@example.edu'), 'the name is left out when it is only the address again');
  check(topText.includes('cccccccc'), 'a user the server could not name falls back to the start of the id');
  await openTab('Değişiklikler', '#adminAudit');
  const auditText = await page.locator('#adminAudit').innerText();
  check(auditText.includes('boss@libedge.com') && auditText.includes('açık: evet → hayır') && auditText.includes('toplam/gün: 100 → 60') && auditText.includes('koleksiyon: 1 → 2'), 'history shows who and what changed: ' + auditText);
  await openTab('Özellikler', '#adminAiForm');
  check(!/token|api[_-]?key|secret/i.test(await page.locator('#adminContent input').evaluateAll((els) => els.map((el) => el.id + el.name).join(' '))), 'no secret input exists in the panel');
  check((await page.locator('#adminContent').innerText()).includes('sunucuda tutulur'), 'the panel says secrets stay on the server');
  await shoot(page, 'desktop-admin-settings');

  // Save sends exactly the edited values.
  await page.fill('#adminPerMinute', '3');
  await page.fill('#adminPerUserDay', '12');
  await page.fill('#adminPerGlobalDay', '80');
  await page.locator('#adminCollections input').nth(1).check();
  await page.locator('#adminAiEnabled').uncheck();
  await page.locator('#saveAdmin').click();
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Kaydedildi'));
  same(state.puts.length, 1, 'one PUT');
  same(state.puts[0], { enabled: false, perMinute: 3, perUserDay: 12, perGlobalDay: 80, collectionIds: [OA, PRIVATE] }, 'payload is exactly the five settings');

  // A refusal is shown and the form keeps the edited values.
  state.putStatus = 400; state.putBody = { ok: false, error: 'invalid_field', field: 'perGlobalDay', max: 150 };
  await page.fill('#adminPerGlobalDay', '70');
  await page.locator('#saveAdmin').click();
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Geçersiz değer'));
  same(await page.inputValue('#adminPerGlobalDay'), '70', 'the edited value stays after a refusal');
  check(await page.locator('#adminAiForm').isVisible(), 'the form stays after a refusal');
  await shoot(page, 'desktop-admin-settings-error');

  // Environment has it off: the switch cannot be turned on from here.
  state.putStatus = 200; state.putBody = { ok: true };
  state.data = panelData({ envEnabled: false, active: false });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#adminAiForm');
  await page.waitForFunction(() => document.querySelector('#adminAiEnabled')?.disabled === true);
  same(await page.locator('#adminAiEnabled').isDisabled(), true, 'the switch is disabled when the environment has it off');
  check((await page.locator('#adminAiForm').innerText()).includes('Sunucuda kapalı'), 'the page says the environment is off');

  // Not the platform administrator: 403 shows the platform-only notice instead of a form.
  state.getStatus = 403;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#adminShell:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#adminContent')?.innerText.includes('platform yöneticisine'));
  same(await page.locator('#adminAiForm').count(), 0, 'a 403 hides the form');
  state.getStatus = 200; state.data = panelData();

  // English: the language switch acts in place, so the address and the page survive.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#adminAiForm');
  const beforeUrl = page.url();
  await page.locator('#adminLangToggle').click();
  await page.waitForFunction(() => document.querySelector('#adminAiForm')?.innerText.includes('Total / day'));
  same(page.url(), beforeUrl, 'the language switch keeps the address');
  await openTab('Usage', '#adminUsage');
  check((await page.locator('#adminUsage').innerText()).includes('42 requests'), 'usage in English');
  await openTab('Changes', '#adminAudit');
  const englishAudit = await page.locator('#adminAudit').innerText();
  check(englishAudit.includes('on: yes → no') && englishAudit.includes('collections: 1 → 2'), 'history in English: ' + englishAudit);
  check((await page.locator('#adminContent h1').innerText()).includes('Feature settings'), 'heading in English');
  await shoot(page, 'desktop-admin-settings-en');

  await openTab('Features', '#adminAiForm');

  // The browser's back button returns to the previous admin page.
  await page.locator('[data-admin-nav="/admin/works"]').click();
  await page.waitForFunction(() => document.querySelector('#adminContent h1')?.textContent === 'Works');
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('#adminAiForm'));
  same(new URL(page.url()).pathname, '/admin/settings', 'back returns to the settings address');

  // Narrow screen: one column, no horizontal page scroll.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(300);
  same(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal page scroll at phone width');
  check(await page.locator('#adminAiForm').isVisible(), 'the form is usable at phone width');
  await shoot(page, 'phone-admin-settings');
  await ctx.close();

  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  console.error(error);
  console.error(serverLog.split('\n').slice(-8).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}




