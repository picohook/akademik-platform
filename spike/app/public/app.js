import '/vendor/pdfjs/compat.mjs';
import { createLibrary } from '/library.mjs';
import { createDesigns } from '/library-designs.mjs';
import { coverFor } from '/library-covers.mjs';
import { subjectGroup, subjectGroupLabel, subjectGroupKeys } from '/subject-groups.mjs';
import { DEFAULT_TYPOGRAPHY, normalizeTypography, typographyRules, loadTypography, saveTypography, bookmarksExport } from '/reader-appearance.mjs';
import { normalizeBookVariant, bookRequestId, offlineBookKey, groupBookVariants, variantLabel, locationMatchesBook, bookFromLocation, findOfflineVariant } from '/book-variants.mjs';
import { renderPdfLinks, destinationPage, rectForViewport } from '/book-links.mjs';
import { boardQuotePayload } from '/board-clip.mjs';
import * as pdfjsLib from '/vendor/pdfjs/pdf.mjs';
import { buildPdfStructure } from '/pdf-structure.mjs';
import { renderHocrText } from '/ocr-layer.mjs';
import { formatCitation, normalizePdfPageLabels, pdfPageLabel, pdfPageDescription, pdfCitationPage, formatCopiedSelection } from '/citations.mjs';
import { EpubEngine } from '/epub-engine.mjs';
import { initializeLanguage, setLanguage, t, translateDom, getLang, libraryText } from '/i18n.mjs?v=31';
import { fetchDownloadBlob, saveOfflineDownload } from '/downloads.mjs';
import { startRouter, parseRoute } from '/router.mjs';
import { createAdminPanel } from '/admin-panel.mjs';
import { createDocumentsPage } from '/documents-page.mjs';
import { createNotesPage } from '/notes-page.mjs';
import {
  listLocalDocuments, saveLocalDocument, findLocalDocumentByHash, getLocalDocument,
  relinkLocalDocument, deleteLocalDocument, listLocalDocumentNotes, saveLocalDocumentNote,
  deleteLocalDocumentNote, saveLocalDocumentProgress, getLocalDocumentProgress,
  exportLocalData, importLocalData, hashFile,
} from '/local-documents.mjs';
import { RATES, createBrowserSpeech, createReadAloud, detectLanguage, isLocalVoice, readingLanguageKey, usableLangTag, voiceLanguages, voicesFor } from '/read-aloud.mjs';
import { createEpubSource, createPdfSource, dropHighlights, pauseHighlights } from '/read-aloud-sources.mjs';

// A page whose HTML is older than its scripts heals itself once. The HTML names its build in the script URL
// (?v=<sha>); the server says which build is running. If the edge cached the HTML from an earlier release the
// two differ, and the page is fetched again under a unique URL so no cache can answer it.
(async () => {
  try {
    const here = new URL(location.href);
    if (here.searchParams.has('fresh')) {
      here.searchParams.delete('fresh');
      history.replaceState(history.state, '', here.pathname + here.search + here.hash);
    }
    const mine = new URL(import.meta.url).searchParams.get('v');
    if (!mine) return;
    const config = await (await fetch('/api/config', { cache: 'no-store' })).json();
    if (!config.buildSha || config.buildSha === mine) { sessionStorage.removeItem('staleReload'); return; }
    if (sessionStorage.getItem('staleReload')) return;
    sessionStorage.setItem('staleReload', '1');
    const next = new URL(location.href);
    next.searchParams.set('fresh', String(Date.now()));
    location.replace(next.href);
  } catch { /* offline, or storage disabled: carry on with the page as it is */ }
})();

// Sesli oku state (declared up here: goToPage and friends call raNoteNavigation before the block below runs)
let readAloud = null;
let raSelfNavUntil = 0;
// The reader moved to another page while the voice was stopped or paused: the place it keeps is no longer the page on screen.
let raStale = false;
let raWakeLock = null;
let raLastPage = 0;
let raStatusKey = '';
let raPrevStatus = 'idle';
import {
  listOfflineBooks,
  getOfflineBook,
  deleteOfflineBook,
  storageEstimate,
  listLocalAnnotations,
  editLocalAnnotation,
  saveAnnotationWithOperation,
  removeLocalAnnotationWithOperation,
  cacheServerAnnotations,
  syncAnnotationOperations,
  resolveAnnotationConflict,
  subscribeAnnotationChanges,
} from '/offline.mjs';

initializeLanguage();
if ('serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('service worker:', error.message));
}
for (const button of document.querySelectorAll('[data-lang-toggle]')) {
  button.addEventListener('click', () => handleLanguageToggle());
}
import { findWholeWord, findFuzzyWord, foldChars, normalizeSearch } from '/search.mjs?v=1';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.compat.mjs';

function readCookie(name) {
  const prefix = `${name}=`;
  const entry = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return entry ? decodeURIComponent(entry.slice(prefix.length)) : '';
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = [...document.scripts].find((script) => script.src.endsWith(src));
    if (existing) {
      if (existing.dataset.loaded === '1') resolve();
      else {
        existing.addEventListener('load', resolve, { once: true });
        existing.addEventListener('error', reject, { once: true });
      }
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.addEventListener('load', () => {
      script.dataset.loaded = '1';
      resolve();
    }, { once: true });
    script.addEventListener('error', reject, { once: true });
    document.head.appendChild(script);
  });
}

// Double-submit CSRF: the server sets a readable cookie; mutating requests echo it.
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  const method = String(init.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const token = readCookie('akademik_csrf');
    if (token) {
      const headers = new Headers(init.headers || {});
      if (!headers.has('x-csrf-token')) headers.set('x-csrf-token', token);
      init = { ...init, headers };
    }
  }
  return nativeFetch(input, init);
};

const state = {
  books: [],
  filter: 'all',
  query: '',
  user: null,
  book: null,
  pdf: null,
  page: 1,
  numPages: 0,
  pdfPageLabels: null,
  scale: 1,
  fitMode: 'width',
  initialFit: true,
  rotation: 0,
  theme: 'light',
  twoPage: false,
  secondPage: null,
  secondViewport: null,
  scrollMode: false,
  scrollPanes: [],
  scrollObserver: null,
  scrollToken: 0,
  epubEngine: null,
  epubMode: false,
  epubProgress: null,
  epubFontSize: 100,
  typography: { ...DEFAULT_TYPOGRAPHY },
  epubSelection: null,
  activeBookmarkId: null,
  activeAnnotationId: null,
  bookmarkJump: false,
  stickyPlacement: false,
  stickyHidden: false,
  stickyDraft: null,
  stickyEditing: null,
  stickyLastDeleted: null,
  stickyUndoTimer: null,
  stickyReturnFocus: null,
  epubFrameObserver: null,
  offlineMode: false,
  offlineLibrary: false,
  offlineBlob: null,
  localDocument: null,
  localDocsEnabled: false,
  localDocsManagingOnly: false,
  translationEnabled: false,
  translationSelection: null,
  translationBusy: false,
  annotationSyncing: false,
  viewport: null,
  annotations: [],
  noteQuery: '',
  noteColor: 'all',
  outline: [],
  pageText: new Map(),
  searchRun: 0,
  activeQuery: '',
  activeMatchType: '',
  searchHits: [],
  searchIndex: -1,
  searchQuery: '',
  highlightColor: 'yellow',
  perf: null,
  ocrCache: new Map(),
  ocrManifest: new Map(),
  renderTask: null,
  secondRenderTask: null,
  pending: null,
  readerReturnFocus: null,
};

const $ = (id) => document.getElementById(id);
const grid = $('grid');
const empty = $('empty');
const filters = $('filters');
const count = $('count');
const search = $('search');
const mode = $('mode');
const brandName = $('brandName');
const brandTag = $('brandTag');
const loginBrand = $('loginBrand');
const footerBrand = $('footerBrand');
const footerYear = $('footerYear');
const footerVersion = $('footerVersion');
const footerEnvironment = $('footerEnvironment');
const footerBuildDate = $('footerBuildDate');
const footerSupport = $('footerSupport');
const loginScreen = $('loginScreen');
const loginForm = $('loginForm');
const loginEmail = $('loginEmail');
const loginPassword = $('loginPassword');
const loginError = $('loginError');
const userChip = $('userChip');
const logoutBtn = $('logoutBtn');
const passwordBtn = $('passwordBtn');
const passwordModal = $('passwordModal');
const passwordForm = $('passwordForm');
const passwordCurrent = $('passwordCurrent');
const passwordNew = $('passwordNew');
const passwordError = $('passwordError');

const reader = $('reader');
const pageArea = document.querySelector('.page-area');
const epubView = $('epubView');
const canvas = $('canvas');
const canvas2 = $('canvas2');
const pageLoading = $('pageLoading');
const pageWrap = $('pageWrap');
const pageWrap2 = $('pageWrap2');
const textLayerEl = $('textLayer');
const textLayer2 = $('textLayer2');
const highlightsEl = $('highlights');
const highlights2 = $('highlights2');
const scrollPages = $('scrollPages');
const pageLabel = $('pageLabel');
const readerTitle = $('readerTitle');
const readerMeta = $('readerMeta');

// The heading says which source is actually open; the format is not translated.
function readerHeading(book, format = book?.format) {
  const suffix = String(format || '').toLowerCase() === 'epub' ? 'EPUB' : format ? String(format).toUpperCase() : '';
  return suffix ? `${book?.title || ''} · ${suffix}` : String(book?.title || '');
}
const variantSelections = new Map();
const zoomLabel = $('zoomLabel');
const noteCount = $('noteCount');
const notesList = $('notesList');
const notesEmpty = $('notesEmpty');
const notesPanel = $('notesPanel');
const stickyLayer = $('stickyLayer');
const stickyAddBtn = $('stickyAddBtn');
const stickyToggleBtn = $('stickyToggleBtn');
const stickyEditorBackdrop = $('stickyEditorBackdrop');
const stickyText = $('stickyText');
const stickyColors = $('stickyColors');
const stickyPinned = $('stickyPinned');
const stickyTranslucent = $('stickyTranslucent');
const stickyMeta = $('stickyMeta');
const stickyError = $('stickyError');
const stickyDelete = $('stickyDelete');
const stickySave = $('stickySave');
const stickyUndoBar = $('stickyUndoBar');
const stickyUndoBtn = $('stickyUndoBtn');
const noteFilter = $('noteFilter');
const noteColorFilter = $('noteColorFilter');
const exportMd = $('exportMd');
const exportJson = $('exportJson');
const tocPanel = $('tocPanel');
const tocList = $('tocList');
const tocEmpty = $('tocEmpty');
const tocFilter = $('tocFilter');
const pageInput = $('pageInput');
const pageTotal = $('pageTotal');
const fitToggle = $('fitToggle');
const themeBtn = $('themeBtn');
const spreadBtn = $('spreadBtn');
const scrollBtn = $('scrollBtn');
const bookmarkBtn = $('bookmarkBtn');
const downloadBtn = $('downloadBtn');
const tabToc = $('tabToc');
const tabSearch = $('tabSearch');
const tabPages = $('tabPages');
const tocView = $('tocView');
const searchView = $('searchView');
const pagesView = $('pagesView');
const thumbGrid = $('thumbGrid');
const bookSearch = $('bookSearch');
const searchStatus = $('searchStatus');
const searchResults = $('searchResults');
const searchEmpty = $('searchEmpty');
const searchPrev = $('searchPrev');
const searchNext = $('searchNext');
const searchPosition = $('searchPosition');
const searchWhole = $('searchWhole');
const searchFuzzy = $('searchFuzzy');
const hlBar = $('hlBar');
const hlColors = $('hlColors');
const hlNote = $('hlNote');
const hlComposer = $('hlComposer');
const hlAddNote = $('hlAddNote');
const hlSticky = $('hlSticky');
const hlColorToggle = $('hlColorToggle');
const hlExpandQuote = $('hlExpandQuote');
// Note drafts live for the session, keyed by the passage, so coming back to the same selection finds the text.
const noteDrafts = new Map();
let selectionSaving = false;
const hlCopy = $('hlCopy');
const hlCopyCite = $('hlCopyCite');
const hlBoard = $('hlBoard');
const hlExplain = $('hlExplain');
const hlSummarize = $('hlSummarize');
const hlTranslate = $('hlTranslate');
const translationModal = $('translationModal');
const translationSource = $('translationSource');
const translationSourceLang = $('translationSourceLang');
const translationTargetLang = $('translationTargetLang');
const translationLanguageHint = $('translationLanguageHint');
const translationContextWarning = $('translationContextWarning');
const translationConsent = $('translationConsent');
const translationConsentCheck = $('translationConsentCheck');
const translationStatus = $('translationStatus');
const translationResultWrap = $('translationResultWrap');
const translationResult = $('translationResult');
const translationSubmit = $('translationSubmit');
const aiPanel = $('aiPanel');
const aiPanelTitle = $('aiPanelTitle');
const aiPanelText = $('aiPanelText');
const toastEl = $('toast');
const readerStatus = $('readerStatus');
const messagesModal = $('messagesModal');
const messagesList = $('messagesList');
let messageHistory = [];
let messagesParent = null;
let readerStatusTimer;
let readerConflictSignature = '';
const perfPanel = $('perfPanel');
const perfBody = $('perfBody');

const editModal = $('editModal');
const editForm = $('editForm');
const editId = $('editId');
const editTitle = $('editTitle');
const editSubtitle = $('editSubtitle');
const editLanguage = $('editLanguage');
const editYear = $('editYear');
const editPublisher = $('editPublisher');
const editSubjects = $('editSubjects');
const editCover = $('editCover');
const editCoverRemove = $('editCoverRemove');
const editAuthors = $('editAuthors');
const editAllowCopy = $('editAllowCopy');
const editAllowDownload = $('editAllowDownload');
const editAllowPrint = $('editAllowPrint');
const editWatermark = $('editWatermark');
const deleteBookBtn = $('deleteBook');
const offlineModal = $('offlineModal');
const offlineList = $('offlineList');
const offlineStorage = $('offlineStorage');

const uploadModal = $('uploadModal');
const uploadForm = $('uploadForm');
const uploadFile = $('uploadFile');
const uploadTitle = $('uploadTitle');
const uploadSubtitle = $('uploadSubtitle');
const uploadLanguage = $('uploadLanguage');
const uploadYear = $('uploadYear');
const uploadPublisher = $('uploadPublisher');
const uploadSubjects = $('uploadSubjects');
const uploadAuthors = $('uploadAuthors');
const uploadSubmitButton = $('submitUpload');

const citeModal = $('citeModal');
const citeStyle = $('citeStyle');
const citePage = $('citePage');
const citeOutput = $('citeOutput');
const citeWarning = $('citeWarning');

function resetReaderStatus() {
  clearTimeout(readerStatusTimer);
  readerConflictSignature = '';
  if (readerStatus) readerStatus.textContent = '';
}

function announceReaderStatus(message) {
  if (!readerStatus || reader.hidden) return;
  clearTimeout(readerStatusTimer);
  readerStatus.textContent = '';
  const assetId = state.book?.asset_id;
  const ownerId = annotationOwnerId();
  readerStatusTimer = setTimeout(() => {
    if (!reader.hidden && state.book?.asset_id === assetId && annotationOwnerId() === ownerId) {
      readerStatus.textContent = t(message);
    }
  }, 120);
}

function announceReaderConflicts() {
  if (reader.hidden) return;
  const conflicts = state.annotations.filter(item => item.conflict);
  const signature = JSON.stringify(conflicts.map(item => [item.id, item.conflict.reason, item.conflict.current?.version || null]).sort());
  if (signature === readerConflictSignature) return;
  readerConflictSignature = signature;
  if (!conflicts.length) return;
  announceReaderStatus(conflicts.some(item => item.conflict.reason === 'operation_expired')
    ? 'Bu işlemin sunucu kaydı saklama süresi doldu; taslak korunuyor, yeni not olarak kaydedebilirsiniz'
    : 'Notta çakışma var; iki sürüm de korundu');
}

function toast(message) {
  // The visible toast is outside the modal and is hidden between messages.
  // Reader announcements use a persistent region inside the active dialog.
  const inReader = !reader.hidden && Boolean(readerStatus);
  toastEl.setAttribute('aria-hidden', inReader ? 'true' : 'false');
  toastEl.textContent = t(message);
  messageHistory.push({ text: toastEl.textContent, at: new Date().toISOString() });
  if (messageHistory.length > 200) messageHistory.shift();
  toastEl.hidden = false;
  if (inReader) announceReaderStatus(message);
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { toastEl.hidden = true; }, 2600);
}

function renderMessageHistory() {
  messagesList.replaceChildren();
  for (const message of [...messageHistory].reverse()) {
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.dateTime = message.at;
    time.textContent = new Date(message.at).toLocaleTimeString(getLang() === 'en' ? 'en-GB' : 'tr-TR', { hour: '2-digit', minute: '2-digit' });
    const text = document.createElement('p');
    text.textContent = message.text;
    item.append(time, text);
    messagesList.append(item);
  }
  $('messagesEmpty').hidden = Boolean(messageHistory.length);
  $('clearMessages').disabled = !messageHistory.length;
}

function openMessages() {
  if (!messagesModal.hidden) return;
  const parent = [...document.querySelectorAll('.modal')].find(modal => modal !== messagesModal && !modal.hidden);
  if (parent) {
    messagesParent = { modal: parent, returnFocus: modalReturnFocus, active: document.activeElement };
    parent.hidden = true;
  }
  renderMessageHistory();
  openModal(messagesModal, $('closeMessages'));
}

function closeMessages() {
  closeModal(messagesModal);
  if (messagesParent) {
    const parent = messagesParent;
    messagesParent = null;
    parent.modal.hidden = false;
    modalReturnFocus = parent.returnFocus;
    setAppInert(true);
    reader.inert = !reader.hidden;
    loginScreen.inert = !loginScreen.hidden;
    if (parent.active?.isConnected) parent.active.focus();
  }
}

function clearMessageHistory() {
  // An account/auth change must not restore an old account's suspended form.
  messagesParent = null;
  messageHistory = [];
  renderMessageHistory();
  if (!messagesModal.hidden) closeMessages();
}

function hue(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) % 360;
  return hash;
}

async function openCardBook(book) {
  if (state.offlineMode || state.offlineLibrary) {
    const stored = await findOfflineVariant(book, getOfflineBook);
    if (stored) {
      if (stored.book.format === 'epub') await openEpubBook(stored.book, { offlineBlob: stored.blob });
      else await openBook(stored.book, { offlineBlob: stored.blob });
      return;
    }
    toast(t('Bu sürüm çevrimdışı kaydedilmemiş'));
    return;
  }
  await openBook(book);
}

function makeVariantPicker(variants, selected, onChange, loading = false) {
  const label = document.createElement('label');
  label.className = 'variant-picker';
  const caption = document.createElement('span');
  caption.textContent = t('Dil / Biçim / Baskı');
  const select = document.createElement('select');
  select.className = 'variant-select';
  select.setAttribute('aria-label', t('Dil / Biçim / Baskı'));
  select.disabled = loading;
  for (const book of variants) {
    const option = document.createElement('option');
    option.value = bookRequestId(book);
    option.textContent = variantLabel(book, getLang());
    option.selected = option.value === bookRequestId(selected);
    select.appendChild(option);
  }
  label.append(caption, select);
  label.addEventListener('click', event => event.stopPropagation());
  select.addEventListener('change', async () => {
    const next = variants.find(book => bookRequestId(book) === select.value);
    if (!next || select.value === bookRequestId(selected)) return;
    select.disabled = true;
    try { await onChange(next); }
    catch (error) { console.error(error); toast(t('Sürüm açılamadı')); }
    finally { select.value = bookRequestId(selected); select.disabled = false; }
  });
  return label;
}

async function loadOfflineProgress(book) {
  if (state.localDocument?.id) return getLocalDocumentProgress(state.localDocument.id, localOwnerId());
  let saved = localStorage.getItem(`offlineProgress:${offlineBookKey(book)}`);
  if (saved === null) {
    const legacy = await getOfflineBook(book.id);
    if (legacy?.book?.asset_id === book.asset_id) saved = localStorage.getItem(`offlineProgress:${book.id}`);
  }
  return JSON.parse(saved || 'null');
}

const library = createLibrary({ state, renderBooks, makeCard, t, toast, libraryText });
// The three designs and the sidebar around the catalogue. Cosmetic only: it holds no catalogue state.
const designs = createDesigns({ library, openShortcuts: () => showShortcuts(), isOffline: () => state.offlineLibrary });

function makeCard(book, variants = [book]) {
  const card = document.createElement('div');
  card.className = 'card';
  card.addEventListener('click', () => { openCardBook(book).catch((error) => console.error(error)); });

  const cover = document.createElement('div');
  cover.className = 'cover';
  const h = hue(book.title || 'x');
  cover.style.background = `linear-gradient(145deg, hsl(${h} 36% 26%), hsl(${(h + 38) % 360} 42% 16%))`;

  const kicker = document.createElement('span');
  kicker.className = 'kicker';
  // the label is in the interface language, so it is upper-cased in that language: Turkish "Diş" -> DİŞ (İ), English "Machine" -> MACHINE (I)
  const groupKey = subjectGroup(book);
  kicker.lang = getLang() === 'en' ? 'en' : 'tr';
  kicker.textContent = (groupKey === 'other' ? (kicker.lang === 'en' ? 'Academic' : 'Akademik') : subjectGroupLabel(groupKey, kicker.lang)).toLocaleUpperCase(kicker.lang);
  cover.appendChild(kicker);

  const initial = document.createElement('span');
  initial.className = 'initial';
  initial.textContent = (book.title || 'A').trim().charAt(0).toLocaleUpperCase('tr');
  cover.appendChild(initial);

  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = book.title;
  cover.appendChild(title);

  const author = document.createElement('div');
  author.className = 'author';
  author.textContent = book.publisher || '';
  cover.appendChild(author);

  const meta = document.createElement('div');
  meta.className = 'card-meta';
  const art = coverFor(book);
  const addLine = (className, text, lang) => {
    if (!text) return null;
    const line = document.createElement('p');
    line.className = className;
    if (lang) line.lang = lang;
    line.textContent = text;
    meta.appendChild(line);
    return line;
  };
  // subject, title, author, then publisher / year / language: the catalogue card carries the cataloguing facts and nothing else
  addLine('card-subject', groupKey === 'other' ? '' : subjectGroupLabel(groupKey, getLang()).toLocaleUpperCase(getLang() === 'en' ? 'en' : 'tr'), getLang() === 'en' ? 'en' : 'tr');
  // a typographic cover already prints the title, so the line below it carries the subtitle; a real cover image does not
  addLine('card-title', art ? book.title : (book.subtitle || book.title));
  addLine('card-author', authorNames(book).join('; '));
  addLine('card-sub', [book.publisher, book.publication_year, book.language ? book.language.toUpperCase() : ''].filter(Boolean).join(' · '));

  if (variants.length > 1) {
    meta.appendChild(makeVariantPicker(variants, book, async (selected) => {
      variantSelections.set(book.id, bookRequestId(selected));
      const replacement = makeCard(selected, variants);
      card.replaceWith(replacement);
      replacement.querySelector('.variant-select')?.focus();
    }));
  }

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  meta.appendChild(actions);
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'open-btn';
  open.textContent = t('Oku');
  open.setAttribute('aria-label', t(`${book.title} kitabını oku`));
  open.addEventListener('click', (event) => {
    event.stopPropagation();
    openCardBook(book).catch((error) => console.error(error));
  });
  actions.appendChild(open);
  const formatTag = document.createElement('span');
  formatTag.className = 'format-tag';
  formatTag.textContent = String(book.format || 'pdf').toUpperCase();
  actions.appendChild(formatTag);

  if (book.allow_download !== false) {
    const offline = document.createElement('button');
    offline.type = 'button';
    offline.className = 'edit-btn offline-card-btn';
    offline.textContent = '↓';
    offline.title = t('Çevrimdışı indir');
    offline.setAttribute('aria-label', t('Çevrimdışı indir'));
    offline.addEventListener('click', (event) => {
      event.stopPropagation();
      handleOfflineDownload(book).catch((error) => {
        console.error(error);
        const detail = error.name === 'QuotaExceededError'
          ? t('Depolama alanı yetersiz')
          : error.message === 'Failed to fetch'
            ? t('İnternet bağlantısı yok')
            : error.message;
        toast(`${t('Çevrimdışı kaydedilemedi')}: ${detail}`);
      });
    });
    actions.appendChild(offline);
  }

  if (canEditBook(book)) {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'edit-btn';
    edit.textContent = 'Düzenle';
    edit.addEventListener('click', (event) => {
      event.stopPropagation();
      openEdit(book);
    });
    actions.appendChild(edit);
  }

  if (art) {
    // a real cover: shown whole (never cropped), in its own proportions; the typographic text stays for search and screen readers
    cover.classList.add('has-image');
    cover.style.aspectRatio = String(art.ratio);
    const img = document.createElement('img');
    img.className = 'cover-img';
    img.src = art.src;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    cover.prepend(img);
    if (art.note) {
      const note = document.createElement('span');
      note.className = 'cover-note';
      note.lang = getLang() === 'en' ? 'en' : 'tr';
      note.textContent = art.note[getLang() === 'en' ? 1 : 0];
      cover.appendChild(note);
    }
  }
  // the stage is the shelf behind the book; library-designs.css gives it the page edge and spine
  const stage = document.createElement('div');
  stage.className = 'lr-stage';
  stage.appendChild(cover);
  card.appendChild(stage);
  card.appendChild(meta);
  library.decorateCard(card, book);
  return card;
}

function renderBooks() {
  grid.replaceChildren();
  const visible = state.books.filter((book) => {
    if (state.filter === 'all') return true;
    return subjectGroup(book) === state.filter;
  });
  const groups = library.order(groupBookVariants(library.visible(visible), getLang(), variantSelections));
  groups.forEach(({ book, variants }) => grid.appendChild(makeCard(book, variants)));
  count.textContent = `${groups.length} başlık`;
  empty.hidden = groups.length !== 0;
  translateDom(grid);
  translateDom(count);
  designs.sync();
}

function authorsToText(authors) {
  return (authors || []).map((author) => {
    if (author && typeof author === 'object') {
      return author.family ? `${author.family}${author.given ? `, ${author.given}` : ''}` : '';
    }
    return String(author || '');
  }).filter(Boolean).join('; ');
}

let modalReturnFocus = null;

function openModal(modal, focusElement) {
  modalReturnFocus = document.activeElement;
  modal.hidden = false;
  pauseHighlights(true);
  setAppInert(true);
  reader.inert = !reader.hidden;
  loginScreen.inert = !loginScreen.hidden;
  setTimeout(() => focusElement?.focus(), 0);
}

function closeModal(modal) {
  modal.hidden = true;
  if (!messagesModal.hidden && messagesParent?.modal === modal) {
    // A background save may finish while its notification history is open.
    // Keep that history active, then return to the completed form's opener.
    modalReturnFocus = messagesParent.returnFocus;
    messagesParent = null;
    return;
  }
  reader.inert = false;
  loginScreen.inert = false;
  setAppInert(!loginScreen.hidden || !reader.hidden);
  pauseHighlights(false);
  const previous = modalReturnFocus;
  modalReturnFocus = null;
  if (previous && previous.isConnected) previous.focus();
}

function trapModalFocus(event) {
  if (event.key !== 'Tab') return false;
  const modal = [...document.querySelectorAll('.modal')].find((item) => !item.hidden);
  if (!modal) return false;
  const focusable = [...modal.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
  )].filter((element) => element.offsetParent !== null);
  if (!focusable.length) {
    event.preventDefault();
    return true;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
  return true;
}

function trapReaderFocus(event) {
  if (event.key !== 'Tab' || reader.hidden) return false;
  const focusable = [reader, ...(!hlBar.hidden && !reader.contains(hlBar) ? [hlBar] : [])].flatMap((root) => [...root.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], iframe, [tabindex]:not([tabindex="-1"])',
  )]).filter((element) => element.offsetParent !== null && !element.closest('[inert]'));
  if (!focusable.length) return false;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

async function handleOfflineDownload(book) {
  if (book.allow_download === false) {
    toast(t('Bu kitapta indirme kapalı'));
    return;
  }
  toast(t('Çevrimdışı kaydediliyor…'));
  try {
    await saveOfflineDownload(book);
  } catch (error) {
    if (error.status === 429) {
      toast(t(`Çok fazla indirme isteği; ${error.retryAfter} saniye sonra tekrar deneyin.`));
      return;
    }
    if (error.code === 'DOWNLOAD_TOO_LARGE') {
      toast(t('Dosya 300 MB sınırını aşıyor; çevrimdışı kaydedilemez'));
      return;
    }
    if (error.code === 'OFFLINE_QUOTA') {
      toast(t('Çevrimdışı alan yetersiz'));
      return;
    }
    // 409 means the server holds a file it will not stamp (e.g. malformed XHTML).
    // It is a permanent data defect, so retrying never helps: say so plainly.
    if (error.status === 409) {
      toast(t('Bu kitap şu an çevrimdışı indirilemiyor; kütüphaneye bildirildi'));
      return;
    }
    throw error;
  }
  toast(t('Çevrimdışı kaydedildi'));
  if (!offlineModal.hidden) await renderOfflineModal();
}

