// Panel toggle, reader/viewport layout, and TR/EN consistency across the three designs.
// Demo server; catalog EPUB is a browser route double; local files are real local documents.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';

const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default?.chromium;
const appDir = fileURLToPath(new URL('../', import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer(); s.listen(0, '127.0.0.1');
  s.on('error', reject); s.on('listening', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
async function makeEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">design-test</dc:identifier><dc:title>Design EPUB</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
  zip.file('OEBPS/c1.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>One</title></head><body><p>A design test passage.</p></body></html>');
  return zip.generateAsync({ type: 'nodebuffer' });
}
const port = await freePort(); const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', APP_ENV: 'development', LOCAL_DOCUMENTS_PROTOTYPE: '1' };
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env, stdio: 'ignore', windowsHide: true });
const designs = ['classic', 'light', 'salon']; const results = []; let checks = 0; let browser;
const check = (value, label) => { results.push(`${value ? 'PASS' : 'FAIL'} ${label}`); if (value) checks += 1; else throw new Error(label); };
async function boxes(page) {
  const a = await page.locator('#readerPanelToggle').boundingBox();
  const b = await page.locator('#bookmarkBtn').boundingBox();
  return { a, b, overlap: Boolean(a && b && a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y) };
}
async function reader(page, design, size, format) {
  await page.locator('#reader:not([hidden])').waitFor({ timeout: 20_000 });
  await page.evaluate(() => { window.__designLangMarker = 1; });
  if (format.endsWith('pdf')) await page.locator('#textLayer span').first().waitFor({ timeout: 20_000 });
  else await page.locator('#epubView iframe').first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800); // the reader finishes opening (it folds the panel once more) shortly after the page shows
  const toggle = page.locator('#readerPanelToggle');
  const wide = size === 'desktop';
  const railShown = await page.locator('#toggleToc').isVisible();
  check(railShown === wide, `${design}/${size}/${format}: the left rail is shown only on a wide window`);
  check((await toggle.isVisible()) === !wide, `${design}/${size}/${format}: the Kitap araçları button is shown only on a narrow window`);
  if (wide) {
    if (format !== 'local-epub') {
      await page.locator('#railSearch').click();
      await page.waitForTimeout(250);
      check(await page.locator('#tocPanel').isVisible(), `${design}/${size}/${format}: the rail opens the panel`);
      check(await page.locator('.toc-tabs').isHidden(), `${design}/${size}/${format}: and its four tabs are not repeated inside`);
      check((await page.locator('#tocPanelTitle').innerText()) === 'Ara', `${design}/${size}/${format}: the panel is titled with the open tool`);
      await page.locator('#railSearch').click();
      await page.waitForTimeout(200);
      check(await page.locator('#tocPanel').isHidden(), `${design}/${size}/${format}: the same rail button closes it`);
    }
  } else {
    check(!(await boxes(page)).overlap, `${design}/${size}/${format}: no bookmark overlap`);
    check(await toggle.getAttribute('aria-controls') === 'tocPanel', `${design}/${size}/${format}: controls reader panel`);
    check(await toggle.getAttribute('aria-expanded') === 'false', `${design}/${size}/${format}: starts collapsed`);
    await toggle.click();
    await page.waitForTimeout(250);
    check(await page.locator('#tocPanel').isVisible(), `${design}/${size}/${format}: opens panel`);
    check(await page.locator('.toc-tabs').isVisible(), `${design}/${size}/${format}: the four tabs are the way between tools on a narrow window`);
    check(await toggle.getAttribute('aria-expanded') === 'true', `${design}/${size}/${format}: expanded true`);
    check(await toggle.getAttribute('aria-label') === 'Kitap araçları', `${design}/${size}/${format}: TR name`);
    await page.locator('#closeToc').click();
    await page.waitForTimeout(200);
    check(await page.locator('#tocPanel').isHidden(), `${design}/${size}/${format}: closes panel`);
    check(await toggle.getAttribute('aria-expanded') === 'false', `${design}/${size}/${format}: expanded false`);
  }
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(250);
  check(await toggle.getAttribute('aria-label') === 'Book tools', `${design}/${size}/${format}: name EN`);
  check((await page.locator('#hlTranslate').innerText()) === 'Translate', `${design}/${size}/${format}: Translate EN`);
  check(await page.evaluate(() => window.__designLangMarker === 1), `${design}/${size}/${format}: no reload`);
  await page.evaluate(() => { document.getElementById('moreMenuBtn').closest('details').open = true; }); await page.locator('#readerLangBtn').click();
  await page.waitForTimeout(250);
  check(await toggle.getAttribute('aria-label') === 'Kitap araçları', `${design}/${size}/${format}: name TR`);
  await page.locator('#closeReader').click();
}
try {
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const epubBytes = await makeEpub();
  const localPdf = await readFile(path.join(appDir, 'public/seed/sample.pdf'));
  const localEpub = await readFile(path.join(appDir, 'public/seed/sample.epub'));
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/api/books', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch(); const books = await response.json();
    const epub = { ...books[0], id: '77777777-7777-4777-8777-777777777777', title: 'Design EPUB', format: 'epub', asset_id: '66666666-6666-4666-8666-666666666666', storage_key: 'seed/design.epub', page_count: null, work_title: 'Design EPUB', language: 'en' };
    return route.fulfill({ response, json: [books[0], epub] });
  });
  await page.route(/\/api\/books\/66666666-6666-4666-8666-666666666666\/book\.epub/, (route) => route.fulfill({ status: 200, contentType: 'application/epub+zip', body: epubBytes }));
  await page.goto(base);
  await page.locator('#adminLogin > summary').click();
  await page.fill('#loginEmail', 'librarian@example.edu.tr');
  await page.fill('#loginPassword', 'demo1234');
  await page.locator('#adminLogin button[type=submit]').click();
  await page.locator('#loginScreen').waitFor({ state: 'hidden' });
  for (const design of designs) {
    await page.goto(base);
    await page.locator('#lrDesignBtn').click();
    await page.locator(`[data-design-option="${design}"]`).click();
    await page.locator('#designDone').click();
    check(await page.locator('html').getAttribute('data-design') === design, `${design}: selected`);
    // Layout + language across both widths for the catalogue PDF.
    for (const size of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'narrow', width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      await page.goto(base);
      await page.locator('.card', { hasText: 'Demo PDF' }).first().locator('button', { hasText: 'Oku' }).first().click();
      await reader(page, design, size.name, 'pdf');
    }
    // All formats once at desktop for this design.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(base); await page.locator('.card', { hasText: 'Design EPUB' }).first().locator('button', { hasText: 'Oku' }).first().click(); await reader(page, design, 'desktop', 'catalog-epub');
    await page.goto(base + '/documents'); await page.waitForSelector('#documentsPage:not([hidden])');
    await page.locator('#localDocsFile').setInputFiles({ name: `local-${design}.pdf`, mimeType: 'application/pdf', buffer: localPdf }); await page.locator('#localDocsOpen').click(); await reader(page, design, 'desktop', 'local-pdf');
    await page.goto(base + '/documents'); await page.waitForSelector('#documentsPage:not([hidden])');
    await page.locator('#localDocsFile').setInputFiles({ name: `local-${design}.epub`, mimeType: 'application/epub+zip', buffer: localEpub }); await page.locator('#localDocsOpen').click(); await reader(page, design, 'desktop', 'local-epub');
    // Documents page: structured refresh summary must follow TR->EN->TR without reload.
    await page.goto(base + '/documents'); await page.waitForSelector('#documentsPage:not([hidden])'); await page.locator('#docRefresh').click(); await page.waitForTimeout(600);
    check((await page.locator('#documentsPage').innerText()).includes('Yenileme:'), `${design}: docs summary TR`);
    await page.evaluate(() => { window.__designLangMarker = 1; });
    await page.locator('.topbar [data-lang-toggle]').first().click(); await page.waitForTimeout(400);
    check((await page.locator('#documentsPage').innerText()).includes('Refresh:'), `${design}: docs summary EN`);
    check((await page.locator('#documentsPage').innerText()).includes('My documents'), `${design}: docs heading EN`);
    check((await page.locator('.lr-sidebar').innerText()).toLowerCase().includes('library'), `${design}: sidebar design labels EN`);
    check(await page.evaluate(() => window.__designLangMarker === 1), `${design}: docs language no reload`);
    await page.locator('.topbar [data-lang-toggle]').first().click(); await page.waitForTimeout(350);
    check((await page.locator('#documentsPage').innerText()).includes('Yenileme:'), `${design}: docs summary TR again`);
  }
  console.log(JSON.stringify({ passed: true, checks, results }, null, 2));
} finally { if (browser) await browser.close(); server.kill(); }

