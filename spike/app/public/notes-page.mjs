// Notlarım: the reader's own notes, in one place.
//
// Two sources, never mixed up:
//   * catalogue notes, read from /api/annotations?all=1 (own rows only, tenant RLS applies)
//   * local document notes, read from IndexedDB; they never leave the device
// The page is read-only: editing a note still happens in the reader, which is where the
// anchor, the page and the highlight live.
import { t, getLang } from '/i18n.mjs?v=24';
import { el, formatWhen } from '/ui.mjs';
import { listLocalDocuments, listLocalDocumentNotes, mergeDuplicateFolderDocuments } from '/local-documents.mjs';

export function createNotesPage({ navigate, openAsset, currentUser }) {
  const page = document.getElementById('notesPage');
  const state = { loaded: false, loading: false, notes: [], local: [], error: '', q: '', source: 'all' };

  function ownerId() {
    return String(currentUser?.()?.id || '');
  }

  async function load() {
    if (state.loading) return;
    state.loading = true;
    state.error = '';
    try {
      // The same repair as Belgelerim: a duplicated folder row from an older open is merged
      // before its notes are listed, so Notlarım shows the existing note under one document.
      await mergeDuplicateFolderDocuments(ownerId()).catch(() => 0);
      // A failed request is an error, not an empty list: the catalogue notes already on screen stay and
      // the reader is told, instead of them silently disappearing. The local notes never need the
      // network, so they are refreshed either way.
      const getJson = async (url) => {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) throw new Error(`${url} ${response.status}`);
        return response.json();
      };
      const [apiResult, docs] = await Promise.all([
        Promise.all([getJson('/api/annotations/v1?all=1'), getJson('/api/books')]).then((value) => ({ value }), (reason) => ({ reason })),
        listLocalDocuments(ownerId()).catch(() => null), // no IndexedDB (private mode): the local notes stay as they were
      ]);
      if (apiResult.value) {
        const [notesResponse, booksResponse] = apiResult.value;
        const titles = new Map();
        for (const book of Array.isArray(booksResponse) ? booksResponse : []) {
          if (book.asset_id) titles.set(String(book.asset_id), book);
        }
        state.notes = (Array.isArray(notesResponse) ? notesResponse : []).map((note) => {
          const book = titles.get(String(note.asset_id));
          return {
            ...note, source: 'catalogue',
            bookTitle: book?.title || t('Erişiminizde olmayan yayın'),
            bookFormat: book?.format || '',
            assetId: note.asset_id,
            missing: !book,
          };
        });
      } else {
        console.error(apiResult.reason);
        state.error = t('Notlar yüklenemedi.');
      }
      const local = [];
      for (const doc of docs || []) {
        const rows = await listLocalDocumentNotes(doc.id, ownerId()).catch(() => []);
        for (const note of rows) {
          local.push({
            ...note, source: 'local', docId: doc.id, docTitle: doc.title,
            bookTitle: doc.title, bookFormat: doc.format, createdAt: note.created_at,
          });
        }
      }
      if (docs) state.local = local.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      state.loaded = true;
    } catch (error) {
      console.error(error);
      state.error = t('Notlar yüklenemedi.');
    } finally {
      state.loading = false;
      render();
    }
  }

  function allNotes() {
    return [...state.notes, ...state.local].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  function filtered() {
    const query = state.q.trim().toLocaleLowerCase('tr');
    return allNotes().filter((note) => {
      if (state.source !== 'all' && note.source !== state.source) return false;
      if (!query) return true;
      return `${note.bookTitle || ''} ${note.note || ''} ${note.selected_text || ''}`.toLocaleLowerCase('tr').includes(query);
    });
  }

  function render() {
    if (!page) return;
    page.replaceChildren(el('div', { class: 'notes-page' },
      el('header', { class: 'docs-head' },
        el('div', null,
          el('p', { class: 'docs-eyebrow', text: t('LIBREAD / ÇALIŞMA ALANIM') }),
          el('h1', { id: 'notesTitle', text: t('Notlarım') }),
          el('p', { class: 'docs-lede', text: t('Kitaplardaki vurgularınız ve notlarınız. Düzenleme okuyucuda yapılır.') }))),
      state.error ? el('div', { class: 'docs-error', role: 'alert', text: state.error }) : null,
      el('div', { class: 'docs-toolbar' },
        el('label', { class: 'docs-search' }, el('span', { class: 'sr-only', text: t('Notlarda ara') }),
          el('input', {
            type: 'search', id: 'notesSearch', placeholder: t('Not veya kitap ara'), value: state.q,
            oninput: (event) => { state.q = event.target.value; render(); },
          })),
        el('label', { class: 'docs-select' }, el('span', { class: 'sr-only', text: t('Kaynak') }),
          el('select', { id: 'notesSource', onchange: (event) => { state.source = event.target.value; render(); } },
            el('option', { value: 'all', text: t('Tümü'), selected: state.source === 'all' }),
            el('option', { value: 'catalogue', text: t('Kütüphane'), selected: state.source === 'catalogue' }),
            el('option', { value: 'local', text: t('Belgelerim'), selected: state.source === 'local' }))),
        el('span', { class: 'docs-status', text: `${filtered().length} ${t('not')}` })),
      !state.loaded
        ? (state.error ? null : el('p', { class: 'docs-empty', text: t('Yükleniyor…') }))
        : noteList()));
  }

  function noteList() {
    const notes = filtered();
    if (!notes.length) {
      return el('div', { class: 'docs-empty' },
        el('strong', { text: t('Not yok.') }),
        el('span', { text: t('Okurken metin seçip not eklediğinizde burada görünür.') }));
    }
    return el('div', { class: 'notes-list' }, notes.map((note) => el('article', { class: 'notes-item' },
      el('header', { class: 'notes-item-head' },
        el('strong', { text: note.bookTitle || t('Belge') }),
        el('span', { class: 'docs-status', text: note.source === 'local' ? t('Yerel belge') : t('Kütüphane') }),
        el('time', { class: 'notes-time', text: formatWhen(note.createdAt || note.created_at, getLang()) })),
      note.selected_text ? el('blockquote', { class: 'notes-quote', text: note.selected_text }) : null,
      note.note ? el('p', { class: 'notes-text', text: note.note }) : (note.selected_text ? null : el('p', { class: 'notes-text', text: t('Vurgu') })),
      el('div', { class: 'notes-item-actions' },
        note.missing
          ? el('span', { class: 'docs-status', text: t('Belge bulunamadı; not korunuyor.') })
          : note.source === 'local'
            ? el('button', {
              class: 'docs-btn', type: 'button', text: t('Notu belgede aç'),
              onclick: () => navigate(`/documents?doc=${encodeURIComponent(note.docId)}&note=${encodeURIComponent(note.id)}`),
            })
            : el('button', {
              class: 'docs-btn', type: 'button', text: t('Notu kitapta aç'),
              onclick: () => openAsset?.(note.assetId, note.id),
            })))));
  }

  function show() {
    if (!page) return;
    page.hidden = false;
    document.body.classList.add('documents-mode');
    document.getElementById('mainContent').hidden = true;
    render();
    // Every visit reads the notes again: a note taken since the last visit (in the reader, in
    // another tab) must be listed without a reload. The previous list stays on screen meanwhile.
    load();
  }

  function hide() {
    if (!page) return;
    page.hidden = true;
    document.body.classList.remove('documents-mode');
    document.getElementById('mainContent').hidden = false;
  }

  return {
    show,
    hide,
    refreshLanguage: () => { if (!page.hidden) render(); },
    isVisible: () => !page?.hidden,
    reset: () => { state.loaded = false; state.notes = []; state.local = []; },
  };
}