function offlineSize(bytes) {
  if (!bytes) return '—';
  return bytes > 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.round(bytes / 1024)} KB`;
}

async function renderOfflineModal() {
  const entries = await listOfflineBooks();
  offlineList.replaceChildren();
  if (!entries.length) {
    offlineList.textContent = t('Çevrimdışı kitap yok.');
  }
  entries.forEach((entry) => {
    const row = document.createElement('div');
    row.className = 'grant-row';
    const label = document.createElement('span');
    label.textContent = `${entry.book.title} · ${String(entry.book.format || 'pdf').toUpperCase()} · ${offlineSize(entry.size)}`;
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'mini-btn';
    open.textContent = t('Aç');
    open.addEventListener('click', async () => {
      const stored = await getOfflineBook(entry.id);
      if (!stored) return;
      closeModal(offlineModal);
      state.offlineMode = true;
      if (stored.book.format === 'epub') await openEpubBook(stored.book, { offlineBlob: stored.blob });
      else await openBook(stored.book, { offlineBlob: stored.blob });
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'mini-btn';
    remove.textContent = 'Sil';
    remove.addEventListener('click', async () => {
      if (!window.confirm(t('Çevrimdışı kopya silinsin mi?'))) return;
      await deleteOfflineBook(entry.id);
      await renderOfflineModal();
    });
    row.append(label, open, remove);
    offlineList.appendChild(row);
  });
  const estimate = await storageEstimate();
  offlineStorage.textContent = estimate
    ? `${t('Kullanılan')}: ${offlineSize(estimate.usage)} / ${offlineSize(estimate.quota)}`
    : '';
}

async function openOfflineModal() {
  await renderOfflineModal();
  openModal(offlineModal, $('closeOffline'));
}

function closeOffline() {
  closeModal(offlineModal);
}


function openEdit(book) {
  editId.value = book.id;
  editTitle.value = book.title || '';
  editSubtitle.value = book.subtitle || '';
  editLanguage.value = book.language === 'en' ? 'en' : 'tr';
  editYear.value = book.publication_year || '';
  editPublisher.value = book.publisher || '';
  editSubjects.value = (book.subjects || []).join('; ');
  editAuthors.value = authorsToText(book.metadata?.authors);
  editAllowCopy.checked = book.allow_copy !== false;
  editAllowDownload.checked = book.allow_download !== false;
  editAllowPrint.checked = book.allow_print !== false;
  editWatermark.checked = book.watermark !== false;
  editCover.value = '';
  editCoverRemove.checked = false;
  $('editCoverRemoveRow').hidden = !book.metadata?.cover;
  deleteBookBtn.hidden = !['upload', 'ingest'].includes(book.source_system);
  openModal(editModal, editTitle);
}

function closeEdit() {
  closeModal(editModal);
}

function openCite() {
  if (!state.book) return;
  citeStyle.value = 'apa';
  citePage.value = state.epubMode ? '' : pdfCitationPage(state.pdfPageLabels, state.page, getLang());
  const hint = $('citePageHint');
  hint.hidden = state.epubMode;
  hint.textContent = state.epubMode ? '' : pdfPageText(state.page) + ' · ' + t(pdfPageLabel(state.pdfPageLabels, state.page)
    ? 'PDF sayfa etiketi kullanıldı; basılı nüshayla doğrulayın.'
    : 'Basılı sayfa eşlemesi yok; PDF sıra numarası kullanıldı.');
  renderCitation();
  openModal(citeModal, citeStyle);
}

function closeCite() {
  closeModal(citeModal);
}

function renderCitation() {
  if (!state.book) return;
  const { text, warnings } = formatCitation(state.book, citeStyle.value, citePage.value);
  citeOutput.textContent = text;
  citeWarning.hidden = warnings.length === 0;
  citeWarning.textContent = warnings.map((warning) => t(warning)).join(' ');
}

async function writeClipboard(text) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const active = document.activeElement;
    const area = document.createElement('textarea');
    area.value = text;
    area.readOnly = true;
    area.style.cssText = 'position:fixed;left:-10000px;top:0';
    document.body.appendChild(area);
    const copyExactText = (event) => {
      if (!event.clipboardData) return;
      event.clipboardData.setData('text/plain', text);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    document.addEventListener('copy', copyExactText, true);
    try {
      area.focus();
      area.select();
      if (!document.execCommand('copy')) throw new Error('copy failed');
    } finally {
      document.removeEventListener('copy', copyExactText, true);
      area.remove();
      active?.focus({ preventScroll: true });
    }
  }
}

async function copyCitation() {
  try {
    await writeClipboard(citeOutput.textContent || '');
    toast('Atıf kopyalandı');
  } catch {
    toast('Kopyalanamadı; metni seçip kopyalayın.');
  }
}

function updateCopyControls() {
  const blocked = state.book?.allow_copy === false;
  const local = Boolean(state.localDocument);
  hlQuote.setAttribute('aria-label', t('Seçilen metin'));
  for (const button of [hlCopy, hlCopyCite]) {
    button.disabled = blocked;
    button.title = blocked ? t('Bu kitapta kopyalama kapalı') : t(button.dataset.hint || button.textContent.trim());
  }
  hlBoard.hidden = local || !state.boardInbox;
  hlBoard.disabled = blocked || state.boardBusy === true;
  hlBoard.title = blocked ? t('Bu kitapta kopyalama kapalı') : t("Araştırma Panosu'nun gelen kutusuna gönder");
  for (const button of [hlExplain, hlSummarize]) {
    button.hidden = local || !state.aiSelection;
    button.disabled = blocked || state.aiBusy;
    button.title = blocked ? t('Bu kitapta kopyalama kapalı') : t(button.dataset.hint || button.textContent.trim());
  }
  hlTranslate.hidden = !state.translationEnabled;
  hlTranslate.disabled = state.translationBusy;
  hlTranslate.title = t('Seçili metni çevir');
}

const AI_MESSAGES = {
  selection_too_short: 'Açıklamak için en az bir cümle seçin.',
  selection_too_long: 'Seçim çok uzun; daha kısa bir bölüm seçin.',
  not_available_for_book: 'Bu özellik yalnızca açık erişimli kitaplarda kullanılabilir.',
  rate_limited: 'Çok hızlı istek gönderdiniz; biraz bekleyin.',
  busy: 'Önceki istek sürüyor; bitmesini bekleyin.',
  daily_user_limit: 'Bugünkü yapay zekâ hakkınız doldu. Yarın tekrar deneyin.',
  daily_budget_exhausted: 'Yapay zekâ özelliği bugün için kullanım sınırına ulaştı. Yarın tekrar deneyin.',
  ai_disabled: 'Yapay zekâ özelliği şu anda kullanılamıyor.',
  provider_error: 'Yapay zekâ yanıt veremedi. Biraz sonra tekrar deneyin.',
  provider_timeout: 'Yapay zekâ zamanında yanıt vermedi. Biraz sonra tekrar deneyin.',
};

function closeAiPanel() {
  state.aiSeq = (state.aiSeq || 0) + 1; // a late answer must not reopen it
  aiPanel.hidden = true;
}

async function askAi(mode) {
  if (!state.book || state.localDocument || !state.aiSelection || state.aiBusy) return;
  if (state.book.allow_copy === false) { toast('Bu kitapta kopyalama kapalı'); return; }
  const selected = state.epubMode ? state.epubSelection : state.pending;
  const text = String(selected?.text || '').trim();
  if (!text) { toast('Önce metin seçin'); return; }
  const seq = (state.aiSeq = (state.aiSeq || 0) + 1);
  state.aiBusy = true;
  updateCopyControls();
  aiPanelTitle.textContent = t(mode === 'summarize' ? 'Özet' : 'Açıklama');
  aiPanelText.textContent = t('Yanıt hazırlanıyor…');
  aiPanel.hidden = false;
  try {
    const response = await fetch('/api/ai/selection', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bookId: state.book.id, mode, lang: getLang(), text }),
    });
    const payload = await response.json().catch(() => ({}));
    if (seq !== state.aiSeq) return;
    // textContent, never innerHTML: the answer is model output about untrusted text.
    aiPanelText.textContent = response.ok && payload.answer
      ? payload.answer
      : t(AI_MESSAGES[payload.error] || 'Yapay zekâ yanıt veremedi. Biraz sonra tekrar deneyin.');
  } catch {
    if (seq === state.aiSeq) aiPanelText.textContent = t(AI_MESSAGES.provider_error);
  } finally {
    state.aiBusy = false;
    updateCopyControls();
  }
}

// ---- Translation of a selected passage -------------------------------------
// The request is made only when the reader presses Çevir. The source text is
// shown in the panel; a local document additionally requires an explicit
// transfer consent. The document text, notes and reading position are untouched.
const TRANSLATION_MESSAGES = {
  translation_disabled: 'Çeviri şu anda kullanılamıyor.',
  selection_too_long: 'Seçim çok uzun; daha kısa bir bölüm seçin.',
  unsupported_language: 'Bu dil çifti desteklenmiyor.',
  rate_limited: 'Çok hızlı istek gönderdiniz; biraz bekleyin.',
  busy: 'Önceki çeviri sürüyor; bitmesini bekleyin.',
  daily_user_limit: 'Bugünkü çeviri hakkınız doldu. Yarın tekrar deneyin.',
  attempt_user_limit: 'Bugünkü çeviri deneme hakkınız doldu. Yarın tekrar deneyin.',
  daily_budget_exhausted: 'Çeviri özelliği bugün için kullanım sınırına ulaştı.',
  attempt_global_limit: 'Çeviri özelliği bugün için deneme sınırına ulaştı.',
  provider_error: 'Çeviri servisi yanıt veremedi. Biraz sonra tekrar deneyin.',
  provider_timeout: 'Çeviri servisi zamanında yanıt vermedi. Biraz sonra tekrar deneyin.',
  provider_truncated: 'Çeviri yanıtı tamamlanmadı; yeniden deneyin.',
  translation_unavailable: 'Çeviri şu anda kullanılamıyor.',
  consent_required: 'Yerel belge için aktarım onayı gerekiyor.',
  language_required: 'Kaynak ve hedef dili seçin; aynı dil olamaz.',
};

function documentSourceLang() {
  const raw = String(state.book?.language || state.localDocument?.language || getLang() || 'tr').toLowerCase().split('-')[0];
  return raw === 'en' ? 'en' : 'tr';
}

function translationLanguagesValid() {
  const source = translationSourceLang?.value;
  const target = translationTargetLang?.value;
  return (source === 'tr' || source === 'en') && (target === 'tr' || target === 'en') && source !== target;
}

function updateTranslationLanguageState() {
  const valid = translationLanguagesValid();
  const local = Boolean(state.localDocument);
  if (translationLanguageHint) {
    translationLanguageHint.hidden = valid;
    translationLanguageHint.textContent = valid ? '' : t(TRANSLATION_MESSAGES.language_required);
  }
  if (translationSubmit) {
    translationSubmit.disabled = state.translationBusy || !valid || (local && !translationConsentCheck.checked);
  }
  return valid;
}

// Translation language pair only: this is deliberately independent of the UI language.
// A source pick sets the opposite target; a target pick sets the opposite source. Changing
// the pair invalidates the previous result, any in-flight request and local consent. It does
// not submit anything by itself.
function onTranslationLanguageChange(changed) {
  if (changed === 'source') {
    const source = translationSourceLang.value;
    translationTargetLang.value = source === 'tr' ? 'en' : source === 'en' ? 'tr' : '';
  } else {
    const target = translationTargetLang.value;
    translationSourceLang.value = target === 'tr' ? 'en' : target === 'en' ? 'tr' : '';
  }
  state.translationSeq = (state.translationSeq || 0) + 1;
  state.translationAbort?.abort();
  state.translationAbort = null;
  state.translationBusy = false;
  translationConsentCheck.checked = false;
  translationStatus.textContent = '';
  translationResult.textContent = '';
  translationResultWrap.hidden = true;
  updateTranslationLanguageState();
}

function resetTranslationPanel({ close = false } = {}) {
  state.translationSeq = (state.translationSeq || 0) + 1;
  state.translationAbort?.abort();
  state.translationAbort = null;
  state.translationBusy = false;
  state.translationSelection = null;
  if (translationSubmit) translationSubmit.disabled = false;
  if (translationLanguageHint) {
    translationLanguageHint.hidden = true;
    translationLanguageHint.textContent = '';
  }
  if (close && translationModal && !translationModal.hidden) closeModal(translationModal);
}

function openTranslationPanel() {
  if (!state.translationEnabled) return;
  const selected = state.epubMode ? state.epubSelection : state.pending;
  const text = String(selected?.text || '').trim();
  if (!text) { toast('Önce metin seçin'); return; }
  resetTranslationPanel();
  state.translationSelection = { text };
  const source = documentSourceLang();
  translationSource.value = text;
  translationSourceLang.value = source;
  translationTargetLang.value = source === 'tr' ? 'en' : 'tr';
  translationContextWarning.hidden = text.split(/\s+/).filter(Boolean).length !== 1;
  const local = Boolean(state.localDocument);
  translationConsent.hidden = !local;
  translationConsentCheck.checked = false;
  translationStatus.textContent = '';
  translationResult.textContent = '';
  translationResultWrap.hidden = true;
  updateTranslationLanguageState();
  openModal(translationModal, translationSubmit);
}

async function submitTranslation() {
  if (!state.translationSelection || state.translationBusy) return;
  if (!translationLanguagesValid()) {
    updateTranslationLanguageState();
    return;
  }
  if (state.localDocument && !translationConsentCheck.checked) {
    translationStatus.textContent = t(TRANSLATION_MESSAGES.consent_required);
    updateTranslationLanguageState();
    return;
  }
  const seq = (state.translationSeq = (state.translationSeq || 0) + 1);
  const selectedText = state.translationSelection.text;
  const controller = new AbortController();
  state.translationAbort = controller;
  state.translationBusy = true;
  translationSubmit.disabled = true;
  translationStatus.textContent = t('Çeviri hazırlanıyor…');
  translationResultWrap.hidden = true;
  try {
    const response = await fetch('/api/translation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: selectedText,
        sourceLang: translationSourceLang.value,
        targetLang: translationTargetLang.value,
      }),
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (seq !== state.translationSeq || translationModal.hidden
        || state.translationSelection?.text !== selectedText) return;
    if (!response.ok || typeof payload.translation !== 'string') {
      translationStatus.textContent = t(TRANSLATION_MESSAGES[payload.error] || 'Çeviri yapılamadı.');
      return;
    }
    translationStatus.textContent = '';
    translationResult.textContent = payload.translation;
    translationResultWrap.hidden = false;
  } catch (error) {
    if (error?.name === 'AbortError' || seq !== state.translationSeq) return;
    translationStatus.textContent = t(TRANSLATION_MESSAGES.provider_error);
  } finally {
    if (seq === state.translationSeq) {
      state.translationBusy = false;
      updateTranslationLanguageState();
    }
  }
}

// ---- Sesli oku: the book read aloud through the browser's Web Speech API ----
const RA_WORDS = {
  listen: ['Sesli oku', 'Read aloud'], listenFromHere: ['Dinle', 'Listen'], region: ['Sesli okuma', 'Read aloud'],
  prev: ['Önceki cümle', 'Previous sentence'], next: ['Sonraki cümle', 'Next sentence'],
  play: ['Oynat', 'Play'], pause: ['Duraklat', 'Pause'], close: ['Kapat', 'Close'],
  speed: ['Hız', 'Speed'], voice: ['Ses', 'Voice'], language: ['Okuma dili', 'Reading language'], languageAuto: ['Otomatik (belgeden)', 'Automatic (from the document)'], sleep: ['Uyku zamanlayıcısı', 'Sleep timer'], more: ['Ses ve zamanlayıcı', 'Voice and timer'],
  skip: ['Üst/alt bilgi, sayfa numarası ve dipnotları atla', 'Skip headers, footers, page numbers and footnotes'],
  auto: ['Otomatik (cihaz sesi)', 'Automatic (device voice)'], off: ['Kapalı', 'Off'], min: ['dk', 'min'],
  reading: ['Okunuyor', 'Reading'], paused: ['Duraklatıldı', 'Paused'], loading: ['Hazırlanıyor…', 'Preparing…'],
  done: ['Okuma bitti.', 'Finished reading.'], ready: ['Hazır', 'Ready'],
  voiceOnline: [' (çevrimiçi)', ' (online)'],
  remoteConsentAsk: ['Bu çevrimiçi ses metni ses sağlayıcısına gönderebilir. Onaylıyor musunuz?', 'This online voice may send the text to its speech provider. Do you allow it?'],
  remoteConsentLabel: ['Bu çevrimiçi sesin metni sağlayıcıya göndermesine izin ver', 'Allow this online voice to send text to its provider'],
  remoteConsentHint: ['Bu ses çevrimiçi olabilir; metin sağlayıcıya gönderilebilir.', 'This voice may be online; text may be sent to its provider.'],
  noLocalVoice: ['Bu cihazda bu dil için yerel ses yok. Çevrimiçi bir ses seçip onaylayın.', 'There is no device voice for this language. Choose an online voice and allow it.'],
  noVoice: ['Bu dil için kullanılabilir ses yok. Çevrimiçi ses seçip onaylayın.', 'No usable voice for this language. Choose an online voice and allow it.'],
};
const raWord = (key) => RA_WORDS[key][getLang() === 'en' ? 1 : 0];
const raSpeech = createBrowserSpeech(window);
const raPlayer = $('raPlayer');
// Top-bar buttons are an icon plus a label. The label stays in the accessible name when a narrow bar shows only the icon.
const TB_ICONS = {
  speaker: '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8v4h3l4 3.5v-11L6 8z"/><path d="M13 7.5a3.5 3.5 0 0 1 0 5M15.2 5.3a6.5 6.5 0 0 1 0 9.4"/></svg>',
  eye: '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 10S5 4.5 10 4.5 18.2 10 18.2 10 15 15.5 10 15.5 1.8 10 1.8 10z"/><circle cx="10" cy="10" r="2.4"/></svg>',
  eyeOff: '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 10S5 4.5 10 4.5 18.2 10 18.2 10 15 15.5 10 15.5 1.8 10 1.8 10z" opacity=".45"/><path d="M3.5 16.5l13-13"/></svg>',
};
function setToolbarButton(button, iconMarkup, label) {
  const icon = document.createElement('span');
  icon.className = 'tb-ico';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = iconMarkup;
  const text = document.createElement('span');
  text.className = 'tb-label';
  text.textContent = label;
  button.replaceChildren(icon, text);
}

const raBtn = $('raBtn');
const raPlay = $('raPlay');
const raVoice = $('raVoice');
const raLangSelect = $('raLang');
const raRate = $('raRate');
const raSleep = $('raSleep');
const raConsent = $('raConsent');
const raConsentRow = $('raConsentRow');
const hlListen = $('hlListen');
const RA_PREFS_KEY = 'readAloudPrefs';
const RA_CONSENT_KEY = 'readAloudRemoteVoiceConsent';
const RA_CONSENT_VERSION = 1;

function raPrefs() {
  try { return JSON.parse(localStorage.getItem(RA_PREFS_KEY) || '{}') || {}; } catch { return {}; }
}
function raSavePrefs(patch) {
  try {
    const next = { ...raPrefs(), ...patch };
    localStorage.setItem(RA_PREFS_KEY, JSON.stringify(next));
  } catch { /* storage may be disabled */ }
}
// Remote-voice consent is intentionally separate from the saved preference:
// a remembered online voice is not an approval to send text to its provider.
function raConsentState() {
  try {
    const raw = JSON.parse(localStorage.getItem(RA_CONSENT_KEY) || '{}');
    if (raw?.version !== RA_CONSENT_VERSION || !raw.voices || typeof raw.voices !== 'object') return { version: RA_CONSENT_VERSION, voices: {} };
    return raw;
  } catch { return { version: RA_CONSENT_VERSION, voices: {} }; }
}
function raHasRemoteConsent(uri) {
  return Boolean(uri && raConsentState().voices[uri]);
}
function raSetRemoteConsent(uri, allowed) {
  if (!uri) return;
  try {
    const current = raConsentState();
    const voices = { ...current.voices };
    if (allowed) voices[uri] = true; else delete voices[uri];
    localStorage.setItem(RA_CONSENT_KEY, JSON.stringify({ version: RA_CONSENT_VERSION, voices }));
  } catch { /* storage may be disabled: no approval means no remote speech */ }
}
const raVoiceFor = (uri) => voicesFor(raSpeech.getVoices(), raLang()).find((voice) => voice.voiceURI === uri) || null;
function raUpdateConsent() {
  const voice = raVoiceFor(raVoice.value);
  const remote = Boolean(voice && !isLocalVoice(voice));
  if (raConsentRow) raConsentRow.hidden = !remote;
  if (raConsent) raConsent.checked = Boolean(remote && raHasRemoteConsent(voice.voiceURI));
  $('raConsentLabel').textContent = raWord('remoteConsentLabel');
  if (remote && !raConsent.checked) $('raHint').textContent = raWord('remoteConsentHint');
}
const raSkipChrome = () => raPrefs().skipChrome !== false;
// The text items in the top and bottom tenth of a PDF page, read from the file itself (the page need not be drawn).
async function raBandTexts(page) {
  try {
    const pdfPage = await state.pdf.getPage(page);
    if (pdfPage.rotate % 180 !== 0) return [];
    const [, y0, , y1] = pdfPage.view;
    const height = y1 - y0;
    const content = await pdfPage.getTextContent();
    return content.items.filter((item) => item.str && item.str.trim() && item.transform).filter((item) => {
      const fraction = (item.transform[5] - y0) / height;
      return fraction > 0.9 || fraction < 0.1;
    }).map((item) => item.str);
  } catch { return []; }
}
// The language the book is read in. A catalogue book carries its own language. A document the reader
// brought along does not (its "tr" is only a placeholder), so it is read from the text itself; the
// reader can also pick one by hand. Both belong to one book variant, not to the reading session: another
// variant of the same work (other asset, other language) starts over.
let raLangKey = '';
let raDetected = '';
let raHintLang = '';
let raLangChoice = '';
const raBaseLang = (value) => String(value || '').toLowerCase().split(/[-_]/)[0];
function raBookSync() {
  const key = readingLanguageKey(state.book);
  if (key === raLangKey) return;
  raLangKey = key;
  raDetected = '';
  raHintLang = '';
  raLangChoice = '';
}
const raAutoDetects = () => state.book?.source === 'local' || !state.book?.language;
function raLang() {
  raBookSync();
  const own = state.book?.source === 'local' ? '' : state.book?.language;
  return raBaseLang(raLangChoice || raDetected || own || raHintLang || getLang() || 'tr');
}
// The text of a page or chapter has been read. The first time it is long enough to tell, the language is
// fixed. A chapter's own label (EPUB) is only a fallback until then: it can be wrong, and "und" is dropped.
// Returns the language this text is to be read in when the reader or the text decided it, else ''.
function raDetect(text, hint = '') {
  raBookSync();
  if (raLangChoice) return raLangChoice;
  if (!raAutoDetects()) return '';
  if (!raDetected) {
    const found = detectLanguage(text);
    const label = usableLangTag(hint);
    if (found) { raDetected = found; raApplyLang(); }
    else if (label && label !== raHintLang) { raHintLang = label; raApplyLang(); }
  }
  return raDetected;
}
// The language changed (detected, or picked): the voice list, the remembered voice and the sentence being read follow.
function raApplyLang() {
  raFillVoices();
  if (readAloud) readAloud.setVoice(raVoice.value);
}

// Our own page turns (next page of the book) must not look like the reader turning the page.
async function raGuard(fn) {
  raSelfNavUntil = Date.now() + 2500;
  try { return await fn(); } finally { raSelfNavUntil = Date.now() + 1500; }
}
// The reader turned the page or jumped while we were reading: stop talking over them, keep the place.
function raNoteNavigation() {
  if (!readAloud || Date.now() < raSelfNavUntil) return;
  const status = readAloud.state().status;
  if (status === 'playing' || status === 'loading') readAloud.pause();
  // Play, next and previous then begin on the page the reader is looking at, not at the place left behind.
  if (status === 'playing' || status === 'loading' || status === 'paused') raStale = true;
}

// The page was drawn again (zoom, the screen turned): put the marks of the sentence being read back on the new text.
let raRefreshBusy = false;
let raRefreshAgain = false;
async function raRefresh() {
  if (!readAloud) return;
  if (raRefreshBusy) { raRefreshAgain = true; return; }
  raRefreshBusy = true;
  try {
    do {
      raRefreshAgain = false;
      await readAloud?.refresh?.();
    } while (raRefreshAgain);
  } catch { /* marks are best effort */ } finally {
    raRefreshBusy = false;
  }
}

const raSleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The text layer element(s) showing a PDF page, once drawn. [] when the page is not (or will not be) available.
async function raLayersFor(page) {
  if (state.scrollMode) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const pane = state.scrollPanes[page - 1];
      if (pane?.rendered) return [pane.textLayer];
      await raSleepMs(120);
    }
    return [];
  }
  if (state.page !== page) return [];
  const layers = state.twoPage && state.secondPage ? [textLayerEl, textLayer2] : [textLayerEl];
  // goToPage has finished drawing when we get here; only a book that was just opened may still be drawing.
  for (let waited = 0; waited < 1200 && !layers.some((layer) => layer.querySelector('span')); waited += 100) await raSleepMs(100);
  return layers;
}

function raSource() {
  if (state.epubMode) return createEpubSource({ getEngine: () => state.epubEngine, lang: raLang, onText: raDetect, forcedLang: () => { raBookSync(); return raLangChoice; }, guard: raGuard, skipChrome: raSkipChrome });
  return createPdfSource({
    lang: raLang,
    onText: raDetect,
    getPage: () => state.page,
    getNumPages: () => state.numPages,
    getLayers: raLayersFor,
    showPage: (page) => raGuard(() => goToPage(page)),
    step: () => (state.twoPage && state.secondPage ? 2 : 1),
    getSelectionText: () => state.pending?.text || '',
    skipChrome: raSkipChrome,
    getBandTexts: raBandTexts,
    reveal: (el) => { try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* noop */ } },
  });
}

function raFillVoices() {
  const lang = raLang();
  const voices = voicesFor(raSpeech.getVoices(), lang);
  const saved = raPrefs().voices?.[lang] || '';
  const savedVoice = voices.find((voice) => voice.voiceURI === saved);
  const savedUsable = Boolean(savedVoice && (isLocalVoice(savedVoice) || raHasRemoteConsent(savedVoice.voiceURI)));
  raVoice.replaceChildren(new Option(raWord('auto'), ''));
  for (const voice of voices) {
    raVoice.append(new Option(voice.name + (isLocalVoice(voice) ? '' : raWord('voiceOnline')), voice.voiceURI));
  }
  raVoice.value = savedUsable ? saved : '';
  const hasLocal = voices.some(isLocalVoice);
  $('raHint').textContent = hasLocal ? '' : raWord(voices.length ? 'noLocalVoice' : 'noVoice');
  raUpdateConsent();
  raFillLangs();
}

// The reading-language choice: Automatic, then every language the installed voices can speak (and the current one).
function raFillLangs() {
  if (!raLangSelect) return;
  const current = raLang();
  const codes = voiceLanguages(raSpeech.getVoices());
  if (current && !codes.includes(current)) codes.unshift(current);
  let names = null;
  try { names = new Intl.DisplayNames([getLang() === 'en' ? 'en' : 'tr'], { type: 'language' }); } catch { names = null; }
  const nameOf = (code) => { try { return names?.of(code) || code; } catch { return code; } };
  raLangSelect.replaceChildren(new Option(raWord('languageAuto'), ''), ...codes.map((code) => new Option(nameOf(code), code)));
  raLangSelect.value = raLangChoice && codes.includes(raLangChoice) ? raLangChoice : '';
}

function raLabels() {
  setToolbarButton(raBtn, TB_ICONS.speaker, raWord('listen'));
  raBtn.title = raWord('listen');
  raBtn.hidden = !raSpeech.supported;
  hlListen.textContent = raWord('listenFromHere');
  hlListen.hidden = !raSpeech.supported;
  raPlayer.setAttribute('aria-label', raWord('region'));
  $('raPrev').setAttribute('aria-label', raWord('prev'));
  $('raPrev').title = raWord('prev');
  $('raNext').setAttribute('aria-label', raWord('next'));
  $('raNext').title = raWord('next');
  $('raClose').setAttribute('aria-label', raWord('close'));
  $('raClose').title = raWord('close');
  $('raRateLabel').textContent = raWord('speed');
  $('raVoiceLabel').textContent = raWord('voice');
  if ($('raLangLabel')) $('raLangLabel').textContent = raWord('language');
  $('raSleepLabel').textContent = raWord('sleep');
  $('raMoreLabel').querySelector('.ra-more-text').textContent = raWord('more');
  $('raSkipLabel').textContent = raWord('skip');
  $('raSkip').checked = raSkipChrome();
  raRate.replaceChildren(...RATES.map((rate) => new Option(rate + '×', String(rate))));
  raRate.value = String(raPrefs().rate && RATES.includes(raPrefs().rate) ? raPrefs().rate : 1);
  raSleep.replaceChildren(new Option(raWord('off'), '0'), ...[15, 30, 60].map((m) => new Option(m + ' ' + raWord('min'), String(m))));
  raFillVoices();
}

async function raWake(on) {
  try {
    if (on) {
      if (!raWakeLock && navigator.wakeLock) {
        raWakeLock = await navigator.wakeLock.request('screen');
        raWakeLock.addEventListener('release', () => { raWakeLock = null; });
      }
    } else if (raWakeLock) {
      await raWakeLock.release();
      raWakeLock = null;
    }
  } catch { raWakeLock = null; }
}

function raMedia(status) {
  if (!('mediaSession' in navigator)) return;
  try {
    if (status !== 'idle' && typeof MediaMetadata === 'function') {
      navigator.mediaSession.metadata = new MediaMetadata({ title: state.book?.title || 'LibRead', artist: state.book?.publisher || '', album: 'LibRead' });
    }
    navigator.mediaSession.playbackState = status === 'playing' ? 'playing' : (status === 'paused' ? 'paused' : 'none');
  } catch { /* optional */ }
}

function raRender(s) {
  const active = s.status === 'playing' || s.status === 'loading';
  raPlay.dataset.state = active ? 'pause' : 'play';
  raPlay.setAttribute('aria-label', raWord(active ? 'pause' : 'play'));
  raPlay.title = raWord(active ? 'pause' : 'play');
  $('raPrev').disabled = s.status === 'idle';
  $('raNext').disabled = s.status === 'idle';
  const key = s.status + '|' + s.error + '|' + s.finished;
  if (key !== raStatusKey) {
    raStatusKey = key;
    const errors = { no_text: 'Burada okunabilir metin bulunamadı.', no_voice: raWord('noVoice'), speech_failed: 'Ses motoru yanıt vermedi. Tarayıcının ses ayarlarını kontrol edin.', speech_stalled: 'Ses motoru yanıt vermedi. Tarayıcının ses ayarlarını kontrol edin.' };
    $('raStatus').textContent = s.error ? t(errors[s.error] || errors.speech_failed)
      : (s.finished ? raWord('done') : raWord(s.status === 'playing' ? 'reading' : (s.status === 'paused' ? 'paused' : (s.status === 'loading' ? 'loading' : 'ready'))));
    // On a phone the strip is one row: the everyday states (reading, paused, ready) are told by the play button and
    // stay only for screen readers; an error or "finished" is shown in full above the buttons (styles.css).
    $('raStatus').classList.toggle('ra-notice', Boolean(s.error || s.finished));
  }
  if (s.sleepAt === 0 && raSleep.value !== '0') raSleep.value = '0';
  raBtn.setAttribute('aria-pressed', String(!raPlayer.hidden));
  raWake(s.status === 'playing');
  raMedia(s.status);
  raPrevStatus = s.status;
}

function raEnsure() {
  if (readAloud) return readAloud;
  const prefs = raPrefs();
  readAloud = createReadAloud({
    speech: raSpeech, source: raSource(), onChange: raRender,
    initial: { rate: RATES.includes(prefs.rate) ? prefs.rate : 1, voiceURI: prefs.voices?.[raLang()] || '' },
    allowRemote: (voice) => raHasRemoteConsent(voice?.voiceURI),
  });
  return readAloud;
}

function raShow(visible) {
  raPlayer.hidden = !visible;
  document.body.classList.toggle('ra-open', visible);
  raBtn.setAttribute('aria-pressed', String(visible));
}

async function raStart(origin = { type: 'view' }) {
  if (!raSpeech.supported || reader.hidden) return;
  raFillVoices();
  raShow(true);
  raStale = false;
  raLastPage = state.page;
  const player = raEnsure();
  const started = player.start(origin);
  raPlay.focus();
  await started;
}

function raReset() {
  if (!raPlayer) return;
  raStale = false;
  raPrevStatus = 'idle';
  if (readAloud) {
    readAloud.dispose();
    readAloud = null;
  }
  // Closing the player, the book, or opening another book: no reading mark may stay in the registry on text that goes away.
  dropHighlights();
  raStatusKey = '';
  if (raPlayer) raShow(false);
  raWake(false);
  raMedia('idle');
}

const raMarkup = ['raPlayer', 'raBtn', 'raPlay', 'raPrev', 'raNext', 'raClose', 'raStatus', 'raRate', 'raRateLabel', 'raVoice', 'raVoiceLabel', 'raConsentRow', 'raConsent', 'raConsentLabel', 'raSleep', 'raSleepLabel', 'raSkip', 'raSkipLabel', 'raHint', 'raMoreLabel', 'hlListen']
  .every((id) => document.getElementById(id));
if (raMarkup) {
  raLabels();
  raSpeech.onVoicesChanged(raFillVoices);
}
if (raMarkup) {
  raBtn.addEventListener('click', () => { if (raPlayer.hidden) raStart({ type: 'view' }); else raReset(); });
  hlListen.addEventListener('click', () => {
    const text = (state.epubMode ? state.epubSelection : state.pending)?.text || '';
    raStart({ type: 'selection', text });
    cancelSelection();
  });
  raPlay.addEventListener('click', () => { if (readAloud && !raStale) readAloud.toggle(); else raStart({ type: 'view' }); });
  $('raPrev').addEventListener('click', () => { if (raStale) raStart({ type: 'view' }); else readAloud?.prev(); });
  $('raNext').addEventListener('click', () => { if (raStale) raStart({ type: 'view' }); else readAloud?.next(); });
  $('raClose').addEventListener('click', () => { raReset(); raBtn.focus(); });
  raRate.addEventListener('change', () => { const rate = Number(raRate.value); raSavePrefs({ rate }); readAloud?.setRate(rate); });
  raLangSelect?.addEventListener('change', () => {
    raBookSync();
    raLangChoice = raLangSelect.value;
    raApplyLang();
  });
  raVoice.addEventListener('change', () => {
    const lang = raLang();
    const chosen = raVoiceFor(raVoice.value);
    const previous = raPrefs().voices?.[lang] || '';
    if (chosen && !isLocalVoice(chosen) && !raHasRemoteConsent(chosen.voiceURI)) {
      if (!window.confirm(raWord('remoteConsentAsk'))) {
        const previousVoice = raVoiceFor(previous);
        const previousUsable = Boolean(previousVoice && (isLocalVoice(previousVoice) || raHasRemoteConsent(previousVoice.voiceURI)));
        raVoice.value = previousUsable ? previous : '';
        raUpdateConsent();
        return;
      }
      raSetRemoteConsent(chosen.voiceURI, true);
    }
    raSavePrefs({ voices: { ...(raPrefs().voices || {}), [lang]: raVoice.value } });
    // the sentence being read is not started over: the chosen voice takes over from the next sentence
    readAloud?.setVoice(raVoice.value, { restart: false });
    raUpdateConsent();
  });
  raConsent.addEventListener('change', () => {
    const lang = raLang();
    const chosen = raVoiceFor(raVoice.value);
    if (!chosen || isLocalVoice(chosen)) return;
    raSetRemoteConsent(chosen.voiceURI, raConsent.checked);
    if (!raConsent.checked) {
      raSavePrefs({ voices: { ...(raPrefs().voices || {}), [lang]: '' } });
      raVoice.value = '';
      readAloud?.setVoice('');
    }
    raUpdateConsent();
    raFillVoices();
  });
  $('raSkip').addEventListener('change', () => raSavePrefs({ skipChrome: $('raSkip').checked }));
  raSleep.addEventListener('change', () => readAloud?.setSleep(Number(raSleep.value)));
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && readAloud?.state().status === 'playing') raWake(true); });
window.addEventListener('pagehide', () => raSpeech.cancel());
if ('mediaSession' in navigator) {
  const bind = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported action */ } };
  bind('play', () => { if (raStale) raStart({ type: 'view' }); else readAloud?.resume(); });
  bind('pause', () => readAloud?.pause());
  bind('previoustrack', () => { if (raStale) raStart({ type: 'view' }); else readAloud?.prev(); });
  bind('nexttrack', () => { if (raStale) raStart({ type: 'view' }); else readAloud?.next(); });
  bind('stop', () => raReset());
}

async function sendSelectionToBoard() {
  if (state.localDocument || !state.boardInbox || !state.book || reader.hidden || hlBar.hidden || state.boardBusy) return;
  if (state.book.allow_copy === false) {
    toast(t('Bu kitapta kopyalama kapalı'));
    return;
  }
  const selected = state.epubMode ? state.epubSelection : state.pending;
  if (!selected?.text) return;
  const payload = boardQuotePayload(
    state.book,
    state.epubMode ? { text: selected.text, cfiRange: selected.cfiRange, chapter: selected.chapter } : { text: selected.text, page: selected.anchor.page },
    { origin: window.location.origin, assetId: bookRequestId(state.book) },
  );
  if (!payload) return;
  state.boardBusy = true;
  updateCopyControls();
  try {
    const response = await fetch(state.boardInbox, {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'quote', payload }), signal: AbortSignal.timeout(15000),
    });
    if (response.ok) toast(t("Alıntı panoya alındı. Araştırma Panosu'nda Gelen kutusunda bulabilirsiniz."));
    else if (response.status === 401) toast(t("Panoya almak için LibEdge'de oturum açın."));
    else if (response.status === 409) toast(t('Gelen kutusu dolu. Önce panodan bazı öğeleri alın.'));
    else toast(t('Panoya alınamadı. Biraz sonra tekrar deneyin.'));
  } catch {
    toast(t('Panoya alınamadı. Biraz sonra tekrar deneyin.'));
  } finally {
    state.boardBusy = false;
    updateCopyControls();
  }
}

async function copySelectedText(withCitation = false) {
  if (!state.book || reader.hidden || hlBar.hidden) return;
  if (state.book.allow_copy === false) {
    toast('Bu kitapta kopyalama kapalı');
    return;
  }
  const selected = state.epubMode ? state.epubSelection : state.pending;
  if (!selected?.text) return;
  const locator = state.epubMode
    ? { type: 'epub', chapter: selected.chapter, language: getLang() }
    : { type: 'pdf', labels: state.pdfPageLabels, page: selected.anchor.page, language: getLang() };
  const text = withCitation ? formatCopiedSelection(state.book, selected.text, locator) : selected.text;
  try {
    await writeClipboard(text);
    toast(withCitation ? 'Metin ve atıf panoya kopyalandı. Ctrl+V ile yapıştırabilirsiniz.' : 'Metin panoya kopyalandı. Ctrl+V ile yapıştırabilirsiniz.');
  } catch {
    const dialog = document.createElement('dialog');
    dialog.className = 'manual-copy-dialog';
    const label = document.createElement('p');
    label.textContent = t('Otomatik kopyalanamadı. Aşağıdaki metni Ctrl+C ile kopyalayın.');
    const field = document.createElement('textarea');
    field.value = text; field.readOnly = true;
    field.setAttribute('aria-label', t('Kopyalanacak metin ve atıf'));
    const close = document.createElement('button');
    close.type = 'button'; close.textContent = t('Kapat');
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); hlCopyCite.focus(); });
    dialog.append(label, field, close); reader.appendChild(dialog);
    dialog.showModal(); field.focus(); field.select();
  }
}

// The picture is shrunk here, so the server only ever stores a small WebP.
async function shrinkCover(file) {
  if (file.size > 15 * 1024 * 1024) throw new Error('Kapak dönüştürülemedi');
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error('Kapak dönüştürülemedi'); }
  const scale = Math.min(1, 480 / bitmap.width, 800 / bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.84));
  if (!blob || blob.type !== 'image/webp') throw new Error('Kapak dönüştürülemedi');
  return blob;
}

async function saveCover(id) {
  const url = `/api/books/${encodeURIComponent(id)}/cover`;
  let response;
  if (editCoverRemove.checked) response = await fetch(url, { method: 'DELETE' });
  else if (editCover.files?.[0]) response = await fetch(url, { method: 'PUT', headers: { 'content-type': 'image/webp' }, body: await shrinkCover(editCover.files[0]) });
  else return;
  if (!response.ok) throw new Error('Kapak kaydedilemedi');
}

async function saveEdit(event) {
  event.preventDefault();
  const id = editId.value;
  const payload = {
    title: editTitle.value.trim(),
    subtitle: editSubtitle.value.trim(),
    language: editLanguage.value,
    publisher: editPublisher.value.trim(),
    year: editYear.value ? Number(editYear.value) : null,
    subjects: editSubjects.value.split(/[;,]/).map((item) => item.trim()).filter(Boolean),
    authors: editAuthors.value.trim(),
    allow_copy: editAllowCopy.checked,
    allow_download: editAllowDownload.checked,
    allow_print: editAllowPrint.checked,
    watermark: editWatermark.checked,
  };
  if (!payload.title) {
    toast('Başlık boş olamaz');
    return;
  }
  try {
    const response = await fetch(`/api/books/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || 'Kaydedilemedi');
    }
    const updated = await response.json();
    // the book is saved; a cover that fails is reported on its own
    await saveCover(id).catch((error) => { console.warn('[cover]', error); toast(error.message === 'Kapak dönüştürülemedi' ? 'Kapak dönüştürülemedi' : 'Kapak kaydedilemedi'); });
    await loadBooks(state.query);
    if (state.book?.id === updated.id) {
      const selected = state.books.find(book => book.asset_id === state.book.asset_id);
      if (selected) state.book = selected;
      readerTitle.textContent = readerHeading(state.book);
      readerTitle.title = readerTitle.textContent;
      readerMeta.textContent = `${state.book.publisher || ''}${state.book.publication_year ? ` · ${state.book.publication_year}` : ''}`;
    }
    renderFilters();
    renderBooks();
    closeEdit();
    toast('Künye güncellendi');
  } catch (error) {
    console.error(error);
    toast(error.message === 'yetkiniz yok' ? 'Bu işlem için yetkiniz yok'
      : error.message === 'shared_record' ? 'Bu kitap ortak katalogda; künyesi buradan değiştirilemez'
        : 'Künye güncellenemedi');
  }
}

function renderFilters() {
  const subjects = subjectGroupKeys(state.books);
  if (state.filter !== 'all' && !subjects.includes(state.filter)) state.filter = 'all';
  filters.replaceChildren();
  const all = document.createElement('button');
  all.className = `chip${state.filter === 'all' ? ' active' : ''}`;
  all.dataset.subject = 'all';
  all.textContent = t('Tümü');
  all.setAttribute('aria-pressed', String(state.filter === 'all'));
  all.addEventListener('click', () => { state.filter = 'all'; renderFilters(); renderBooks(); filters.querySelector('[data-subject="all"]')?.focus(); });
  filters.appendChild(all);
  library.addFavoriteFilter(filters);
  subjects.forEach((subject) => {
    const chip = document.createElement('button');
    chip.className = `chip${state.filter === subject ? ' active' : ''}`;
    chip.textContent = subjectGroupLabel(subject, getLang());
    chip.dataset.subject = subject;
    chip.setAttribute('aria-pressed', String(state.filter === subject));
    chip.addEventListener('click', () => {
      state.filter = subject; renderFilters(); renderBooks();
      [...filters.querySelectorAll('[data-subject]')].find(button => button.dataset.subject === subject)?.focus();
    });
    filters.appendChild(chip);
  });
}

function openUpload() {
  uploadForm.reset();
  openModal(uploadModal, uploadFile);
}

function closeUpload() {
  closeModal(uploadModal);
}

async function submitUpload(event) {
  event.preventDefault();
  const file = uploadFile.files && uploadFile.files[0];
  if (!file) {
    toast('Önce bir PDF veya EPUB seçin');
    return;
  }

  const data = new FormData();
  data.append('file', file, file.name);
  if (uploadTitle.value.trim()) data.append('title', uploadTitle.value.trim());
  if (uploadSubtitle.value.trim()) data.append('subtitle', uploadSubtitle.value.trim());
  data.append('language', uploadLanguage.value);
  if (uploadYear.value) data.append('year', uploadYear.value);
  if (uploadPublisher.value.trim()) data.append('publisher', uploadPublisher.value.trim());
  if (uploadSubjects.value.trim()) data.append('subjects', uploadSubjects.value.trim());
  if (uploadAuthors.value.trim()) data.append('authors', uploadAuthors.value.trim());

  uploadSubmitButton.disabled = true;
  uploadSubmitButton.textContent = t('Yükleniyor…');
  try {
    const response = await fetch('/api/upload', { method: 'POST', body: data });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Yüklenemedi');
    state.books.unshift(payload);
    renderFilters();
    renderBooks();
    closeUpload();
    toast('Kitap eklendi');
  } catch (error) {
    console.error(error);
    const message = error.message === 'already uploaded' ? 'Bu dosya zaten yüklü'
      : error.message === 'yetkiniz yok' ? 'Bu işlem için yetkiniz yok'
        : error.message === 'file too large' ? 'Dosya 300 MB sınırını aşıyor'
          // The server explains why an EPUB cannot be watermarked; show it instead of
          // a generic failure, or the admin re-uploads the same broken file.
          : /^EPUB indirilemiyor/.test(error.message) ? error.message
            : 'Kitap yüklenemedi';
    toast(message);
  } finally {
    uploadSubmitButton.disabled = false;
    uploadSubmitButton.textContent = t('Yükle');
  }
}

