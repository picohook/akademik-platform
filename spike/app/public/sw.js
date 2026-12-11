// Bump CACHE whenever the shell or its response headers change. Navigations are
// network-first, so a new CSP applies immediately while online; but an offline
// launch falls back to the cached '/' response below, which carries the CSP
// header it was captured with. Without a rename, `activate` keeps that entry
// forever and the v133 blob: style-src fix never reaches offline EPUB reading.
// v26: the '/' shell body now carries a build-derived ?v= token, so a cached v25
// shell would keep pointing at the pre-token URL.
// v27: epub-engine.mjs rewrites a chapter's external embed into a link card and
// styles.css styles it; a cached v26 shell would pair the new engine with the old
// stylesheet, so the card would render unstyled.
// v28: the sign-in box (index.html, app.js, styles.css) changed shape; a cached v27 shell
// would show the old form next to the new script.
// v29: the same files gain the AI buttons and panel; a cached v28 shell would pair the
// old markup with the new script.
// v30: the Yönetim button and panel were added to index.html, app.js and styles.css; a cached v29
// shell would pair the old markup with the new script.
// v31: app.js names the users in the admin usage list; a cached v30 shell would keep the old script.
// v32: the library shelf (library.mjs, library-model.mjs, library.css, the catalogue controls in index.html and
// app.js) and read aloud (read-aloud.mjs, read-aloud-sources.mjs, the player): a cached v31 shell would pair the
// old markup with the new scripts.
// v33: read aloud follows the spoken word and skips page furniture (read-aloud.mjs, read-aloud-sources.mjs,
// the player markup in index.html, styles.css): a cached v32 shell would pair the old markup with the new scripts.
// v34: app.js heals a page whose HTML is older than its scripts and no longer dies on missing read-aloud markup;
// the service worker itself is now marked never-keep-at-the-edge. A cached v33 shell would keep the old script.
// v35: the selection bar is a panel now (index.html, styles.css, app.js: the passage under the actions, the note
// field a text area) and buildSelection clips a range that runs past the text layer; a cached v34 shell would
// pair the old markup with the new script.
// v36: the library has a sidebar, three designs, grid/list and book covers (index.html, library-designs.css/.mjs,
// library-covers.mjs, app.js); the edit form has a cover field. A cached v35 shell would pair the old markup with
// the new script.
// v37: the reader has a new shell (top bar, tool rail, page controls, a docked read-aloud strip, a one-row selection
// bar) and EPUB text settings (index.html, styles.css, app.js, reader-appearance.mjs, epub-engine.mjs). A cached v36
// shell would pair the old markup with the new script.
// v38: the selection bar is a compact row of icon buttons and sits clear of the selected words (index.html, styles.css,
// app.js). A cached v37 shell would pair the old markup with the new script.
// v39: catalogue cards show subject, title, author, publisher/year/language; night-mode form controls; a movable selection bar
// (index.html, app.js, styles.css, library-designs.css). A cached v38 shell would pair the old markup with the new script.
// v40: catalogue subjects are broad groups with translated labels (subject-groups.mjs, app.js, library-designs.css). A cached v39 shell
// would pair the old markup with the new script.
// v41: reading a selection aloud stops with the selection (read-aloud.mjs, read-aloud-sources.mjs); larger covers in the list layout
// (library-designs.css). A cached v40 shell would pair the old markup with the new script.
// v42: list-layout covers fill their frame; an EPUB selection that ends on a paragraph break is read to its end only (library-designs.css,
// read-aloud-sources.mjs). A cached v41 shell would pair the old markup with the new script.
// v43: the edit form reports a record of the shared catalogue that cannot be changed (app.js, i18n.mjs). A cached v42 shell would pair the old
// script with the new server answer.
// v44: the first subject decides a book's group (subject-groups.mjs). A cached v43 shell would keep the old grouping.
// v45: covers of the two public-demo books (library-covers.mjs). A cached v44 shell would not know them.
// v46: theme and surround swatches, foldable contents (index.html, app.js, styles.css, i18n.mjs). A cached v45 shell would pair the old
// markup with the new script.
// v49: public product page and bilingual sign-in introduction.
// v50: hide the public sign-in screen after restoring an authenticated session.
// v51: the sign-in box fields/labels and the product footer colour changed (index.html, styles.css); a cached v50 shell
// would keep the old markup.
// v52: the library sort select is 16px on phones so iOS stops zooming the page on focus (library-designs.css); a
// cached v51 shell would keep the 12.5px rule.
// v53: the format badge for a linked asset whose file is not attached now has an English string (i18n.mjs); a
// cached v52 shell would keep showing the Turkish label in the English UI.
// v53: the admin area and Belgelerim are full pages with their own addresses (index.html, app.js,
// shell.css, router.mjs, admin-panel.mjs, documents-page.mjs, notes-page.mjs, local-folders.mjs,
// local-documents.mjs, ui.mjs, access-rules.mjs). A cached v52 shell would pair the old markup with
// the new scripts; a deep link would also have no cached shell to fall back to offline.
// v54: the English label above (v53, i18n.mjs) was added to the branch after main had already spent
// the v53 name on the full-page shell. The two changes reach one image together, so the shell is
// renamed once more: a reader who downloaded the v53 shell before this release would keep the old
// i18n.mjs module and still see the Turkish label in the English UI.
// v55: read-aloud voice privacy (read-aloud.mjs, app.js, index.html, styles.css): automatic
// selection is local-only, online voices need per-voice consent, and the player has a consent
// control. A cached v54 shell would pair the new read-aloud module with the old markup.
// v56: load the PDF.js compatibility polyfills before pdf.mjs and the worker (vendor/pdfjs/compat.mjs,
// vendor/pdfjs/pdf.worker.compat.mjs, app.js, index.html). Rebased after v55, so the shell name is
// advanced again: a cached v55 shell would not include the new worker entry point or compat module.
// v57: institution user management (admin-users.mjs, admin-panel.mjs, i18n.mjs, shell.css). A cached
// v56 shell would pair the new panel with a missing module.
// v58: institution mode (app.js, styles.css, i18n.mjs).
// v59: both together; a v58 shell has neither the user management module nor its panel.
// v60: the touch selection bar and iPad fullscreen fallback.
// v61: the library stays inside the window on touch screens (library-designs.css).
// v62: sticky notes (app.js, index.html, styles.css, i18n.mjs): a cached v61 shell would pair the old
// reader with the new sticky-note layer/editor and its six colours.
// v63: My documents bulk delete, long file names and the Notlarım refresh (documents-page.mjs, notes-page.mjs, shell.css,
// i18n.mjs): a cached v62 shell would show the new page code without its styles and strings.
// v64: read aloud reads the language of the document itself and offers a reading-language choice (app.js,
// index.html, read-aloud.mjs, read-aloud-sources.mjs): a cached v63 shell would pair the new script with the old panel.
// v65: sticky note move/resize, keyboard handles and geometry persistence (app.js, styles.css,
// i18n.mjs). A cached v64 shell would pair the old card markup with the new geometry code.
// v66: compact sticky notes: no page label on the card and a much smaller minimum size (app.js, styles.css).
// A cached v65 shell would keep the old 160x140 minimum and the label.
// v67: Belgelerim toolbar/row/continue-card polish, a one-line phone reader toolbar and a wider reader side rail so
// English labels such as "Bookmarks" stay on one line (shell.css, styles.css, documents-page.mjs, i18n.mjs): a cached
// v66 shell would pair the new page script with the old rules.
// v68: read-aloud player draws its buttons as SVG icons and a voice change no longer restarts the sentence
// (app.js, index.html, read-aloud.mjs, styles.css): a cached v67 shell would pair the new script with glyph buttons.
// v69: read aloud begins on the page on screen after the reader turned the page, joins words split by a hyphen at a
// line end whatever spaces surround it, and keeps its mark on the sentence when the page is drawn again (the screen
// turned, zoom), and the reader's own highlights follow the "Döndür" button (app.js, book-links.mjs, read-aloud.mjs,
// read-aloud-sources.mjs, epub-engine.mjs): a cached v68 shell would keep all four.
// v70: the PDF text layer is turned with the page after "Döndür", so selecting, searching, the reading mark and new highlights
// land on the words (app.js, styles.css): a cached v69 shell would keep the unturned layer.
// v71: read aloud joins a word split by a line-end hyphen that the PDF sets as a text item of its own
// (read-aloud-sources.mjs): a cached v70 shell would keep reading "dayana - ğı".
// v72: read aloud keeps its marks and skips page furniture on a page turned with Döndür (read-aloud-sources.mjs):
// a cached v71 shell would leave the mark collapsed after a 90°/270° turn.
// v73: the reading marks are taken off the page while a dialog (Kitap bilgileri...) is open (app.js,
// read-aloud-sources.mjs): a cached v72 shell would keep spreading them over the screen on iPad.
// v74: the admin panel gains the bulk access-permission screen (admin-panel.mjs, i18n.mjs and the files that import
// i18n.mjs?v=25): a cached v73 shell would pair the old panel with the new strings.
// v75: the reader's Görünüm and Diğer menus: Escape closes the open menu before anything behind it, a press elsewhere
// closes it, focus returns to its button, and the buttons name themselves and say whether they are open (app.js,
// i18n.mjs, index.html, styles.css epub-engine.mjs and the files that import i18n.mjs?v=26): a cached v74 shell would keep the
// Escape that closed the reader behind an open menu.
// v76 (v75 belongs to the reader-menus change, #149): admin-panel.mjs re-reads its lists when the panel is opened
// again, so a book deleted in the library is gone from the works list; a cached v74 shell keeps the stale lists.
// v77: the admin panel lists and edits shared collections (admin-panel.mjs, i18n.mjs and the files that import
// i18n.mjs?v=27): a cached v76 shell would hide them, or show them without the new strings.
// v78: the reader's top bar is simplified: icon+label buttons, Notlar and the eye grouped, the language switch and
// the grouped Diğer menu (index.html, styles.css, app.js, i18n.mjs?v=28 and the files that import it): a cached v77
// shell would pair the old markup with the new script.
// v79: the reader's left rail has icons and shows the open tool; the panel's repeated tabs are hidden beside the
// rail and the narrow footer button is "Kitap araçları" (index.html, styles.css, app.js, i18n.mjs?v=29 and the files
// that import it): a cached v78 shell would pair the old markup with the new script.
// v80: the read-aloud settings panel is anchored to the whole strip on a phone (styles.css): a cached v79 stylesheet would
// keep it running off the left side of the screen.
// v81: the phone read-aloud strip is one row (index.html, app.js, styles.css): a shell cached as v80 (settings-panel fix only)
// would pair the old two-row markup and script with the new stylesheet rules, or the reverse.
// v82: two-finger pinch zoom on a PDF (app.js, styles.css): a cached v81 shell would keep the page-area touch rule that blocks it.
// v83: the bottom bar has a new view behind "Yeni alt çubuk" (index.html, styles.css, app.js, i18n.mjs?v=30 and the files that
// import it) and the reader's top and bottom bars lose their button boxes (styles.css): a cached v82 shell would pair the old
// markup with the new script, or keep the boxed buttons.
// v84: no stale reading marks on a page that is drawn again, and two fingers anywhere in the reader (bars, rail, panels,
// the book's own frame) no longer zoom the window (app.js, read-aloud-sources.mjs, epub-engine.mjs, styles.css): a cached
// v83 shell would keep both.
// v85: the old (default) bottom bar loses its button boxes too, like the top bar (styles.css): a cached v84 stylesheet would keep them.
// v86: an EPUB sticky note shows only on the page it was made on, the jump-to-note badge no longer prints the raw position code,
// the note's resize corner is bigger on a touch screen, and two fingers no longer move the EPUB frame (app.js, epub-engine.mjs,
// styles.css, i18n.mjs?v=31 and the files that import it): a cached v85 shell would keep the old behavior.
// v87: a sticky note looks like a real paper note (folded corner, pin, soft shadow, no divider line or black corner mark),
// two fingers on an EPUB pinch the text size like a PDF page instead of moving the app, and the reader no longer shows the
// extra language row for two-language books (app.js, epub-engine.mjs, index.html, styles.css): a cached v86 shell would keep the old ones.
// v88: iPad EPUB one-finger swipes stay on the v186 touch-action path by default.
// v89: the opt-in ?epubbridge=1 route adds a nonce bridge script under a strict CSP, so chapter
// touches reach the reader on WebKit (app.js, epub-engine.mjs, epub-touch-bridge.js, styles.css):
// a cached v88 shell would keep the parent-listener-only behavior.
// v90: the bridge's touchmove is non-passive so the native pinch is cancelled, and taps carry
// sticky-note placement; a cached v89 shell would keep the native page zoom and miss taps.
// v91: the bridge forwards chapter selection to the highlight bar and suppresses a chapter link
// while sticky-note placement is active; a cached v90 shell would keep both failures.
// v92: PDF finger selections re-check after touchend, and sticky placement prevents the PDF link
// from opening a window; a cached v91 shell would keep both.
// v93: the saved EPUB font size is applied before the first page paints, and a highlight tap can
// recover a selection that WebKit reports late; a cached v92 shell would still jump/reset.
// v94: annotation IDs fall back when crypto.randomUUID is absent on plain-HTTP iPads; a cached v93
// shell would still fail every highlight/note save with "Vurgu kaydedilemedi".
// v95: the iPad-validated EPUB bridge is the default (?epubbridge=0 opts into the old fallback),
// and bridge selection only fires for a recent touch; a cached v94 shell would still require the flag.
// v96: the EPUB bridge CSP is nonce-only (no 'self'), each chapter gets a fresh nonce, frames without
// crypto fall back to the v186 touch path, and bridge messages check event.origin as well as source
// (epub-engine.mjs): a cached v95 shell would keep the over-broad script-src and reusable nonce.
// v97: the library top bar groups Yönetim, Parola and Çıkış under one keyboard-accessible account menu
// and gives the search box the freed width (index.html, app.js, styles.css, i18n.mjs?v=32 and the files
// that import it): a cached v96 shell would keep the three separate links.
// v98: the note settings window is compact, EPUB text defaults to the medium width and the new bottom bar is on by default
// (index.html, styles.css, app.js, reader-appearance.mjs, i18n.mjs?v=33 and the files that import it): a cached v97 shell would keep the old sizes.
// v99: the library shows as many covers per row as fit (library-designs.css) and keeps "Kitap ekle" beside the tabs: a cached v98 shell would keep
// the fixed four/three columns.
// v100: the admin overview numbers are links, filters live in the address, the access-rule wording is plain, the
// usage day is labelled in UTC and loading / unreadable states are told apart (admin-panel.mjs, admin-warnings.mjs, shell.css,
// i18n.mjs?v=34 and the files that import it): a cached v99 shell would keep the old overview.
// v101: a sticky note no longer draws a scrollbar for one line of text at its smallest size (styles.css: less bottom padding,
// thin scrollbar when longer text really overflows): a cached v100 shell would keep the 1 px overflow that triggers the bar.
// v102: admin package 2 - access reasons in plain language, file and collection search, a "Koleksiyon oluştur" button,
// collection status filter and settings tabs in the address, audit log showing administrative changes with names
// (admin-panel.mjs, admin-warnings.mjs, shell.css, i18n.mjs?v=35 and the files that import it): a cached v101 shell would
// keep the always-open create form and the coded diagnosis.
const CACHE = 'akademik-shell-v102';
const SHELL = [
  '/',
  '/styles.css',
  '/library.css',
  '/library.mjs',
  '/library-model.mjs',
  '/library-designs.css',
  '/library-designs.mjs',
  '/library-covers.mjs',
  '/reader-appearance.mjs',
  '/subject-groups.mjs',
  '/design-init.js',
  '/app.js',
  '/i18n.mjs',
  '/citations.mjs',
  '/read-aloud.mjs',
  '/read-aloud-sources.mjs',
  '/pdf-structure.mjs',
  '/ocr-layer.mjs',
  '/search.mjs',
  '/epub-engine.mjs',
  '/epub-touch-bridge.js',
  '/random-id.mjs',
  '/offline.mjs',
  '/downloads.mjs',
  '/book-variants.mjs',
  '/board-clip.mjs',
  '/book-links.mjs',
  '/shell.css',
  '/ui.mjs',
  '/router.mjs',
  '/access-rules.mjs',
  '/admin-panel.mjs',
  '/admin-users.mjs',
  '/documents-page.mjs',
  '/notes-page.mjs',
  '/local-documents.mjs',
  '/local-folders.mjs',
  '/vendor/pdfjs/pdf.mjs',
  '/vendor/pdfjs/pdf.worker.mjs',
  '/vendor/pdfjs/compat.mjs',
  '/vendor/pdfjs/pdf.worker.compat.mjs',
  '/vendor/epubjs/jszip.min.js',
  '/vendor/epubjs/epub.min.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.allSettled(SHELL.map((path) => cache.add(path)));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')
      || url.pathname.startsWith('/seed/') || url.pathname.startsWith('/ocr/')) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        return (await caches.match('/')) || new Response('Çevrimdışı', { status: 503 });
      }
    })());
    return;
  }

  event.respondWith((async () => {
    // Bump CACHE whenever the PDF.js distribution changes so API and worker stay aligned.
    // Only public PDF.js assets use cache-first; authenticated content bypasses this handler.
    if (url.pathname.startsWith('/vendor/pdfjs/')) {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      } catch {
        return new Response('', { status: 504 });
      }
    }
    const networkFirst = /\.(?:js|mjs|css|html)$/.test(url.pathname);
    if (networkFirst) {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE);
          cache.put(request, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(request, { ignoreSearch: true })) || new Response('', { status: 504 });
      }
    }
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(CACHE);
        cache.put(request, response.clone());
      }
      return response;
    } catch {
      return new Response('', { status: 504 });
    }
  })());
});

