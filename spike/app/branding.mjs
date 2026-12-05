// Which face the deployment shows.
//
// The default ('libedge', also when BRAND_MODE is unset) serves the shipped files exactly as
// they are. 'institution' is for a deployment that belongs to one institution (hosted for it,
// or installed on its own server): the page is served with the institution's name and logo,
// without the LibEdge texts, links and LibEdge sign-in, and with an ordinary e-mail/password
// form for everyone.
//
// The rewrite happens on the server, so a visitor never sees the LibEdge page flash before a
// script replaces it. Each replacement names a piece of public/index.html; if that file changes
// and a piece is no longer found, this throws (test/branding.test.mjs, and again at startup)
// instead of quietly serving a half-branded page.
//
// Free of side effects, so a unit test can import it.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

export const LOGO_PATH = '/brand/logo';
const LOGO_MAX_BYTES = 1024 * 1024;
const NAME_MAX_LENGTH = 120;

export function brandingFrom(env) {
  const mode = String(env.BRAND_MODE || 'libedge').trim().toLowerCase();
  // A typo must not silently show an institution the LibEdge page.
  if (!['libedge', 'institution'].includes(mode)) {
    throw new Error(`BRAND_MODE must be "libedge" or "institution", not "${env.BRAND_MODE}"`);
  }
  if (mode === 'libedge') {
    return {
      institution: false,
      name: env.BRAND_NAME || 'Akademik Platform',
      tagline: env.BRAND_TAGLINE || 'spike',
      logoFile: '',
    };
  }
  const name = String(env.BRAND_NAME || '').trim();
  if (!name) throw new Error('BRAND_MODE=institution needs BRAND_NAME (the institution name)');
  if (name.length > NAME_MAX_LENGTH) throw new Error(`BRAND_NAME is longer than ${NAME_MAX_LENGTH} characters`);
  return {
    institution: true,
    name,
    tagline: String(env.BRAND_TAGLINE || '').trim(),
    logoFile: String(env.BRAND_LOGO_FILE || '').trim(),
  };
}

// The type comes from the file's own first bytes, not its name. SVG is deliberately not
// accepted: opened directly it is a document that can carry script.
function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return '';
}

export function readLogo(file) {
  const info = statSync(file);
  if (!info.isFile()) throw new Error('not a file');
  if (info.size > LOGO_MAX_BYTES) throw new Error('larger than 1 MB');
  const body = readFileSync(file);
  const type = imageType(body);
  if (!type) throw new Error('not a PNG, JPEG or WebP image');
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 12);
  return { body, type, url: `${LOGO_PATH}?v=${hash}` };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

export function institutionHtml(source, { name, logoUrl = '' }) {
  const safe = escapeHtml(name);
  const initial = escapeHtml([...name][0].toLocaleUpperCase('tr'));
  const logo = logoUrl ? `<img class="institution-logo" src="${escapeHtml(logoUrl)}" alt="" />` : '';
  const replacements = [
    ['<html lang="tr">', `<html lang="tr" data-edition="institution" data-institution="${safe}">`],
    ['<title>LibRead — LibEdge E-Kütüphane</title>', `<title>LibRead — ${safe}</title>`],
    // public page: header, eyebrow, sign-in box, footer
    [
      '<a class="product-brand" href="/">Lib<span>Read</span><small>BY LIBEDGE</small></a><a href="https://www.libedge.com/products.html">LibEdge ürünleri</a>',
      `<a class="product-brand product-brand-institution" href="/">${logo}<span class="institution-name" data-no-i18n>${safe}</span></a>`,
    ],
    // whatever the eyebrow says or how it is marked up, the institution's name replaces it
    [/<p class="product-eyebrow">.*?<\/p>/, `<p class="product-eyebrow" data-no-i18n>${safe}</p>`],
    [
      'Kütüphane ve okuyucuyu kullanmak için LibEdge hesabınızla giriş yapın. Erişiminiz, hesabınıza veya kurumunuza tanımlanan ürün ve yayınlara bağlıdır.',
      'Kütüphaneyi kullanmak için kurumunuzun size verdiği e-posta ve parolayla giriş yapın. Erişiminiz, hesabınıza veya kurumunuza tanımlanan yayınlara bağlıdır.',
    ],
    ['<a class="primary sso-btn" id="ssoLogin" href="/auth/libedge/start?ctx=individual">LibEdge hesabınla giriş yap</a>', ''],
    // The same form and the same element ids; only open, and without the "administrator" fold.
    ['<details class="admin-login" id="adminLogin">', '<details class="admin-login admin-login-direct" id="adminLogin" open>'],
    ['<summary>Yönetici girişi</summary>', '<summary>Giriş yap</summary>'],
    ['<span>LibRead · LibEdge</span>', `<span data-no-i18n>LibRead · ${safe}</span>`],
    // inside the application
    // under the product logo, where the endorsement was: whose library this is
    ['<small class="lr-endorsement" lang="en">BY LIBEDGE</small>', `<small class="lr-endorsement lr-institution" data-no-i18n>${safe}</small>`],
    ['<div class="lr-signature"><span class="lr-signature-mark" aria-hidden="true">L</span><span><span lang="en">LIBEDGE</span> <span data-lr="knowledge">bilgi ekosistemi</span></span></div>', ''],
    ['<span class="brand-mark">L</span>', `<span class="brand-mark" data-no-i18n>${initial}</span>`],
    [
      '<span class="brand-text"><span id="brandName">LibEdge</span> <em id="brandTag">E-Kütüphane</em></span>',
      `<span class="brand-text"><span id="brandName" data-no-i18n>${safe}</span> <em id="brandTag" hidden></em></span>`,
    ],
    ['<span id="footerBrand">LibEdge</span>', `<span id="footerBrand" data-no-i18n>${safe}</span>`],
    ['<p class="eyebrow">LIBREAD / <span lang="en">LIBEDGE</span></p>', '<p class="eyebrow">LIBREAD</p>'],
  ];
  let html = source;
  for (const [needle, replacement] of replacements) {
    const found = needle instanceof RegExp ? needle.test(html) : html.includes(needle);
    if (!found) throw new Error(`index.html no longer contains: ${String(needle).slice(0, 80)}`);
    // A function, so that "$&" or "$'" in an institution name is not read as a pattern.
    html = html.replace(needle, () => replacement);
  }
  return html;
}

export function institutionManifest(source, { name }) {
  return JSON.stringify({ ...JSON.parse(source), name, short_name: 'LibRead' }, null, 2);
}