const PRODUCT_NAME = 'LibRead';


function applyBrand(name, tagline) {
  const title = String(name || 'Akademik Platform').trim();
  const tag = String(tagline || '').trim();
  brandName.textContent = title;
  brandTag.textContent = t(tag);
  brandTag.hidden = !tag;
  // The sign-in box and the page title carry the product name, not the deployment's
  // BRAND_NAME (which is still "LibEdge" in production); the top bar and footer keep it.
  // A page served in institution mode names the institution in the document (branding.mjs).
  loginBrand.textContent = t('Size açık yayınlara ulaşın');
  document.title = `${PRODUCT_NAME} — ${document.documentElement.dataset.institution || t('LibEdge E-Kütüphane')}`;
}

function applyFooter(config) {
  footerBrand.textContent = config.brandName || 'Akademik Platform';
  footerYear.textContent = String(new Date().getFullYear());
  footerVersion.textContent = config.version ? `v${String(config.version).replace(/^v/i, '')}` : '';
  const env = config.environment === 'production' ? 'Üretim' : 'Geliştirme';
  footerEnvironment.textContent = config.environment ? t(env) : '';
  footerBuildDate.textContent = config.buildDate ? ` · ${config.buildDate}` : '';
  if (config.supportEmail) {
    footerSupport.href = `mailto:${config.supportEmail}`;
    footerSupport.hidden = false;
  } else {
    footerSupport.hidden = true;
  }
}

function canManage() {
  return ['admin', 'librarian', 'publisher'].includes(state.user?.role);
}

function canManageAccess() {
  return ['admin', 'librarian'].includes(state.user?.role);
}

function canEditBook(book) {
  if (!state.user) return false;
  if (['admin', 'librarian'].includes(state.user.role)) return true;
  return state.user.role === 'publisher' && book?.metadata?.uploaded_by === state.user.id;
}

function applyRoleUi() {
  $('openUpload').hidden = !canManage();
  // The admin panel is the one management entry point for admins and librarians. The panel's
  // own pages check the role again server-side; this only keeps the button out of a reader's way.
  $('adminBtn').hidden = !canManageAccess() || state.offlineLibrary;
  // Belgelerim lives in the sidebar; it follows the platform switch and the offline library.
  $('localDocsBtn').hidden = !state.user || !state.localDocsEnabled || state.offlineLibrary;
}

function setAppInert(inert) {
  const topbar = document.querySelector('.topbar');
  const main = document.getElementById('mainContent');
  const skip = document.querySelector('.skip-link');
  if (topbar) topbar.inert = inert;
  if (main) main.inert = inert;
  if (skip) skip.inert = inert;
  const footer = document.getElementById('siteFooter');
  if (footer) footer.inert = inert;
  // the sidebar: inert behind a modal, and also while it is a closed drawer on a phone
  const side = document.getElementById('lrSidebar');
  if (side) side.inert = inert || (window.matchMedia('(max-width: 760px)').matches && !side.classList.contains('open'));
}

function setUser(user) {
  const previousUserId = state.user?.id || null;
  const nextUserId = user?.id || null;
  if (previousUserId && previousUserId !== nextUserId) {
    // An account change must not leave the previous account's document or notes on screen.
    closeReader();
    notesPanel.hidden = true;
    resetShellForUserChange();
  }
  if (state.user?.id !== user?.id) {
    clearMessageHistory();
  }
  state.authEpoch = (state.authEpoch || 0) + 1;
  state.user = user;
  // The documents and notes pages read the signed-in id from here; they never ask the server
  // who the reader is just to scope IndexedDB records.
  document.body.dataset.userId = user?.id || '';
  library.setUser(user);
  designs.setUser(user);
  syncShortcutControls();
  try {
    if (user?.id) localStorage.setItem('offlineAnnotationUser', user.id);
    else if (!user) localStorage.removeItem('offlineAnnotationUser');
  } catch { /* storage may be disabled */ }
  state.offlineLibrary = false;
  setAppInert(!user);
  userChip.textContent = user ? `${user.displayName || user.email} · ${user.role || 'reader'}` : '';
  userChip.hidden = !user;
  logoutBtn.hidden = !user;
  passwordBtn.hidden = !user;
  applyRoleUi();
}

async function showOfflineLibrary(entries) {
  loginScreen.hidden = true;
  setAppInert(false);
  setUser({ displayName: 'Çevrimdışı', role: 'reader' });
  logoutBtn.hidden = true;
  passwordBtn.hidden = true;
  $('adminBtn').hidden = true;
  $('openUpload').hidden = true;
  mode.textContent = t('Çevrimdışı');
  state.offlineMode = true;
  state.offlineLibrary = true;
  applyRoleUi();
  state.books = entries.map((entry) => normalizeBookVariant(entry.book));
  library.setBooks(state.books, '');
  renderFilters();
  renderBooks();
}

function showLogin(message = '') {
  closeAiPanel();
  raReset();
  clearMessageHistory();
  setAppInert(true);
  loginScreen.hidden = false;
  loginError.hidden = !message;
  loginError.textContent = t(message);
  loginPassword.value = '';
  // A failed password attempt keeps the administrator section open; a plain visit
  // leaves it folded so the LibEdge sign-in is the one obvious action.
  if (message) {
    $('adminLogin').open = true;
    setTimeout(() => loginPassword.focus(), 0);
  }
}

async function bootData() {
  await loadBooks();
  const bookId = new URLSearchParams(window.location.search).get('book');
  if (bookId) {
    const book = bookFromLocation(state.books, new URLSearchParams(window.location.search));
    if (book) await openBook(book);
  }
}

async function handleLogin(event) {
  event.preventDefault();
  loginError.hidden = true;
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: loginEmail.value.trim(), password: loginPassword.value }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      showLogin(payload.error === 'session limit reached'
        ? `Aynı anda en fazla ${payload.limit || 3} oturum açılabilir. Önce bir cihazdan çıkış yapın.`
        : payload.error === 'tenant seat limit reached'
          ? `Kurumun eşzamanlı oturum limiti (${payload.limit || 3}) dolu. Önce bir cihazdan çıkış yapın.`
          : 'E-posta veya parola hatalı.');
      return;
    }
    loginScreen.hidden = true;
    setUser(payload);
    await bootData();
    startShell();
    syncOfflineAnnotations().then(() => {
      const assetId = state.book?.asset_id;
      if (assetId) return syncReaderAnnotations(assetId);
    }).catch(() => {});
    search.focus();
  } catch (error) {
    console.error(error);
    showLogin('Giriş yapılamadı.');
  }
}

function openPassword() {
  passwordForm.reset();
  passwordError.hidden = true;
  openModal(passwordModal, passwordCurrent);
}

function closePassword() {
  closeModal(passwordModal);
}

async function submitPassword(event) {
  event.preventDefault();
  passwordError.hidden = true;
  try {
    const response = await fetch('/api/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        currentPassword: passwordCurrent.value,
        newPassword: passwordNew.value,
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      passwordError.hidden = false;
      passwordError.textContent = payload.error === 'current password is incorrect'
        ? 'Mevcut parola hatalı.'
        : payload.error === 'password too short'
          ? 'Yeni parola en az 8 karakter olmalı.'
          : payload.error === 'password change requires database mode'
            ? 'Demo modunda parola değiştirilemez.'
            : 'Parola değiştirilemedi.';
      return;
    }
    closePassword();
    toast('Parola değiştirildi; yeniden giriş yapın.');
    await logout();
  } catch (error) {
    console.error(error);
    passwordError.hidden = false;
    passwordError.textContent = 'Parola değiştirilemedi.';
  }
}

async function logoutAll() {
  if (!window.confirm(t('Tüm cihazlardaki oturumlar kapatılsın mı?'))) return;
  try {
    await fetch('/api/logout-all', { method: 'POST' });
  } catch {
    // The local cookie is cleared regardless.
  }
  closePassword();
  await logout();
}

async function logout() {
  setUser(null);
  state.annotations = [];
  try {
    await fetch('/api/logout', { method: 'POST' });
  } catch {
    // Cookie is cleared server-side on the next successful request.
  }
  window.location.href = '/';
}

async function loadBooks(query = '') {
  const url = query ? `/api/search?q=${encodeURIComponent(query)}` : '/api/books';
  const response = await fetch(url);
  if (response.status === 401) {
    showLogin('Oturum gerekli.');
    throw new Error('Oturum gerekli');
  }
  if (!response.ok) throw new Error('Katalog yüklenemedi');
  state.books = (await response.json()).map(normalizeBookVariant);
  library.setBooks(state.books, query);
  await library.refresh();
  renderFilters();
  renderBooks();
}

// The reading settings of an EPUB (typeface, line spacing, width of the text) belong to the reader, not to a
// book: one choice for every EPUB, kept per account on this device.
const typographyKey = () => `readerEpubType:${storageUserKey()}`;

function applyTypography({ persist = true } = {}) {
  state.typography = normalizeTypography(state.typography);
  state.epubEngine?.setTypography(typographyRules(state.typography));
  epubView.dataset.measure = state.typography.measure;
  $('epubFont').value = state.typography.font;
  $('epubLine').value = state.typography.line;
  $('epubWidth').value = state.typography.measure;
  if (persist) saveTypography(localStorage, typographyKey(), state.typography);
}

function updateZoomLabel() {
  $('epubSize').value = String(state.epubFontSize);
  $('epubSizeLabel').textContent = `${state.epubFontSize}%`;
  if (state.epubMode) {
    zoomLabel.textContent = `${state.epubFontSize}%`;
    return;
  }
  zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;
}

function initialScaleCap() {
  // Very large books start slightly smaller so the first raster fits the 2 s
  // cold-open budget; explicit fit/zoom still uses the true fit scale.
  return state.numPages > 1000 ? 1.15 : 1.3;
}

function fitScale(baseViewport, columns = 1) {
  const area = document.querySelector('.page-area');
  // On a phone the page is the width of the area, not 320px or more: a floor wider than the screen left the
  // page cut off at the right.
  const narrow = area.clientWidth < 600;
  const available = Math.max(narrow ? 180 : 320, (area.clientWidth - (narrow ? 36 : 120) - (columns - 1) * 10) / columns);
  return Math.min(2, Math.max(narrow ? 0.3 : 0.6, available / baseViewport.width));
}

function fitPageScale(baseViewport, columns = 1) {
  const area = document.querySelector('.page-area');
  const narrow = area.clientWidth < 600;
  const width = Math.max(narrow ? 180 : 240, (area.clientWidth - (narrow ? 36 : 120) - (columns - 1) * 10) / columns);
  const height = Math.max(240, area.clientHeight - 80);
  return Math.min(2, Math.max(0.5, Math.min(width / baseViewport.width, height / baseViewport.height)));
}

function updateViewControls() {
  const fitPage = state.fitMode === 'page';
  fitToggle.textContent = fitPage ? '⤢' : '↔';
  fitToggle.title = fitPage ? 'Sayfaya sığdır' : 'Genişliğe sığdır';
  fitToggle.setAttribute('aria-label', t(fitToggle.title));
  fitToggle.title = t(fitToggle.title);
  fitToggle.setAttribute('aria-pressed', fitPage ? 'true' : 'false');
  fitToggle.classList.toggle('active', fitPage);
}

function storageUserKey() {
  return state.user?.id || 'offline';
}

function themeStorageKey() {
  return `readerTheme:${storageUserKey()}`;
}

function epubFontStorageKey(bookId = state.book?.id) {
  return `readerEpubFontSize:${storageUserKey()}:${bookId || 'book'}`;
}

function storedTheme() {
  try {
    return localStorage.getItem(themeStorageKey()) || 'light';
  } catch {
    return 'light';
  }
}

// The theme and the surround are chosen from swatches; the selects they sit beside stay (hidden) as the one place the choice is
// stored and changed, so everything that reads or sets them keeps working.
function syncSwatches(id, value) {
  document.querySelectorAll(`#${id} [role="radio"]`).forEach((button) => {
    const choice = button.dataset.themeChoice ?? button.dataset.workspaceChoice;
    button.setAttribute('aria-checked', String(choice === value));
    button.tabIndex = choice === value ? 0 : -1;
  });
}

function bindSwatches(id, selectId) {
  const group = document.getElementById(id);
  const select = document.getElementById(selectId);
  if (!group || !select) return;
  const buttons = () => [...group.querySelectorAll('[role="radio"]')];
  const choose = (button) => {
    select.value = button.dataset.themeChoice ?? button.dataset.workspaceChoice;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    button.focus();
  };
  group.addEventListener('click', (event) => { const button = event.target.closest('[role="radio"]'); if (button) choose(button); });
  group.addEventListener('keydown', (event) => {
    const all = buttons();
    const at = all.indexOf(document.activeElement);
    if (at < 0) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    choose(all[(at + step + all.length) % all.length]);
  });
  syncSwatches(id, select.value);
}

function applyTheme(theme) {
  const preference = ['light', 'sepia', 'dark', 'system'].includes(theme) ? theme : 'light';
  const next = preference === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : preference;
  state.theme = next;
  reader.dataset.theme = next;
  try {
    const workspace = localStorage.getItem(`readerWorkspace:${storageUserKey()}`) || 'auto';
    reader.dataset.workspace = ['auto','gray','cream','slate'].includes(workspace) ? workspace : 'auto';
    document.getElementById('readerWorkspace').value = reader.dataset.workspace;
    syncSwatches('workspaceSwatches', reader.dataset.workspace);
    setNewFooter(localStorage.getItem(`readerNewFooter:${storageUserKey()}`) === '1');
  } catch {}
  themeBtn.querySelector('.tb-label').textContent = t('Görünüm');
  const picker = document.getElementById('readerTheme');
  if (picker) picker.value = preference;
  syncSwatches('themeSwatches', preference);
  // The name is the word on the button; the tooltip says which theme is active. An aria-label of "Açık tema"
  // would replace "Görünüm" for a screen reader.
  themeBtn.title = t(next === 'dark' ? 'Koyu tema' : next === 'sepia' ? 'Sepia tema' : 'Açık tema');
  themeBtn.removeAttribute('aria-label');
  try {
    localStorage.setItem(themeStorageKey(), preference);
  } catch {
    // Private mode may block storage.
  }
}

function refreshReaderLanguage() {
  themeBtn.querySelector('.tb-label').textContent = t('Görünüm');
  raLabels();
  updateCopyControls();
  updateBookmarkUi();
  if (state.book) updatePageUi();
  if (!tocPanel.hidden) {
    renderToc();
    renderBookmarkList();
  }
  // A draft owns the composer; otherwise refresh labels without touching note text.
  if (!hlNote.value.trim()) {
    try { renderNotes(); } catch { /* note list is optional */ }
  }
  renderStickyNotes();
  updateStickyToggle();
  if (!stickyEditorBackdrop.hidden) stickyEditorLabels();
  updateTranslationLanguageState();
  syncPanelA11y();
  syncReaderPanelToggle();
  translateDom(document.body);
}

function toggleReaderLanguage() {
  const selectionOpen = !hlBar.hidden;
  setLanguage(getLang() === 'en' ? 'tr' : 'en');
  refreshReaderLanguage();
  if (selectionOpen) {
    // The document-level outside-click handler must not consume the language click.
    hlBar.hidden = false;
    placeSelectionBar();
    setTimeout(() => { if (selectionOpen && state.pending || state.epubSelection) { hlBar.hidden = false; placeSelectionBar(); } }, 0);
  }
  // The catalogue/sidebar is behind the reader, but it must carry the new language when closed.
  library?.relabel();
  designs?.paint();
}

async function resolveDest(dest, pdf) {
  return destinationPage(pdf, dest);
}

async function loadOutline(pdf = state.pdf) {
  if (!pdf || state.pdf !== pdf) return false;
  const entries = [];
  try {
    const outline = await pdf.getOutline();
    if (state.pdf !== pdf) return false;
    const walk = async (nodes, depth) => {
      for (const node of nodes) {
        if (state.pdf !== pdf) return;
        const page = await resolveDest(node.dest, pdf);
        if (state.pdf !== pdf) return;
        if (page) entries.push({ title: node.title || 'Başlıksız', page, depth });
        if (node.items && node.items.length) await walk(node.items, depth + 1);
      }
    };
    if (outline?.length) await walk(outline, 0);
  } catch (error) {
    console.warn('outline failed', error);
  }
  if (state.pdf !== pdf) return false;
  state.outline = entries;
  return true;
}

function scheduleOutline(pdf) {
  // Yield to the browser after the first page; never block opening on TOC destinations.
  setTimeout(() => {
    if (state.pdf !== pdf) return;
    void loadOutline(pdf).then((current) => {
      if (current && state.pdf === pdf) renderToc();
    }).catch((error) => console.warn('outline refresh failed', error));
  }, 0);
}

function renderEpubToc(query) {
  const items = state.epubEngine.getToc().filter(
    (item) => (item.label || item.href || '').toLocaleLowerCase('tr').includes(query),
  );
  if (!items.length) {
    tocEmpty.hidden = false;
    tocEmpty.textContent = state.epubEngine.getToc().length ? t('Eşleşen bölüm yok.') : t('Bu EPUB’ta içindekiler yok.');
    return;
  }
  appendToc(items.map((item) => ({ level: item.level, text: item.label || item.href, onClick: () => state.epubEngine.goToHref(item.href) })), Boolean(query));
}

// The contents list. A heading that has sub-headings gets a small fold control; folded headings are remembered while the book is
// open. While the list is being filtered it is flat, so every match shows.
const tocCollapsed = new Set();
function applyTocFold(nodes) {
  let hideBelow = Infinity;
  for (const node of nodes) {
    if (node.level > hideBelow) node.row.hidden = true;
    else { node.row.hidden = false; hideBelow = node.parent && tocCollapsed.has(node.key) ? node.level : Infinity; }
    const fold = node.row.querySelector('.toc-fold');
    if (fold) {
      const folded = tocCollapsed.has(node.key);
      fold.textContent = folded ? '▸' : '▾';
      fold.setAttribute('aria-expanded', String(!folded));
      fold.setAttribute('aria-label', t(folded ? 'Alt başlıkları genişlet' : 'Alt başlıkları daralt'));
    }
  }
}

function appendToc(rows, filtering) {
  const fragment = document.createDocumentFragment();
  const nodes = [];
  const foldable = !filtering && rows.some((row, index) => rows[index + 1] && rows[index + 1].level > row.level);
  rows.forEach((row, index) => {
    const parent = foldable && Boolean(rows[index + 1]) && rows[index + 1].level > row.level;
    const key = `${state.book?.asset_id || ''}|${index}|${row.text}`;
    const wrap = document.createElement('div');
    wrap.className = 'toc-row';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `toc-item${row.active ? ' active' : ''}`;
    if (row.active) button.setAttribute('aria-current', 'location');
    button.style.paddingLeft = `${(foldable ? 24 : 9) + row.level * 12}px`;
    button.textContent = row.text;
    if (row.page) {
      const page = document.createElement('span');
      page.className = 'toc-page';
      page.textContent = row.page;
      button.appendChild(page);
    }
    button.addEventListener('click', row.onClick);
    wrap.appendChild(button);
    if (parent) {
      const fold = document.createElement('button');
      fold.type = 'button';
      fold.className = 'toc-fold';
      fold.style.left = `${4 + row.level * 12}px`;
      fold.addEventListener('click', () => {
        if (tocCollapsed.has(key)) tocCollapsed.delete(key); else tocCollapsed.add(key);
        applyTocFold(nodes);
      });
      wrap.appendChild(fold);
    }
    nodes.push({ row: wrap, level: row.level, parent, key });
    fragment.appendChild(wrap);
  });
  if (foldable) applyTocFold(nodes);
  tocList.appendChild(fragment);
}

function renderToc() {
  const query = tocFilter.value.trim().toLocaleLowerCase('tr');
  tocList.replaceChildren();
  tocEmpty.hidden = true;
  if (state.epubMode && state.epubEngine) {
    renderEpubToc(query);
    return;
  }

  if (state.outline.length) {
    const items = state.outline.filter((item) => item.title.toLocaleLowerCase('tr').includes(query));
    if (!items.length) {
      tocEmpty.hidden = false;
      tocEmpty.textContent = t('Eşleşen bölüm yok.');
      return;
    }
    appendToc(items.map((item) => ({ level: item.depth, text: item.title, active: item.page === state.page, page: pdfPageText(item.page), onClick: () => goToPage(item.page) })), Boolean(query));
    return;
  }

  tocEmpty.hidden = false;
  tocEmpty.textContent = 'Bu PDF\'te içindekiler bulunamadı. Sayfa numarası girerek veya aşağıdaki listeden gidebilirsiniz.';
  if (query) {
    tocEmpty.textContent = 'Bu PDF\'te içindekiler bulunamadı.';
    return;
  }
  const fragment = document.createDocumentFragment();
  for (let pageNumber = 1; pageNumber <= state.numPages; pageNumber += 1) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `toc-item${pageNumber === state.page ? ' active' : ''}`;
    if (pageNumber === state.page) button.setAttribute('aria-current', 'location');
    button.textContent = pdfPageText(pageNumber);
    button.addEventListener('click', () => goToPage(pageNumber));
    fragment.appendChild(button);
  }
  tocList.appendChild(fragment);
}

let thumbObserver = null;

function updateThumbActive() {
  thumbGrid.querySelectorAll('.thumb-item').forEach((item) => {
    const active = Number(item.dataset.page) === state.page;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
}

async function renderThumb(button, pageNumber) {
  if (button.dataset.rendered || !state.pdf) return;
  button.dataset.rendered = '1';
  try {
    const page = await state.pdf.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 110 / base.width });
    const canvas = button.querySelector('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    page.cleanup();
  } catch (error) {
    console.warn('thumbnail failed', pageNumber, error.message);
  }
}

function renderThumbs() {
  if (!state.pdf) return;
  if (thumbGrid.dataset.book === state.book?.asset_id) {
    updateThumbActive();
    return;
  }
  if (thumbObserver) thumbObserver.disconnect();
  thumbGrid.replaceChildren();
  thumbGrid.dataset.book = state.book?.asset_id || '';
  thumbObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const button = entry.target;
      thumbObserver.unobserve(button);
      renderThumb(button, Number(button.dataset.page));
    });
  });
  const fragment = document.createDocumentFragment();
  for (let pageNumber = 1; pageNumber <= state.numPages; pageNumber += 1) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `thumb-item${pageNumber === state.page ? ' active' : ''}`;
    if (pageNumber === state.page) button.setAttribute('aria-current', 'page');
    button.setAttribute('aria-label', pdfPageText(pageNumber));
    button.dataset.page = String(pageNumber);
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    canvas.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = pdfPageText(pageNumber);
    button.append(canvas, label);
    button.addEventListener('click', () => goToPage(pageNumber));
    fragment.appendChild(button);
    thumbObserver.observe(button);
  }
  thumbGrid.appendChild(fragment);
}

// The left rail: the contents, search and page buttons open the one navigation panel on their tab.
const RAIL_BUTTONS = { toc: 'toggleToc', search: 'railSearch', bookmarks: 'railBookmarks', pages: 'railPages' };
const currentTocTab = () => (tabSearch.classList.contains('active') ? 'search'
  : $('tabBookmarks').classList.contains('active') ? 'bookmarks'
  : tabPages.classList.contains('active') ? 'pages' : 'toc');

function syncRail() {
  const tab = currentTocTab();
  for (const [name, id] of Object.entries(RAIL_BUTTONS)) {
    const on = !tocPanel.hidden && tab === name;
    $(id).setAttribute('aria-expanded', String(on));
    $(id).classList.toggle('active', on);
  }
}

// Closing the panel must not leave focus in the panel that just disappeared: it goes back to the button that
// opens it, the open tool's rail button beside the rail, "Kitap araçları" where there is no rail.
function closeTocAndRestoreFocus(from = document.activeElement) {
  const opener = railMedia.matches ? $(RAIL_BUTTONS[currentTocTab()]) : $('readerPanelToggle');
  const hadFocus = !from || from === document.body || tocPanel.contains(from);
  toggleToc(false);
  if (hadFocus) opener?.focus();
}

function openRailTab(tab) {
  if (!tocPanel.hidden && currentTocTab() === tab) { closeTocAndRestoreFocus(); return; }
  toggleToc(true);
  showTocTab(tab);
}

function syncPanelA11y() {
  syncRail();
  syncReaderPanelToggle();
  $('toggleNotes').setAttribute('aria-expanded', notesPanel.hidden ? 'false' : 'true');
  // Narrow panels cover the document, so its controls must not take focus
  // behind them. The visible reader toolbar and panel close buttons remain.
  pageArea.inert = window.innerWidth <= 820 && (!tocPanel.hidden || !notesPanel.hidden);
}

function syncReaderPanelToggle() {
  const button = $('readerPanelToggle');
  if (!button) return;
  // Shown only where the left rail is not (narrow windows): it opens the same panel with its four tabs.
  button.setAttribute('aria-expanded', String(!tocPanel.hidden));
  const label = t('Kitap araçları');
  button.title = label;
  button.setAttribute('aria-label', label);
  const text = $('readerPanelToggleText');
  if (text) text.textContent = label;
}

// With the rail beside the page the four tabs inside the panel would repeat it, so they are hidden there and the
// panel carries the name of the tool that is open. In a narrow window there is no rail and the tabs are the way
// between the four views.
const TOC_TITLES = { toc: 'İçindekiler', search: 'Ara', bookmarks: 'Yer imleri', pages: 'Sayfalar' };
const railMedia = window.matchMedia('(min-width: 900px)');
function syncTocRoles() {
  const wide = railMedia.matches;
  for (const view of [tocView, searchView, $('bookmarksView'), pagesView]) view.setAttribute('role', wide ? 'region' : 'tabpanel');
}
railMedia.addEventListener?.('change', syncTocRoles);
syncTocRoles();

function setNotesOpen(open) {
  const next = Boolean(open);
  const hadFocus = notesPanel.contains(document.activeElement);
  notesPanel.hidden = !next;
  if (next && window.innerWidth <= 820) tocPanel.hidden = true;
  syncPanelA11y();
  if (next) {
    setTimeout(() => $('noteFilter').focus(), 0);
  } else if (hadFocus) {
    $('toggleNotes').focus();
  }
}

function toggleToc(show) {
  const next = typeof show === 'boolean' ? show : tocPanel.hidden;
  tocPanel.hidden = !next;
  syncPanelA11y();
  if (next) {
    renderToc();
    if (window.innerWidth < 820) setNotesOpen(false);
  }
}

function pdfPageText(page) {
  return pdfPageDescription(state.pdfPageLabels, Number(page), getLang());
}

// The new footer says "Sayfa 68 · PDF [78] / 228": the printed page when the PDF has one, then the file's own
// position. The number box stays the jump control, so nothing about going to a page changes.
function updateFooterPrinted() {
  const printed = $('footerPrinted');
  const label = state.epubMode ? null : pdfPageLabel(state.pdfPageLabels, Number(state.page));
  printed.hidden = !label;
  printed.textContent = label ? `${getLang() === 'en' ? 'Page' : 'Sayfa'} ${label} ·` : '';
}

// "Yeni alt çubuk" is an opt-in while the new bottom bar is being tried out; off keeps the bar as it was.
function setNewFooter(on, { persist = false } = {}) {
  reader.dataset.footer = on ? 'new' : 'classic';
  $('readerNewFooter').checked = on;
  if (!on) $('footerLayoutMenu').open = false;
  if (persist) { try { localStorage.setItem(`readerNewFooter:${storageUserKey()}`, on ? '1' : '0'); } catch {} }
}

// The Sayfa düzeni rows mirror the three view buttons (which keep doing the work and stay the source of truth).
function syncLayoutMenu() {
  for (const row of document.querySelectorAll('#footerLayoutMenu [data-layout-for]')) {
    const source = $(row.dataset.layoutFor);
    const pressed = source.getAttribute('aria-pressed') === 'true';
    // fitToggle is pressed when the whole page fits; the row says "Genişliğe sığdır", which is the other state
    row.setAttribute('aria-checked', String(row.dataset.layoutFor === 'fitToggle' ? !pressed : pressed));
  }
}

function updatePageUi() {
  if (state.epubMode) {
    pageInput.hidden = true;
    pageTotal.hidden = true;
    bookmarkBtn.hidden = false;
    updateEpubLocation(state.epubProgress, false);
    updateBookmarkUi();
    return;
  }
  pageLabel.setAttribute('aria-live', 'polite');
  pageInput.hidden = false;
  pageTotal.hidden = false;
  bookmarkBtn.hidden = false;
  pageInput.max = String(state.numPages || 1);
  pageInput.value = String(state.page || 1);
  pageInput.setAttribute('aria-label', t('PDF sayfa numarası'));
  pageInput.title = t('PDF dosyasındaki sıra numarası');
  pageTotal.textContent = `/ ${state.numPages || 1}`;
  pageWrap.setAttribute('aria-label', pdfPageText(state.page));
  pageWrap2.setAttribute('aria-label', pdfPageText(state.secondPage || state.page + 1));
  updateFooterPrinted();
  pageLabel.textContent = (state.twoPage && state.secondPage
    ? `${pdfPageText(state.page)} – ${pdfPageText(state.secondPage)}`
    : pdfPageText(state.page)) + ` / ${state.numPages}`;
  updateBookmarkUi();
}

function updateUrl() {
  // A local document has no server identity: putting it in ?book= would make a reload try to
  // open a catalogue record that does not exist. The workspace page owns the address instead.
  if (!state.book || state.localDocument) return;
  const url = new URL(window.location.href);
  url.searchParams.set('book', state.book.id);
  url.searchParams.set('asset', bookRequestId(state.book));
  if (state.epubMode) {
    url.searchParams.delete('page');
    if (state.epubEngine?.getCurrentCfi()) url.searchParams.set('cfi', state.epubEngine.getCurrentCfi());
  } else {
    url.searchParams.delete('cfi');
    url.searchParams.set('page', String(state.page));
  }
  history.replaceState(null, '', url);
}

function epubChapterLabel(href) {
  if (!href) return '';
  const base = String(href).split('#')[0];
  const toc = state.epubEngine?.getToc?.() || [];
  const item = toc.find((entry) => entry.href === href || String(entry.href || '').split('#')[0] === base);
  if (item?.label) return item.label;
  const raw = base.split('/').pop() || '';
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch { /* malformed href */ }
  return name.replace(/\.x?html?$/i, '') || '';
}

function epubBookmarkLabel(annotation, isBookmark) {
  if (annotation.anchor?.type !== 'epub') return '';
  const percent = Number(annotation.anchor.percent);
  const chapter = epubChapterLabel(annotation.anchor.href);
  const number = state.annotations
    .filter((item) => item.color === 'bookmark' && item.anchor?.type === 'epub')
    .findIndex((item) => item.id === annotation.id) + 1;
  return `EPUB${chapter ? ` · ${chapter}` : ''}${Number.isFinite(percent) ? ` · %${Math.round(percent)}` : ''}${isBookmark && number ? ` · ${t('Yer imi')} #${number}` : ''}`;
}

function cfiCompare(a, b) {
  const CFI = window.ePub?.EpubCFI || window.ePub?.CFI;
  if (!CFI || !a || !b) return null;
  try {
    return new CFI(a).compare(a, b);
  } catch {
    return null;
  }
}

function activeBookmarkVisible(annotation) {
  const anchor = annotation?.anchor;
  if (!anchor?.cfi) return false;
  const range = state.epubEngine?.getCurrentRange?.() || {};
  if (anchor.href && range.href && anchor.href !== range.href) return false;
  if (anchor.cfi === range.start || anchor.cfi === state.epubProgress?.cfi) return true;
  const start = cfiCompare(anchor.cfi, range.start);
  const end = cfiCompare(anchor.cfi, range.end);
  return start !== null && end !== null && start >= 0 && end <= 0;
}

function bookmarkForPage() {
  return state.annotations.find(
    (annotation) => annotation.color === 'bookmark' && Number(annotation.anchor?.page) === state.page,
  );
}

function currentEpubCfi() {
  return state.epubEngine?.getCurrentCfi() || state.epubProgress?.cfi || null;
}

function bookmarkForEpubCfi(cfi = currentEpubCfi()) {
  if (!cfi) return null;
  return state.annotations.find(
    (annotation) => annotation.color === 'bookmark'
      && annotation.anchor?.type === 'epub'
      && annotation.anchor?.cfi === cfi,
  ) || null;
}

function updateBookmarkUi() {
  let activeBookmark = state.epubMode && state.activeBookmarkId
    ? state.annotations.find((annotation) => annotation.id === state.activeBookmarkId)
    : null;
  if (activeBookmark && activeBookmark.anchor?.href && state.epubProgress?.href
      && activeBookmark.anchor.href !== state.epubProgress.href) {
    state.activeBookmarkId = null;
    activeBookmark = null;
  }
  const hasBookmark = Boolean(activeBookmark || (state.epubMode ? bookmarkForEpubCfi() : bookmarkForPage()));
  bookmarkBtn.textContent = hasBookmark ? '★' : '☆';
  bookmarkBtn.classList.toggle('active', hasBookmark);
  bookmarkBtn.setAttribute('aria-pressed', hasBookmark ? 'true' : 'false');
  bookmarkBtn.title = t(hasBookmark ? 'Yer imini kaldır' : 'Yer imi ekle');
}

async function goToPage(value) {
  raNoteNavigation();
  if (!state.pdf) return;
  const requested = Number(value);
  if (!Number.isFinite(requested) || requested < 1) {
    toast('Geçersiz sayfa numarası');
    updatePageUi();
    return;
  }
  const target = Math.min(state.numPages, Math.max(1, Math.trunc(requested)));
  if (target !== requested) toast('Sayfa aralığı dışında');
  if (!state.scrollMode && target === state.page) {
    updatePageUi();
    return;
  }
  if (target !== state.page) {
    resetStickyDrags();
    state.pending = null;
    hlBar.hidden = true;
    clearPending(highlightsEl);
    clearPending(highlights2);
  }
  if (state.scrollMode) {
    scrollToPage(target);
    return;
  }
  state.page = target;
  await renderPage();
}

function storedEpubFontSize(bookId = state.book?.id) {
  try {
    const keys = [
      epubFontStorageKey(bookId),
      `readerEpubFontSize:${storageUserKey()}`,
    ];
    for (const key of keys) {
      const value = Number(localStorage.getItem(key));
      if (Number.isFinite(value) && value >= 70 && value <= 200) return value;
    }
    return 100;
  } catch {
    return 100;
  }
}

function applyEpubFontSize(value, persist = true, bookId = state.book?.id) {
  state.epubFontSize = Math.min(200, Math.max(70, Math.round(Number(value) || 100)));
  state.epubEngine?.setFontSize(state.epubFontSize);
  updateZoomLabel();
  if (persist) {
    try {
      localStorage.setItem(epubFontStorageKey(bookId), String(state.epubFontSize));
      localStorage.setItem(`readerEpubFontSize:${storageUserKey()}`, String(state.epubFontSize));
    } catch { /* private mode */ }
  }
}

async function toggleBookmark() {
  if (!state.book || bookmarkBtn.disabled || (!state.epubMode && !state.pdf)) return;
  const ownerId = annotationOwnerId();
  if (!ownerId) { toast(t('Yer imi için giriş yapın')); return; }
  const cfi = state.epubMode ? currentEpubCfi() : null;
  if (state.epubMode && !cfi) return;
  const hadFocus = document.activeElement === bookmarkBtn;
  bookmarkBtn.disabled = true;
  try {
    const active = state.epubMode && state.activeBookmarkId
      ? state.annotations.find(item => item.id === state.activeBookmarkId
        && item.color === 'bookmark' && item.anchor?.type === 'epub') : null;
    const existing = active || (state.epubMode ? bookmarkForEpubCfi(cfi) : bookmarkForPage());
    if (existing) {
      const removed = await deleteAnnotation(existing.id, { silent: true });
      if (removed) toast(t('Yer imi kaldırıldı'));
      return;
    }
    const anchor = state.epubMode ? {
      asset_version_id: state.book.asset_id, type: 'epub', cfi,
      href: state.epubProgress?.href || null, percent: state.epubProgress?.percent || 0,
      text_quote: 'Yer imi',
    } : {
      asset_version_id: state.book.asset_id, type: 'pdf', page: state.page, rects: [],
      text_quote: { prefix: '', exact: '', suffix: '' }, text_position: { start: 0, end: 0 },
    };
    const saved = await saveLocalReaderAnnotation({
      assetId: state.book.asset_id, anchor, color: 'bookmark', note: 'Yer imi', selectedText: null,
    });
    if (navigator.onLine) syncReaderAnnotations(saved.asset_id, ownerId).catch(() => {});
  } catch (error) {
    console.error(error);
    toast(t('Yer imi eklenemedi'));
  } finally {
    bookmarkBtn.disabled = false;
    if (hadFocus && !reader.hidden && document.activeElement === document.body) bookmarkBtn.focus();
  }
}

