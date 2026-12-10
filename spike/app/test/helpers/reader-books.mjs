// Two small books for the reader tests: a PDF and an EPUB, served to the demo server through page.route.
import JSZip from 'jszip';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

// printedFrom: physical page (1-based) where the printed numbering 1, 2, 3… starts; the pages before it get roman numerals.
export async function makePdf(pages = 3, { printedFrom = 0 } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawText('Reader menus test, page ' + (i + 1), { x: 50, y: 760, size: 18, font });
    page.drawText('A line of body text on page ' + (i + 1) + '.', { x: 50, y: 700, size: 14, font });
  }
  if (printedFrom > 1) {
    const { context } = pdf;
    pdf.catalog.set(PDFName.of('PageLabels'), context.obj({ Nums: [0, { S: 'r' }, printedFrom - 1, { S: 'D', St: 1 }] }));
  }
  return Buffer.from(await pdf.save());
}

const EPUB_CH1 = Array.from({ length: 36 }, (_, i) => `Chapter one sentence number ${i + 1} fills the page with words so that the chapter spans several screens.`);
const EPUB_CH2 = ['Chapter two starts here with its first sentence.', 'It ends with a second sentence.'];
export async function makeEpub({ attacks = false } = {}) {
  const zip = new JSZip();
  const attackMarkup = attacks
    ? `<script src="/app.js"></script><script\n src="/app.js"></script><script src="/app.js" /><SCRIPT>window.__publisherAttack = true</SCRIPT>`
    : '';
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">ra-test</dc:identifier><dc:title>Read aloud EPUB</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>');
  zip.file('OEBPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li><li><a href="c2.xhtml">Two</a></li></ol></nav></body></html>');
  zip.file('OEBPS/c1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><title>One</title></head><body><header><h1>Chapter One Heading</h1></header>${EPUB_CH1.map((s, i) => `<p>${s}</p>${i === 2 ? '<span epub:type="pagebreak" role="doc-pagebreak" id="pb12">12</span>' : ''}`).join('')}${attackMarkup}<script>window.hidden='NEVER READ THIS SCRIPT'</script></body></html>`);
  zip.file('OEBPS/c2.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><title>Two</title></head><body><h1>Chapter Two Heading</h1>${EPUB_CH2.map((s) => `<p>\n    ${s}\n  </p>`).join('\n  ')}<p>A reference<a epub:type="noteref" href="#fn1">7</a> sits in a sentence.</p><aside epub:type="footnote" id="fn1"><p>The footnote text must not be read.</p></aside></body></html>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}


// Adds an EPUB next to the demo PDF and serves both; call before page.goto.
export async function routeBooks(page, { pdfBytes, epubBytes }) {
  await page.route('**/api/books', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const books = await response.json();
    const epub = { ...books[0], id: '44444444-4444-4444-4444-444444444444', title: 'Menus EPUB', subtitle: '', format: 'epub', asset_id: '66666666-6666-6666-6666-666666666666', storage_key: 'seed/menus.epub', page_count: null, work_title: 'Menus EPUB' };
    return route.fulfill({ response, json: [books[0], epub] });
  });
  await page.route(/\/api\/books\/55555555-5555-5555-5555-555555555555\/file/, (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBytes }));
  await page.route(/\/api\/books\/66666666-6666-6666-6666-666666666666\/book\.epub/, (route) => route.fulfill({ status: 200, contentType: 'application/epub+zip', body: epubBytes }));
}