function singleKeyShortcutsEnabled() {
  try { return localStorage.getItem(`singleKeyShortcuts:${annotationOwnerId() || storageUserKey()}`) !== 'off'; } catch { return true; }
}

function syncShortcutControls() {
  document.querySelectorAll('[data-single-key-shortcuts]').forEach(input => { input.checked = singleKeyShortcutsEnabled(); });
}

function showShortcuts() {
  const commands = t('j/k veya ←/→ sayfa · / kitapta ara · n notlar · b yer imi · ? yardım · Esc kapat · Alt+Shift+H seçim araçları');
  const selectionHelp = t('NVDA: NVDA+Shift+F10 ile yerel seçimi açın; Shift+ok ile metni seçin, Alt+Shift+H ile seçim araçlarını açın.');
  toast(`${commands}\n\n${selectionHelp}`);
  openMessages();
}

function showTocTab(tab) {
  const search = tab === 'search';
  const marks = tab === 'bookmarks';
  const pages = tab === 'pages';
  if (pages && state.epubMode) return;
  const toc = !search && !marks && !pages;
  for (const [button, on] of [[tabToc, toc], [tabSearch, search], [$('tabBookmarks'), marks], [tabPages, pages]]) {
    button.classList.toggle('active', on);
    button.setAttribute('aria-selected', on ? 'true' : 'false');
    button.tabIndex = on ? 0 : -1;
  }
  $('tocPanelTitle').textContent = t(TOC_TITLES[search ? 'search' : marks ? 'bookmarks' : pages ? 'pages' : 'toc']);
  tocView.hidden = !toc;
  searchView.hidden = !search;
  $('bookmarksView').hidden = !marks;
  pagesView.hidden = !pages;
  if (search) setTimeout(() => bookSearch.focus(), 0);
  if (marks) renderBookmarkList();
  if (pages) renderThumbs();
  syncRail();
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function getPageText(pageNumber) {
  const key = `${state.book.asset_id}:${pageNumber}`;
  if (state.pageText.has(key)) return state.pageText.get(key);

  let text = '';
  const ocrPages = await getOcrPages(state.book.asset_id);
  if (ocrPages.has(pageNumber)) {
    try {
      const response = await fetch(`/ocr/${encodeURIComponent(state.book.asset_id)}/page-${String(pageNumber).padStart(3, '0')}.hocr?v=2`);
      if (response.ok) {
        const hocr = await response.text();
        const doc = new DOMParser().parseFromString(hocr, 'text/html');
        text = [...doc.querySelectorAll('.ocrx_word')].map((word) => word.textContent).join(' ');
      }
    } catch {
      text = '';
    }
  } else {
    try {
      const page = await state.pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      text = content.items.map((item) => item.str).join(' ');
    } catch {
      text = '';
    }
  }

  text = text.replace(/\s+/g, ' ').trim();
  state.pageText.set(key, text);
  return text;
}

function resetSearch() {
  clearTimeout(searchTimer);
  state.searchRun += 1;
  state.activeQuery = '';
  state.activeMatchType = '';
  state.searchQuery = '';
  state.searchHits = [];
  state.searchIndex = -1;
  bookSearch.value = '';
  searchResults.replaceChildren();
  searchStatus.textContent = '';
  searchEmpty.hidden = true;
  searchEmpty.textContent = '';
  updateSearchNav();
  refreshSearchHighlights();
  state.epubEngine?.clearSearchHighlights();
}

function updateSearchNav() {
  const total = state.searchHits.length;
  searchPosition.textContent = total
    ? `${state.searchIndex >= 0 ? state.searchIndex + 1 : 0} / ${total}`
    : '0 / 0';
  searchPrev.disabled = total === 0;
  searchNext.disabled = total === 0;
}

async function focusSearchResult(index) {
  if (!state.searchHits.length) return;
  const total = state.searchHits.length;
  const normalized = ((index % total) + total) % total;
  state.searchIndex = normalized;
  const hit = state.searchHits[normalized];
  state.activeQuery = hit.query || state.searchQuery;
  state.activeMatchType = hit.matchType || 'exact';
  if (state.epubMode) {
    const query = hit.query || state.searchQuery;
    const fuzzy = ['fuzzy', 'stem'].includes(hit.matchType);
    try {
      if (hit.href) await state.epubEngine?.goToHref(hit.href);
      else await state.epubEngine?.goToSpineIndex(hit.page);
    } catch {
      await state.epubEngine?.goToSpineIndex(hit.page);
    }
    await state.epubEngine?.goToMatch(query, { fuzzy });
    state.epubEngine?.highlightSearch(query, { fuzzy });
  } else {
    await goToPage(hit.page);
    refreshSearchHighlights();
  }
  searchResults.querySelectorAll('.search-item').forEach((item) => {
    item.classList.toggle('active', Number(item.dataset.index) === normalized);
  });
  const active = searchResults.querySelector(`.search-item[data-index="${normalized}"]`);
  active?.scrollIntoView({ block: 'nearest' });
  updateSearchNav();
  if (window.innerWidth < 820) closeTocAndRestoreFocus();
}

function addSearchResult(pageNumber, text, index, queryLength, query) {
  const start = Math.max(0, index - 45);
  const end = Math.min(text.length, index + queryLength + 45);
  const snippetText = `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  addSearchResultSnippet(pageNumber, snippetText, query, 1, searchWhole.checked ? 'word' : 'exact');
}

function addSearchResultSnippet(pageNumber, snippetText, query, matches = 0, matchType = 'exact') {
  const hitIndex = state.searchHits.length;
  state.searchHits.push({ page: pageNumber, snippet: snippetText, query, matches, matchType });
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'toc-item search-item';
  button.dataset.index = String(hitIndex);
  const label = document.createElement('span');
  const note = matchType === 'stem' ? t(' · kök')
    : matchType === 'fuzzy' ? t(' · yakın')
      : matchType === 'word' ? t(' · tam kelime')
        : '';
  label.textContent = pdfPageText(pageNumber) + (matches > 1 ? ` · ${t(`${matches} eşleşme`)}` : '') + note;
  const snippet = document.createElement('span');
  snippet.className = 'search-snippet';
  snippet.textContent = snippetText;
  button.appendChild(label);
  button.appendChild(snippet);
  button.addEventListener('click', () => focusSearchResult(hitIndex));
  searchResults.appendChild(button);
  updateSearchNav();
}

function addEpubSearchResult(result, index) {
  state.searchHits.push({
    page: result.page,
    href: result.href || '',
    chapter: result.chapter || null,
    snippet: result.snippet,
    matches: result.matches || 1,
    matchType: result.matchType || 'exact',
    query: state.searchQuery,
  });
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'toc-item search-item';
  button.dataset.index = String(index);
  const label = document.createElement('span');
  const chapter = Number(result.chapter);
  const fallbackLabel = String(result.href || '').split('/').pop().replace(/\.[^.]+$/, '');
  label.textContent = t(chapter
    ? `Bölüm ${chapter}${result.matches > 1 ? ` · ${result.matches} eşleşme` : ''}`
    : `${fallbackLabel || 'Bölüm'}${result.matches > 1 ? ` · ${result.matches} eşleşme` : ''}`);
  const snippet = document.createElement('small');
  snippet.className = 'search-snippet';
  snippet.textContent = result.snippet;
  button.appendChild(label);
  button.appendChild(snippet);
  button.addEventListener('click', () => focusSearchResult(index));
  searchResults.appendChild(button);
}

let searchTimer = null;
async function runSearch(rawQuery) {
  const query = String(rawQuery || '').trim();
  const normalized = foldChars(normalizeSearch(query));
  const run = ++state.searchRun;
  state.activeQuery = query;
  state.searchHits = [];
  state.searchIndex = -1;
  state.searchQuery = query;
  updateSearchNav();
  refreshSearchHighlights();
  searchResults.replaceChildren();
  searchEmpty.hidden = true;

  if (!normalized) {
    state.epubEngine?.clearSearchHighlights();
    searchStatus.textContent = '';
    return;
  }

  if (state.epubMode) {
    state.epubEngine?.clearSearchHighlights();
    state.searchHits = [];
    state.searchIndex = -1;
    updateSearchNav();
    searchStatus.textContent = t('EPUB içinde aranıyor…');
    const params = new URLSearchParams({ q: query });
    if (searchWhole.checked) params.set('whole', '1');
    if (searchFuzzy.checked) params.set('fuzzy', '1');
    let results = [];
    try {
      const response = await fetch(`/api/books/${encodeURIComponent(bookRequestId(state.book))}/search?${params}`);
      const payload = response.ok ? await response.json() : {};
      if (state.searchRun !== run) return;
      if (payload.indexed) {
        results = payload.results || [];
        results.forEach((result, index) => addEpubSearchResult(result, index));
        searchStatus.textContent = t(results.length ? `${results.length} sonuç · dizin` : '0 sonuç');
        searchEmpty.hidden = results.length > 0;
        searchEmpty.textContent = t('Sonuç bulunamadı.');
        updateSearchNav();
        state.epubEngine?.highlightSearch(query, {
          fuzzy: results.some((result) => ['fuzzy', 'stem'].includes(result.matchType)),
        });
        return;
      }
    } catch (error) {
      console.warn('EPUB index search failed', error);
    }
    const fallback = await state.epubEngine?.search(query, { limit: 30 }) || [];
    if (state.searchRun !== run) return;
    fallback.forEach((result, index) => addEpubSearchResult({
      page: result.page || index + 1,
      href: result.href,
      snippet: result.snippet,
      matches: 1,
    }, index));
    searchStatus.textContent = t(fallback.length ? `${fallback.length} sonuç` : '0 sonuç');
    searchEmpty.hidden = fallback.length > 0;
    searchEmpty.textContent = t('Sonuç bulunamadı.');
    updateSearchNav();
    state.epubEngine?.highlightSearch(query);
    return;
  }
  searchStatus.textContent = t('Aranıyor…');
  try {
    const params = new URLSearchParams({ q: query });
    if (searchWhole.checked) params.set('whole', '1');
    if (searchFuzzy.checked) params.set('fuzzy', '1');
    const response = await fetch(`/api/books/${encodeURIComponent(bookRequestId(state.book))}/search?${params}`);
    if (state.searchRun !== run) return;
    if (response.ok) {
      const data = await response.json();
      if (data.indexed) {
        const results = Array.isArray(data.results) ? data.results : [];
        results.forEach((result) => addSearchResultSnippet(
          result.page, result.snippet, query, result.matches, result.matchType,
        ));
        searchStatus.textContent = t(results.length ? `${results.length}${results.length >= 100 ? '+' : ''} sonuç` : '0 sonuç');
        if (!results.length) {
          searchEmpty.hidden = false;
          searchEmpty.textContent = t('Sonuç bulunamadı.');
        }
        refreshSearchHighlights();
        return;
      }
    }
  } catch {
    // Fall back to the browser-side cache when the server index is unavailable.
  }

  searchStatus.textContent = t(`Aranıyor… 0 / ${state.numPages}`);
  let count = 0;

  // Start from the current page, then scan forward and wrap around. Academic
  // searches usually target the chapter the reader is in.
  const order = [];
  for (let pageNumber = state.page; pageNumber <= state.numPages; pageNumber += 1) order.push(pageNumber);
  for (let pageNumber = 1; pageNumber < state.page; pageNumber += 1) order.push(pageNumber);

  for (let index = 0; index < order.length; index += 1) {
    if (state.searchRun !== run) return;
    const pageNumber = order[index];
    const text = await getPageText(pageNumber);
    if (state.searchRun !== run) return;
    const lower = foldChars(normalizeSearch(text));
    const whole = searchWhole.checked;
    let from = 0;
    let perPage = 0;
    while (perPage < 3 && count < 200) {
      const found = whole
        ? findWholeWord(lower, normalized, from)
        : lower.indexOf(normalized, from);
      if (found < 0) break;
      addSearchResult(pageNumber, text, found, normalized.length, query);
      count += 1;
      perPage += 1;
      from = found + normalized.length;
    }
    if (index % 10 === 0 || index === order.length - 1) {
      searchStatus.textContent = t(`Aranıyor… ${index + 1} / ${order.length}`);
    }
    if (index % 3 === 0) await nextFrame();
    if (count >= 200) break;
  }

  if (state.searchRun !== run) return;
  searchStatus.textContent = t(count ? `${count}${count >= 200 ? '+' : ''} sonuç` : '0 sonuç');
  if (!count) {
    searchEmpty.hidden = false;
    searchEmpty.textContent = t('Sonuç bulunamadı.');
  }
  refreshSearchHighlights();
}

function refreshSearchHighlights() {
  applySearchHighlight(textLayerEl);
  applySearchHighlight(textLayer2);
  state.scrollPanes.forEach((pane) => {
    if (pane.textLayer) applySearchHighlight(pane.textLayer);
  });
}

function clearSearchMarks(container) {
  container.querySelectorAll('mark.search-hit').forEach((mark) => {
    const parent = mark.parentNode;
    mark.replaceWith(...mark.childNodes);
    if (parent) parent.normalize();
  });
}

function applySearchHighlight(container = textLayerEl) {
  clearSearchMarks(container);
  const whole = searchWhole.checked;
  const fuzzyMode = state.activeMatchType === 'fuzzy' || state.activeMatchType === 'stem';
  const query = foldChars(state.activeQuery);
  if (!query) return;
  container.querySelectorAll('span').forEach((span) => {
    const text = span.textContent;
    if (!text || span.querySelector('span, mark')) return;
    const lower = foldChars(text);
    let cursor = 0;
    let match = fuzzyMode
      ? findFuzzyWord(lower, query, cursor)
      : (() => {
        const index = whole ? findWholeWord(lower, query, cursor) : lower.indexOf(query, cursor);
        return index >= 0 ? { index, length: query.length } : null;
      })();
    if (!match) return;
    const fragment = document.createDocumentFragment();
    while (match) {
      if (match.index > cursor) fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)));
      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = text.slice(match.index, match.index + match.length);
      fragment.appendChild(mark);
      cursor = match.index + match.length;
      match = fuzzyMode
        ? findFuzzyWord(lower, query, cursor)
        : (() => {
          const index = whole ? findWholeWord(lower, query, cursor) : lower.indexOf(query, cursor);
          return index >= 0 ? { index, length: query.length } : null;
        })();
    }
    if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)));
    span.replaceChildren(fragment);
  });
}

async function getOcrPages(assetId) {
  if (state.ocrManifest.has(assetId)) return state.ocrManifest.get(assetId);
  let pages = new Set();
  // Local documents live on the reader's device; their OCR manifest is not a server object.
  // Asking `/api/ocr/local:<uuid>` only produced a 400 and sent a local identifier to the
  // server, so the local path has no OCR lookup at all.
  if (String(assetId || '').startsWith('local:')) {
    state.ocrManifest.set(assetId, pages);
    return pages;
  }
  try {
    const response = await fetch(`/api/ocr/${encodeURIComponent(assetId)}`);
    if (response.ok) {
      const data = await response.json();
      pages = new Set((data.pages || []).map(Number));
    }
  } catch {
    // No OCR manifest: fall back to the PDF text layer.
  }
  state.ocrManifest.set(assetId, pages);
  return pages;
}

async function renderOcrLayer(viewport, pageNumber = state.page, container = textLayerEl) {
  const assetId = state.book?.asset_id;
  if (!assetId) return false;

  const ocrPages = await getOcrPages(assetId);
  if (!ocrPages.has(pageNumber)) return false;

  const page = String(pageNumber).padStart(3, '0');
  const key = `${assetId}:${page}`;
  let hocr = state.ocrCache.get(key);
  if (hocr === undefined) {
    try {
      const response = await fetch(`/ocr/${encodeURIComponent(assetId)}/page-${page}.hocr?v=2`);
      hocr = response.ok ? await response.text() : null;
    } catch {
      hocr = null;
    }
    state.ocrCache.set(key, hocr);
  }
  if (!hocr) return false;

  return renderHocrText(hocr, viewport, container);
}

function readerFileTimings(bookId, openedAt) {
  if (!bookId || !Number.isFinite(openedAt) || !performance.getEntriesByType) return [];
  const fileUrl = new URL(`/api/books/${encodeURIComponent(bookId)}/file`, window.location.origin).href;
  return performance.getEntriesByType('resource')
    .filter((entry) => entry.name === fileUrl && entry.startTime >= openedAt)
    .slice(-20)
    .map((entry) => ({
      startMs: Math.round(entry.startTime - openedAt),
      totalMs: Math.round(entry.duration),
      ttfbMs: entry.requestStart > 0 && entry.responseStart > 0
        ? Math.round(entry.responseStart - entry.requestStart) : null,
      downloadMs: entry.responseStart > 0 && entry.responseEnd >= entry.responseStart
        ? Math.round(entry.responseEnd - entry.responseStart) : null,
      bytes: entry.encodedBodySize || 0,
      serverMs: Object.fromEntries((entry.serverTiming || [])
        .filter((metric) => ['app', 'storage'].includes(metric.name))
        .map((metric) => [metric.name, Math.round(metric.duration)])),
    }));
}

function readerPerf() {
  const renders = state.perf?.renders || [];
  const lastPhase = state.perf?.phases?.at(-1) || null;
  const average = renders.length
    ? renders.reduce((sum, value) => sum + value, 0) / renders.length
    : null;
  return {
    book: state.book?.title || null,
    pages: state.numPages,
    page: state.page,
    pdfLoadMs: state.perf?.pdfLoadMs ?? null,
    beforePdfMs: state.perf?.beforePdfMs ?? null,
    labelsMs: state.perf?.labelsMs ?? null,
    fileRequests: readerFileTimings(state.book ? bookRequestId(state.book) : null, state.perf?.openedAt),
    firstPageMs: state.perf?.firstPageMs ?? null,
    renders: renders.length,
    averageRenderMs: average === null ? null : Math.round(average),
    maxRenderMs: renders.length ? Math.round(Math.max(...renders)) : null,
    lastCanvasMs: lastPhase?.canvas ?? null,
    lastTextMs: lastPhase?.text ?? null,
    heapMB: performance.memory
      ? Math.round(performance.memory.usedJSHeapSize / 1048576)
      : null,
    scale: state.scale,
  };
}

function updatePerfPanel() {
  if (!perfPanel || perfPanel.hidden) return;
  const perf = readerPerf();
  const format = (value) => (value === null || value === undefined ? '—' : value);
  perfBody.textContent = [
    `Kitap: ${perf.book || '—'}`,
    `Sayfa: ${perf.page} / ${perf.pages || '—'}`,
    `PDF yükleme: ${format(perf.pdfLoadMs && Math.round(perf.pdfLoadMs))} ms`,
    `İlk sayfa: ${format(perf.firstPageMs && Math.round(perf.firstPageMs))} ms`,
    `Render: ${perf.renders} · ort. ${format(perf.averageRenderMs)} ms · max ${format(perf.maxRenderMs)} ms`,
    `Son: canvas ${format(perf.lastCanvasMs)} ms · text/OCR ${format(perf.lastTextMs)} ms`,
    `Heap: ${format(perf.heapMB)} MB`,
    `Zoom: ${Math.round((perf.scale || 0) * 100)}%`,
  ].join('\n');
}

function recordRender(milliseconds, phase = null) {
  if (!state.perf) return;
  state.perf.renders.push(milliseconds);
  if (phase) state.perf.phases.push(phase);
  if (state.perf.firstPageMs === null) {
    state.perf.firstPageMs = performance.now() - state.perf.openedAt;
  }
  updatePerfPanel();
}

async function stressPages(count = 20) {
  if (!state.pdf) return null;
  const start = state.page;
  for (let index = 0; index < count; index += 1) {
    const target = Math.min(state.numPages, start + index);
    if (target !== state.page) await goToPage(target);
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  const result = readerPerf();
  console.info('[reader perf]', result);
  updatePerfPanel();
  return result;
}

function createScrollPane(pageNumber, width, height) {
  const wrap = document.createElement('div');
  wrap.className = 'page-wrap scroll-page';
  wrap.style.width = `${Math.floor(width)}px`;
  wrap.style.height = `${Math.floor(height)}px`;
  const pane = {
    pageWrap: wrap,
    canvas: null,
    textLayer: null,
    highlights: null,
    pageNumber,
    viewport: null,
    rendered: false,
    rendering: false,
  };
  wrap.__pane = pane;
  return pane;
}

function ensureScrollPaneElements(pane) {
  if (pane.canvas) return;
  const canvas = document.createElement('canvas');
  const textLayer = document.createElement('div');
  textLayer.className = 'textLayer';
  const highlights = document.createElement('div');
  highlights.className = 'highlights';
  pane.pageWrap.append(canvas, textLayer, highlights);
  pane.canvas = canvas;
  pane.textLayer = textLayer;
  pane.highlights = highlights;
  textLayer.addEventListener('mouseup', () => setTimeout(() => onSelection(pane), 0));
}

async function renderScrollPane(pane) {
  if (!state.scrollMode || pane.rendered || pane.rendering) return;
  ensureScrollPaneElements(pane);
  pane.rendering = true;
  const token = state.scrollToken;
  try {
    const result = await renderPagePane(pane.pageNumber, pane, state.scale, state.rotation, false);
    if (!result || token !== state.scrollToken) return;
    pane.viewport = result.viewport;
    renderHighlightsFor(pane.pageNumber, result.viewport, pane.highlights);
    pane.rendered = true;
    raRefresh();
    try { result.page.cleanup(); } catch { /* noop */ }
  } catch (error) {
    console.warn('scroll page failed', pane.pageNumber, error.message);
  } finally {
    pane.rendering = false;
  }
}

function scrollToPage(pageNumber) {
  const pane = state.scrollPanes[pageNumber - 1];
  if (!pane) return;
  resetStickyDrags();
  state.page = pageNumber;
  updatePageUi();
  updateUrl();
  saveProgress();
  pane.pageWrap.scrollIntoView({ block: 'start' });
}

function buildScrollPanes(width, height) {
  if (state.scrollObserver) state.scrollObserver.disconnect();
  state.scrollToken += 1;
  scrollPages.replaceChildren();
  state.scrollPanes = [];
  const fragment = document.createDocumentFragment();
  for (let pageNumber = 1; pageNumber <= state.numPages; pageNumber += 1) {
    const pane = createScrollPane(pageNumber, width, height);
    state.scrollPanes.push(pane);
    fragment.appendChild(pane.pageWrap);
  }
  scrollPages.appendChild(fragment);
  state.scrollObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const pane = entry.target.__pane;
      if (pane) renderScrollPane(pane);
    });
  }, { root: pageArea, rootMargin: '700px 0px' });
  state.scrollPanes.forEach((pane) => state.scrollObserver.observe(pane.pageWrap));
}

async function startScrollMode(forcedScale = null) {
  if (!state.pdf || state.scrollMode) return;
  dropHighlights();
  const current = await state.pdf.getPage(state.page);
  const base = current.getViewport({ scale: 1, rotation: state.rotation });
  try { current.cleanup(); } catch { /* noop */ }
  const scale = forcedScale || Math.min(initialScaleCap(), fitScale(base, 1));
  state.scale = scale;
  state.initialFit = false;
  state.twoPage = false;
  state.secondPage = null;
  state.secondViewport = null;
  state.scrollMode = true;
  buildScrollPanes(Math.floor(base.width * scale), Math.floor(base.height * scale));

  pageWrap.hidden = true;
  pageWrap2.hidden = true;
  scrollPages.hidden = false;
  pageLoading.hidden = true;
  reader.classList.add('scroll-mode');
  scrollBtn.classList.add('active');
  scrollBtn.setAttribute('aria-pressed', 'true');
  updatePageUi();
  updateZoomLabel();
  updateUrl();
  setTimeout(() => scrollToPage(state.page), 0);
}

async function rebuildScrollMode() {
  if (!state.scrollMode || !state.pdf) return;
  dropHighlights();
  const current = await state.pdf.getPage(state.page);
  const base = current.getViewport({ scale: 1, rotation: state.rotation });
  try { current.cleanup(); } catch { /* noop */ }
  buildScrollPanes(Math.floor(base.width * state.scale), Math.floor(base.height * state.scale));
  updateZoomLabel();
  scrollToPage(state.page);
}

function stopScrollMode(renderAfter = true) {
  if (!state.scrollMode) return;
  dropHighlights();
  state.scrollMode = false;
  state.scrollToken += 1;
  if (state.scrollObserver) state.scrollObserver.disconnect();
  state.scrollObserver = null;
  state.scrollPanes = [];
  scrollPages.replaceChildren();
  scrollPages.hidden = true;
  pageWrap.hidden = false;
  pageWrap2.hidden = !state.twoPage;
  reader.classList.remove('scroll-mode');
  scrollBtn.classList.remove('active');
  scrollBtn.setAttribute('aria-pressed', 'false');
  if (renderAfter) {
    state.scale = 0;
    state.initialFit = true;
    state.secondPage = state.twoPage && state.page < state.numPages ? state.page + 1 : null;
    renderPage();
  }
}

// The text layer's box. pdf.js words are positioned (in percent) on the unrotated page, so the layer is given the
// unrotated size and turned with the page by CSS ([data-main-rotation] in styles.css); otherwise the layer has
// the size of the page as shown.
function setTextLayerFrame(layer, viewport, turned) {
  const turn = ((Math.round(viewport.rotation) % 360) + 360) % 360;
  const sideways = turned && (turn === 90 || turn === 270);
  layer.style.width = `${Math.floor(sideways ? viewport.height : viewport.width)}px`;
  layer.style.height = `${Math.floor(sideways ? viewport.width : viewport.height)}px`;
  if (turned && turn) layer.setAttribute('data-main-rotation', String(turn));
  else layer.removeAttribute('data-main-rotation');
}

async function renderPagePane(pageNumber, pane, scale, rotationOffset, isPrimary) {
  const pdf = state.pdf;
  const renderToken = Symbol();
  pane.textLayer.pdfRenderToken = renderToken;
  const isCurrent = () => state.pdf === pdf && pane.textLayer.pdfRenderToken === renderToken;
  pane.pageWrap.querySelector('.pdf-link-layer')?.remove();
  const page = await pdf.getPage(pageNumber);
  if (!isCurrent()) return null;
  const viewport = page.getViewport({ scale, rotation: (page.rotate + rotationOffset) % 360 });
  // 2x DPR quadruples canvas pixels; 1.5x keeps text sharp while cutting
  // the first-page raster cost (~45%) on 2000-page / high-DPI screens.
  const outputScale = Math.min(window.devicePixelRatio || 1, 1.5);
  pane.canvas.width = Math.floor(viewport.width * outputScale);
  pane.canvas.height = Math.floor(viewport.height * outputScale);
  pane.canvas.style.width = `${Math.floor(viewport.width)}px`;
  pane.canvas.style.height = `${Math.floor(viewport.height)}px`;
  pane.pageWrap.style.width = `${Math.floor(viewport.width)}px`;
  pane.pageWrap.style.height = `${Math.floor(viewport.height)}px`;
  setTextLayerFrame(pane.textLayer, viewport, false);
  pane.textLayer.style.setProperty('--scale-factor', String(viewport.scale));
  pane.textLayer.style.setProperty('--total-scale-factor', String(viewport.scale));

  const context = pane.canvas.getContext('2d', { alpha: false });
  const task = page.render({
    canvasContext: context,
    viewport,
    transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null,
  });
  if (isPrimary) state.renderTask = task;
  else state.secondRenderTask = task;
  try {
    await task.promise;
  } catch (error) {
    if (error?.name === 'RenderingCancelledException') return null;
    throw error;
  }
  const canvasEnd = performance.now();
  if (!isCurrent()) return null;

  // Render off-DOM so an old text/structure request cannot overwrite a new
  // page or book after the canvas has finished.
  const textContainer = pane.textLayer.cloneNode(false);
  textContainer.removeAttribute('id');
  textContainer.removeAttribute('lang');
  let structure = null;
  let textLang = '';
  const usedOcr = await renderOcrLayer(viewport, pageNumber, textContainer);
  if (!isCurrent()) return null;
  if (usedOcr) textLang = textContainer.getAttribute('lang') || '';
  if (!usedOcr) {
    try {
      const [textContent, tree] = await Promise.all([
        page.getTextContent({ includeMarkedContent: true }),
        page.getStructTree().catch(error => {
          console.warn('PDF structure unavailable', error.message);
          return null;
        }),
      ]);
      if (!isCurrent()) return null;
      textLang = typeof textContent.lang === 'string' ? textContent.lang : '';
      const textLayer = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: textContainer,
        viewport,
      });
      await textLayer.render();
      if (!isCurrent()) return null;
      structure = buildPdfStructure(tree, textContainer);
      if (structure && textLang && !structure.hasAttribute('lang')) structure.lang = textLang;
    } catch (error) {
      console.warn('text layer failed', error);
    }
  }
  if (!isCurrent()) return null;
  pane.pageWrap.querySelector('.pdf-structure')?.remove();
  // pdf.js lays its words out on the page as it is stored and relies on the layer being turned with the page.
  // The hOCR words are placed on the turned page already, so that layer stays as it is.
  setTextLayerFrame(pane.textLayer, viewport, !usedOcr);
  const textFragment = document.createDocumentFragment();
  while (textContainer.firstChild) textFragment.append(textContainer.firstChild);
  pane.textLayer.replaceChildren(textFragment);
  if (textLang) pane.textLayer.lang = textLang;
  else pane.textLayer.removeAttribute('lang');
  if (structure) pane.pageWrap.insertBefore(structure, pane.textLayer);
  applySearchHighlight(pane.textLayer);
  // Links are optional metadata; they must not delay first-page display.
  void renderPdfLinks({ page, pdf, viewport, container: pane.pageWrap, isCurrent,
    onNavigate: goToPage,
    labels: { group: t('Sayfa bağlantıları'), external: t('Bağlantıyı yeni sekmede aç'), internal: t('Kitap içi bağlantıyı aç') },
  }).catch(error => console.warn('PDF links unavailable:', error.message));
  return { page, viewport, canvasEnd, textEnd: performance.now() };
}

async function renderPage() {
  if (!state.pdf || state.scrollMode) return;
  dropHighlights();
  reader.setAttribute('aria-busy', 'true');
  const perfStart = performance.now();
  const firstRender = !state.perf || state.perf.firstPageMs === null;
  pageLoading.hidden = !firstRender;
  for (const task of [state.renderTask, state.secondRenderTask]) {
    if (task) {
      try { task.cancel(); } catch { /* noop */ }
    }
  }
  state.renderTask = null;
  state.secondRenderTask = null;

  const columns = state.twoPage && state.page < state.numPages ? 2 : 1;
  const firstPage = await state.pdf.getPage(state.page);
  const base = firstPage.getViewport({ scale: 1 });
  if (!state.scale || state.scale <= 0) {
    const fitted = state.fitMode === 'page' ? fitPageScale(base, columns) : fitScale(base, columns);
    state.scale = state.initialFit ? Math.min(initialScaleCap(), fitted) : fitted;
    state.initialFit = false;
  }
  const primaryPane = { pageWrap, canvas, textLayer: textLayerEl, highlights: highlightsEl };
  const secondaryPane = { pageWrap: pageWrap2, canvas: canvas2, textLayer: textLayer2, highlights: highlights2 };
  state.secondPage = state.twoPage && state.page < state.numPages ? state.page + 1 : null;
  pageWrap2.hidden = !state.secondPage;
  if (!state.secondPage) {
    pageWrap2.querySelector('.pdf-structure')?.remove();
    pageWrap2.querySelector('.pdf-link-layer')?.remove();
    textLayer2.replaceChildren();
    highlights2.replaceChildren();
  }

  const primary = await renderPagePane(state.page, primaryPane, state.scale, state.rotation, true);
  if (!primary) {
    pageLoading.hidden = true;
    reader.setAttribute('aria-busy', 'false');
    return;
  }
  state.viewport = primary.viewport;
  let secondary = null;
  if (state.secondPage) {
    secondary = await renderPagePane(state.secondPage, secondaryPane, state.scale, state.rotation, false);
    state.secondViewport = secondary?.viewport || null;
  } else {
    state.secondViewport = null;
  }

  updatePageUi();
  updateZoomLabel();
  renderHighlights();
  renderStickyNotes();
  if (!tocPanel.hidden && !tocView.hidden) renderToc();
  if (!pagesView.hidden) updateThumbActive();
  saveProgress();
  updateUrl();
  pageLoading.hidden = true;
  recordRender(primary.textEnd - perfStart, {
    canvas: Math.round(primary.canvasEnd - perfStart),
    text: Math.round(primary.textEnd - primary.canvasEnd),
  });
  try { firstPage.cleanup(); } catch { /* noop */ }
  if (secondary) {
    try { secondary.page.cleanup(); } catch { /* noop */ }
  }
  applySearchHighlight(textLayerEl);
  applySearchHighlight(textLayer2);
  raRefresh();
  reader.setAttribute('aria-busy', 'false');
}

function renderHighlightsFor(pageNumber, viewport, container) {
  const scale = viewport.scale;
  container.replaceChildren();
  state.annotations
    .filter((annotation) => Number(annotation.anchor?.page) === pageNumber)
    .forEach((annotation) => {
      const rects = Array.isArray(annotation.anchor?.rects) ? annotation.anchor.rects : [];
      rects.forEach((stored) => {
        const rect = rectForViewport(stored, annotation.anchor?.rotation, viewport, state.rotation);
        const box = document.createElement('div');
        box.className = `hl ${annotation.color || 'yellow'}${String(annotation.id) === String(state.activeAnnotationId) ? ' active' : ''}`;
        box.style.left = `${rect[0] * scale}px`;
        box.style.top = `${rect[1] * scale}px`;
        box.style.width = `${rect[2] * scale}px`;
        box.style.height = `${rect[3] * scale}px`;
        container.appendChild(box);
      });
    });
}

function renderHighlights() {
  if (state.scrollMode) {
    state.scrollPanes.forEach((pane) => {
      if (pane.viewport) renderHighlightsFor(pane.pageNumber, pane.viewport, pane.highlights);
    });
    return;
  }
  if (state.viewport) renderHighlightsFor(state.page, state.viewport, highlightsEl);
  if (state.secondPage && state.secondViewport) {
    renderHighlightsFor(state.secondPage, state.secondViewport, highlights2);
  }
}

function mergeRects(raw) {
  const items = raw
    .filter((rect) => rect[2] >= 3 && rect[3] >= 3 && rect.every(Number.isFinite))
    .map(([x, y, w, h]) => ({ x, y, w, h }))
    .sort((a, b) => a.y - b.y || a.x - b.x);

  const lines = [];
  for (const rect of items) {
    const line = lines.find((candidate) =>
      Math.abs(candidate.y - rect.y) <= Math.max(2, rect.h * 0.4)
      && rect.x <= candidate.x + candidate.w + 14);
    if (line) {
      const right = Math.max(line.x + line.w, rect.x + rect.w);
      line.x = Math.min(line.x, rect.x);
      line.w = right - line.x;
      line.h = Math.max(line.h, rect.h);
      line.y = Math.min(line.y, rect.y);
    } else {
      lines.push({ ...rect });
    }
  }
  return lines.map((line) => [line.x, line.y, line.w, line.h]);
}

function clearPending(container = highlightsEl) {
  container.querySelectorAll('.pending').forEach((element) => element.remove());
}

function setHighlightColor(color) {
  state.highlightColor = ['yellow', 'green', 'blue', 'pink', 'lavender', 'cream'].includes(color) ? color : 'yellow';
  hlBar.dataset.color = state.highlightColor;
  hlColors.querySelectorAll('.hl-color').forEach((button) => {
    button.classList.toggle('active', button.dataset.color === state.highlightColor);
  });
}

function renderPending(rects, container = highlightsEl, scale = state.viewport?.scale || 1) {
  clearPending(highlightsEl);
  clearPending(highlights2);
  state.scrollPanes.forEach((pane) => clearPending(pane.highlights));
  rects.forEach((rect) => {
    const box = document.createElement('div');
    box.className = `hl ${state.highlightColor} pending`;
    box.style.left = `${rect[0] * scale}px`;
    box.style.top = `${rect[1] * scale}px`;
    box.style.width = `${rect[2] * scale}px`;
    box.style.height = `${rect[3] * scale}px`;
    container.appendChild(box);
  });
}

const COLOR_ORDER = ['yellow', 'green', 'blue', 'pink', 'lavender', 'cream'];
const COLOR_LABELS = { yellow: 'Sarı', green: 'Yeşil', blue: 'Mavi', pink: 'Pembe', lavender: 'Lila', cream: 'Krem', bookmark: t('Yer imi') };

function annotationOwnerId() {
  if (state.user?.id) return state.user.id;
  try { return localStorage.getItem('offlineAnnotationUser'); } catch { return null; }
}

function formatNoteDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const age = Date.now() - date.getTime();
  if (age < 60 * 1000) return 'az önce';
  if (age < 60 * 60 * 1000) return `${Math.floor(age / 60000)} dk önce`;
  if (age < 24 * 60 * 60 * 1000) return `${Math.floor(age / 3600000)} sa önce`;
  if (age < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(age / 86400000)} gün önce`;
  return new Intl.DateTimeFormat(getLang() === 'en' ? 'en-GB' : 'tr-TR', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

async function updateAnnotation(id, changes, expected = state.annotations.find(item => item.id === id)) {
  const ownerId = annotationOwnerId();
  const edited = await editLocalAnnotation(id, changes, ownerId, expected);
  state.annotations = await listLocalAnnotations(edited.asset_id, ownerId);
  renderNotes(); renderHighlights(); renderStickyNotes();
  if (navigator.onLine) syncReaderAnnotations(edited.asset_id, ownerId).catch(() => {});
  return edited;
}

// ---- sticky notes -------------------------------------------------------------------------
const STICKY_DEFAULT = { w: 0.28, h: 0.22 };
const STICKY_MIN_W = 0.06;
const STICKY_MIN_H = 0.05;
const STICKY_RENDER_MIN_W = 96;
const STICKY_RENDER_MIN_H = 56;
const STICKY_MAX_W = 0.68;
const STICKY_MAX_H = 0.62;
const stickyGeometryQueues = new Map();
const stickyDrags = new Map();
const stickyConfirmed = new Map();
let stickyRenderPending = false;
const STICKY_COLORS = ['yellow', 'green', 'blue', 'pink', 'lavender', 'cream'];
const isSticky = (annotation) => Boolean(annotation?.anchor?.sticky && STICKY_COLORS.includes(annotation.color));
const stickyTone = (annotation) => STICKY_COLORS.includes(annotation?.color) ? annotation.color : 'yellow';
function stickyStorageKey() {
  try { return `stickyNotesHidden:${annotationOwnerId() || storageUserKey()}`; } catch { return 'stickyNotesHidden'; }
}
function stickyClamp(value, min, max) { return Math.min(max, Math.max(min, Number(value) || 0)); }
// With the page area given, the stored size never drops below what the card can actually draw
// (STICKY_RENDER_MIN_*), so the saved size and the visible size stay the same.
function normalizeSticky(sticky = {}, area = null) {
  // A pixel floor that would not even fit under the maximum (a tiny page area) is ignored here, so the
  // stored size never snaps to the maximum; the card is still drawn at its pixel minimum.
  const floorW = area?.width ? STICKY_RENDER_MIN_W / area.width : 0;
  const floorH = area?.height ? STICKY_RENDER_MIN_H / area.height : 0;
  const minW = floorW > 0 && floorW <= STICKY_MAX_W ? Math.max(STICKY_MIN_W, floorW) : STICKY_MIN_W;
  const minH = floorH > 0 && floorH <= STICKY_MAX_H ? Math.max(STICKY_MIN_H, floorH) : STICKY_MIN_H;
  const w = stickyClamp(sticky.w || STICKY_DEFAULT.w, minW, STICKY_MAX_W);
  const h = stickyClamp(sticky.h || STICKY_DEFAULT.h, minH, STICKY_MAX_H);
  return { v: 1, w, h,
    x: stickyClamp(sticky.x || 0, 0, 1 - w),
    y: stickyClamp(sticky.y || 0, 0, 1 - h),
    pinned: Boolean(sticky.pinned), translucent: Boolean(sticky.translucent) };
}
function stickyVisible() {
  return !state.stickyHidden;
}
function confirmedStickyGeometry(id) {
  const sticky = stickyConfirmed.get(String(id));
  return sticky ? { ...sticky } : null;
}
function rememberStickyGeometry(id, sticky) {
  stickyConfirmed.set(String(id), normalizeSticky(sticky));
}
function releaseStickyDrag(entry) {
  if (!entry || entry.settled) return;
  entry.settled = true;
  stickyDrags.delete(entry.id);
  entry.card?.classList.remove('dragging', 'resizing');
  if (!stickyDrags.size && stickyRenderPending) {
    stickyRenderPending = false;
    renderStickyNotes();
  }
}
function resetStickyDrags() {
  for (const entry of stickyDrags.values()) {
    entry.settled = true;
    entry.card?.classList.remove('dragging', 'resizing');
  }
  stickyDrags.clear();
  stickyRenderPending = false;
}
function updateStickyToggle() {
  if (!stickyToggleBtn) return;
  const visible = stickyVisible();
  const name = t(visible ? 'Notları gizle' : 'Notları göster');
  // The eye is an icon button: its name says what pressing it does, not what state it is in.
  stickyToggleBtn.setAttribute('aria-label', name);
  stickyToggleBtn.title = t(visible ? 'Yapışkan notları gizle' : 'Yapışkan notları göster');
  stickyToggleBtn.querySelector('.tb-ico').innerHTML = visible ? TB_ICONS.eye : TB_ICONS.eyeOff;
  const phoneRow = document.getElementById('phoneToggleNotesBtn');
  if (phoneRow) phoneRow.textContent = name;
}
function setStickyHidden(hidden, { persist = true } = {}) {
  state.stickyHidden = Boolean(hidden);
  if (persist) { try { localStorage.setItem(stickyStorageKey(), state.stickyHidden ? '1' : '0'); } catch { /* storage disabled */ } }
  if (stickyLayer) stickyLayer.hidden = state.stickyHidden;
  updateStickyToggle();
  renderStickyNotes();
}
function loadStickyHidden() {
  try { return localStorage.getItem(stickyStorageKey()) === '1'; } catch { return false; }
}
function resetStickyReaderState() {
  resetStickyDrags();
  stickyConfirmed.clear();
  stickyEpubHref = null;
  state.stickyPlacement = false;
  state.stickyDraft = null;
  state.stickyEditing = null;
  state.stickyLastDeleted = null;
  state.stickyReturnFocus = null;
  clearTimeout(state.stickyUndoTimer);
  stickyEditorBackdrop.hidden = true;
  stickyUndoBar.hidden = true;
  document.body.classList.remove('sticky-editor-open');
  stickyAddBtn?.setAttribute('aria-pressed', 'false');
  pageArea.classList.remove('sticky-placing');
  state.stickyHidden = loadStickyHidden();
  if (stickyLayer) stickyLayer.hidden = state.stickyHidden;
  updateStickyToggle();
}
function stickyAreaRect(annotation) {
  const area = pageArea?.getBoundingClientRect();
  if (!area) return null;
  if (state.epubMode) {
    // The reference is the page on screen, not the chapter: the chapter's frame is several pages wide
    // and slides sideways as the book is turned, so sizes measured against it were huge and moved with the page.
    if (!epubView.querySelector('iframe')) return null;
    const rect = epubView.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    return { left: rect.left - area.left + pageArea.scrollLeft, top: rect.top - area.top + pageArea.scrollTop,
      width: rect.width, height: rect.height };
  }
  const wrap = Number(annotation?.anchor?.page) === Number(state.secondPage) && state.secondPage ? pageWrap2 : pageWrap;
  if (!wrap || wrap.hidden) return null;
  const rect = wrap.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  return { left: rect.left - area.left + pageArea.scrollLeft, top: rect.top - area.top + pageArea.scrollTop,
    width: rect.width, height: rect.height };
}
function stickyCard(annotation) {
  const sticky = normalizeSticky(annotation.anchor?.sticky);
  const area = stickyAreaRect(annotation);
  if (!area) return null;
  if (annotation.id !== 'sticky-draft' && !stickyConfirmed.has(String(annotation.id))) rememberStickyGeometry(annotation.id, sticky);
  const card = document.createElement('article');
  card.className = `sticky-note ${stickyTone(annotation)}${sticky.translucent ? ' translucent' : ''}${String(annotation.id) === String(state.activeAnnotationId) ? ' active' : ''}`;
  card.dataset.annotationId = annotation.id;
  const maxWidth = Math.max(STICKY_RENDER_MIN_W, Math.min(area.width, pageArea.clientWidth - 16));
  const width = Math.min(Math.max(STICKY_RENDER_MIN_W, sticky.w * area.width), maxWidth);
  const height = Math.min(Math.max(STICKY_RENDER_MIN_H, sticky.h * area.height), Math.max(STICKY_RENDER_MIN_H, pageArea.clientHeight - 16));
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
  const rawLeft = area.left + sticky.x * area.width;
  const rawTop = area.top + sticky.y * area.height;
  const visibleLeft = pageArea.scrollLeft + 8;
  const visibleTop = pageArea.scrollTop + 8;
  card.style.left = `${Math.min(Math.max(rawLeft, visibleLeft), pageArea.scrollLeft + pageArea.clientWidth - width - 8)}px`;
  card.style.top = `${Math.min(Math.max(rawTop, visibleTop), pageArea.scrollTop + pageArea.clientHeight - height - 8)}px`;
  card.tabIndex = 0;
  card.setAttribute('role', 'group');
  const title = annotation.note ? String(annotation.note).slice(0, 120) : t('Yapışkan not');
  card.setAttribute('aria-label', `${t('Yapışkan not')}: ${title}`);
  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'sticky-grip';
  grip.setAttribute('aria-label', t('Notu taşı. Ok tuşlarıyla taşıyın; Shift daha büyük adım.'));
  grip.title = t('Notu taşı');
  grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
  card.appendChild(grip);
  if (sticky.pinned) { const pin = document.createElement('span'); pin.className = 'sticky-pin'; pin.setAttribute('aria-hidden', 'true'); card.appendChild(pin); }
  const body = document.createElement('div'); body.className = 'sticky-body'; body.textContent = annotation.note || t('Not yazmak için tıklayın');
  card.appendChild(body);
  const resize = document.createElement('button');
  resize.type = 'button';
  resize.className = 'sticky-resize';
  resize.setAttribute('aria-label', t('Notu boyutlandır. Ok tuşlarıyla boyutlandırın; Shift daha büyük adım.'));
  resize.title = t('Notu boyutlandır');
  resize.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
  card.appendChild(resize);
  bindStickyGeometry(card, annotation, grip, resize);
  card.addEventListener('focusin', () => { state.activeAnnotationId = annotation.id; card.classList.add('active'); });
  card.addEventListener('click', (event) => {
    if (event.target.closest('.sticky-grip, .sticky-resize')) return;
    if (window.getSelection()?.toString().trim()) return;
    event.stopPropagation();
    state.activeAnnotationId = annotation.id;
    openStickyEditor(annotation);
  });
  card.addEventListener('keydown', (event) => {
    if (event.target !== card) {
      if (event.target.closest('.sticky-grip, .sticky-resize')
        && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); state.activeAnnotationId = annotation.id; openStickyEditor(annotation); }
  });
  return card;
}
function epubStickyRange(annotation) {
  const contents = state.epubEngine?.rendition?.getContents?.() || [];
  for (const item of contents) {
    try { const range = item.range?.(annotation.anchor?.cfi); if (range) return range; } catch { /* not in this section */ }
  }
  return null;
}
function renderStickyNotes() {
  if (!stickyLayer) return;
  for (const [id, entry] of stickyDrags) {
    if (!entry.card?.isConnected) {
      entry.settled = true;
      stickyDrags.delete(id);
    }
  }
  if (stickyDrags.size) {
    stickyRenderPending = true;
    return;
  }
  stickyRenderPending = false;
  const focused = document.activeElement;
  const focusedCard = focused?.closest?.('.sticky-note');
  const focusedId = focusedCard?.dataset.annotationId;
  const focusedHandle = focused?.classList?.contains('sticky-grip') ? '.sticky-grip'
    : focused?.classList?.contains('sticky-resize') ? '.sticky-resize' : null;
  stickyLayer.replaceChildren();
  stickyLayer.hidden = state.stickyHidden;
  updateStickyToggle();
  if (!state.book || reader.hidden || state.stickyHidden) return;
  const annotations = state.annotations.filter(isSticky).filter((annotation) => {
    if (state.epubMode) return annotation.anchor?.type === 'epub' && Boolean(epubStickyRange(annotation))
      && (state.epubEngine?.isCfiOnCurrentPage?.(annotation.anchor.cfi) ?? true);
    return Number(annotation.anchor?.page) === state.page || (state.secondPage && Number(annotation.anchor?.page) === state.secondPage);
  });
  if (state.stickyDraft) annotations.push({ id: 'sticky-draft', anchor: state.stickyDraft.anchor, color: state.stickyDraft.color,
    note: state.stickyDraft.text || t('Not yazmak için tıklayın'), created_at: state.stickyDraft.createdAt, updated_at: state.stickyDraft.createdAt });
  for (const annotation of annotations) {
    const card = stickyCard(annotation);
    if (card) {
      if (annotation.id === 'sticky-draft') {
        card.classList.add('draft');
        card.addEventListener('click', (event) => { event.stopPropagation(); openStickyEditor({ draft: state.stickyDraft }); });
      }
      stickyLayer.appendChild(card);
    }
  }
  if (focusedId && focusedHandle) {
    stickyCardById(focusedId)?.querySelector(focusedHandle)?.focus?.({ preventScroll: true });
  } else if (focusedId && focusedCard) {
    stickyCardById(focusedId)?.focus?.({ preventScroll: true });
  }
}
function stickyCardById(id) {
  return stickyLayer?.querySelector(`[data-annotation-id="${CSS.escape(String(id))}"]`) || null;
}
function applyStickyCardGeometry(card, area, sticky) {
  card.style.left = `${area.left + sticky.x * area.width}px`;
  card.style.top = `${area.top + sticky.y * area.height}px`;
  card.style.width = `${Math.max(STICKY_RENDER_MIN_W, sticky.w * area.width)}px`;
  card.style.height = `${Math.max(STICKY_RENDER_MIN_H, sticky.h * area.height)}px`;
}
async function persistStickyGeometry(annotation, geometry, focusSelector = null, { render = true, previousSticky = null } = {}) {
  const sticky = normalizeSticky({ ...(annotation.anchor?.sticky || {}), ...geometry });
  let saved;
  try {
    if (state.localDocument?.id) {
      saved = await saveLocalDocumentNote({ id: annotation.id, ownerId: localOwnerId(), docId: state.localDocument.id,
        anchor: { ...(annotation.anchor || {}), sticky }, color: annotation.color, note: annotation.note,
        selectedText: annotation.selected_text });
    } else {
      saved = await editLocalAnnotation(annotation.id, { sticky }, annotationOwnerId());
    }
  } catch (error) {
    console.error(error);
    const rollback = confirmedStickyGeometry(annotation.id) || previousSticky;
    if (rollback && annotation.anchor) {
      annotation.anchor = { ...annotation.anchor, sticky: normalizeSticky(rollback) };
      if (!state.localDocument?.id) {
        try { await editLocalAnnotation(annotation.id, { sticky: rollback }, annotationOwnerId()); } catch { /* retain the last good local geometry */ }
      }
    }
    renderStickyNotes();
    toast(t('Not konumu kaydedilemedi'));
    return null;
  }

  // The local write succeeded. Never roll this back because a later read,
  // render, focus or background sync step failed.
  try {
    if (state.localDocument?.id) {
      state.annotations = state.annotations.map((item) => item.id === saved.id ? saved : item);
    } else if (render) {
      state.annotations = await listLocalAnnotations(saved.asset_id, annotationOwnerId());
      renderNotes(); renderHighlights(); renderStickyNotes();
      if (navigator.onLine) syncReaderAnnotations(saved.asset_id, annotationOwnerId()).catch(() => {});
    } else {
      state.annotations = await listLocalAnnotations(saved.asset_id, annotationOwnerId());
    }
    state.activeAnnotationId = saved?.id || annotation.id;
    if (saved && annotation) Object.assign(annotation, saved);
    if (saved && !state.localDocument?.id) {
      const ownerId = annotationOwnerId();
      if (navigator.onLine) await syncReaderAnnotations(saved.asset_id, ownerId).catch(() => {});
      const fresh = (await listLocalAnnotations(saved.asset_id, ownerId)).find((item) => String(item.id) === String(saved.id));
      if (fresh) Object.assign(annotation, fresh);
    }
    if (saved) rememberStickyGeometry(annotation.id, saved.anchor?.sticky || sticky);
    if (render) renderStickyNotes();
    if (focusSelector) {
      const focusHandle = () => {
        const card = stickyCardById(annotation.id) || stickyLayer?.querySelector('.sticky-note');
        card?.querySelector(focusSelector)?.focus?.({ preventScroll: true });
      };
      requestAnimationFrame(() => requestAnimationFrame(focusHandle));
    }
  } catch (error) {
    console.warn('sticky geometry post-write step failed', error);
  }
  return saved;
}
function enqueueStickyGeometrySave(annotation, geometry, { focusSelector = null, render = false, previousSticky = null } = {}) {
  const id = String(annotation.id);
  const previous = stickyGeometryQueues.get(id) || Promise.resolve();
  const task = previous.catch(() => {}).then(() => persistStickyGeometry(annotation, geometry, focusSelector, { render, previousSticky }));
  stickyGeometryQueues.set(id, task);
  task.finally(() => {
    if (stickyGeometryQueues.get(id) === task) stickyGeometryQueues.delete(id);
  }).catch(() => {});
  return task;
}
function bindStickyGeometry(card, annotation, grip, resize) {
  let dirty = false;
  let keyboardOrigin = null;
  const area = stickyAreaRect(annotation);
  if (!area) return;
  const start = (event, mode) => {
    if (event.button !== undefined && event.button !== 0) return;
    const live = state.annotations.find((item) => String(item.id) === String(annotation.id)) || annotation;
    const initial = normalizeSticky(live.anchor?.sticky);
    const confirmed = confirmedStickyGeometry(live.id) || initial;
    const origin = { x: event.clientX, y: event.clientY };
    let moved = false;
    let finished = false;
    const target = mode === 'resize' ? resize : grip;
    const entry = { id: String(live.id), card, settled: false };
    stickyDrags.set(entry.id, entry);
    try { target.setPointerCapture?.(event.pointerId); } catch { /* optional */ }
    card.classList.add(mode === 'resize' ? 'resizing' : 'dragging');
    state.activeAnnotationId = live.id;
    event.preventDefault();
    event.stopPropagation();
    const move = (moveEvent) => {
      const dx = moveEvent.clientX - origin.x;
      const dy = moveEvent.clientY - origin.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
      let next;
      if (mode === 'resize') {
        next = normalizeSticky({ ...initial, w: initial.w + dx / area.width, h: initial.h + dy / area.height }, area);
      } else {
        next = normalizeSticky({ ...initial, x: initial.x + dx / area.width, y: initial.y + dy / area.height });
      }
      applyStickyCardGeometry(card, area, next);
    };
    const finish = async (endEvent) => {
      if (finished || entry.settled) return;
      finished = true;
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', finish);
      target.removeEventListener('pointercancel', cancel);
      target.removeEventListener('lostpointercapture', lost);
      try { target.releasePointerCapture?.(event.pointerId); } catch { /* optional */ }
      try {
        if (moved) {
          const dx = endEvent.clientX - origin.x;
          const dy = endEvent.clientY - origin.y;
          const geometry = normalizeSticky(mode === 'resize'
            ? { ...initial, w: initial.w + dx / area.width, h: initial.h + dy / area.height }
            : { ...initial, x: initial.x + dx / area.width, y: initial.y + dy / area.height }, area);
          live.anchor = { ...(live.anchor || {}), sticky: geometry };
          applyStickyCardGeometry(card, area, geometry);
          await enqueueStickyGeometrySave(live, geometry,
            { focusSelector: mode === 'resize' ? '.sticky-resize' : '.sticky-grip', previousSticky: confirmed });
        }
      } finally {
        releaseStickyDrag(entry);
        if (!stickyDrags.size) renderStickyNotes();
      }
    };
    const cancel = () => {
      if (finished || entry.settled) return;
      finished = true;
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', finish);
      target.removeEventListener('pointercancel', cancel);
      target.removeEventListener('lostpointercapture', lost);
      releaseStickyDrag(entry);
      if (!stickyDrags.size) renderStickyNotes();
    };
    const lost = () => cancel();
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', finish);
    target.addEventListener('pointercancel', cancel);
    target.addEventListener('lostpointercapture', lost);
  };
  grip.addEventListener('pointerdown', (event) => start(event, 'move'));
  resize.addEventListener('pointerdown', (event) => start(event, 'resize'));
  grip.addEventListener('click', (event) => event.stopPropagation());
  resize.addEventListener('click', (event) => event.stopPropagation());
  card.addEventListener('touchstart', (event) => event.stopPropagation(), { passive: true });

  const keyboardMove = (event, mode) => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const live = state.annotations.find((item) => String(item.id) === String(annotation.id)) || annotation;
    const current = normalizeSticky(live.anchor?.sticky);
    if (!keyboardOrigin) keyboardOrigin = confirmedStickyGeometry(live.id) || current;
    const step = event.shiftKey ? 0.05 : 0.01;
    const next = mode === 'resize'
      ? normalizeSticky({ ...current,
        w: current.w + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
        h: current.h + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0) }, area)
      : normalizeSticky({ ...current,
        x: current.x + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
        y: current.y + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0) });
    live.anchor = { ...(live.anchor || {}), sticky: next };
    applyStickyCardGeometry(card, area, next);
    dirty = true;
    state.activeAnnotationId = live.id;
  };
  const commit = async (mode) => {
    if (!dirty) return;
    dirty = false;
    const live = state.annotations.find((item) => String(item.id) === String(annotation.id)) || annotation;
    const geometry = { ...live.anchor.sticky };
    const previous = keyboardOrigin;
    keyboardOrigin = null;
    await enqueueStickyGeometrySave(live, geometry,
      { focusSelector: mode === 'resize' ? '.sticky-resize' : '.sticky-grip', previousSticky: previous });
  };
  for (const [role, mode] of [[grip, 'move'], [resize, 'resize']]) {
    role.addEventListener('keydown', (event) => keyboardMove(event, mode), true);
    role.addEventListener('keyup', (event) => { if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) commit(mode); }, true);
    role.addEventListener('blur', () => commit(mode));
  }
}
function beginStickyPlacement() {
  if (!state.book || !stickyAddBtn) return;
  state.stickyPlacement = true;
  stickyAddBtn.setAttribute('aria-pressed', 'true');
  pageArea.classList.add('sticky-placing');
  pageArea.focus({ preventScroll: true });
  toast(t('Not için sayfada bir konuma dokunun veya Enter’a basın'));
}
function cancelStickyPlacement() {
  state.stickyPlacement = false;
  if (stickyAddBtn) stickyAddBtn.setAttribute('aria-pressed', 'false');
  pageArea.classList.remove('sticky-placing');
}
function stickyAnchorAt(page, x, y, selected = null) {
  const position = normalizeSticky({ x, y });
  if (state.epubMode) {
    const cfi = selected?.cfiRange || selected?.cfi || currentEpubCfi();
    if (!cfi) return null;
    return { asset_version_id: state.book.asset_id, type: 'epub', cfi, href: state.epubProgress?.href || null,
      text_quote: selected?.text || null, sticky: position };
  }
  return { asset_version_id: state.book.asset_id, type: 'pdf', page: page || state.page, rects: [],
    text_quote: selected?.text ? { prefix: '', exact: selected.text, suffix: '' } : null, sticky: position };
}
function startStickyDraft(anchor, selectedText = null) {
  if (!anchor || !state.book) return;
  state.stickyHidden = false;
  state.stickyDraft = { anchor, selectedText, color: 'yellow', text: '', createdAt: new Date().toISOString() };
  state.stickyPlacement = false;
  stickyAddBtn?.setAttribute('aria-pressed', 'false');
  pageArea.classList.remove('sticky-placing');
  renderStickyNotes();
  openStickyEditor({ draft: state.stickyDraft });
}
function placeStickyAtPoint(event) {
  if (!state.stickyPlacement || !state.book) return;
  const target = event.target?.closest?.('.page-wrap');
  if (state.epubMode) {
    if (!epubView.querySelector('iframe')) return;
    const rect = epubView.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const x = stickyClamp((event.clientX - rect.left) / rect.width, 0, 1);
    const y = stickyClamp((event.clientY - rect.top) / rect.height, 0, 1);
    const anchor = stickyAnchorAt(state.page, x, y, state.epubSelection);
    if (!anchor) { toast(t('Bu bölümde metin konumu bulunamadı')); return; }
    startStickyDraft(anchor, state.epubSelection?.text || null);
    return;
  }
  const wrap = target || pageWrap;
  const page = wrap === pageWrap2 ? state.secondPage : state.page;
  const rect = wrap.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return;
  const x = stickyClamp((event.clientX - rect.left) / rect.width, 0, 1);
  const y = stickyClamp((event.clientY - rect.top) / rect.height, 0, 1);
  startStickyDraft(stickyAnchorAt(page, x, y, state.pending), state.pending?.text || null);
}
function placeStickyAtCenter() {
  if (!state.book) return;
  if (state.epubMode) {
    const anchor = stickyAnchorAt(state.page, 0.36, 0.3, state.epubSelection);
    if (!anchor) { toast(t('Bu bölümde metin konumu bulunamadı')); return; }
    startStickyDraft(anchor, state.epubSelection?.text || null);
    return;
  }
  startStickyDraft(stickyAnchorAt(state.page, 0.36, 0.3, state.pending), state.pending?.text || null);
}
function stickyEditorLabels() {
  $('stickyEditorTitle').textContent = t(state.stickyEditing?.draft ? 'Yapışkan not bırak' : 'Yapışkan not');
  document.querySelector('label[for="stickyText"]').textContent = t('Not metni');
  document.querySelector('#stickyColors')?.closest('fieldset')?.querySelector('legend')?.replaceChildren(document.createTextNode(t('Renk')));
  $('stickyPinned').closest('label').lastChild.textContent = ` ${t('Raptiye göster')}`;
  $('stickyTranslucent').closest('label').lastChild.textContent = ` ${t('Yarı saydam kâğıt')}`;
  stickyDelete.textContent = t('Sil');
  $('stickyCancel').textContent = t('Vazgeç');
  stickySave.textContent = t('Kaydet');
}
function openStickyEditor(annotation) {
  const isDraft = Boolean(annotation?.draft);
  const current = isDraft ? annotation.draft
    : (state.annotations.find((item) => String(item.id) === String(annotation?.id)) || annotation);
  state.stickyEditing = isDraft ? { draft: current, annotation: null } : { draft: null, annotation: current };
  stickyEditorLabels();
  stickyText.value = isDraft ? (current.text || '') : (current.note || '');
  state.stickyEditing.color = isDraft ? current.color : stickyTone(current);
  state.stickyEditing.pinned = Boolean(annotation?.anchor?.sticky?.pinned ?? current.pinned);
  state.stickyEditing.translucent = Boolean(annotation?.anchor?.sticky?.translucent ?? current.translucent);
  stickyPinned.checked = state.stickyEditing.pinned;
  stickyTranslucent.checked = state.stickyEditing.translucent;
  stickyColors.querySelectorAll('.sticky-color').forEach((button) => button.setAttribute('aria-checked', String(button.dataset.color === state.stickyEditing.color)));
  stickyDelete.hidden = isDraft;
  stickyError.hidden = true;
  stickyError.textContent = '';
  const anchor = isDraft ? current.anchor : current.anchor;
  const where = anchor?.type === 'epub'
    ? `${t('Bölüm')}: ${epubChapterLabel(anchor.href) || anchor.cfi || '—'}`
    : `${t('Sayfa')}: ${anchor?.page || '—'}`;
  const created = current.created_at ? new Date(current.created_at) : null;
  const updated = current.updated_at ? new Date(current.updated_at) : null;
  const stamp = (date) => date && !Number.isNaN(date.getTime())
    ? date.toLocaleString(getLang() === 'en' ? 'en-GB' : 'tr-TR') : '—';
  const edited = created && updated && updated.getTime() - created.getTime() > 60000;
  stickyMeta.textContent = `${where} · ${t('Oluşturuldu')}: ${stamp(created)}${edited ? ` · ${t('Düzenlendi')}: ${stamp(updated)}` : ''}`;
  state.stickyReturnFocus = document.activeElement;
  stickyEditorBackdrop.hidden = false;
  document.body.classList.add('sticky-editor-open');
  stickyText.focus();
  stickyText.setSelectionRange(stickyText.value.length, stickyText.value.length);
}
function closeStickyEditor({ discardDraft = true } = {}) {
  const annotationId = state.stickyEditing?.annotation?.id;
  const returnFocus = state.stickyReturnFocus;
  stickyEditorBackdrop.hidden = true;
  document.body.classList.remove('sticky-editor-open');
  if (discardDraft && state.stickyDraft) state.stickyDraft = null;
  state.stickyEditing = null;
  state.stickyReturnFocus = null;
  renderStickyNotes();
  const card = annotationId ? stickyLayer?.querySelector(`[data-annotation-id="${CSS.escape(String(annotationId))}"]`) : null;
  (card || (returnFocus?.isConnected ? returnFocus : stickyAddBtn))?.focus?.({ preventScroll: true });
}
async function saveStickyEditor() {
  const editing = state.stickyEditing;
  if (!editing) return;
  const note = stickyText.value.trim();
  if (!note) { stickyError.hidden = false; stickyError.textContent = t('Not metni gerekli'); stickyText.focus(); return; }
  const sticky = normalizeSticky({ ...(editing.draft?.anchor || editing.annotation?.anchor)?.sticky, pinned: stickyPinned.checked, translucent: stickyTranslucent.checked });
  stickySave.disabled = true;
  stickyError.hidden = true;
  try {
    if (editing.draft) {
      const annotation = await saveLocalReaderAnnotation({
        assetId: state.book.asset_id,
        anchor: { ...editing.draft.anchor, sticky },
        color: editing.color, selectedText: editing.draft.selectedText, note,
      });
      state.activeAnnotationId = annotation.id;
      state.stickyDraft = null;
    } else {
      const annotation = editing.annotation;
      const anchor = { ...(annotation.anchor || {}), sticky };
      if (state.localDocument?.id) {
        const saved = await saveLocalDocumentNote({ id: annotation.id, ownerId: localOwnerId(), docId: state.localDocument.id,
          anchor, color: editing.color, note, selectedText: annotation.selected_text });
        state.annotations = state.annotations.map((item) => item.id === saved.id ? saved : item);
        renderNotes(); renderHighlights();
      } else {
        await updateAnnotation(annotation.id, { note, color: editing.color, sticky });
      }
      state.activeAnnotationId = annotation.id;
    }
    closeStickyEditor({ discardDraft: false });
    setStickyHidden(false, { persist: true });
    renderStickyNotes();
  } catch (error) {
    console.error(error);
    stickyError.hidden = false;
    stickyError.textContent = t('Not kaydedilemedi; metniniz korunuyor');
  } finally { stickySave.disabled = false; }
}
function rememberDeletedSticky(annotation) {
  state.stickyLastDeleted = { ...annotation };
  stickyUndoBar.hidden = false;
  clearTimeout(state.stickyUndoTimer);
  state.stickyUndoTimer = setTimeout(() => { stickyUndoBar.hidden = true; state.stickyLastDeleted = null; }, 10000);
}
async function deleteStickyEditor() {
  const annotation = state.stickyEditing?.annotation;
  if (!annotation) return;
  if (!window.confirm(t('Bu yapışkan not silinsin mi?'))) return;
  try {
    const ok = await deleteAnnotation(annotation.id);
    if (!ok) throw new Error('delete failed');
    rememberDeletedSticky(annotation);
    closeStickyEditor({ discardDraft: false });
    renderStickyNotes();
  } catch (error) {
    console.error(error);
    stickyError.hidden = false;
    stickyError.textContent = t('Not silinemedi');
  }
}
async function undoStickyDelete() {
  const annotation = state.stickyLastDeleted;
  if (!annotation || !state.book) return;
  try {
    await saveLocalReaderAnnotation({ assetId: annotation.asset_id, anchor: annotation.anchor, color: annotation.color,
      selectedText: annotation.selected_text, note: annotation.note || t('Yapışkan not') });
    state.stickyLastDeleted = null;
    stickyUndoBar.hidden = true;
    clearTimeout(state.stickyUndoTimer);
    setStickyHidden(false);
    renderStickyNotes();
    toast(t('Yapışkan not geri getirildi'));
  } catch (error) { console.error(error); toast(t('Not geri getirilemedi')); }
}
function wireEpubStickyFrame(frame) {
  if (!frame) return;
  let doc = null;
  try { doc = frame.contentDocument; } catch { return; }
  if (!doc || doc.__stickyBound) return;
  doc.__stickyBound = true;
  doc.addEventListener('click', (event) => {
    if (!state.stickyPlacement || !state.book) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = frame.getBoundingClientRect();
    const x = stickyClamp((event.clientX - rect.left) / rect.width, 0, 1);
    const y = stickyClamp((event.clientY - rect.top) / rect.height, 0, 1);
    const selected = state.epubSelection || state.epubEngine?.getSelection?.();
    const anchor = stickyAnchorAt(state.page, x, y, selected);
    if (!anchor) { toast(t('Bu bölümde metin konumu bulunamadı')); return; }
    startStickyDraft(anchor, selected?.text || null);
  });
}


function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// scope: 'all' (the notes panel), 'notes' (highlights and notes) or 'bookmarks'
function exportAnnotations(format, scope = 'all') {
  const pool = state.annotations.filter((item) => scope === 'all' || (scope === 'bookmarks') === (item.color === 'bookmark'));
  if (!state.book || !pool.length) {
    toast(scope === 'bookmarks' ? 'Dışa aktarılacak yer imi yok' : 'Dışa aktarılacak not yok');
    return;
  }
  const book = state.book;
  const annotations = [...pool].sort(
    (a, b) => Number(a.anchor?.page || 0) - Number(b.anchor?.page || 0),
  );
  const slug = book.title
    .toLocaleLowerCase('tr')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'kitap';
  if (scope === 'bookmarks') {
    const file = bookmarksExport(book, annotations, format, { place: bookmarkPlace });
    downloadFile(`${slug}-yer-imleri.${format === 'json' ? 'json' : 'md'}`, file.body, file.type);
    toast(format === 'json' ? 'JSON indirildi' : 'Markdown indirildi');
    return;
  }

  if (format === 'json') {
    const payload = {
      exported_at: new Date().toISOString(),
      book: {
        id: book.id,
        title: book.title,
        subtitle: book.subtitle || null,
        publisher: book.publisher || null,
        publication_year: book.publication_year || null,
        asset_id: book.asset_id,
      },
      annotations,
    };
    downloadFile(`${slug}-notlar.json`, JSON.stringify(payload, null, 2), 'application/json');
    toast('JSON indirildi');
    return;
  }

  const lines = [
    `# ${book.title}`,
    '',
    [book.publisher, book.publication_year].filter(Boolean).join(' · '),
    '',
    `Dışa aktarma: ${new Date().toLocaleString(getLang() === 'en' ? 'en-GB' : 'tr-TR')}`,
    '',
    '---',
    '',
  ];
  annotations.forEach((annotation) => {
    const page = annotation.anchor?.page || '—';
    lines.push(`## ${annotation.anchor?.type === 'epub' ? epubBookmarkLabel(annotation, annotation.color === 'bookmark') : pdfPageText(page)}`, '');
    if (annotation.color === 'bookmark') {
      lines.push(`*${t('Yer imi')}*`, '');
    } else {
      if (annotation.selected_text) lines.push(`> ${annotation.selected_text.replace(/\n/g, '\n> ')}`, '');
      if (annotation.note) lines.push(annotation.note, '');
      lines.push(`*Renk: ${COLOR_LABELS[annotation.color] || annotation.color || 'Sarı'}*`, '');
    }
    lines.push('---', '');
  });
  downloadFile(`${slug}-notlar.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
  toast('Markdown indirildi');
}

function startEditNote(annotation, item) {
  if (item.querySelector('.note-edit')) return;
  item.classList.add('editing');
  const editor = document.createElement('div');
  editor.className = 'note-edit';
  const textarea = document.createElement('textarea');
  textarea.value = annotation.note || '';
  textarea.rows = 3;
  textarea.maxLength = 1000;
  textarea.setAttribute('aria-label', t('Not metni'));
  const tagsInput = document.createElement('input');
  tagsInput.type = 'text';
  tagsInput.className = 'note-tags-input';
  tagsInput.placeholder = 'Etiketler (; ile ayırın)';
  tagsInput.maxLength = 200;
  tagsInput.value = (Array.isArray(annotation.tags) ? annotation.tags : []).join('; ');
  tagsInput.setAttribute('aria-label', t('Etiketler'));
  const actions = document.createElement('div');
  actions.className = 'note-edit-actions';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'primary';
  save.textContent = 'Kaydet';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'ghost-btn';
  cancel.textContent = 'Vazgeç';
  actions.append(save, cancel);
  editor.append(textarea, tagsInput, actions);
  editor.addEventListener('click', (event) => event.stopPropagation());
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const updated = await updateAnnotation(annotation.id, {
        note: textarea.value.trim(),
        tags: tagsInput.value,
      }, annotation);
      toast(t(updated.conflict ? 'Notta çakışma var; iki sürüm de korundu' : updated.pending ? 'Not cihazda kaydedildi; eşitleme bekliyor' : 'Not güncellendi'));
    } catch (error) {
      toast(t(error.code === 'ANNOTATION_CONFLICT_CHANGED' ? 'Çakışma başka sekmede değişti; metniniz düzenleyicide korunuyor' : error.code === 'ANNOTATION_OWNER_REQUIRED'
        ? 'Bu eski yerel notun hesabı doğrulanamıyor. Önce JSON olarak dışa aktarın.' : 'Not güncellenemedi'));
    } finally { save.disabled = false; }
  });
  cancel.addEventListener('click', () => renderNotes());
  item.appendChild(editor);
  translateDom(editor);
  textarea.focus();
}

async function cycleAnnotationColor(annotation) {
  if (annotation.color === 'bookmark') return;
  const current = COLOR_ORDER.indexOf(annotation.color);
  const next = COLOR_ORDER[(current + 1) % COLOR_ORDER.length];
  try {
    await updateAnnotation(annotation.id, { color: next }, annotation);
  } catch {
    toast('Renk değiştirilemedi');
  }
}

function appendAnnotationConflict(annotation, item) {
  const conflict = annotation.conflict;
  if (!conflict) return;
  const box = document.createElement('section'); box.className = 'note-conflict';
  box.setAttribute('aria-label', t('Not çakışması'));
  const status = document.createElement('p'); status.setAttribute('role', 'status');
  status.textContent = t('Notta çakışma var; iki sürüm de korundu'); box.appendChild(status);
  for (const [label, value] of [[t('Bu cihazdaki taslak'), annotation], [t('Diğer sürüm'), conflict.current]]) {
    const heading = document.createElement('strong'); heading.textContent = label;
    const text = document.createElement('pre');
    text.textContent = value ? [value.note || '', (value.tags || []).join('; '), COLOR_LABELS[value.color] || value.color || ''].join('\n') : t(conflict.reason === 'legacy_unconfirmed_create'
      ? 'Eski isteğin teslimatı bilinmiyor; yeni kayıt oluşturmadan önce notlarınızı kontrol edin'
      : conflict.reason === 'operation_expired'
        ? 'Bu işlemin sunucu kaydı saklama süresi doldu; taslak korunuyor, yeni not olarak kaydedebilirsiniz'
        : 'Not diğer cihazda silinmiş veya bulunamıyor');
    box.append(heading, text);
  }
  const choices = [
    ['local', conflict.desiredType === 'delete' ? 'Silme işlemini uygula' : !conflict.current ? 'Yeni not olarak kaydet' : 'Bu taslağı kullan'],
    ['server', conflict.current ? 'Diğer sürümü kullan'
      : (conflict.reason === 'legacy_unconfirmed_create' || conflict.reason === 'operation_expired')
        ? 'Yerel taslağı kaldır' : 'Silinmeyi kabul et'],
  ];
  if (conflict.current && conflict.desiredType !== 'delete') choices.push(['copy', 'İkisini de sakla']);
  for (const [choice, label] of choices) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'ghost-btn';
    button.dataset.conflictChoice = choice; button.textContent = t(label);
    button.addEventListener('click', async event => {
      event.stopPropagation(); button.disabled = true;
      try {
        await resolveAnnotationConflict(annotation.id, choice, annotationOwnerId());
        state.annotations = await listLocalAnnotations(annotation.asset_id, annotationOwnerId());
        renderNotes(); noteFilter.focus(); if (!state.epubMode) renderHighlights();
        if (navigator.onLine) syncReaderAnnotations(annotation.asset_id).catch(() => {});
      } catch (error) { toast(t(error.code === 'SYNC_PENDING' ? 'Önce bekleyen isteğin sonucu doğrulanmalı; bağlantı gelince tekrar deneyin' : 'Çakışma çözülemedi')); }
      finally { button.disabled = false; }
    }); box.appendChild(button);
  }
  box.addEventListener('click', event => event.stopPropagation()); item.appendChild(box);
}

let epubTargetBadgeTimer = 0;
// A note, a highlight or a bookmark takes the reader back to where it was made.
async function goToAnnotation(annotation) {
  if (!annotation) { toast(t('Not bulunamadı.')); return false; }
  if (isSticky(annotation)) setStickyHidden(false);
  if (annotation.color === 'bookmark') {
    state.activeBookmarkId = annotation.id;
    state.activeAnnotationId = null;
    state.bookmarkJump = true;
  } else {
    state.activeBookmarkId = null;
    state.activeAnnotationId = annotation.id;
  }
  if (annotation.anchor?.type === 'epub' && annotation.anchor?.cfi) {
    await state.epubEngine?.goToCfi(annotation.anchor.cfi);
    state.epubEngine?.setTargetAnnotation(annotation.anchor.cfi, annotation.id);
    const badge = $('epubTargetBadge') || (() => {
      const el = document.createElement('div');
      el.id = 'epubTargetBadge';
      el.className = 'epub-target-badge';
      el.setAttribute('role', 'status');
      document.getElementById('reader').appendChild(el);
      return el;
    })();
    badge.hidden = false;
    badge.textContent = t('Nota gidildi');
    badge.removeAttribute('title');
    $('epubView').dataset.targetCfi = annotation.anchor.cfi;
    clearTimeout(epubTargetBadgeTimer);
    epubTargetBadgeTimer = setTimeout(() => { badge.hidden = true; }, 3500);
  } else {
    $('epubTargetBadge')?.setAttribute('hidden', '');
    $('epubView')?.removeAttribute('data-target-cfi');
    state.epubEngine?.clearTargetAnnotation?.();
    await goToPage(Number(annotation.anchor?.page) || 1);
  }
  if (!state.epubMode) renderHighlights();
  renderStickyNotes();
  if (isSticky(annotation)) {
    const card = stickyLayer?.querySelector(`[data-annotation-id="${CSS.escape(String(annotation.id))}"]`);
    card?.focus?.({ preventScroll: true });
  }
  return true;
}

async function goToAnnotationById(annotationId) {
  const id = String(annotationId || '');
  if (!id) return false;
  let annotation = state.annotations.find((item) => String(item.id) === id);
  // The reader loads annotations in parallel with the book. A note opened from
  // Notlarım can arrive before that load finishes; wait briefly instead of
  // showing "not found" and leaving the saved reading position in place.
  for (let attempt = 0; !annotation && attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    annotation = state.annotations.find((item) => String(item.id) === id);
  }
  if (!annotation) {
    toast(t('Not bulunamadı veya bu belgeye ait değil.'));
    return false;
  }
  return goToAnnotation(annotation);
}

function bookmarkPlace(annotation) {
  return annotation.anchor?.type === 'epub'
    ? epubBookmarkLabel(annotation, true)
    : `${pdfPageText(annotation.anchor?.page)} · ${t('Yer imi')}`;
}

// The bookmarks of the open book, in the navigation panel next to the contents.
function renderBookmarkList() {
  const list = $('bookmarkList');
  const marks = state.annotations.filter((item) => item.color === 'bookmark');
  list.replaceChildren();
  $('bookmarkEmpty').hidden = marks.length > 0;
  for (const mark of marks) {
    const row = document.createElement('div');
    row.className = 'bookmark-row';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'toc-item bookmark-open';
    open.textContent = bookmarkPlace(mark);
    open.addEventListener('click', async () => {
      await goToAnnotation(mark);
      if (window.innerWidth < 820) closeTocAndRestoreFocus();
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'mini-btn bookmark-remove';
    remove.textContent = '×';
    remove.title = t('Sil');
    remove.setAttribute('aria-label', `${t('Sil')}: ${bookmarkPlace(mark)}`);
    remove.addEventListener('click', () => deleteAnnotation(mark.id));
    row.append(open, remove);
    list.appendChild(row);
  }
}

function renderNotes() {
  renderBookmarkList();
  const previousFocus = notesList.contains(document.activeElement) ? document.activeElement : null;
  const focusedId = previousFocus?.closest('.note-item')?.dataset.annotationId;
  const focusClass = ['note-edit-btn', 'note-delete', 'note-color', 'note-tag', 'note-page'].find(name => previousFocus?.classList.contains(name));
  announceReaderConflicts();
  notesList.replaceChildren();
  const query = String(noteFilter.value || '').toLocaleLowerCase('tr').trim();
  const colorFilter = noteColorFilter.value;
  const visible = state.annotations.filter((annotation) => {
    const haystack = [
      annotation.note,
      annotation.selected_text,
      ...(Array.isArray(annotation.tags) ? annotation.tags : []),
    ].join(' ').toLocaleLowerCase('tr');
    return (!query || haystack.includes(query))
      && (colorFilter === 'all' || annotation.color === colorFilter);
  });
  noteCount.textContent = visible.length === state.annotations.length
    ? String(state.annotations.length)
    : `${visible.length}/${state.annotations.length}`;
  notesEmpty.hidden = visible.length !== 0;
  notesEmpty.textContent = t(state.annotations.length
    ? 'Filtreye uygun not yok.'
    : 'Metin seçip Vurgula ile başlayın.');
  visible.forEach((annotation) => {
    const isBookmark = annotation.color === 'bookmark';
    const isStickyNote = isSticky(annotation);
    const item = document.createElement('div');
    item.className = `note-item${isStickyNote ? ' sticky-note-item' : ''}`;
    item.dataset.annotationId = annotation.id;
    const color = document.createElement('button');
    color.type = 'button';
    color.className = `note-color ${annotation.color || 'yellow'}`;
    color.title = 'Rengi değiştir';
    color.setAttribute('aria-label', 'Rengi değiştir');
    if (isBookmark) { color.disabled = true; color.setAttribute('aria-hidden', 'true'); }
    color.addEventListener('click', async (event) => {
      event.stopPropagation();
      await cycleAnnotationColor(annotation);
    });
    item.appendChild(color);
    const page = document.createElement('button');
    page.type = 'button';
    page.className = 'note-page';
    const epubAnchor = annotation.anchor?.type === 'epub';
    page.textContent = epubAnchor
      ? `${epubBookmarkLabel(annotation, isBookmark)}${isStickyNote ? ` · ${t('Yapışkan not')}` : ''}`
      : `${pdfPageText(annotation.anchor?.page)}${isBookmark ? ` · ${t('Yer imi')}` : ''}${isStickyNote ? ` · ${t('Yapışkan not')}` : ''}`;
    item.appendChild(page);
    if (annotation.pending) {
      const status = document.createElement('div');
      status.className = 'note-date';
      status.textContent = t(annotation.conflict ? 'Not çakışması' : 'Eşitleme bekliyor');
      status.setAttribute('role', 'status');
      item.appendChild(status);
    }
    const createdAt = annotation.created_at ? new Date(annotation.created_at) : null;
    const updatedAt = annotation.updated_at ? new Date(annotation.updated_at) : null;
    if (createdAt && !Number.isNaN(createdAt.getTime())) {
      const edited = updatedAt && updatedAt.getTime() - createdAt.getTime() > 60000;
      const date = document.createElement('div');
      date.className = 'note-date';
      date.textContent = `${formatNoteDate(createdAt)}${edited ? ' · düzenlendi' : ''}`;
      date.title = edited
        ? `Oluşturuldu: ${createdAt.toLocaleString(getLang() === 'en' ? 'en-GB' : 'tr-TR')} · Düzenlendi: ${updatedAt.toLocaleString(getLang() === 'en' ? 'en-GB' : 'tr-TR')}`
        : `Oluşturuldu: ${createdAt.toLocaleString(getLang() === 'en' ? 'en-GB' : 'tr-TR')}`;
      item.appendChild(date);
    }
    if (!isBookmark && annotation.selected_text) {
      const text = document.createElement('p');
      text.className = 'note-text';
      text.textContent = annotation.selected_text.length > 120
        ? `${annotation.selected_text.slice(0, 120)}…`
        : annotation.selected_text;
      item.appendChild(text);
    }
    if (!isBookmark && annotation.note) {
      const body = document.createElement('p');
      body.className = 'note-body';
      body.textContent = annotation.note;
      item.appendChild(body);
    }
    if (Array.isArray(annotation.tags) && annotation.tags.length) {
      const tags = document.createElement('div');
      tags.className = 'note-tags';
      annotation.tags.forEach((tag) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'note-tag';
        chip.textContent = tag;
        chip.addEventListener('click', (event) => {
          event.stopPropagation();
          noteFilter.value = tag;
          renderNotes();
        });
        tags.appendChild(chip);
      });
      item.appendChild(tags);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'note-delete';
    remove.title = 'Sil';
    remove.setAttribute('aria-label', t('Sil'));
    remove.textContent = '×';
    remove.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (!isBookmark && !window.confirm(t(isStickyNote ? 'Bu yapışkan not silinsin mi?' : 'Bu not ve vurgusu silinsin mi?'))) return;
      const removed = await deleteAnnotation(annotation.id);
      if (removed && isStickyNote) rememberDeletedSticky(annotation);
    });
    item.appendChild(remove);
    appendAnnotationConflict(annotation, item);
    if (!isBookmark) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'note-edit-btn';
      edit.title = 'Notu düzenle';
      edit.setAttribute('aria-label', t('Notu düzenle'));
      edit.textContent = '✎';
      edit.addEventListener('click', (event) => {
        event.stopPropagation();
        if (isStickyNote) openStickyEditor(annotation);
        else startEditNote(annotation, item);
      });
      item.appendChild(edit);
    }

    item.addEventListener('click', async () => {
      await goToAnnotation(annotation);
      if (window.innerWidth < 820) setNotesOpen(false);
    });
    notesList.appendChild(item);
  });
  translateDom(notesList);
  if (previousFocus && !previousFocus.isConnected && !notesPanel.hidden) {
    const replacement = [...notesList.querySelectorAll('.note-item')].find(item => item.dataset.annotationId === focusedId);
    (replacement?.querySelector(`.${focusClass || 'note-edit-btn'}`) || noteFilter).focus();
  }
  updateBookmarkUi();
  renderStickyNotes();
}

async function saveProgress() {
  if (!state.book) return;
  if (state.localDocument?.id) {
    try {
      const anchor = state.epubMode
        ? (() => {
          const progress = state.epubEngine?.getProgress();
          return progress?.cfi ? { type: 'epub', cfi: progress.cfi, href: progress.href, percent: progress.percent } : null;
        })()
        : { type: 'pdf', page: state.page };
      if (anchor) await saveLocalDocumentProgress(state.localDocument.id, localOwnerId(), anchor);
    } catch (error) {
      if (error?.message === 'LOCAL_STORAGE_FULL') toast(t('Yerel depolama dolu; konum kaydedilemedi.'));
    }
    return;
  }
  if (state.offlineMode) {
    try {
      const anchor = state.epubMode
        ? (() => {
          const progress = state.epubEngine?.getProgress();
          return progress?.cfi ? { type: 'epub', cfi: progress.cfi, href: progress.href, percent: progress.percent } : null;
        })()
        : { type: 'pdf', page: state.page };
      if (anchor) localStorage.setItem(`offlineProgress:${offlineBookKey(state.book)}`, JSON.stringify(anchor));
    } catch { /* quota/private mode */ }
    return;
  }
  if (state.epubMode) {
    const progress = state.epubEngine?.getProgress();
    if (!progress?.cfi) return;
    try {
      await fetch('/api/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          assetId: state.book.asset_id,
          anchor: {
            asset_version_id: state.book.asset_id,
            type: 'epub',
            cfi: progress.cfi,
            href: progress.href,
          },
          percent: progress.percent,
        }),
      });
    } catch (error) {
      console.warn('EPUB progress save failed', error);
    }
    return;
  }
  try {
    await fetch('/api/progress', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        assetId: state.book.asset_id,
        anchor: { asset_version_id: state.book.asset_id, type: 'pdf', page: state.page, rects: [] },
        percent: state.numPages ? Math.round((state.page / state.numPages) * 100) : 0,
      }),
    });
  } catch (error) {
    console.warn('progress save failed', error);
  }
}

let announcedEpubChapter = null;
let stickyEpubHref = null;
function updateEpubLocation(progress, announce = true) {
  const href = (progress?.href || '').split('#')[0];
  if (href && href !== stickyEpubHref) {
    if (stickyEpubHref !== null) resetStickyDrags();
    stickyEpubHref = href;
  }
  const chapter = epubChapterLabel(href);
  pageLabel.textContent = `${chapter ? `${chapter} · ` : ''}${progress?.percent || 0}%`;
  $('footerLocation').textContent = `${progress?.percent || 0}%`;
  $('footerLocation').title = chapter || '';
  if (announce && announcedEpubChapter !== null && href && href !== announcedEpubChapter && chapter) {
    announceReaderStatus(`${t('Bölüm')}: ${chapter}`);
  }
  if (href) announcedEpubChapter = href;
  renderStickyNotes();
}

function labelEpubFrames() {
  for (const frame of epubView.querySelectorAll('iframe')) {
    const lang = state.book?.language === 'en' ? 'en' : 'tr';
    frame.setAttribute('title', t('EPUB içeriği'));
    frame.setAttribute('aria-label', t('EPUB içeriği'));
    frame.setAttribute('lang', lang);
    if (!frame.dataset.a11yBound) {
      frame.dataset.a11yBound = '1';
      frame.addEventListener('load', labelEpubFrames);
    }
    try {
      const root = frame.contentDocument.documentElement;
      // The publisher's own label is kept aside before it is replaced: read aloud falls back on it when a chapter is too
      // short to tell its language from the text.
      if (!root.hasAttribute('data-publisher-lang')) root.setAttribute('data-publisher-lang', root.getAttribute('lang') || root.getAttribute('xml:lang') || '');
      root.lang = lang;
      root.setAttribute('lang', lang);
      root.setAttribute('xml:lang', lang);
    } catch { /* sandboxed frame */ }
  }
}

// Local EPUBs are device files, so their publisher-supplied external images,
// stylesheets and media must not turn into requests to third-party hosts. Rewrite
// the package before epub.js sees it; relative package resources stay untouched.
async function sanitizeLocalEpub(source) {
  const zip = await window.JSZip.loadAsync(source);
  const externalTag = /<(?:img|source|video|audio|link|object|embed)\b[^>]*(?:src|href|poster|data-src|srcset)\s*=\s*["']\s*(?:https?:)?\/\/[^>]*>/gi;
  const externalCss = /url\(\s*(['"]?)\s*(?:https?:)?\/\/[^)'"]*\1\s*\)/gi;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !/\.(?:x?html?|css)$/i.test(name)) continue;
    let text = await entry.async('string');
    if (/\.css$/i.test(name)) text = text.replace(externalCss, 'url("")');
    else {
      text = text.replace(externalTag, '')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, block => block.replace(externalCss, 'url("")'));
    }
    zip.file(name, text);
  }
  return zip.generateAsync({ type: 'arraybuffer' });
}

async function openEpubBook(book, options = {}) {
  resetTranslationPanel({ close: true });
  raReset();
  book = normalizeBookVariant(book);
  const localDocument = options.localDocument || null;
  state.localDocument = localDocument;
  const offlineBlob = options.offlineBlob || null;
  state.offlineMode = Boolean(offlineBlob) || !navigator.onLine;
  state.offlineBlob = offlineBlob;
  if (state.epubEngine) {
    state.epubEngine.destroy();
    state.epubEngine = null;
  }
  resetSearch();
  resetReaderStatus();
  state.book = book;
  state.pending = null;
  state.epubSelection = null;
  resetStickyReaderState();
  hlBar.hidden = true;
  state.activeBookmarkId = null;
  state.bookmarkJump = false;
  state.readerReturnFocus = document.activeElement;
  state.epubMode = true;
  state.scrollMode = false;
  state.twoPage = false;
  state.secondPage = null;
  state.secondViewport = null;
  state.epubProgress = null;
  announcedEpubChapter = null;
  state.annotations = [];
  reader.hidden = false;
  document.body.classList.add('reader-open');
  setAppInert(true);
  tocPanel.hidden = true;
  notesPanel.hidden = true;
  syncPanelA11y();
  document.body.style.overflow = 'hidden';
  readerTitle.textContent = readerHeading(book, 'epub');
  readerTitle.title = readerTitle.textContent;
  readerMeta.textContent = `${book.publisher || ''}${book.publication_year ? ` · ${book.publication_year}` : ''}`;
  downloadBtn.hidden = book.allow_download === false;
  document.body.classList.toggle('print-blocked', book.allow_print === false);
  reader.classList.add('epub-mode');
  reader.classList.remove('scroll-mode');
  pageWrap.hidden = true;
  pageWrap2.hidden = true;
  scrollPages.hidden = true;
  epubView.hidden = false;
  epubView.replaceChildren();
  tabPages.hidden = true;
  showTocTab('toc');
  pageInput.hidden = true;
  pageTotal.hidden = true;
  bookmarkBtn.hidden = false;
  pageLabel.setAttribute('aria-live', 'off');
  pageLabel.textContent = 'EPUB';

  try {
    await loadScript('/vendor/epubjs/jszip.min.js');
    await loadScript('/vendor/epubjs/epub.min.js');
    let progress = null;
    if (localDocument) {
      const saved = await loadOfflineProgress(book).catch(() => null);
      progress = saved ? { anchor: saved } : null;
      state.annotations = await listLocalDocumentNotes(localDocument.id, localOwnerId()).catch(() => []);
    } else if (offlineBlob) {
      try {
        const saved = await loadOfflineProgress(book);
        progress = saved ? { anchor: saved } : null;
      } catch { /* noop */ }
      state.annotations = await listLocalAnnotations(book.asset_id, annotationOwnerId()).catch(() => []);
    } else {
      const progressResponse = await fetch(`/api/progress?assetId=${encodeURIComponent(book.asset_id)}`);
      progress = progressResponse.ok ? await progressResponse.json() : null;
      state.annotations = await loadAnnotationsFor(book.asset_id, false);
    }
    const params = new URLSearchParams(window.location.search);
    const initialCfi = (locationMatchesBook(params, book) ? params.get('cfi') : null) || progress?.anchor?.cfi;
    const engine = new EpubEngine(epubView, {
      canCopy: () => state.book?.allow_copy !== false,
      onCopyBlocked: () => toast('Bu kitapta kopyalama kapalı'),
      onRendered: () => { raRefresh(); },
      onRelocated: (next) => {
        raNoteNavigation();
        state.epubProgress = next;
        updateEpubLocation(next);
        labelEpubFrames();
        renderStickyNotes();
        if (state.bookmarkJump) {
          state.bookmarkJump = false;
        } else if (state.activeBookmarkId) {
          const active = state.annotations.find((annotation) => annotation.id === state.activeBookmarkId);
          if (!active || !activeBookmarkVisible(active)) {
            state.activeBookmarkId = null;
          }
        }
        updateBookmarkUi();
        updateUrl();
        saveProgress();
        if (state.searchQuery) {
          setTimeout(() => state.epubEngine?.highlightSearch(state.searchQuery, {
            fuzzy: ['fuzzy', 'stem'].includes(state.activeMatchType),
          }), 120);
        }
      },
      onSelected: handleEpubSelection,
      onSelectionTools: openSelectionTools,
      // the frame keeps keyboard focus after a click in the text: Escape goes through the reader's own key handler
      onEscape: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
      onDeselected: () => {
        state.epubSelection = null;
        hlBar.hidden = true;
      },
      onSwipe: (delta) => changePage(delta),
      onPinch: (event) => epubPinch(event),
      onTouchLog: touchDebugOn() ? touchDebugLog : null,
      touchAction: touchActionChoice(),
      allowScripts: touchScriptsChoice(),
    });
    state.epubEngine = engine;
    let source = offlineBlob ? await offlineBlob.arrayBuffer() : `/api/books/${encodeURIComponent(bookRequestId(book))}/book.epub`;
    if (localDocument) source = await sanitizeLocalEpub(source);
    await engine.open(source, initialCfi || undefined);
    const frame = epubView.querySelector('iframe');
    const frameRect = frame?.getBoundingClientRect();
    if (!frame || !frameRect || frameRect.height < 20) {
      throw new Error('EPUB görünümü oluşmadı (iframe boyutu 0)');
    }
    frame.setAttribute('title', t('EPUB içeriği'));
    frame.setAttribute('aria-label', t('EPUB içeriği'));
    labelEpubFrames();
    wireEpubStickyFrame(frame);
    state.epubFrameObserver?.disconnect();
    state.epubFrameObserver = new MutationObserver(() => {
      labelEpubFrames();
      for (const item of epubView.querySelectorAll('iframe')) wireEpubStickyFrame(item);
    });
    state.epubFrameObserver.observe(epubView, { childList: true, subtree: true });
    let frameBody = null;
    try { frameBody = frame.contentDocument?.body || null; } catch { /* cross-origin */ }
    if (frameBody && !frameBody.textContent.trim() && !frameBody.querySelector('img, svg, canvas')) {
      throw new Error('EPUB içeriği boş');
    }
    state.epubProgress = engine.getProgress();
    updateEpubLocation(state.epubProgress, false);
    const metaPrefix = [book.publisher, book.publication_year].filter(Boolean).join(' · ');
    readerMeta.textContent = t(`${metaPrefix ? `${metaPrefix} · ` : ''}EPUB · ${engine.getSpineCount()} bölüm`);
    const savedTheme = storedTheme();
    applyTheme(savedTheme);
    engine.setTheme(state.theme);
    state.typography = loadTypography(localStorage, typographyKey());
    applyTypography({ persist: false });
    applyEpubFontSize(storedEpubFontSize(book.id), false, book.id);
    state.annotations
      .filter((annotation) => annotation.anchor?.type === 'epub' && annotation.anchor?.cfi && !isSticky(annotation))
      .forEach((annotation) => engine.addAnnotation({
        id: annotation.id,
        cfiRange: annotation.anchor.cfi,
        color: annotation.color,
      }));
    renderToc();
    renderNotes();
    renderStickyNotes();
    updateUrl();
    $('closeReader').focus();
  } catch (error) {
    console.error(error);
    toast(`EPUB yüklenemedi: ${error.message}`);
    closeReader();
  }
}

async function openBook(book, options = {}) {
  closeReaderMenus({ focus: false });
  resetTranslationPanel({ close: true });
  raReset();
  book = normalizeBookVariant(book);
  if (book.format === 'epub') {
    await openEpubBook(book, options);
    return;
  }
  const localDocument = options.localDocument || null;
  state.localDocument = localDocument;
  const offlineBlob = options.offlineBlob || null;
  state.offlineMode = Boolean(offlineBlob) || !navigator.onLine;
  state.offlineBlob = offlineBlob;
  resetReaderStatus();
  state.book = book;
  state.pending = null;
  state.epubSelection = null;
  resetStickyReaderState();
  hlBar.hidden = true;
  state.activeBookmarkId = null;
  state.bookmarkJump = false;
  state.readerReturnFocus = document.activeElement;
  if (state.epubEngine) {
    state.epubEngine.destroy();
    state.epubEngine = null;
  }
  resetSearch();
  state.epubMode = false;
  reader.classList.remove('epub-mode');
  epubView.hidden = true;
  epubView.replaceChildren();
  tabPages.hidden = false;
  pageInput.hidden = false;
  pageTotal.hidden = false;
  bookmarkBtn.hidden = false;
  state.page = 1;
  state.pdfPageLabels = null;
  state.scale = 0;
  state.fitMode = 'width';
  state.initialFit = true;
  state.rotation = 0;
  state.twoPage = false;
  state.secondPage = null;
  state.secondViewport = null;
  if (state.scrollMode) stopScrollMode(false);
  state.scrollMode = false;
  scrollPages.hidden = true;
  scrollPages.replaceChildren();
  pageWrap.hidden = false;
  pageWrap2.hidden = true;
  reader.classList.remove('scroll-mode');
  scrollBtn.classList.remove('active');
  scrollBtn.setAttribute('aria-pressed', 'false');
  spreadBtn.setAttribute('aria-pressed', 'false');
  spreadBtn.classList.remove('active');
  pageWrap.querySelector('.pdf-structure')?.remove();
  pageWrap.querySelector('.pdf-link-layer')?.remove();
  pageWrap2.querySelector('.pdf-structure')?.remove();
  pageWrap2.querySelector('.pdf-link-layer')?.remove();
  textLayerEl.replaceChildren();
  textLayer2.replaceChildren();
  highlights2.replaceChildren();
  updateViewControls();
  let savedTheme = storedTheme();
  applyTheme(savedTheme);
  state.annotations = [];
  state.outline = [];
  state.pageText = new Map();
  state.searchRun += 1;
  state.activeQuery = '';
  state.perf = { openedAt: performance.now(), pdfLoadMs: null, firstPageMs: null, renders: [], phases: [] };
  noteFilter.value = '';
  noteColorFilter.value = 'all';
  if (thumbObserver) thumbObserver.disconnect();
  thumbGrid.replaceChildren();
  thumbGrid.dataset.book = '';
  setHighlightColor('yellow');
  bookSearch.value = '';
  searchResults.replaceChildren();
  searchStatus.textContent = '';
  searchEmpty.hidden = true;
  showTocTab('toc');
  tocFilter.value = '';
  tocCollapsed.clear();
  tocPanel.hidden = true;
  reader.hidden = false;
  document.body.classList.add('reader-open');
  setAppInert(true);
  document.body.style.overflow = 'hidden';
  readerTitle.textContent = readerHeading(book, 'pdf');
  readerTitle.title = readerTitle.textContent;
  readerMeta.textContent = `${book.publisher || ''}${book.publication_year ? ` · ${book.publication_year}` : ''}`;
  downloadBtn.hidden = book.allow_download === false;
  document.body.classList.toggle('print-blocked', book.allow_print === false);
  notesPanel.hidden = true; // the page comes first; Notlar opens the panel
  syncPanelA11y();
  pageLabel.textContent = '…';

  try {
    let progress = null;
    if (localDocument) {
      const saved = await loadOfflineProgress(book).catch(() => null);
      progress = saved ? { anchor: saved } : null;
      state.annotations = await listLocalDocumentNotes(localDocument.id, localOwnerId()).catch(() => []);
    } else if (offlineBlob) {
      try {
        const saved = await loadOfflineProgress(book);
        progress = saved ? { anchor: saved } : null;
      } catch { /* noop */ }
      state.annotations = await listLocalAnnotations(book.asset_id, annotationOwnerId()).catch(() => []);
    } else {
      const progressResponse = await fetch(`/api/progress?assetId=${encodeURIComponent(book.asset_id)}`);
      progress = progressResponse.ok ? await progressResponse.json() : null;
      state.annotations = await loadAnnotationsFor(book.asset_id, false);
    }

    state.perf.beforePdfMs = Math.round(performance.now() - state.perf.openedAt);
    const task = pdfjsLib.getDocument(offlineBlob ? {
      data: new Uint8Array(await offlineBlob.arrayBuffer()),
      cMapUrl: '/vendor/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
      isEvalSupported: false,
    } : {
      url: `/api/books/${encodeURIComponent(bookRequestId(book))}/file`,
      cMapUrl: '/vendor/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
      isEvalSupported: false,
      // Both options are required to stop the full-file stream competing with ranges.
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: 256 * 1024,
    });
    state.pdf = await task.promise;
    state.perf.pdfLoadMs = performance.now() - state.perf.openedAt;
    state.numPages = state.pdf.numPages;
    const loadedPdf = state.pdf;
    const labelsStarted = performance.now();
    let labels = null;
    try {
      labels = normalizePdfPageLabels(await loadedPdf.getPageLabels());
    } catch (error) {
      console.warn('PDF page labels unavailable:', error.message);
    }
    if (state.pdf !== loadedPdf) return;
    state.perf.labelsMs = Math.round(performance.now() - labelsStarted);
    state.pdfPageLabels = labels;

    const params = new URLSearchParams(window.location.search);
    const rawPage = locationMatchesBook(params, book) ? params.get('page') : null;
    if (rawPage !== null) {
      const requested = Number(rawPage);
      if (!Number.isInteger(requested) || requested < 1) {
        toast('Geçersiz sayfa numarası');
        state.page = 1;
      } else if (requested > state.numPages) {
        toast('Sayfa aralığı dışında');
        state.page = state.numPages;
      } else {
        state.page = requested;
      }
    } else {
      const savedPage = Number(progress?.anchor?.page);
      state.page = Number.isFinite(savedPage) && savedPage > 0
        ? Math.min(savedPage, state.numPages)
        : 1;
    }

    renderNotes();
    updatePageUi();
    await renderPage();
    if (state.pdf !== loadedPdf) return;
    $('closeReader').focus();
    scheduleOutline(loadedPdf);
  } catch (error) {
    console.error(error);
    toast('PDF yüklenemedi. Sunucu ve dosya yolunu kontrol edin.');
    closeReader();
  }
}

async function closeReader() {
  closeReaderMenus({ focus: false });
  resetStickyDrags();
  // A pinch that never ended (the reader closed mid-gesture) must not leave the book scaled or the notes hidden.
  epubPinchState.k = 1;
  if (epubView) { epubView.style.transform = ''; epubView.style.transformOrigin = ''; }
  stickyLayer.style.visibility = '';
  stickyConfirmed.clear();
  resetTranslationPanel({ close: true });
  closeAiPanel();
  $('epubTargetBadge')?.setAttribute('hidden', '');
  $('epubView')?.removeAttribute('data-target-cfi');
  raReset();
  resetReaderStatus();
  if (state.epubFrameObserver) {
    state.epubFrameObserver.disconnect();
    state.epubFrameObserver = null;
  }
  if (state.epubEngine) {
    state.epubEngine.destroy();
    state.epubEngine = null;
  }
  state.offlineMode = false;
  state.offlineBlob = null;
  state.localDocument = null;
  state.activeBookmarkId = null;
  state.bookmarkJump = false;
  resetSearch();
  state.epubMode = false;
  state.epubProgress = null;
  state.pending = null;
  state.epubSelection = null;
  reader.classList.remove('epub-mode');
  tabPages.hidden = false;
  epubView.hidden = true;
  epubView.replaceChildren();
  pageInput.hidden = false;
  pageTotal.hidden = false;
  bookmarkBtn.hidden = false;
  if (state.scrollMode) stopScrollMode(false);
  if (state.renderTask) {
    try { state.renderTask.cancel(); } catch { /* noop */ }
  }
  if (state.secondRenderTask) {
    try { state.secondRenderTask.cancel(); } catch { /* noop */ }
  }
  const pdf = state.pdf;
  state.renderTask = null;
  state.secondRenderTask = null;
  state.pdf = null;
  state.pdfPageLabels = null;
  state.book = null;
  state.stickyDraft = null;
  state.stickyEditing = null;
  state.stickyLastDeleted = null;
  state.stickyReturnFocus = null;
  clearTimeout(state.stickyUndoTimer);
  stickyEditorBackdrop.hidden = true;
  stickyUndoBar.hidden = true;
  document.body.classList.remove('sticky-editor-open');
  stickyLayer?.replaceChildren();
  state.secondPage = null;
  state.secondViewport = null;
  reader.hidden = true;
  document.body.classList.remove('reader-open');
  reader.setAttribute('aria-busy', 'false');
  document.body.style.overflow = '';
  document.body.classList.remove('print-blocked');
  // Returning from a book to Belgelerim keeps the list's scroll position: the page was never
  // unmounted, only covered by the reader.
  if (documentsPage?.isVisible()) documentsPage.afterClose();
  downloadBtn.hidden = true;
  hlBar.hidden = true;
  pageLoading.hidden = true;
  tocPanel.hidden = true;
  state.outline = [];
  state.searchRun += 1;
  state.activeQuery = '';
  state.pageText.clear();
  state.ocrCache.clear();
  state.ocrManifest.clear();
  state.annotations = [];
  state.viewport = null;
  if (thumbObserver) thumbObserver.disconnect();
  thumbGrid.replaceChildren();
  thumbGrid.dataset.book = '';
  canvas.width = 0;
  canvas.height = 0;
  canvas2.width = 0;
  canvas2.height = 0;
  pageWrap2.hidden = true;
  clearPending(highlightsEl);
  clearPending(highlights2);
  textLayerEl.replaceChildren();
  textLayer2.replaceChildren();
  pageWrap.querySelector('.pdf-structure')?.remove();
  pageWrap.querySelector('.pdf-link-layer')?.remove();
  pageWrap2.querySelector('.pdf-structure')?.remove();
  pageWrap2.querySelector('.pdf-link-layer')?.remove();
  highlightsEl.replaceChildren();
  highlights2.replaceChildren();
  if (pdf) {
    try { await pdf.destroy(); } catch { /* noop */ }
  }
  const returnFocus = state.readerReturnFocus;
  state.readerReturnFocus = null;
  if (loginScreen.hidden) setAppInert(false);
  if (returnFocus && returnFocus.isConnected) returnFocus.focus();
}

function handleEpubSelection({ cfiRange, text, contents }) {
  if (!cfiRange || !text) return;
  resetTranslationPanel({ close: true });
  const href = state.epubEngine?.getCurrentRange?.().href || state.epubProgress?.href || '';
  state.epubSelection = { cfiRange, text, chapter: epubChapterLabel(href) };
  let rect = null;
  try {
    const selection = contents.window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const frameRect = contents.window.frameElement?.getBoundingClientRect();
    const localRect = range?.getBoundingClientRect();
    if (frameRect && localRect && localRect.width) {
      rect = {
        left: frameRect.left + localRect.left,
        top: frameRect.top + localRect.top,
        bottom: frameRect.top + localRect.bottom,
        width: localRect.width,
      };
    }
  } catch {
    /* selection geometry is best-effort */
  }
  showSelectionQuote();
  hlBar.hidden = false;
  updateCopyControls();
  updateSelectionBar(rect || { left: window.innerWidth / 2, top: 100, width: 0 });
}

// The identity of the selected passage: the draft of a note follows it, not the bar.
function selectionKey() {
  const selected = state.epubSelection || state.pending;
  if (!selected) return '';
  return state.epubSelection ? `epub:${selected.cfiRange}` : `pdf:${selected.anchor?.page}:${selected.text}`;
}

function setNoteComposer(open, { focus = false } = {}) {
  hlComposer.hidden = !open;
  hlAddNote.setAttribute('aria-expanded', String(open));
  placeSelectionBar();
  if (open && focus) hlNote.focus();
}

function setPalette(open) {
  hlColors.hidden = !open;
  hlColorToggle.setAttribute('aria-expanded', String(open));
  placeSelectionBar();
}

function setQuoteExpanded(expanded) {
  $('hlQuote').classList.toggle('expanded', expanded);
  hlExpandQuote.setAttribute('aria-expanded', String(expanded));
  hlExpandQuote.textContent = t(expanded ? 'Daha az göster' : 'Tamamını göster');
  placeSelectionBar();
}

// A new selection starts with the palette and the note editor shut; a passage that has a draft opens the editor again.
// The passage is shown as two lines, with a way to read all of it.
function showSelectionQuote() {
  const selected = state.epubSelection || state.pending;
  $('hlQuote').textContent = String(selected?.text || '').replace(/\s+/g, ' ').trim();
  $('hlPageLabel').textContent = !selected ? ''
    : state.epubMode ? (selected.chapter || '') : pdfPageText(selected.anchor?.page);
  hlNote.value = noteDrafts.get(selectionKey()) || '';
  setNoteComposer(Boolean(hlNote.value));
  setPalette(false);
  setQuoteExpanded(false);
}

function updateSelectionBar(rect) {
  const quote = $('hlQuote');
  hlExpandQuote.hidden = quote.classList.contains('expanded') ? false : quote.scrollHeight <= quote.clientHeight + 1;
  selectionDrag = null; // a new selection puts the bar back beside its words
  selectionAnchor = {
    left: rect.left, width: rect.width || 0, top: rect.top,
    bottom: Number.isFinite(rect.bottom) ? rect.bottom : rect.top + (rect.height || 20),
  };
  placeSelectionBar();
}

// The bar goes above the selected passage, or below it when there is no room above, and never over it: the
// reader is looking at those words. It is placed again whenever it changes size (the note editor opening).
let selectionAnchor = null;
// Where the reader dragged the bar to ({left, top}), kept until the next selection.
let selectionDrag = null;
function placeSelectionBar() {
  if (!selectionAnchor || hlBar.hidden) return;
  const margin = 12;
  const gap = 8;
  hlBar.style.maxHeight = '';
  const box = hlBar.getBoundingClientRect();
  const barWidth = box.width || 320;
  const barHeight = box.height || 48;
  if (selectionDrag) {
    hlBar.style.left = `${Math.max(margin, Math.min(selectionDrag.left, window.innerWidth - barWidth - margin))}px`;
    hlBar.style.top = `${Math.max(margin, Math.min(selectionDrag.top, window.innerHeight - margin - Math.min(barHeight, window.innerHeight - 2 * margin)))}px`;
    return;
  }
  const roomAbove = selectionAnchor.top - margin - gap;
  const roomBelow = window.innerHeight - selectionAnchor.bottom - margin - gap;
  // On a touch screen the system's own selection menu sits above the words, so the bar goes below them
  // (clear of the selection handles) whenever it fits there.
  const touchBelow = touchSelecting() && barHeight <= roomBelow - 16;
  let top;
  if (touchBelow) top = selectionAnchor.bottom + gap + 16;
  else if (barHeight <= roomAbove) top = selectionAnchor.top - gap - barHeight;
  else if (barHeight <= roomBelow) top = selectionAnchor.bottom + gap;
  else {
    // neither side holds all of it: take the larger one and let the bar scroll inside it
    const above = roomAbove > roomBelow;
    const room = Math.max(120, above ? roomAbove : roomBelow);
    hlBar.style.maxHeight = `${room}px`;
    const height = Math.min(barHeight, room);
    top = above ? selectionAnchor.top - gap - height : selectionAnchor.bottom + gap;
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - margin - Math.min(barHeight, window.innerHeight - 2 * margin)));
  const left = Math.max(margin, Math.min(selectionAnchor.left + selectionAnchor.width / 2 - barWidth / 2, window.innerWidth - barWidth - margin));
  hlBar.style.left = `${left}px`;
  hlBar.style.top = `${top}px`;
}

{
  const grip = $('hlGrip');
  let from = null;
  grip.addEventListener('pointerdown', (event) => {
    if (event.button > 0) return;
    const box = hlBar.getBoundingClientRect();
    from = { id: event.pointerId, x: event.clientX - box.left, y: event.clientY - box.top };
    grip.setPointerCapture(event.pointerId);
    hlBar.classList.add('dragging');
    event.preventDefault();
  });
  grip.addEventListener('pointermove', (event) => {
    if (!from || event.pointerId !== from.id) return;
    selectionDrag = { left: event.clientX - from.x, top: event.clientY - from.y };
    placeSelectionBar();
  });
  const drop = (event) => {
    if (!from || event.pointerId !== from.id) return;
    from = null;
    hlBar.classList.remove('dragging');
  };
  grip.addEventListener('pointerup', drop);
  grip.addEventListener('pointercancel', drop);
}

function selectedOcrSpans(selection, container = textLayerEl) {
  const range = selection.rangeCount ? selection.getRangeAt(0) : null;
  return [...container.querySelectorAll('.ocr-word')]
    .filter((span) => (range ? range.intersectsNode(span) : selection.containsNode(span, true)));
}

function ocrSelectionText(selection, container = textLayerEl) {
  const words = selectedOcrSpans(selection, container)
    .map((span) => span.textContent.trim())
    .filter(Boolean);
  return words.length ? words.join(' ') : selection.toString().trim();
}

function buildSelection(selection, pane = {}) {
  if (!state.book || !selection || selection.isCollapsed || !selection.rangeCount) return null;
  const textLayer = pane.textLayer || textLayerEl;
  const pageWrapEl = pane.pageWrap || pageWrap;
  let range = selection.getRangeAt(0);
  if (!textLayer.contains(range.commonAncestorContainer)) {
    // A triple click, or a drag past the last line, can run on into the overlay that follows the text layer
    // (the empty highlights layer): the range then ends outside the layer and its common ancestor is the page.
    // The part inside the layer is what was selected, so keep that instead of dropping the selection.
    const startsInside = textLayer.contains(range.startContainer);
    const endsInside = textLayer.contains(range.endContainer);
    if (!startsInside && !endsInside) return null;
    range = range.cloneRange();
    if (!startsInside) range.setStart(textLayer, 0);
    if (!endsInside) range.setEnd(textLayer, textLayer.childNodes.length);
  }

  const ocrSpans = selectedOcrSpans(selection, textLayer);
  const text = ocrSelectionText(selection, textLayer) || String(range).trim();
  if (!text) return null;

  const pageRect = pageWrapEl.getBoundingClientRect();
  const scale = pane.viewport?.scale || state.viewport?.scale || 1;
  const toPageRect = (rect) => [
    Math.max(0, (rect.left - pageRect.left) / scale),
    Math.max(0, (rect.top - pageRect.top) / scale),
    rect.width / scale,
    rect.height / scale,
  ];

  let rects;
  if (ocrSpans.length) {
    rects = ocrSpans
      .map((span) => toPageRect(span.getBoundingClientRect()))
      .filter((rect) => rect[2] > 1 && rect[3] > 1);
  } else {
    rects = mergeRects([...range.getClientRects()].map(toPageRect));
  }
  if (!rects.length) return null;

  const last = ocrSpans.length
    ? ocrSpans[ocrSpans.length - 1].getBoundingClientRect()
    : (range.getClientRects()[range.getClientRects().length - 1] || pageRect);

  return { text, ocrSpans, range, rects, last, pane };
}

function openSelectionTools() {
  if (reader.hidden) return;
  if (state.epubMode) {
    const selected = state.epubEngine?.getSelection();
    if (selected) handleEpubSelection(selected);
  } else {
    const selection = window.getSelection();
    if (selection?.anchorNode) onSelection(paneForNode(selection.anchorNode));
  }
  if (!hlBar.hidden) setNoteComposer(true, { focus: true });
  else toast('Önce metin seçin');
}

function onSelection(pane = {}) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return;
  const built = buildSelection(selection, pane);
  if (!built) return;
  resetTranslationPanel({ close: true });

  renderPending(built.rects, pane.highlights || highlightsEl, pane.viewport?.scale || state.viewport?.scale || 1);
  state.pending = {
    text: built.text,
    anchor: {
      asset_version_id: state.book.asset_id,
      type: 'pdf',
      page: pane.pageNumber || state.page,
      rects: built.rects,
      rotation: pane.viewport?.rotation ?? state.viewport?.rotation ?? 0,
      text_quote: { prefix: '', exact: built.text, suffix: '' },
      text_position: { start: 0, end: built.text.length },
    },
  };
  showSelectionQuote();
  hlBar.hidden = false;
  updateCopyControls();
  updateSelectionBar(built.range?.getBoundingClientRect?.() || built.last);
}

function primaryPaneRef() {
  return {
    pageWrap,
    canvas,
    textLayer: textLayerEl,
    highlights: highlightsEl,
    pageNumber: state.page,
    viewport: state.viewport,
  };
}

function secondaryPaneRef() {
  return {
    pageWrap: pageWrap2,
    canvas: canvas2,
    textLayer: textLayer2,
    highlights: highlights2,
    pageNumber: state.secondPage,
    viewport: state.secondViewport,
  };
}

function paneForNode(node) {
  if (!node) return primaryPaneRef();
  const scrollWrap = node.parentElement?.closest('.scroll-page');
  if (scrollWrap?.__pane) return scrollWrap.__pane;
  if (textLayer2.contains(node)) return secondaryPaneRef();
  return primaryPaneRef();
}

async function saveEpubHighlight() {
  const selection = state.epubSelection;
  if (!selection || !state.book || selectionSaving) return;
  const key = selectionKey();
  let annotation;
  setSelectionBusy(true);
  try {
    annotation = await saveLocalReaderAnnotation({ assetId: state.book.asset_id,
      anchor: { asset_version_id: state.book.asset_id, type: 'epub', cfi: selection.cfiRange,
        text_quote: selection.text.slice(0, 500) }, color: state.highlightColor, selectedText: selection.text });
  } catch (error) {
    // the bar, the passage and the draft stay, so the same note can be tried again
    console.error(error); toast(t('Vurgu kaydedilemedi'));
    return;
  } finally { setSelectionBusy(false); }
  finishSelectionSave(key);
  // the write is done: a drawing problem from here on must not look like a failed save
  try {
    state.epubEngine?.addAnnotation({ id: annotation.id, cfiRange: selection.cfiRange, color: annotation.color });
    epubView.querySelector('iframe')?.contentWindow?.getSelection()?.removeAllRanges();
  } catch (error) { console.error(error); }
}

function setSelectionBusy(busy) {
  selectionSaving = busy;
  for (const id of ['hlSave', 'hlSaveNote']) $(id).disabled = busy;
  hlBar.setAttribute('aria-busy', String(busy));
}

// After a saved write: the draft is spent, the bar closes and the reading area has the focus again.
function finishSelectionSave(key) {
  noteDrafts.delete(key);
  if (selectionKey() !== key) return;
  const hadFocus = hlBar.contains(document.activeElement) || document.activeElement === document.body;
  state.pending = null; state.epubSelection = null; hlBar.hidden = true;
  if (hadFocus && !reader.hidden) pageArea.focus({ preventScroll: true });
}

async function syncOfflineAnnotations() {
  if (!navigator.onLine) return;
  if (state.annotationSyncing) return state.annotationSyncing;
  const authEpoch = state.authEpoch;
  state.annotationSyncing = (async () => {
    const response = await fetch('/api/me');
    if (!response.ok) return;
    const user = await response.json();
    if (state.authEpoch !== authEpoch || !user.id) return;
    if (state.user?.id !== user.id) setUser(user);
    const result = await syncAnnotationOperations(user.id);
    if (result?.sent === 100 && result.pending) setTimeout(() => syncOfflineAnnotations().catch(() => {}), 0);
    return result;
  })().catch(error => { console.warn('offline annotation sync failed', error); })
    .finally(() => { state.annotationSyncing = false; });
  return state.annotationSyncing;
}

async function syncReaderAnnotations(assetId, ownerId = annotationOwnerId()) {
  if (String(assetId || '').startsWith('local:') || state.localDocument) return null;
  const sync = await syncOfflineAnnotations();
  const items = await listLocalAnnotations(assetId, ownerId);
  if (state.book?.asset_id !== assetId || annotationOwnerId() !== ownerId) return sync;
  state.annotations = items;
  if (!notesList.querySelector('.note-edit')) renderNotes();
  if (!state.epubMode) renderHighlights();
  return sync;
}

async function loadAnnotationsFor(assetId, offline) {
  if (String(assetId || '').startsWith('local:') || state.localDocument) {
    return state.localDocument?.id ? listLocalDocumentNotes(state.localDocument.id, localOwnerId()).catch(() => []) : [];
  }
  if (offline) return listLocalAnnotations(assetId, annotationOwnerId()).catch(() => []);
  await syncOfflineAnnotations();
  const ownerId = annotationOwnerId();
  try {
    const response = await fetch('/api/annotations/v1?assetId=' + encodeURIComponent(assetId) + '&ownerId=' + encodeURIComponent(ownerId || ''));
    if (response.ok && annotationOwnerId() === ownerId) await cacheServerAnnotations(assetId, await response.json(), ownerId);
  } catch { /* retain local data */ }
  return listLocalAnnotations(assetId, annotationOwnerId()).catch(() => []);
}

async function saveLocalReaderAnnotation({ assetId, anchor, color, selectedText, note = hlNote.value.trim() || null }) {
  if (!annotationOwnerId()) throw new Error('annotation owner required');
  const isStickyNote = Boolean(anchor?.sticky);
  if (state.localDocument?.id) {
    const annotation = await saveLocalDocumentNote({
      ownerId: localOwnerId(), docId: state.localDocument.id, anchor, color, note, selectedText,
    });
    state.annotations.push(annotation);
    if (color === 'bookmark' && state.epubMode) state.activeBookmarkId = annotation.id;
    renderNotes(); renderStickyNotes();
    toast(t(isStickyNote ? 'Yapışkan not bu cihazda kaydedildi' : color === 'bookmark' ? 'Yer imi bu cihazda kaydedildi' : 'Vurgu bu cihazda kaydedildi'));
    return annotation;
  }
  const id = `offline-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  let annotation = {
    id,
    asset_id: assetId,
    anchor,
    color,
    note,
    selected_text: selectedText,
    tags: [],
    status: 'active',
    created_at: now,
    updated_at: now,
    pending: true,
    ownerId: annotationOwnerId(),
  };
  annotation = await saveAnnotationWithOperation(annotation, {
    opId: crypto.randomUUID(),
    type: 'create',
    localId: id,
    assetId,
    payload: {
      assetId,
      anchor,
      color,
      note: annotation.note,
      selectedText,
    },
    createdAt: now,
  });
  state.annotations.push(annotation);
  if (color === 'bookmark' && state.epubMode) state.activeBookmarkId = annotation.id;
  renderNotes(); renderStickyNotes();
  toast(t(isStickyNote ? 'Yapışkan not kaydedildi; eşitleme bekliyor' : color === 'bookmark' ? 'Yer imi cihazda kaydedildi; eşitleme bekliyor' : 'Vurgu çevrimdışı kaydedildi'));
  if (navigator.onLine) syncReaderAnnotations(assetId, annotation.ownerId).catch(() => {});
  return annotation;
}

async function saveHighlight() {
  if (state.epubSelection) return saveEpubHighlight();
  if (!state.pending || !state.book || selectionSaving) return;
  const pending = state.pending;
  const key = selectionKey();
  setSelectionBusy(true);
  try {
    await saveLocalReaderAnnotation({ assetId: state.book.asset_id, anchor: pending.anchor,
      color: state.highlightColor, selectedText: pending.text });
  } catch (error) {
    // the bar, the passage and the draft stay, so the same note can be tried again
    console.error(error); toast(t('Vurgu kaydedilemedi'));
    return;
  } finally { setSelectionBusy(false); }
  finishSelectionSave(key);
  // the write is done: a drawing problem from here on must not look like a failed save
  try { renderHighlights(); window.getSelection()?.removeAllRanges(); } catch (error) { console.error(error); }
}

async function deleteAnnotation(id, options = {}) {
  resetStickyDrags();
  stickyConfirmed.delete(String(id));
  const annotation = state.annotations.find(item => item.id === id);
  if (!annotation) return false;
  if (state.localDocument?.id) {
    try {
      await deleteLocalDocumentNote(id, localOwnerId());
      if (state.activeBookmarkId === id) state.activeBookmarkId = null;
      state.annotations = state.annotations.filter(item => item.id !== id);
      if (state.epubMode) state.epubEngine?.removeAnnotation(id);
      renderNotes(); if (!state.epubMode) renderHighlights(); renderStickyNotes();
      if (!options.silent) toast(t('Yerel not kaldırıldı'));
      return true;
    } catch (error) { console.error(error); toast(t('Yerel not kaldırılamadı')); return false; }
  }
  try {
    const ownerId = annotationOwnerId();
    const result = await removeLocalAnnotationWithOperation(annotation, ownerId);
    if (state.activeBookmarkId === id) state.activeBookmarkId = null;
    state.annotations = await listLocalAnnotations(annotation.asset_id, ownerId);
    if (state.epubMode) state.epubEngine?.removeAnnotation(id);
    renderNotes(); if (!state.epubMode) renderHighlights(); renderStickyNotes();
    if (navigator.onLine) syncReaderAnnotations(annotation.asset_id, ownerId).catch(() => {});
    if (result?.conflict) { toast(t('Notta çakışma var; iki sürüm de korundu')); return false; }
    if (!options.silent) toast(t(annotation.color === 'bookmark' ? 'Yer imi bu cihazdan kaldırıldı' : 'Not bu cihazdan kaldırıldı'));
    return true;
  } catch (error) { console.error(error); toast(t('Not silinemedi')); return false; }
}

function changePage(delta) {
  raNoteNavigation();
  if (state.epubMode) {
    state.epubSelection = null;
    hlBar.hidden = true;
    state.activeBookmarkId = null;
    state.bookmarkJump = false;
    if (delta > 0) state.epubEngine?.next();
    else state.epubEngine?.prev();
    return;
  }
  goToPage(state.page + delta * (state.scrollMode ? 1 : state.twoPage ? 2 : 1));
}

// Two fingers on an EPUB pinch the text size, the way they pinch the page in a PDF; the app itself never moves.
// While the fingers are down the book scales live; on release the text is set again at the new size (steps of 10 %).
// Diagnostic for the iPad (?touchdebug=1 turns it on and stays on; ?touchdebug=0 turns it off): a small box on the screen
// that shows which touch events arrive, and where (frame = inside the book, app = outside it). It changes nothing else.
function touchDebugOn() {
  try {
    const flag = new URLSearchParams(location.search).get('touchdebug');
    if (flag === '1') localStorage.setItem('lr-touchdebug', '1');
    if (flag === '0') localStorage.removeItem('lr-touchdebug');
    return localStorage.getItem('lr-touchdebug') === '1';
  } catch { return false; }
}
// Diagnostic only (needs ?touchdebug=1): ?ta=pan | manip | auto | none tries another touch-action on the book to see which one the iPad
// lets through; it stays until ?ta=none. Without the diagnostic the book always uses none.
function touchActionChoice() {
  if (!touchDebugOn()) return 'none';
  let choice = 'none';
  try {
    const q = new URLSearchParams(location.search).get('ta');
    if (q) localStorage.setItem('lr-ta', q);
    choice = localStorage.getItem('lr-ta') || 'none';
  } catch { /* private mode */ }
  const value = { pan: 'pan-x pan-y', manip: 'manipulation', auto: 'auto' }[choice] || 'none';
  if (value !== 'none') {
    let style = document.getElementById('lrTouchActionTest');
    if (!style) { style = document.createElement('style'); style.id = 'lrTouchActionTest'; document.head.appendChild(style); }
    style.textContent = `.epub-view, .epub-view * { touch-action: ${value} !important; }`;
  }
  return value;
}
// Diagnostic only (needs ?touchdebug=1): ?sb=1 lets the demo book's frame run scripts (sandbox allow-scripts) to see whether iOS only
// delivers touches into such frames; ?sb=0 turns it off again. Without the diagnostic the frame never runs book scripts.
function touchScriptsChoice() {
  if (!touchDebugOn()) return false;
  try {
    const q = new URLSearchParams(location.search).get('sb');
    if (q === '1') localStorage.setItem('lr-sb', '1');
    if (q === '0') localStorage.removeItem('lr-sb');
    return localStorage.getItem('lr-sb') === '1';
  } catch { return false; }
}
const touchDebugState = { box: null, lines: [], counts: {}, moveAt: 0 };
function touchDebugNote(text) {
  touchDebugLog('note', text, {});
}
function touchDebugLog(where, type, event) {
  if (type === 'touchmove' || type === 'pointermove' || type === 'gesturechange' || type === 'scroll' || type === 'selectionchange' || type.startsWith('PINCH move')) {
    const now = Date.now();
    if (now - touchDebugState.moveAt < 250) { touchDebugState.counts[`${where} ${type}`] = (touchDebugState.counts[`${where} ${type}`] || 0) + 1; return; }
    touchDebugState.moveAt = now;
  }
  if (!touchDebugState.box) {
    const box = document.createElement('pre');
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:fixed;left:4px;bottom:4px;z-index:99999;margin:0;padding:4px 6px;max-width:92vw;max-height:38vh;overflow:hidden;font:10px/1.25 monospace;color:#0f0;background:rgba(0,0,0,.78);pointer-events:none;white-space:pre-wrap';
    document.body.appendChild(box);
    touchDebugState.box = box;
  }
  const n = event.touches ? event.touches.length : '-';
  const t = event.touches && event.touches[0] ? `${Math.round(event.touches[0].clientX)},${Math.round(event.touches[0].clientY)}` : '';
  const target = where === 'app' && event.target?.tagName ? ` <${event.target.tagName.toLowerCase()}${event.target.id ? '#' + event.target.id : ''}>` : '';
  touchDebugState.lines.push(`${where} ${type} n=${n} ${t}${target}${event.cancelable === false ? ' (not cancelable)' : ''}`);
  if (touchDebugState.lines.length > 14) touchDebugState.lines.shift();
  touchDebugState.box.textContent = touchDebugState.lines.join('\n');
}
if (touchDebugOn()) {
  ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach((type) => {
    document.addEventListener(type, (event) => touchDebugLog('app', type, event), { passive: true, capture: true });
  });
  ['gesturestart', 'gesturechange', 'gestureend'].forEach((type) => {
    document.addEventListener(type, (event) => touchDebugLog('app', type, event), { passive: true, capture: true });
  });
}
const epubPinchState = { span: 0, size: 100, k: 1 };
function epubPinch(event) {
  if (event.phase === 'start') {
    epubPinchState.span = event.span || 1;
    epubPinchState.size = state.epubFontSize;
    epubPinchState.k = 1;
    if (touchDebugOn()) touchDebugNote(`PINCH start size=${epubPinchState.size} span=${Math.round(epubPinchState.span)}`);
    stickyLayer.style.visibility = 'hidden';
    return;
  }
  if (event.phase === 'move') {
    const raw = event.span / (epubPinchState.span || 1);
    epubPinchState.k = Math.min(200 / epubPinchState.size, Math.max(70 / epubPinchState.size, raw));
    epubView.style.transformOrigin = '50% 50%';
    epubView.style.transform = `scale(${epubPinchState.k})`;
    if (touchDebugOn()) touchDebugNote(`PINCH move k=${epubPinchState.k.toFixed(2)} span=${Math.round(event.span)}`);
    return;
  }
  epubView.style.transform = '';
  epubView.style.transformOrigin = '';
  stickyLayer.style.visibility = '';
  const next = Math.min(200, Math.max(70, Math.round(epubPinchState.size * epubPinchState.k / 10) * 10));
  if (touchDebugOn()) touchDebugNote(`PINCH end k=${epubPinchState.k.toFixed(2)} size=${epubPinchState.size} next=${next} now=${state.epubFontSize}`);
  epubPinchState.k = 1;
  if (next !== state.epubFontSize) { applyEpubFontSize(next); }
}
// The margins around the book: two fingers there must not move the app either.
pageArea.addEventListener('touchmove', (event) => {
  if (state.epubMode && !reader.hidden && event.touches.length > 1 && event.cancelable) event.preventDefault();
}, { passive: false });

let readerSwipe = null;
pageArea.addEventListener('touchstart', (event) => {
  if (reader.hidden || event.touches.length !== 1 || event.target.closest('button, input, select, a, textarea, .sticky-note')) {
    readerSwipe = null;
    return;
  }
  readerSwipe = { x: event.touches[0].clientX, y: event.touches[0].clientY };
}, { passive: true });
pageArea.addEventListener('touchend', (event) => {
  if (!readerSwipe || !event.changedTouches.length) {
    readerSwipe = null;
    return;
  }
  const dx = event.changedTouches[0].clientX - readerSwipe.x;
  const dy = event.changedTouches[0].clientY - readerSwipe.y;
  readerSwipe = null;
  // a zoomed page wider than the window is panned sideways; only a page that fits turns on a sideways swipe
  if (pageArea.scrollWidth > pageArea.clientWidth + 2) return;
  if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) changePage(dx < 0 ? 1 : -1);
}, { passive: true });

// Pinch to zoom the document (PDF). Two fingers scale the page live with a CSS transform; on release the page is
// drawn again at the new size so the text stays sharp, and the spot between the fingers stays where it was.
// Without this the browser zooms the whole window and springs back (iPad) or does nothing (phone: touch-action).
const PINCH_MIN = 0.5;
const PINCH_MAX = 3;
const pinch = { start: null, k: 1 };
const pinchTargets = () => [pageWrap, pageWrap2, scrollPages].filter((el) => el && !el.hidden);
const touchDistance = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
const clearPinchTransform = () => {
  for (const el of [pageWrap, pageWrap2, scrollPages]) { el.style.transform = ''; el.style.transformOrigin = ''; }
  stickyLayer.style.visibility = '';
};
function pinchScaleNow() {
  return state.scale > 0 ? state.scale : (parseInt(zoomLabel.textContent, 10) || 100) / 100;
}
pageArea.addEventListener('touchstart', (event) => {
  if (reader.hidden || state.epubMode || !state.pdf || event.touches.length !== 2
    || event.target.closest?.('.sticky-note, .sticky-editor')) return;
  readerSwipe = null;
  const cx = (event.touches[0].clientX + event.touches[1].clientX) / 2;
  const cy = (event.touches[0].clientY + event.touches[1].clientY) / 2;
  pinch.start = { dist: touchDistance(event.touches), scale: pinchScaleNow(), cx, cy };
  pinch.k = 1;
  for (const el of pinchTargets()) {
    const box = el.getBoundingClientRect();
    el.style.transformOrigin = `${cx - box.left}px ${cy - box.top}px`;
  }
  stickyLayer.style.visibility = 'hidden';
}, { passive: true });
pageArea.addEventListener('touchmove', (event) => {
  if (!pinch.start || event.touches.length < 2) return;
  if (event.cancelable) event.preventDefault();
  const raw = touchDistance(event.touches) / pinch.start.dist;
  pinch.k = Math.min(PINCH_MAX / pinch.start.scale, Math.max(PINCH_MIN / pinch.start.scale, raw));
  for (const el of pinchTargets()) el.style.transform = `scale(${pinch.k})`;
}, { passive: false });
async function finishPinch() {
  const start = pinch.start;
  pinch.start = null;
  if (!start) return;
  clearPinchTransform();
  const next = Math.round(Math.min(PINCH_MAX, Math.max(PINCH_MIN, start.scale * pinch.k)) * 20) / 20;
  if (Math.abs(next - start.scale) < 0.025) return;
  const box = pageArea.getBoundingClientRect();
  const ratio = next / start.scale;
  const focusX = pageArea.scrollLeft + start.cx - box.left;
  const focusY = pageArea.scrollTop + start.cy - box.top;
  state.initialFit = false;
  state.scale = next;
  updateZoomLabel();
  if (state.scrollMode) await rebuildScrollMode();
  else await renderPage();
  pageArea.scrollLeft = focusX * ratio - (start.cx - box.left);
  if (!state.scrollMode) pageArea.scrollTop = focusY * ratio - (start.cy - box.top);
}
const endPinch = (event) => { if (pinch.start && event.touches.length < 2) finishPinch().catch((error) => console.error(error)); };
pageArea.addEventListener('touchend', endPinch, { passive: true });
pageArea.addEventListener('touchcancel', endPinch, { passive: true });
// Safari's own pinch gesture would still zoom the window; the page area is ours
pageArea.addEventListener('gesturestart', (event) => { if (!state.epubMode) event.preventDefault(); });
// The rest of the reader (bars, side rail, panels, the book's own frame) is not for zooming the window either.
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (event) => { if (!reader.hidden) event.preventDefault(); });

search.addEventListener('input', () => {
  const query = search.value.trim();
  clearTimeout(search._timer);
  search._timer = setTimeout(() => {
    state.query = query;
    loadBooks(query).catch((error) => toast(error.message));
  }, 220);
});

document.addEventListener('keydown', (event) => {
  const target = event.target;
  const typing = target
    && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

  if (trapModalFocus(event)) return;
  if (trapReaderFocus(event)) return;

  if (!passwordModal.hidden) {
    if (event.key === 'Escape') closePassword();
    return;
  }
  if (!citeModal.hidden) {
    if (event.key === 'Escape') closeCite();
    return;
  }
  for (const id of ['bookInfoModal', 'exportModal']) {
    if ($(id).hidden) continue;
    if (event.key === 'Escape') closeModal($(id));
    return;
  }
  if (!uploadModal.hidden) {
    if (event.key === 'Escape') closeUpload();
    return;
  }
  if (!editModal.hidden) {
    if (event.key === 'Escape') closeEdit();
    return;
  }
  if (!offlineModal.hidden) {
    if (event.key === 'Escape') closeOffline();
    return;
  }
  if (!messagesModal.hidden) {
    if (event.key === 'Escape') closeMessages();
    return;
  }
  if (event.key === 'Escape' && escapeReaderMenu()) {
    event.preventDefault();
    return;
  }
  if (event.key === 'Escape' && !hlBar.hidden) {
    event.preventDefault();
    cancelSelection();
    return;
  }
  if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey
      && (event.code === 'KeyH' || event.key?.toLowerCase() === 'h') && !reader.hidden) {
    event.preventDefault();
    openSelectionTools();
    return;
  }
  if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey
      && (event.code === 'KeyL' || event.key?.toLowerCase() === 'l') && !reader.hidden && raMarkup && raSpeech.supported) {
    event.preventDefault();
    if (raPlayer.hidden) raStart({ type: 'view' }); else raReset();
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  if (!loginScreen.hidden) return;
  if (event.key === '?' && !typing && singleKeyShortcutsEnabled()) {
    event.preventDefault();
    showShortcuts();
    return;
  }
  if (event.key === '/' && !typing && singleKeyShortcutsEnabled()) {
    event.preventDefault();
    if (reader.hidden) {
      search.focus();
    } else {
      toggleToc(true);
      showTocTab('search');
      bookSearch.focus();
    }
    return;
  }
  if (typing) {
    if (event.key === 'Escape') {
      if (!notesPanel.hidden && notesPanel.contains(event.target)) {
        event.preventDefault();
        setNotesOpen(false);
      } else {
        const from = event.target;
        from.blur();
        if (!tocPanel.hidden) closeTocAndRestoreFocus(from);
      }
    }
    return;
  }
  if (reader.hidden) return;
  if (document.activeElement?.closest?.('.sticky-note')) return;

  if (event.shiftKey || (event.key.length === 1 && !singleKeyShortcutsEnabled())) return;

  switch (event.key) {
    case 'Escape':
      // one Escape, one layer: focus mode first (it is what the person sees as "on top"), then the panels,
      // then the reader itself
      if (reader.classList.contains('reading-focus')) { event.preventDefault(); leaveReadingFocus(); }
      else if (!tocPanel.hidden) closeTocAndRestoreFocus();
      else if (!notesPanel.hidden) setNotesOpen(false);
      else closeReader();
      break;
    case 'ArrowLeft':
    case 'k':
      changePage(-1);
      break;
    case 'ArrowRight':
    case 'j':
      changePage(1);
      break;
    case 'n':
      setNotesOpen(notesPanel.hidden);
      break;
    case 'b':
      toggleBookmark();
      break;
    case 't':
      toggleToc(true);
      showTocTab('toc');
      break;
    default:
      break;
  }
});

$('selectionTools').addEventListener('click', openSelectionTools);
$('footerShortcuts').addEventListener('click', showShortcuts);
document.querySelectorAll('[data-open-messages]').forEach(button => button.addEventListener('click', openMessages));
$('closeMessages').addEventListener('click', closeMessages);
$('clearMessages').addEventListener('click', () => {
  messageHistory = [];
  renderMessageHistory();
  $('closeMessages').focus();
});
messagesModal.addEventListener('click', event => { if (event.target === messagesModal) closeMessages(); });
document.querySelectorAll('[data-single-key-shortcuts]').forEach(input => input.addEventListener('change', () => {
  try { localStorage.setItem(`singleKeyShortcuts:${annotationOwnerId() || storageUserKey()}`, input.checked ? 'on' : 'off'); } catch { /* private storage */ }
  document.querySelectorAll('[data-single-key-shortcuts]').forEach(other => { other.checked = input.checked; });
}));
$('openUpload').addEventListener('click', () => {
  // Admins and librarians manage uploads in the panel; a publisher keeps the dialog.
  if (canManageAccess() && appRouter) appRouter.go('/admin/works/new');
  else openUpload();
});
$('offlineBtn').addEventListener('click', openOfflineModal);
$('closeOffline').addEventListener('click', closeOffline);
offlineModal.addEventListener('click', (event) => {
  if (event.target === offlineModal) closeOffline();
});
loginForm.addEventListener('submit', handleLogin);
logoutBtn.addEventListener('click', logout);
passwordBtn.addEventListener('click', openPassword);
passwordForm.addEventListener('submit', submitPassword);
$('closePassword').addEventListener('click', closePassword);
$('cancelPassword').addEventListener('click', closePassword);
$('logoutAllBtn').addEventListener('click', logoutAll);
passwordModal.addEventListener('click', (event) => {
  if (event.target === passwordModal) closePassword();
});
uploadForm.addEventListener('submit', submitUpload);
$('closeUpload').addEventListener('click', closeUpload);
$('cancelUpload').addEventListener('click', closeUpload);
uploadModal.addEventListener('click', (event) => {
  if (event.target === uploadModal) closeUpload();
});
uploadFile.addEventListener('change', () => {
  const file = uploadFile.files && uploadFile.files[0];
  if (file && !uploadTitle.value.trim()) {
    uploadTitle.value = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  }
});

editForm.addEventListener('submit', saveEdit);
deleteBookBtn.addEventListener('click', async () => {
  const id = editId.value;
  if (!id) return;
  const title = editTitle.value.trim() || 'Bu kitap';
  if (!window.confirm(t(`“${title}” kalıcı olarak silinsin mi? Notlar ve ilerleme de silinir.`))) return;
  deleteBookBtn.disabled = true;
  try {
    const response = await fetch(`/api/books/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'x-csrf-token': readCookie('akademik_csrf') },
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || 'delete failed');
    }
    closeEdit();
    toast('Kitap silindi');
    await loadBooks();
  } catch (error) {
    console.error(error);
    toast(error.message === 'only platform-managed titles can be deleted'
      ? 'Yalnızca platforma yüklenen kitaplar silinebilir'
      : 'Kitap silinemedi');
  } finally {
    deleteBookBtn.disabled = false;
  }
});
$('closeEdit').addEventListener('click', closeEdit);
$('cancelEdit').addEventListener('click', closeEdit);
editModal.addEventListener('click', (event) => {
  if (event.target === editModal) closeEdit();
});

$('closeReader').addEventListener('click', closeReader);
$('toggleToc').addEventListener('click', () => openRailTab('toc'));
$('railSearch').addEventListener('click', () => openRailTab('search'));
$('railPages').addEventListener('click', () => openRailTab('pages'));
$('closeToc').addEventListener('click', () => closeTocAndRestoreFocus());
tocFilter.addEventListener('input', renderToc);
tabToc.addEventListener('click', () => showTocTab('toc'));
tabSearch.addEventListener('click', () => showTocTab('search'));
tabPages.addEventListener('click', () => showTocTab('pages'));
$('tabBookmarks').addEventListener('click', () => showTocTab('bookmarks'));
$('railBookmarks').addEventListener('click', () => openRailTab('bookmarks'));
[[tabToc, 'toc'], [tabSearch, 'search'], [$('tabBookmarks'), 'bookmarks'], [tabPages, 'pages']].forEach(([tab, name], index, list) => {
  tab.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    let nextIndex = index;
    do { nextIndex = (nextIndex + step + list.length) % list.length; } while (list[nextIndex][0].hidden);
    const [nextTab, nextName] = list[nextIndex];
    showTocTab(nextName);
    nextTab.focus();
  });
});
bookSearch.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => runSearch(bookSearch.value), 300);
});
searchWhole.addEventListener('change', () => {
  if (searchWhole.checked) searchFuzzy.checked = false;
});
searchFuzzy.addEventListener('change', () => {
  if (searchFuzzy.checked) searchWhole.checked = false;
});
for (const toggle of [searchWhole, searchFuzzy]) {
  toggle.addEventListener('change', () => {
    if (bookSearch.value.trim()) runSearch(bookSearch.value);
    bookSearch.focus();
  });
}
bookSearch.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    clearTimeout(searchTimer);
    const query = bookSearch.value.trim();
    if (state.searchHits.length && state.searchQuery === query) {
      focusSearchResult(state.searchIndex + (event.shiftKey ? -1 : 1));
    } else {
      runSearch(query);
    }
  }
});
searchPrev.addEventListener('click', () => focusSearchResult(state.searchIndex - 1));
searchNext.addEventListener('click', () => focusSearchResult(state.searchIndex + 1));
pageInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    goToPage(pageInput.value);
    pageInput.blur();
  }
});
pageInput.addEventListener('change', () => goToPage(pageInput.value));
bookmarkBtn.addEventListener('click', toggleBookmark);
$('citeBook').addEventListener('click', () => { closeReaderMenus(); openCite(); });

// The menus are <details>: one that was used folds away before its dialog opens, so focus returns to a button
// that is on screen. `focus: false` closes without touching focus (a click elsewhere, another book).
function closeReaderMenus({ focus = true } = {}) {
  document.querySelectorAll('.reader-menu[open]').forEach((menu) => {
    if (focus && menu.contains(document.activeElement)) menuOpener(menu)?.focus();
    menu.open = false;
  });
}

// The button a menu opens from. On a phone Görünüm has no button of its own in the bar (its row lives in Diğer),
// so focus goes back to the Diğer button instead of to a control that is not on screen.
function menuOpener(menu) {
  const summary = menu.querySelector(':scope > summary');
  if (summary && summary.getClientRects().length) return summary;
  return $('moreMenuBtn');
}

// Escape: an open menu is the top layer of the reader. It takes the key, so the reader behind it stays,
// and focus goes back to the button that opened it. Returns whether there was a menu to close.
function escapeReaderMenu() {
  const menu = document.querySelector('.reader-menu[open]');
  if (!menu) return false;
  menu.open = false;
  menuOpener(menu)?.focus();
  return true;
}

function leaveReadingFocus() {
  reader.classList.remove('reading-focus');
  $('readerFocus').checked = false;
}

function authorNames(book) {
  const raw = book.metadata?.authors || book.authors || [];
  return (Array.isArray(raw) ? raw : [raw]).map((item) => (typeof item === 'string' ? item
    : item?.name || [item?.given, item?.family].filter(Boolean).join(' '))).filter(Boolean);
}

function openBookInfo() {
  const book = state.book;
  if (!book) return;
  closeReaderMenus();
  $('bookInfoTitle').textContent = [book.title, book.subtitle].filter(Boolean).join(' — ');
  const allowed = (flag) => t(flag === false ? 'Kapalı' : 'İzinli');
  const rows = [
    ['Yazar', authorNames(book).join('; ')],
    ['Yayıncı', book.publisher],
    ['Yayın yılı', book.publication_year],
    ['Dil', book.language ? book.language.toUpperCase() : ''],
    ['Biçim', `${String(book.format || 'pdf').toUpperCase()}${state.epubMode || !state.numPages ? '' : ` · ${state.numPages} ${t('sayfa')}`}`],
    ['Kopyalama', allowed(book.allow_copy)],
    ['Yazdırma', allowed(book.allow_print)],
    ['İndirme', allowed(book.allow_download)],
  ].filter(([, value]) => value);
  $('bookInfoList').replaceChildren(...rows.flatMap(([label, value]) => {
    const dt = document.createElement('dt'); dt.textContent = t(label);
    const dd = document.createElement('dd'); dd.textContent = String(value);
    return [dt, dd];
  }));
  openModal($('bookInfoModal'), $('closeBookInfo'));
}

function openExport() {
  if (!state.book) return;
  closeReaderMenus();
  const marks = state.annotations.filter((item) => item.color === 'bookmark').length;
  const notes = state.annotations.length - marks;
  $('exportBookmarkCount').textContent = String(marks);
  $('exportNoteCount').textContent = String(notes);
  for (const id of ['exportBookmarksMd', 'exportBookmarksJson']) $(id).disabled = !marks;
  for (const id of ['exportNotesMd', 'exportNotesJson']) $(id).disabled = !notes;
  openModal($('exportModal'), $('closeExport'));
}

$('bookInfoBtn').addEventListener('click', openBookInfo);
$('closeBookInfo').addEventListener('click', () => closeModal($('bookInfoModal')));
$('exportBtn').addEventListener('click', openExport);
$('closeExport').addEventListener('click', () => closeModal($('exportModal')));
$('exportCite').addEventListener('click', () => { closeModal($('exportModal')); openCite(); });
$('exportBookmarksMd').addEventListener('click', () => exportAnnotations('md', 'bookmarks'));
$('exportBookmarksJson').addEventListener('click', () => exportAnnotations('json', 'bookmarks'));
$('exportNotesMd').addEventListener('click', () => exportAnnotations('md', 'notes'));
$('exportNotesJson').addEventListener('click', () => exportAnnotations('json', 'notes'));
$('shortcutsBtn').addEventListener('click', () => { closeReaderMenus(); showShortcuts(); });

// EPUB reading settings
$('epubFont').addEventListener('change', () => { state.typography = { ...state.typography, font: $('epubFont').value }; applyTypography(); });
$('epubLine').addEventListener('change', () => { state.typography = { ...state.typography, line: $('epubLine').value }; applyTypography(); });
$('epubWidth').addEventListener('change', () => { state.typography = { ...state.typography, measure: $('epubWidth').value }; applyTypography(); });
$('epubSize').addEventListener('input', () => applyEpubFontSize($('epubSize').value));
$('epubTypeReset').addEventListener('click', () => {
  state.typography = { ...DEFAULT_TYPOGRAPHY };
  applyTypography();
  applyEpubFontSize(100);
});
// "Aa" in the page controls opens the same menu as Görünüm, on the text settings
$('footerAppearance').addEventListener('click', () => {
  const menu = themeBtn.closest('details');
  menu.open = !menu.open;
  if (menu.open) $('epubFont').focus();
});
downloadBtn.addEventListener('click', async () => {
  const book = state.book;
  if (!book) return;
  const original = downloadBtn.textContent;
  downloadBtn.disabled = true;
  downloadBtn.textContent = t('İndiriliyor…');
  try {
    const blob = await fetchDownloadBlob(book);
    const url = URL.createObjectURL(blob);
    const extension = book.format === 'epub' ? 'epub' : 'pdf';
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${book.title.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) || 'kitap'}.${extension}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t(extension === 'epub' ? 'EPUB indirildi' : 'PDF indirildi'));
  } catch (error) {
    console.error(error);
    toast(error.status === 429
      ? t(`Çok fazla indirme isteği; ${error.retryAfter} saniye sonra tekrar deneyin.`)
      : error.code === 'DOWNLOAD_DISABLED'
        ? t('Bu kitapta indirme kapalı')
        // 409 is a stored-file defect, not a transient failure: name it and point
        // the reader at the library instead of implying a retry would work.
        : error.status === 409
          ? t('Bu kitap şu an indirilemiyor; kütüphaneye bildirildi')
          : t(book.format === 'epub' ? 'EPUB indirilemedi' : 'PDF indirilemedi'));
  } finally {
    downloadBtn.disabled = false;
    downloadBtn.textContent = original;
  }
});
$('closeCite').addEventListener('click', closeCite);
$('closeCite2').addEventListener('click', closeCite);
$('copyCite').addEventListener('click', copyCitation);
citeStyle.addEventListener('change', renderCitation);
citePage.addEventListener('input', renderCitation);
citeModal.addEventListener('click', (event) => {
  if (event.target === citeModal) closeCite();
});
exportMd.addEventListener('click', () => exportAnnotations('md'));
exportJson.addEventListener('click', () => exportAnnotations('json'));
noteFilter.addEventListener('input', renderNotes);
noteColorFilter.addEventListener('change', renderNotes);
$('perfClose').addEventListener('click', () => { perfPanel.hidden = true; });
$('perfStress').addEventListener('click', () => {
  stressPages(20).catch((error) => {
    console.error(error);
    toast('Performans testi tamamlanamadı');
  });
});
$('prevPage').addEventListener('click', () => changePage(-1));
$('nextPage').addEventListener('click', () => changePage(1));
$('zoomIn').addEventListener('click', () => {
  state.initialFit = false;
  if (state.epubMode) {
    applyEpubFontSize(state.epubFontSize + 10);
    return;
  }
  state.scale = Math.min(3, state.scale + 0.2);
  updateZoomLabel();
  if (state.scrollMode) rebuildScrollMode();
  else renderPage();
});
$('zoomOut').addEventListener('click', () => {
  state.initialFit = false;
  if (state.epubMode) {
    applyEpubFontSize(state.epubFontSize - 10);
    return;
  }
  state.scale = Math.max(0.5, state.scale - 0.2);
  updateZoomLabel();
  if (state.scrollMode) rebuildScrollMode();
  else renderPage();
});
fitToggle.addEventListener('click', async () => {
  state.fitMode = state.fitMode === 'width' ? 'page' : 'width';
  state.initialFit = false;
  updateViewControls();
  if (state.scrollMode && state.pdf) {
    const page = await state.pdf.getPage(state.page);
    const base = page.getViewport({ scale: 1, rotation: state.rotation });
    state.scale = state.fitMode === 'page' ? fitPageScale(base, 1) : fitScale(base, 1);
    try { page.cleanup(); } catch { /* noop */ }
    updateZoomLabel();
    rebuildScrollMode();
    return;
  }
  state.scale = 0;
  renderPage();
});
$('rotateBtn').addEventListener('click', async () => {
  state.rotation = (state.rotation + 90) % 360;
  state.initialFit = false;
  if (state.scrollMode && state.pdf) {
    const page = await state.pdf.getPage(state.page);
    const base = page.getViewport({ scale: 1, rotation: state.rotation });
    state.scale = state.fitMode === 'page' ? fitPageScale(base, 1) : fitScale(base, 1);
    try { page.cleanup(); } catch { /* noop */ }
    updateZoomLabel();
    rebuildScrollMode();
    return;
  }
  state.scale = 0;
  renderPage();
});
$('fullscreenBtn').addEventListener('click', async () => {
  if (document.fullscreenElement) {
    try { await document.exitFullscreen(); } catch { toast('Tam ekran başlatılamadı'); }
    return;
  }
  try {
    await reader.requestFullscreen();
  } catch {
    // An iPad home-screen app refuses element fullscreen. It already fills the screen, so hiding the
    // reader's own bars (focus mode, left again with "Odak modundan çık") is what is still missing.
    reader.classList.add('reading-focus');
    $('readerFocus').checked = true;
    document.querySelectorAll('.reader-menu').forEach((menu) => { menu.open = false; });
  }
});
document.getElementById('readerTheme').addEventListener('change', (event) => {
  applyTheme(event.target.value);
  if (state.epubMode) state.epubEngine?.setTheme(state.theme);
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (storedTheme() === 'system') {
    applyTheme('system');
    if (state.epubMode) state.epubEngine?.setTheme(state.theme);
  }
});
const workspacePicker = document.getElementById('readerWorkspace');
workspacePicker.addEventListener('change', () => {
  reader.dataset.workspace = workspacePicker.value;
  syncSwatches('workspaceSwatches', workspacePicker.value);
  try { localStorage.setItem(`readerWorkspace:${storageUserKey()}`, workspacePicker.value); } catch {}
});
bindSwatches('themeSwatches', 'readerTheme');
bindSwatches('workspaceSwatches', 'readerWorkspace');
document.getElementById('readerFocus').addEventListener('change', (event) => {
  reader.classList.toggle('reading-focus', event.target.checked);
});
document.getElementById('leaveFocus').addEventListener('click', leaveReadingFocus);
document.querySelectorAll('.reader-menu').forEach(menu => {
  const summary = menu.querySelector(':scope > summary');
  const panel = menu.querySelector(':scope > .reader-menu-panel');
  if (summary && panel) {
    // say what the button controls and whether it is open, and give the panel the button's name
    panel.id ||= `${summary.id}Panel`;
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-labelledby', summary.id);
    summary.setAttribute('aria-controls', panel.id);
    summary.setAttribute('aria-expanded', String(menu.open));
  }
  menu.addEventListener('toggle', () => {
    summary?.setAttribute('aria-expanded', String(menu.open));
    if (menu.open) document.querySelectorAll('.reader-menu').forEach(other => { if (other !== menu) other.open = false; });
  });
});
// A press anywhere else closes the open menu. "Aa" is another button for the Görünüm menu and toggles it itself.
document.addEventListener('pointerdown', (event) => {
  const open = document.querySelector('.reader-menu[open]');
  if (!open || open.contains(event.target) || event.target.closest?.('#footerAppearance')) return;
  closeReaderMenus({ focus: false });
}, true);
// A press inside the EPUB's frame never reaches this document, but the frame takes focus from the window.
window.addEventListener('blur', () => {
  if (document.activeElement?.tagName === 'IFRAME') closeReaderMenus({ focus: false });
});
// Escape still leaves focus mode when something other than the reader handled it (a dialog, a text field).
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented) leaveReadingFocus();
});
spreadBtn.addEventListener('click', () => {
  if (state.scrollMode) stopScrollMode(false);
  state.twoPage = !state.twoPage;
  state.initialFit = false;
  state.scale = 0;
  spreadBtn.setAttribute('aria-pressed', state.twoPage ? 'true' : 'false');
  spreadBtn.classList.toggle('active', state.twoPage);
  renderPage();
});
scrollBtn.addEventListener('click', () => {
  if (state.scrollMode) stopScrollMode();
  else startScrollMode().catch((error) => {
    console.error(error);
    toast('Sürekli kaydırma açılamadı');
  });
});
$('readerNewFooter').addEventListener('change', (event) => setNewFooter(event.target.checked, { persist: true }));
const layoutObserver = new MutationObserver(syncLayoutMenu);
for (const id of ['fitToggle', 'spreadBtn', 'scrollBtn']) layoutObserver.observe($(id), { attributes: true, attributeFilter: ['aria-pressed'] });
$('footerLayoutMenu').addEventListener('toggle', syncLayoutMenu);
// On a phone the PDF's zoom moves into this menu so the bar is one row; it keeps using the bar's own buttons.
$('layoutZoomOut').addEventListener('click', () => $('zoomOut').click());
$('layoutZoomIn').addEventListener('click', () => $('zoomIn').click());
new MutationObserver(() => { $('layoutZoomLabel').textContent = zoomLabel.textContent; }).observe(zoomLabel, { childList: true, characterData: true, subtree: true });
$('layoutZoomLabel').textContent = zoomLabel.textContent;
for (const row of document.querySelectorAll('#footerLayoutMenu [data-layout-for]')) {
  row.addEventListener('click', () => {
    $(row.dataset.layoutFor).click();
    syncLayoutMenu();
    closeReaderMenus();
  });
}
$('toggleNotes').addEventListener('click', () => {
  setNotesOpen(notesPanel.hidden);
});
$('closeNotes').addEventListener('click', () => {
  setNotesOpen(false);
});
$('hlSave').addEventListener('click', saveHighlight);
hlCopy.addEventListener('click', () => copySelectedText(false));
hlCopyCite.addEventListener('click', () => copySelectedText(true));
hlExplain.addEventListener('click', () => askAi('explain'));
hlBoard.addEventListener('click', sendSelectionToBoard);
hlSummarize.addEventListener('click', () => askAi('summarize'));
hlTranslate.addEventListener('click', openTranslationPanel);
$('translationClose').addEventListener('click', () => resetTranslationPanel({ close: true }));
translationConsentCheck.addEventListener('change', () => {
  updateTranslationLanguageState();
});
translationSourceLang.addEventListener('change', () => {
  onTranslationLanguageChange('source');
});
translationTargetLang.addEventListener('change', () => {
  onTranslationLanguageChange('target');
});
translationSubmit.addEventListener('click', submitTranslation);
$('aiPanelClose').addEventListener('click', closeAiPanel);
hlColors.addEventListener('click', (event) => {
  const button = event.target.closest('.hl-color');
  if (!button) return;
  setHighlightColor(button.dataset.color);
  setPalette(false);
  hlColorToggle.focus();
});
function cancelSelection() {
  const hadFocus = hlBar.contains(document.activeElement);
  state.pending = null;
  state.epubSelection = null;
  hlBar.hidden = true;
  clearPending(highlightsEl);
  clearPending(highlights2);
  window.getSelection()?.removeAllRanges();
  try { epubView.querySelector('iframe')?.contentWindow?.getSelection()?.removeAllRanges(); } catch { /* noop */ }
  if (hadFocus && !reader.hidden) pageArea.focus({ preventScroll: true });
}
$('hlCancel').addEventListener('click', cancelSelection);
hlAddNote.addEventListener('click', () => setNoteComposer(hlComposer.hidden, { focus: true }));
hlSticky.addEventListener('click', () => {
  const selected = state.epubMode ? state.epubSelection : state.pending;
  if (!selected) { toast(t('Önce metin seçin')); return; }
  let x = 0.36, y = 0.3;
  if (!state.epubMode && selected.anchor?.rects?.[0] && state.viewport?.width && state.viewport?.height) {
    x = selected.anchor.rects[0][0] / state.viewport.width;
    y = selected.anchor.rects[0][1] / state.viewport.height;
  }
  const base = state.epubMode
    ? { asset_version_id: state.book.asset_id, type: 'epub', cfi: selected.cfiRange,
      href: state.epubProgress?.href || null, text_quote: selected.text || null }
    : { ...selected.anchor, rects: [] };
  const text = selected.text || null;
  cancelSelection();
  startStickyDraft({ ...base, sticky: normalizeSticky({ x, y }) }, text);
});
stickyAddBtn?.addEventListener('click', (event) => {
  if (event.detail === 0) placeStickyAtCenter();
  else beginStickyPlacement();
});
stickyToggleBtn?.addEventListener('click', () => setStickyHidden(!state.stickyHidden));
// On a phone these three live in the Diğer menu; they do what the bar buttons do.
$('phoneAddNoteBtn')?.addEventListener('click', (event) => {
  closeReaderMenus({ focus: false });
  if (event.detail === 0) placeStickyAtCenter();
  else beginStickyPlacement();
});
$('phoneToggleNotesBtn')?.addEventListener('click', () => {
  closeReaderMenus();
  setStickyHidden(!state.stickyHidden);
});
$('phoneAppearanceBtn')?.addEventListener('click', () => {
  const menu = themeBtn.closest('details');
  closeReaderMenus({ focus: false });
  menu.open = true;
  menu.querySelector('[role="radio"][aria-checked="true"], [role="radio"]')?.focus();
});
stickySave.addEventListener('click', saveStickyEditor);
$('stickyCancel').addEventListener('click', () => closeStickyEditor());
stickyDelete.addEventListener('click', deleteStickyEditor);
stickyUndoBtn.addEventListener('click', undoStickyDelete);
stickyColors.addEventListener('click', (event) => {
  const button = event.target.closest('.sticky-color');
  if (!button || !state.stickyEditing) return;
  state.stickyEditing.color = button.dataset.color;
  stickyColors.querySelectorAll('.sticky-color').forEach((item) => item.setAttribute('aria-checked', String(item === button)));
});
stickyText.addEventListener('input', () => {
  if (!state.stickyDraft) return;
  state.stickyDraft.text = stickyText.value;
  renderStickyNotes();
});
stickyEditorBackdrop.addEventListener('click', (event) => { if (event.target === stickyEditorBackdrop) closeStickyEditor(); });
stickyEditorBackdrop.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { event.preventDefault(); closeStickyEditor(); return; }
  if (event.key !== 'Tab') return;
  const focusable = [...stickyEditorBackdrop.querySelectorAll('button:not([disabled]):not([hidden]), textarea, input:not([disabled])')]
    .filter((item) => item.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
pageArea.addEventListener('click', (event) => {
  if (!state.stickyPlacement || event.target.closest?.('.sticky-note, .sticky-editor, .sticky-editor-backdrop')) return;
  placeStickyAtPoint(event);
});
pageArea.addEventListener('keydown', (event) => {
  if (!state.stickyPlacement || !['Enter', ' '].includes(event.key)) return;
  event.preventDefault(); placeStickyAtCenter();
});
hlColorToggle.addEventListener('click', () => setPalette(hlColors.hidden));
hlExpandQuote.addEventListener('click', () => setQuoteExpanded(!$('hlQuote').classList.contains('expanded')));
// Vazgeç folds the editor away; what was typed stays with the passage for this session.
$('hlDiscardNote').addEventListener('click', () => { setNoteComposer(false); hlAddNote.focus(); });
hlComposer.addEventListener('submit', (event) => { event.preventDefault(); saveHighlight(); });
hlNote.addEventListener('input', () => {
  const key = selectionKey();
  if (!key) return;
  if (hlNote.value) noteDrafts.set(key, hlNote.value); else noteDrafts.delete(key);
});
hlNote.addEventListener('keydown', (event) => {
  // Enter saves, Shift+Enter starts a new line (the note field is a textarea now)
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); saveHighlight(); }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    cancelSelection();
  }
});

textLayerEl.addEventListener('mouseup', () => setTimeout(() => onSelection(primaryPaneRef()), 0));
textLayer2.addEventListener('mouseup', () => setTimeout(() => onSelection(secondaryPaneRef()), 0));

let selectionFrame = null;
function updateLiveSelection() {
  selectionFrame = null;
  if (reader.hidden) return;
  if (state.pending && !hlBar.hidden) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode) {
    clearPending(highlightsEl);
    clearPending(highlights2);
    return;
  }
  const pane = paneForNode(selection.anchorNode);
  const built = buildSelection(selection, pane);
  if (!built) {
    clearPending(highlightsEl);
    clearPending(highlights2);
    return;
  }
  renderPending(built.rects, pane.highlights, pane.viewport?.scale || 1);
}

// Touch screens (iPad, phones). Selecting with a finger ends without the mouseup the PDF bar waits for, and
// tapping a menu to reach "Seçim araçları" drops the selection; so the bar opens once the selection settles.
let lastPointerType = '';
document.addEventListener('pointerdown', (event) => { lastPointerType = event.pointerType; }, true);
function touchSelecting() {
  return navigator.maxTouchPoints > 0 && lastPointerType !== 'mouse';
}
let touchSelectionTimer = null;
let touchSelectionShown = '';
function openSettledPdfSelection() {
  if (reader.hidden || state.epubMode) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode) return;
  const node = selection.anchorNode;
  if (!(node.nodeType === 1 ? node : node.parentElement)?.closest('.textLayer')) return;
  const signature = `${selection.anchorOffset}:${selection.focusOffset}:${selection}`;
  if (!hlBar.hidden && signature === touchSelectionShown) return;
  touchSelectionShown = signature;
  onSelection(paneForNode(node));
}
document.addEventListener('selectionchange', () => {
  clearTimeout(touchSelectionTimer);
  if (touchSelecting()) touchSelectionTimer = setTimeout(openSettledPdfSelection, 600);
});

// An EPUB chapter is a sandboxed frame without scripts; WebKit does not deliver its selection events, so on a
// touch screen the page reads the frame's selection itself. It opens the bar once per settled selection, and
// stays out of the way after a mouse was used (touch laptops), where the engine's own event does the work.
let epubSeen = '';
let epubOpened = '';
function watchEpubSelection() {
  let selected = null;
  if (!reader.hidden && state.epubMode && touchSelecting()) {
    try { selected = state.epubEngine?.getSelection() || null; } catch { /* the chapter is being replaced */ }
  }
  if (!selected) { epubSeen = ''; epubOpened = ''; return; }
  const key = selected.cfiRange;
  if (key !== epubSeen) { epubSeen = key; return; }
  if (key === epubOpened) return;
  epubOpened = key;
  if (!hlBar.hidden && state.epubSelection?.cfiRange === key) return;
  handleEpubSelection(selected);
}
if (navigator.maxTouchPoints > 0) setInterval(watchEpubSelection, 350);

document.addEventListener('selectionchange', () => {
  if (selectionFrame) return;
  selectionFrame = requestAnimationFrame(updateLiveSelection);
});

function selectedPdfContent(event) {
  const target = event.target;
  if (target?.closest?.('input, textarea, select') || target?.isContentEditable) return null;
  if (!state.book || reader.hidden || state.epubMode) return null;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const inText = (node) => {
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(element?.closest?.('.textLayer'));
  };
  if (!inText(selection.anchorNode) && !inText(selection.focusNode)) return null;
  return { selection, pane: paneForNode(selection.anchorNode) };
}

document.addEventListener('copy', (event) => {
  const selected = selectedPdfContent(event);
  if (!selected) return;
  if (state.book.allow_copy === false) {
    event.preventDefault();
    toast('Bu kitapta kopyalama kapalı');
    return;
  }
  const { selection, pane } = selected;
  const words = selectedOcrSpans(selection, pane.textLayer)
    .map((span) => span.textContent.trim())
    .filter(Boolean);
  if (!words.length || !event.clipboardData) return;
  event.clipboardData.setData('text/plain', words.join(' '));
  event.preventDefault();
});

document.addEventListener('cut', (event) => {
  if (selectedPdfContent(event) && state.book.allow_copy === false) {
    event.preventDefault();
    toast('Bu kitapta kopyalama kapalı');
  }
});

document.addEventListener('mousedown', (event) => {
  // Changing the interface language is not an outside click: keep the selection bar and draft.
  if (event.target.closest?.('#readerLangBtn')) return;
  if (!hlBar.hidden && !hlBar.contains(event.target)) {
    hlBar.hidden = true;
    state.pending = null;
    state.epubSelection = null;
    clearPending(highlightsEl);
    clearPending(highlights2);
  }
});

let scrollTick = null;
function updateScrollPageFromViewport() {
  if (!state.scrollMode) return;
  const area = pageArea.getBoundingClientRect();
  const center = area.top + area.height / 2;
  let best = null;
  let bestDistance = Infinity;
  state.scrollPanes.forEach((pane) => {
    const rect = pane.pageWrap.getBoundingClientRect();
    if (rect.bottom < area.top || rect.top > area.bottom) return;
    const distance = Math.abs((rect.top + rect.bottom) / 2 - center);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = pane.pageNumber;
    }
  });
  if (best && best !== state.page) {
    state.page = best;
    updatePageUi();
    updateUrl();
    saveProgress();
  }
}

pageArea.addEventListener('scroll', () => {
  if (!state.scrollMode || scrollTick) return;
  scrollTick = requestAnimationFrame(() => {
    scrollTick = null;
    updateScrollPageFromViewport();
  });
});

window.addEventListener('storage', event => {
  if (event.key !== 'offlineAnnotationUser') return;
  state.authEpoch = (state.authEpoch || 0) + 1;
  if (!state.user?.id || event.newValue === state.user.id) return;
  // Another tab changed accounts. Do not clear the new account's shared key.
  state.user = null;
  library.setUser(null);
  designs.setUser(null);
  clearMessageHistory();
  state.annotations = [];
  userChip.textContent = ''; userChip.hidden = true; logoutBtn.hidden = true; passwordBtn.hidden = true;
  applyRoleUi();
  if (!reader.hidden) closeReader();
  notesList.replaceChildren();
  showLogin(t('Hesap başka sekmede değişti; yeniden giriş yapın'));
});

subscribeAnnotationChanges(() => {
  const assetId = state.book?.asset_id, ownerId = annotationOwnerId();
  if (!assetId || !ownerId) return;
  listLocalAnnotations(assetId, ownerId).then(items => {
    if (state.book?.asset_id !== assetId || annotationOwnerId() !== ownerId) return;
    state.annotations = items;
    if (!notesList.querySelector('.note-edit')) renderNotes();
    if (!state.epubMode) renderHighlights();
  }).catch(() => {});
});
window.addEventListener('focus', () => {
  if (navigator.onLine && state.book && state.user?.id) {
    const assetId = state.book.asset_id, ownerId = state.user.id;
    loadAnnotationsFor(assetId, false).then(items => {
      if (state.book?.asset_id !== assetId || annotationOwnerId() !== ownerId) return;
      state.annotations = items;
      if (!notesList.querySelector('.note-edit')) renderNotes();
      if (!state.epubMode) renderHighlights();
    }).catch(() => {});
  }
});

window.addEventListener('online', () => {
  if (state.user) {
    syncOfflineAnnotations().then(() => {
      const assetId = state.book?.asset_id;
      if (assetId) loadAnnotationsFor(assetId, false).then((items) => {
        if (state.book?.asset_id !== assetId) return;
        state.annotations = items;
        if (!notesList.querySelector('.note-edit')) renderNotes();
        if (!state.epubMode) renderHighlights();
      }).catch(() => {});
    }).catch(() => {});
  }
});
window.addEventListener('resize', () => {
  syncPanelA11y();
  if (reader.hidden || !state.pdf) return;
  clearTimeout(window._resizeTimer);
  window._resizeTimer = setTimeout(() => {
    state.scale = 0;
    renderPage();
    renderStickyNotes();
  }, 220);
});

window.__readerPerf = readerPerf;
window.__readerStress = stressPages;

// ---- full-page areas: the reader workspace pages and the admin panel ----
// One router owns the address bar for both. Each area is a container in index.html; this
// section only decides which one is visible, keeps the sidebar's current item in sync and
// gives the pages the few app capabilities they need (opening a local file, opening a book).
let adminPanel = null;
let documentsPage = null;
let notesPage = null;
let appRouter = null;
let shellStarted = false;

function localBook(row) {
  return {
    id: `local:${row.id}`, asset_id: `local:${row.id}`, title: row.title || row.filename || 'Belge',
    format: row.format, language: 'tr', source: 'local', localDocumentId: row.id,
    allow_copy: true, allow_download: false, allow_print: true,
    publisher: null, publication_year: null, metadata: {},
  };
}

// Local records are scoped to the signed-in account. Notes, progress and reading positions
// read the same id, so a second account on the same browser never sees the first one's data.
function localOwnerId() {
  return state.user?.id || '';
}

async function openLocalDocument(record, file, options = {}) {
  const book = localBook(record);
  const openOptions = { offlineBlob: file, localDocument: record };
  if (book.format === 'epub') await openEpubBook(book, openOptions);
  else await openBook(book, openOptions);
  if (options.noteId) await goToAnnotationById(options.noteId);
}

async function openCatalogueAsset(assetId, noteId = null) {
  const book = state.books.find((item) => String(item.asset_id) === String(assetId));
  if (!book) { toast(t('Bu yayın erişiminizde değil.')); return; }
  appRouter?.go('/');
  await openCardBook(book);
  if (noteId) await goToAnnotationById(noteId);
}

function markNav(page) {
  const view = { library: 'all', favorites: 'favorites', history: 'history', documents: 'documents', notes: 'notes' }[page] || 'all';
  document.querySelectorAll('.lr-nav-item').forEach((item) => {
    const active = item.dataset.view === view;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  });
  document.body.dataset.page = page;
}

function handleLanguageToggle() {
  const next = getLang() === 'en' ? 'tr' : 'en';
  setLanguage(next);
  translateDom(document.body);
  applyRoleUi();
  library?.relabel();
  designs?.paint();
  documentsPage?.refreshLanguage();
  notesPage?.refreshLanguage();
  adminPanel?.refreshLanguage();
  if (state.book) refreshReaderLanguage();
  markNav(document.body.dataset.page || 'library');
}

function resetShellForUserChange() {
  try { adminPanel?.hide(); } catch { /* panel may not be mounted yet */ }
  try { documentsPage?.hide(); } catch { /* page may not be mounted yet */ }
  try { notesPage?.reset?.(); } catch { /* page may not be mounted yet */ }
  if (shellStarted) appRouter?.go('/', { replace: true });
}

function handleRoute(route) {
  if (!state.user?.id) return;
  if (route.name === 'not-found') { appRouter.go('/', { replace: true }); return; }
  if (route.area === 'admin') {
    if (!canManageAccess()) {
      toast(t('Bu alan için yönetici veya kütüphaneci yetkisi gerekir.'));
      appRouter.go('/', { replace: true });
      return;
    }
    documentsPage?.hide();
    notesPage?.hide();
    adminPanel.show(route);
    return;
  }
  adminPanel?.hide();
  if (route.name === 'documents') {
    notesPage?.hide();
    documentsPage.show({ docId: route.query.get('doc'), noteId: route.query.get('note') });
    markNav('documents');
    return;
  }
  if (route.name === 'notes') {
    documentsPage?.hide();
    notesPage.show();
    markNav('notes');
    return;
  }
  documentsPage?.hide();
  notesPage?.hide();
  if (!reader.hidden) closeReader();
  const view = route.name === 'favorites' ? 'favorites' : route.name === 'history' ? 'history' : 'all';
  library.setView(view);
  markNav(route.name);
  if (route.name !== 'documents') window.scrollTo({ top: 0 });
}

function startShell() {
  if (shellStarted) return;
  documentsPage = createDocumentsPage({
    toast,
    currentUser: () => state.user,
    isEnabled: () => state.localDocsEnabled === true,
    openDocument: openLocalDocument,
  });
  notesPage = createNotesPage({
    currentUser: () => state.user,
    openAsset: openCatalogueAsset,
    navigate: (href) => appRouter.go(href),
  });
  adminPanel = createAdminPanel({
    toast,
    navigate: (path) => appRouter.go(path),
    onSettingsChanged: async () => {
      try {
        const config = await (await fetch('/api/config', { cache: 'no-store' })).json();
        state.aiSelection = config.aiSelection === true;
        state.translationEnabled = config.translationEnabled === true;
        state.localDocsEnabled = config.localDocumentsEnabled === true;
        try { localStorage.setItem('localDocsEnabled', String(state.localDocsEnabled)); } catch { /* storage disabled */ }
        applyRoleUi();
      } catch { /* the next page load picks it up */ }
    },
  });
  appRouter = startRouter(handleRoute);
  shellStarted = true;
  // "Yerel veriler" in the footer opens the same page: it is where backup and removal live.
  $('localDataBtn').addEventListener('click', () => appRouter.go('/documents'));
  $('readerLangBtn').addEventListener('click', (event) => {
    // Switching the UI language is not a click "outside" the selection bar: keep the bar,
    // draft and selected passage in place.
    event.stopPropagation();
    toggleReaderLanguage();
    // The switch is in the Diğer menu: fold it away and give focus back to its button. Nothing else moves.
    closeReaderMenus();
  });
  // The footer panel button owns the reader's navigation panel, not the catalogue sidebar.
  $('readerPanelToggle').addEventListener('click', () => {
    toggleToc();
    syncReaderPanelToggle();
  });
  syncReaderPanelToggle();
}

(async function init() {
  try {
    const config = await fetch('/api/config').then((response) => (response.ok ? response.json() : null));
    if (config) {
      applyBrand(config.brandName, config.brandTagline);
      applyFooter(config);
      state.aiSelection = config.aiSelection === true;
      state.translationEnabled = config.translationEnabled === true;
      state.localDocsEnabled = config.localDocumentsEnabled === true;
      try { localStorage.setItem('localDocsEnabled', String(state.localDocsEnabled)); } catch { /* storage disabled */ }
      state.boardInbox = typeof config.boardInbox === 'string' ? config.boardInbox : null;
      mode.textContent = t(config.mode === 'db' ? 'DB modu' : 'Demo modu');
      mode.classList.toggle('db', config.mode === 'db');
    } else {
      const health = await fetch('/api/health').then((response) => response.json());
      mode.textContent = t(health.mode === 'db' ? 'DB modu' : 'Demo modu');
      mode.classList.toggle('db', health.mode === 'db');
      try { state.localDocsEnabled = localStorage.getItem('localDocsEnabled') === 'true'; } catch { state.localDocsEnabled = false; }
    }
  } catch {
    mode.textContent = t('bağlantı yok');
    try { state.localDocsEnabled = localStorage.getItem('localDocsEnabled') === 'true'; } catch { state.localDocsEnabled = false; }
  }
  if (new URLSearchParams(window.location.search).get('perf') === '1') {
    perfPanel.hidden = false;
    updatePerfPanel();
  }
  try {
    const authEpoch = state.authEpoch;
    const me = await fetch('/api/me');
    if (state.authEpoch !== authEpoch) { showLogin(t('Hesap başka sekmede değişti; yeniden giriş yapın')); return; }
    if (!me.ok) {
      showLogin();
      return;
    }
    const initialUser = await me.json();
    if (state.authEpoch !== authEpoch) { showLogin(); return; }
    // SSO and reload restore the cookie session without submitting the login form.
    loginScreen.hidden = true;
    setUser(initialUser);
    await bootData();
    startShell();
    syncOfflineAnnotations().catch(() => {});
  } catch (error) {
    console.error(error);
    const offlineEntries = await listOfflineBooks().catch(() => []);
    if (offlineEntries.length) {
      await showOfflineLibrary(offlineEntries);
      return;
    }
    showLogin('Sunucuya ulaşılamadı.');
  }
})();




