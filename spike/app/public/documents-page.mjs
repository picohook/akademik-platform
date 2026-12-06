// Belgelerim: a full-page workspace for documents that stay on this device.
//
// The page lists three kinds of record:
//   * a file inside a folder the reader linked  (bytes read from the folder, never copied)
//   * a single file the reader opened           (existing behaviour: session or stored blob)
//   * a record whose folder link was removed    (notes kept, file needs re-linking)
//
// It never uploads anything: no file name, path or content leaves the browser. The only
// network traffic is the app shell itself.
import { t, getLang } from '/i18n.mjs?v=23';
import { el, formatBytes, formatWhen } from '/ui.mjs';
import {
  listLocalDocuments, getLocalDocument, hashFile, registerFolderDocument,
  updateFolderDocumentLink, detachFolderDocument, detachFolderDocuments, getLocalDocumentProgress,
  deleteLocalDocument, saveLocalDocument, exportLocalData, importLocalData,
  mergeDuplicateFolderDocuments,
} from '/local-documents.mjs';
import {
  listFolders, listFolderFiles, saveFolder, saveFolderScan, scanFolder, readFolderFile,
  folderPermission, removeFolder, pickDirectory, folderPickerSupported, collectFileListEntries,
  buildTree, deleteFolderFile, clearSessionFolderFiles, hasSessionFile,
} from '/local-folders.mjs';

const STATUS = {
  ready: ['Hazır', 'Ready'],
  missing: ['Dosya bulunamadı', 'File not found'],
  changed: ['İçerik değişti', 'Content changed'],
  permission: ['Yeniden izin ver', 'Permission needed'],
  repick: ['Klasörü yeniden seç', 'Pick the folder again'],
  relink: ['Yeniden bağla', 'Re-link'],
  detached: ['Bağlantı kaldırıldı', 'Link removed'],
};
const statusLabel = (key) => (STATUS[key] || [key, key])[getLang() === 'en' ? 1 : 0];

export function createDocumentsPage({ openDocument, toast, isEnabled, currentUser }) {
  const page = document.getElementById('documentsPage');
  const sidebarSlot = document.getElementById('lrFolderPanel');
  // Files picked for a detached/external record live for this page load only. They are not
  // written to IndexedDB: the point of a folder link is that its contents stay where they are.
  const sessionPicked = new Map();
  const state = {
    ownerId: '',
    folders: [],
    files: new Map(),
    docs: [],
    permissions: new Map(),
    q: '',
    format: 'all',
    sort: 'recent',
    layout: 'list',
    folderId: null,
    prefix: '',
    error: '',
    notice: '',
    refreshStats: null,
    busy: false,
    loaded: false,
    continueDoc: null,
    expanded: new Set(),
    repickFolderId: null,
    // Keys of the rows ticked for a bulk delete (own documents only; see deletable()).
    selected: new Set(),
  };

  const enabled = () => (typeof isEnabled === 'function' ? isEnabled() === true : true);

  async function load() {
    if (state.loading) return;
    state.ownerId = ownerId();
    if (!state.ownerId) return;
    state.loading = true;
    try {
      // Repair rows left by an older open that created a second document for the same file;
      // notes are moved to the surviving row before the list is read.
      await mergeDuplicateFolderDocuments(state.ownerId).catch(() => 0);
      const [docs, folders] = await Promise.all([listLocalDocuments(state.ownerId), listFolders(state.ownerId)]);
      state.docs = docs;
      state.folders = folders;
      state.files = new Map();
      state.permissions = new Map();
      for (const folder of folders) {
        state.files.set(folder.id, await listFolderFiles(state.ownerId, folder.id));
        let permission = 'unsupported';
        try { permission = await folderPermission(folder); } catch { permission = 'denied'; }
        state.permissions.set(folder.id, permission);
      }
      state.continueDoc = await findContinueDoc();
    } catch (error) {
      state.error = 'Yerel belgeler okunamadı.';
      console.error(error);
    } finally {
      state.loading = false;
    }
    state.loaded = true;
    render();
    renderSidebar();
  }

  function ownerId() {
    return String(currentUser?.()?.id || '');
  }

  const folderOf = (id) => state.folders.find((folder) => String(folder.id) === String(id));
  const docFor = (folderId, relativePath) => state.docs.find((doc) => String(doc.folderId) === String(folderId) && doc.relativePath === relativePath);

  function folderRows(folder) {
    const files = state.files.get(folder.id) || [];
    const permission = state.permissions.get(folder.id) || 'unknown';
    return files.map((file) => {
      const doc = docFor(folder.id, file.relativePath);
      let status = 'ready';
      if (!file.present) status = 'missing';
      // A changed snapshot is reported before the permission state: the reader must be told the
      // file is not the one its notes belong to even when the folder needs asking again.
      else if (doc?.hash && (Number(doc.size) !== Number(file.size) || Number(doc.lastModified) !== Number(file.lastModified))) status = 'changed';
      else if (folder.mode === 'fallback') status = hasSessionFile(folder.id, file.relativePath) ? 'ready' : 'repick';
      else if (permission !== 'granted') status = 'permission';
      return {
        kind: 'folder', key: `f:${folder.id}:${file.relativePath}`, folder, file, doc, status,
        title: doc?.title || stripExtension(file.name),
        relativePath: file.relativePath,
        format: file.format, size: file.size, lastModified: file.lastModified,
      };
    });
  }

  function rows() {
    const out = [];
    for (const folder of state.folders) out.push(...folderRows(folder));
    for (const doc of state.docs) {
      if (doc.folderId) {
        // The folder row is gone (the link was removed in another tab, or the record outlived
        // its folder). Keep it visible instead of losing the notes.
        if (folderOf(doc.folderId)) continue;
        out.push({
          kind: 'detached', key: `d:${doc.id}`, doc, folder: null,
          title: doc.title, relativePath: doc.relativePath || doc.filename || '',
          format: doc.format, size: doc.size, lastModified: doc.lastModified,
          status: sessionPicked.has(doc.id) ? 'ready' : 'relink',
        });
        continue;
      }
      const detached = Boolean(doc.detachedAt);
      out.push({
        kind: detached ? 'detached' : 'standalone',
        key: `d:${doc.id}`, doc,
        title: doc.title, relativePath: doc.relativePath || doc.filename || '',
        format: doc.format, size: doc.size, lastModified: doc.lastModified,
        status: detached || !doc.hasFile ? (sessionPicked.has(doc.id) ? 'ready' : (detached ? 'detached' : 'relink')) : 'ready',
      });
    }
    return out;
  }

  function visibleRows() {
    const query = state.q.trim().toLocaleLowerCase('tr');
    let list = rows();
    if (state.folderId) {
      list = list.filter((row) => {
        if (row.kind === 'folder') {
          if (String(row.folder.id) !== String(state.folderId)) return false;
          return !state.prefix || row.relativePath.startsWith(`${state.prefix}/`) || row.relativePath === state.prefix;
        }
        return false;
      });
    }
    if (state.format !== 'all') list = list.filter((row) => row.format === state.format);
    if (query) list = list.filter((row) => `${row.title} ${row.relativePath}`.toLocaleLowerCase('tr').includes(query));
    const weight = { changed: 0, missing: 1, permission: 2, repick: 2, relink: 3, detached: 4, ready: 5 };
    list.sort((a, b) => {
      if (state.sort === 'title') return String(a.title).localeCompare(String(b.title), getLang() === 'en' ? 'en' : 'tr');
      if (state.sort === 'size') return Number(b.size || 0) - Number(a.size || 0);
      if (state.sort === 'status') return (weight[a.status] ?? 9) - (weight[b.status] ?? 9);
      return Number(b.lastModified || 0) - Number(a.lastModified || 0) || String(a.title).localeCompare(String(b.title));
    });
    return list;
  }

  async function findContinueDoc() {
    let best = null;
    for (const doc of state.docs.filter((item) => !item.detachedAt)) {
      const progress = await getLocalDocumentProgress(doc.id, state.ownerId).catch(() => null);
      if (!progress) continue;
      const at = Date.parse(progress.updatedAt || '') || 0;
      if (!best || at > best.at) best = { doc, at, progress };
    }
    return best;
  }

  // ---------- rendering ----------
  function render() {
    if (!page) return;
    const host = enabled() ? renderEnabled() : renderDisabled();
    page.replaceChildren(host);
  }

  function renderDisabled() {
    return el('div', { class: 'docs-page' },
      header(),
      el('div', { class: 'docs-note' }, el('span', { 'aria-hidden': 'true' }, 'ℹ'),
        el('span', { text: t('Belgelerim şu anda platform yöneticisi tarafından kapalı. Kayıtlı belgelerinizi dışa aktarabilir veya kaldırabilirsiniz.') })),
      errorBox(),
      el('div', { class: 'docs-empty' }, el('strong', { text: t('Yeni belge açma kapalı.') }),
        el('span', { text: t('Var olan yerel kayıtlar ve notlar korunur; yedek almak için aşağıyı kullanın.') })),
      backupSection());
  }

  async function refresh() {
    const pathOf = (row) => `${row.folder.id}:${row.file.relativePath}`;
    const beforePaths = new Set(rows().filter((row) => row.kind === 'folder' && row.file.present !== 0).map(pathOf));
    // The top-level Refresh is the user's one action for the whole list: re-scan every linked
    // folder handle before computing the diff. A fallback folder has no handle to scan; its
    // own action stays "Klasörü yeniden seç" and its old metadata is left untouched here.
    for (const folder of state.folders) {
      if (folder.mode === 'fallback') continue;
      try {
        const entries = await scanFolder(folder);
        await saveFolderScan(folder.id, ownerId(), entries);
      } catch { /* permission/repick is reported by the folder action, not as a missing file */ }
    }
    await load();
    const current = rows();
    const afterPaths = new Set(current.filter((row) => row.kind === 'folder' && row.file.present !== 0).map(pathOf));
    const newCount = [...afterPaths].filter((path) => !beforePaths.has(path)).length;
    const missingCount = [...beforePaths].filter((path) => !afterPaths.has(path)).length;
    const changedCount = current.filter((row) => row.status === 'changed').length;
    // Keep parameters, not a translated sentence: a later TR/EN switch must re-render.
    state.refreshStats = { new: newCount, changed: changedCount, missing: missingCount };
    state.notice = '';
    render();
  }

  function refreshNotice() {
    if (state.refreshStats) {
      return t('Yenileme: {new} yeni, {changed} değişmiş, {missing} bulunamayan dosya. Arka planda sürekli izleme yapılmaz.', state.refreshStats);
    }
    return state.notice ? t(state.notice) : '';
  }

  function header() {
    return el('header', { class: 'docs-head' },
      el('div', null,
        el('p', { class: 'docs-eyebrow', text: t('LIBREAD / ÇALIŞMA ALANIM') }),
        el('h1', { id: 'documentsTitle', text: t('Belgelerim') }),
        el('p', { class: 'docs-lede', text: t('Bilgisayarınızdaki klasörleri bağlayın; belgeleri buradan okuyun. Dosyalar sunucuya yüklenmez.') })),
      el('div', { class: 'docs-actions' },
        el('button', { class: 'docs-btn', id: 'docLinkFolder', type: 'button', text: t('+ Klasör bağla'), hidden: !enabled(), onclick: linkFolder }),
        el('button', { class: 'docs-btn', id: 'docRefresh', type: 'button', text: t('Yenile'), onclick: () => refresh().catch(() => {}) })));
  }

  function renderEnabled() {
    const list = visibleRows();
    return el('div', { class: 'docs-page' },
      header(),
      el('div', { class: 'docs-note' }, el('span', { 'aria-hidden': 'true' }, 'ℹ'),
        el('span', { text: t('Yalnızca seçtiğiniz klasörlere erişilir. Dosyalar sunucuya yüklenmez.') })),
      errorBox(),
      state.notice || state.refreshStats ? el('div', { class: 'docs-note', role: 'status' }, el('span', { text: refreshNotice() })) : null,
      changedHint(),
      continueStrip(),
      openFromDevice(),
      toolbar(list.length),
      bulkBar(list),
      list.length ? viewFor(list) : emptyState(),
      backupSection(),
      hiddenInputs());
  }

  function changedHint() {
    if (!rows().some((row) => row.status === 'changed')) return null;
    return el('div', { class: 'docs-note', id: 'changedHint' }, el('span', { 'aria-hidden': 'true' }, '!'),
      el('span', { text: t('İçeriği değişmiş dosyalar eski notlarla açılmaz. “Yeniden bağla” ile aynı içeriği seçin veya bağlantıyı kaldırıp yeni bir belge olarak açın.') }));
  }

  function errorBox() {
    return el('div', { class: 'docs-error', id: 'localDocsError', role: 'alert', hidden: !state.error, text: t(state.error) });
  }

  function continueStrip() {
    const best = state.continueDoc;
    if (!best) return null;
    const row = rows().find((item) => item.doc?.id === best.doc.id);
    const ready = row && ['ready', 'relink', 'detached'].includes(row.status);
    if (!ready) return null;
    return el('button', {
      class: 'docs-continue', type: 'button', 'aria-label': `${t('Okumaya devam et')}: ${best.doc.title}`,
      onclick: () => openRow(row).catch(() => {}),
    },
    el('span', { class: 'docs-continue-cover', 'aria-hidden': 'true' }, el('span', { text: String(best.doc.format || '').toUpperCase() })),
    el('span', null,
      el('p', { class: 'docs-continue-label', text: t('OKUMAYA DEVAM ET') }),
      el('p', { class: 'docs-continue-title', text: best.doc.title }),
      el('p', { class: 'docs-continue-meta', text: formatWhen(best.progress.updatedAt || best.doc.createdAt, getLang()) })),
    el('span', { class: 'docs-btn', text: t('Devam et') }));
  }

  function openFromDevice() {
    return el('div', { class: 'docs-toolbar', id: 'localDocsOpenArea', hidden: !enabled() },
      el('label', { class: 'docs-btn' }, el('span', { text: t('Dosya seç') }),
        el('input', {
          type: 'file', id: 'localDocsFile', accept: '.pdf,.epub,application/pdf,application/epub+zip',
          class: 'docs-file-input',
        })),
      el('label', { class: 'docs-btn' }, el('span', { text: t('Kayıt') }),
        el('select', { id: 'localDocsMode', 'aria-label': t('Kayıt biçimi') },
          el('option', { value: 'session', text: t('Bu oturumda') }),
          el('option', { value: 'persist', text: t('Bu cihazda') }))),
      el('button', { class: 'docs-btn', id: 'localDocsOpen', type: 'button', text: t('Aç'), onclick: () => openPickedFile().catch(() => {}) }));
  }

  function toolbar(count) {
    return el('div', { class: 'docs-toolbar' },
      el('label', { class: 'docs-search' }, el('span', { class: 'sr-only', text: t('Belgelerde ara') }),
        el('input', {
          type: 'search', id: 'docSearch', placeholder: t('Belge veya klasör ara'), value: state.q,
          oninput: (event) => { state.q = event.target.value; render(); renderSidebar(); },
        })),
      el('label', { class: 'docs-select' }, el('span', { class: 'sr-only', text: t('Format') }),
        el('select', { id: 'docFormat', onchange: (event) => { state.format = event.target.value; render(); } },
          el('option', { value: 'all', text: t('Tüm formatlar'), selected: state.format === 'all' }),
          el('option', { value: 'pdf', text: 'PDF', selected: state.format === 'pdf' }),
          el('option', { value: 'epub', text: 'EPUB', selected: state.format === 'epub' }))),
      el('label', { class: 'docs-select' }, el('span', { class: 'sr-only', text: t('Sıralama') }),
        el('select', { id: 'docSort', onchange: (event) => { state.sort = event.target.value; render(); } },
          el('option', { value: 'recent', text: t('En yeni'), selected: state.sort === 'recent' }),
          el('option', { value: 'title', text: t('Ada göre'), selected: state.sort === 'title' }),
          el('option', { value: 'size', text: t('Boyuta göre'), selected: state.sort === 'size' }),
          el('option', { value: 'status', text: t('Duruma göre'), selected: state.sort === 'status' }))),
      el('span', { class: 'docs-view-toggle', role: 'group', 'aria-label': t('Görünüm') },
        el('button', { type: 'button', 'aria-pressed': String(state.layout === 'list'), text: t('Liste'), onclick: () => { state.layout = 'list'; render(); } }),
        el('button', { type: 'button', 'aria-pressed': String(state.layout === 'grid'), text: t('Kapak'), onclick: () => { state.layout = 'grid'; render(); } })),
      el('span', { class: 'docs-status', text: `${count} ${t('belge')}` }));
  }

  function viewFor(list) {
    if (state.layout === 'grid') {
      return el('div', { class: 'docs-grid-view', id: 'localDocsList' }, list.map((row) => el('div', { class: 'docs-cover-wrap' },
        deletable(row) ? rowCheckbox(row) : null,
        el('button', {
          class: 'docs-cover', type: 'button', title: row.title, onclick: () => openRow(row).catch(() => {}),
        },
        el('span', { class: 'docs-cover-art' }, el('span', { text: String(row.format || '').toUpperCase() })),
        el('strong', { text: row.title }),
        el('small', { text: `${statusLabel(row.status)} · ${formatBytes(row.size)}` })))));
    }
    return el('div', { id: 'localDocsList' },
      el('table', { class: 'docs-table' },
        el('thead', null, el('tr', null,
          el('th', { class: 'docs-check-col', text: '' }), el('th', { text: t('Belge') }), el('th', { text: t('Format') }), el('th', { text: t('Klasör') }),
          el('th', { text: t('Durum') }), el('th', { text: t('Boyut') }), el('th', { text: '' }))),
        el('tbody', null, list.map((row) => el('tr', { dataset: { key: row.key } },
          el('td', { class: 'docs-check-col' }, deletable(row) ? rowCheckbox(row) : null),
          el('td', { 'data-label': t('Belge') }, el('div', { class: 'docs-title' },
            el('span', { class: 'docs-thumb', 'aria-hidden': 'true', text: String(row.format || '').toUpperCase() }),
            el('span', { title: row.title }, el('strong', { text: row.title }), el('small', { text: row.relativePath || row.doc?.filename || '' })))),
          el('td', { 'data-label': t('Format') }, el('span', { text: String(row.format || '').toUpperCase() })),
          el('td', { 'data-label': t('Klasör') }, el('span', { text: row.folder?.name || t('Bağlantısız') })),
          el('td', { 'data-label': t('Durum') }, el('span', { class: `docs-status ${statusClass(row.status)}`, text: statusLabel(row.status) })),
          el('td', { 'data-label': t('Boyut') }, el('span', { text: formatBytes(row.size) })),
          el('td', null, rowActions(row)))))));
  }

  // Only the user's own documents can be deleted in bulk: a file of a linked folder stays in that
  // folder, so for it the existing "remove link" action applies, not a delete.
  const deletable = (row) => Boolean(row.doc) && (row.kind === 'standalone' || row.kind === 'detached');

  // The tick box is 22 px; the label around it is the 44 px finger target.
  function rowCheckbox(row) {
    return el('label', { class: 'docs-check-hit' }, el('input', {
      type: 'checkbox', class: 'docs-check', 'data-key': row.key,
      'aria-label': `${t('Belgeyi seç')}: ${row.title}`,
      checked: state.selected.has(row.key),
      onchange: (event) => {
        if (event.target.checked) state.selected.add(row.key); else state.selected.delete(row.key);
        render();
      },
    }));
  }

  function bulkBar(list) {
    const own = list.filter(deletable);
    if (!own.length) return null;
    const picked = own.filter((row) => state.selected.has(row.key));
    const hasFolderFiles = list.some((row) => row.kind === 'folder');
    return el('div', { class: 'docs-bulk', id: 'docBulkBar', role: 'group', 'aria-label': t('Toplu işlem') },
      el('label', { class: 'docs-bulk-all' },
        el('input', {
          type: 'checkbox', id: 'docSelectAll', checked: picked.length === own.length,
          onchange: (event) => {
            for (const row of own) { if (event.target.checked) state.selected.add(row.key); else state.selected.delete(row.key); }
            render();
          },
        }),
        el('span', { text: t('Tümünü seç') })),
      el('span', { class: 'docs-status', id: 'docSelectedCount', role: 'status', text: `${picked.length} ${t('seçili')}` }),
      el('button', {
        class: 'docs-btn danger', id: 'docDeleteSelected', type: 'button', disabled: picked.length === 0,
        text: t('Seçilenleri sil'), onclick: () => deleteSelected(picked).catch(() => {}),
      }),
      hasFolderFiles ? el('small', { class: 'docs-bulk-hint', text: t('Klasördeki dosyalar toplu silinmez; bağlantısını kaldırın.') }) : null);
  }

  // "1 document deleted." / "3 documents deleted." (and the same for failures): the English form follows the number.
  const countText = (n, one, many) => (n === 1 ? t(one) : `${n} ${t(many)}`);

  async function deleteSelected(picked) {
    if (!picked.length) return;
    const question = picked.length === 1
      ? 'Seçilen belge, notları ve okuma konumuyla birlikte silinecek. Bu işlem geri alınamaz.'
      : 'Seçilen belgeler, notları ve okuma konumlarıyla birlikte silinecek. Bu işlem geri alınamaz.';
    if (!window.confirm(`${t(question)} (${picked.length})`)) return;
    let deleted = 0;
    let failed = 0;
    for (const row of picked) {
      try {
        // false: the record was already gone, which is the state the reader wanted; it is not counted as deleted
        if (await deleteLocalDocument(row.doc.id, ownerId())) deleted += 1;
        sessionPicked.delete(row.doc.id);
        state.selected.delete(row.key);
      } catch (error) { failed += 1; console.error(error); }
    }
    await load();
    const parts = [];
    if (deleted) parts.push(countText(deleted, '1 belge silindi.', 'belge silindi.'));
    if (failed) parts.push(countText(failed, '1 belge silinemedi.', 'belge silinemedi.'));
    toast(parts.length ? parts.join(' ') : t(picked.length === 1 ? 'Seçilen belge zaten silinmişti.' : 'Seçilen belgeler zaten silinmişti.'));
  }

  function statusClass(status) {
    if (status === 'ready') return 'ok';
    if (status === 'missing' || status === 'changed') return 'warn';
    if (status === 'permission' || status === 'repick') return 'permission';
    return '';
  }

  function rowActions(row) {
    const actions = el('span', { class: 'docs-row-actions' });
    if (['ready', 'relink'].includes(row.status) && enabled()) {
      actions.appendChild(el('button', { class: 'docs-btn mini-btn', type: 'button', text: t('Aç'), onclick: () => openRow(row).catch(() => {}) }));
    }
    if (['missing', 'changed', 'relink', 'detached', 'repick'].includes(row.status)) {
      actions.appendChild(el('button', { class: 'docs-btn', type: 'button', text: t('Yeniden bağla'), onclick: () => askRelink(row) }));
    }
    if (row.status === 'permission' && row.folder) {
      actions.appendChild(el('button', { class: 'docs-btn', type: 'button', text: t('İzni yenile'), onclick: () => refreshFolder(row.folder, true).catch(() => {}) }));
    }
    if (row.kind === 'folder' && row.doc) {
      actions.appendChild(el('button', {
        class: 'docs-btn', type: 'button', text: t('Bağlantıyı kaldır'),
        onclick: () => unlinkFile(row).catch(() => {}),
      }));
    }
    if (row.kind === 'detached' || (row.kind === 'standalone' && row.doc)) {
      actions.appendChild(el('button', {
        class: 'docs-btn danger', type: 'button', text: t('Yerel notları sil'),
        onclick: () => deleteNotes(row).catch(() => {}),
      }));
    }
    return actions;
  }

  function emptyState() {
    const filtered = Boolean(state.q || state.format !== 'all' || state.folderId);
    return el('div', { class: 'docs-empty' },
      el('strong', { text: filtered ? t('Eşleşen belge yok.') : t('Henüz belge yok.') }),
      el('span', { text: filtered ? t('Arama veya filtreyi değiştirin.') : t('Bir klasör bağlayın veya cihazınızdan bir PDF/EPUB seçin.') }));
  }

  function backupSection() {
    return el('details', { class: 'docs-backup', id: 'docBackup' },
      el('summary', { text: t('Not yedekleme ve geri yükleme') }),
      el('div', { class: 'docs-backup-body' },
        el('p', { text: t('Yedek, notları ve okuma konumlarını içerir. Dosyalar isteğe bağlıdır; klasör içeriği yedeğe eklenmez.') }),
        el('label', { class: 'docs-check' }, el('input', { type: 'checkbox', id: 'localDocsIncludeFiles' }), el('span', { text: t('Dosyaları da ekle (tek dosyalık kayıtlar)') })),
        el('button', { class: 'docs-btn', id: 'localDocsExport', type: 'button', text: t('Notları yedekle'), onclick: () => exportBackup() }),
        el('label', { class: 'docs-btn' }, el('span', { text: t('Yedekten geri yükle') }),
          el('input', {
            type: 'file', id: 'localDocsImport', accept: 'application/json,.json', class: 'docs-file-input',
            onchange: (event) => importBackup(event.target.files?.[0]),
          }))));
  }

  function hiddenInputs() {
    return el('div', null,
      el('input', {
        type: 'file', id: 'docRelinkFile', accept: '.pdf,.epub', class: 'docs-file-input', hidden: true,
        onchange: (event) => relinkPicked(event.target.files?.[0]),
      }),
      el('input', {
        type: 'file', id: 'docFolderInput', webkitdirectory: true, directory: true, multiple: true,
        class: 'docs-file-input', hidden: true,
        onchange: (event) => fallbackFolderPicked(event.target.files),
      }),
      el('input', {
        type: 'file', id: 'docFolderFilesInput', multiple: true, accept: '.pdf,.epub', class: 'docs-file-input', hidden: true,
        onchange: (event) => addFilesPicked(event.target.files),
      }));
  }

  // ---------- sidebar ----------
  function renderSidebar() {
    if (!sidebarSlot) return;
    if (page.hidden) { sidebarSlot.hidden = true; return; }
    sidebarSlot.hidden = false;
    sidebarSlot.replaceChildren(el('div', { class: 'lr-folder-panel' },
      el('div', { class: 'lr-folder-head' },
        el('span', { text: t('BAĞLI KLASÖRLER') }),
        el('button', { type: 'button', text: t('+ Ekle'), onclick: linkFolder, hidden: !enabled() })),
      state.folders.length ? treeView() : el('p', { class: 'lr-folder-empty', text: t('Henüz klasör bağlanmadı. “Klasör bağla” ile bilgisayarınızdan bir klasör seçin.') }),
      folderActions()));
  }

  function treeView() {
    const tree = el('div', { class: 'lr-folder-tree' },
      el('ul', null,
        el('li', null, el('button', {
          type: 'button', 'aria-current': String(!state.folderId), onclick: () => selectFolder(null, ''),
        }, el('span', { class: 'lr-folder-name', text: t('Tüm belgeler') }), el('span', { class: 'lr-folder-count', text: String(rows().length) }))),
        state.folders.map((folder) => {
          const files = (state.files.get(folder.id) || []).filter((file) => file.present);
          const root = buildTree(files);
          return el('li', null,
            el('button', {
              type: 'button', 'aria-current': String(String(state.folderId) === String(folder.id) && !state.prefix),
              onclick: () => selectFolder(folder.id, ''),
            }, el('span', { 'aria-hidden': 'true' }, '▤'), el('span', { class: 'lr-folder-name', text: folder.name }), el('span', { class: 'lr-folder-count', text: String(files.length) })),
            treeNodes(root, folder, ''));
        })));
    return tree;
  }

  function treeNodes(node, folder, prefix) {
    const dirs = [...node.dirs.values()];
    if (!dirs.length) return null;
    return el('ul', null, dirs.map((dir) => {
      const path = prefix ? `${prefix}/${dir.name}` : dir.name;
      const count = countFiles(dir);
      return el('li', null,
        el('button', {
          type: 'button', 'aria-current': String(String(state.folderId) === String(folder.id) && state.prefix === path),
          onclick: () => selectFolder(folder.id, path),
        }, el('span', { 'aria-hidden': 'true' }, '▸'), el('span', { class: 'lr-folder-name', text: dir.name }), el('span', { class: 'lr-folder-count', text: String(count) })),
        treeNodes(dir, folder, path));
    }));
  }

  function countFiles(node) {
    let total = node.files.length;
    for (const dir of node.dirs.values()) total += countFiles(dir);
    return total;
  }

  function folderActions() {
    if (!state.folderId) return null;
    const folder = folderOf(state.folderId);
    if (!folder) return null;
    return el('div', { class: 'lr-folder-actions' },
      el('button', { type: 'button', text: t('Klasörü yenile'), onclick: () => refreshFolder(folder, false).catch(() => {}) }),
      el('button', { type: 'button', text: folder.mode === 'fallback' ? t('Klasörü yeniden seç') : t('İzni yenile'), onclick: () => refreshFolder(folder, true).catch(() => {}) }),
      el('button', { type: 'button', text: t('Bağlantıyı kaldır (notlar korunur)'), onclick: () => unlinkFolder(folder) }));
  }

  function selectFolder(id, prefix) {
    state.folderId = id; state.prefix = prefix || '';
    render(); renderSidebar();
  }

  // ---------- actions ----------
  async function linkFolder() {
    if (state.busy || !enabled()) return;
    state.busy = true;
    state.error = '';
    try {
      if (!folderPickerSupported()) {
        state.repickFolderId = null;
        const input = document.getElementById('docFolderInput');
        input.value = '';
        input.click();
        return;
      }
      let handle;
      try { handle = await pickDirectory(); } catch (error) {
        if (error.name === 'AbortError') return;
        throw error;
      }
      const folder = await saveFolder({ ownerId: ownerId(), name: handle.name, mode: 'fs', handle });
      await refreshFolder(folder, false);
      state.refreshStats = null;
      state.notice = 'Klasör bağlandı. Yalnızca okuma izni istendi; dosyalar yerinde kalır.';
      render();
      renderSidebar();
    } catch (error) {
      state.error = 'Klasör bağlanamadı. Tarayıcı izin vermediyse dosya seçerek devam edebilirsiniz.';
      console.error(error);
      render();
    } finally { state.busy = false; }
  }

  async function fallbackFolderPicked(fileList) {
    if (!fileList?.length) return;
    try {
      const entries = collectFileListEntries(fileList);
      if (!entries.length) { state.error = 'Seçilen klasörde PDF veya EPUB bulunamadı.'; render(); return; }
      const root = String(fileList[0].webkitRelativePath || '').split('/')[0] || t('Klasör');
      const repicking = state.repickFolderId ? state.folders.find((item) => String(item.id) === String(state.repickFolderId)) : null;
      const folder = repicking || await saveFolder({ ownerId: ownerId(), name: root, mode: 'fallback' });
      // The File objects are kept in memory by local-folders.mjs for this page load; the
      // metadata is what IndexedDB keeps.
      await scanFolder(folder, { files: fileList });
      await saveFolderScan(folder.id, ownerId(), entries);
      state.repickFolderId = null;
      state.refreshStats = null;
      state.notice = repicking
        ? 'Klasör yenilendi; dosya listesi güncellendi.'
        : 'Klasör bu oturum için bağlandı. Sayfa yenilenirse klasörü yeniden seçmeniz gerekir.';
      await load();
    } catch (error) {
      console.error(error);
      state.error = 'Klasör bağlanamadı.';
      render();
    }
  }

  function requestFolderRepick(folder) {
    state.repickFolderId = folder.id;
    const input = document.getElementById('docFolderInput');
    if (!input) return;
    input.value = '';
    input.click();
  }

  async function refreshFolder(folder, requestPermission) {
    state.error = '';
    try {
      if (folder.mode === 'fallback') {
        // Without a File System Access handle the browser cannot re-read the folder on its
        // own; the only honest refresh is to ask for it again.
        requestFolderRepick(folder);
        return;
      }
      const entries = await scanFolder(folder, { request: requestPermission });
      await saveFolderScan(folder.id, ownerId(), entries);
      state.permissions.set(folder.id, await folderPermission(folder));
      await load();
    } catch (error) {
      if (error.message === 'PERMISSION_REQUIRED' || error.message === 'REPICK_REQUIRED') {
        state.error = folder.mode === 'fallback'
          ? 'Klasörü yeniden seçin: bu tarayıcıdosya erişimini sayfa yenilendikten sonra saklamıyor.'
          : 'Klasör izni gerekiyor. “İzni yenile” ile yalnızca okuma izni verin.';
        state.permissions.set(folder.id, error.permission || 'prompt');
        render();
        return;
      }
      throw error;
    }
  }

  async function unlinkFolder(folder) {
    if (!window.confirm(t('Klasör bağlantısı kaldırılsın mı? Yerel notlar ve okuma konumları korunur. Kaynak dosyalarınıza dokunulmaz.'))) return;
    await detachFolderDocuments(folder.id, ownerId());
    await removeFolder(folder.id, ownerId());
    await clearSessionFolderFiles(folder.id);
    if (String(state.folderId) === String(folder.id)) { state.folderId = null; state.prefix = ''; }
    await load();
    toast(t('Klasör bağlantısı kaldırıldı; notlar korundu.'));
  }

  async function unlinkFile(row) {
    if (!row.doc) return;
    if (!window.confirm(t('Bu belgenin klasör bağlantısı kaldırılsın mı? Notlar korunur.'))) return;
    await detachFolderDocument(row.doc.id, ownerId());
    await deleteFolderFile(row.folder.id, row.file.relativePath, ownerId());
    await load();
    toast(t('Bağlantı kaldırıldı; notlar korundu.'));
  }

  async function deleteNotes(row) {
    if (!row.doc) return;
    if (!window.confirm(t('Bu belgenin yerel notları ve okuma konumu silinsin mi? Bu işlem geri alınamaz.'))) return;
    await deleteLocalDocument(row.doc.id, ownerId());
    sessionPicked.delete(row.doc.id);
    await load();
    toast(t('Yerel notlar silindi.'));
  }

  async function openPickedFile() {
    if (!enabled()) return;
    const input = document.getElementById('localDocsFile');
    const file = input?.files?.[0];
    if (!file) { state.error = 'Önce bir PDF veya EPUB seçin.'; render(); return; }
    try {
      const hash = await hashFile(file);
      const existing = state.docs.find((doc) => !doc.folderId && doc.hash === hash);
      let doc = existing;
      if (!doc) {
        const saveMode = document.getElementById('localDocsMode')?.value || 'session';
        doc = await saveLocalDocumentViaPage(file, saveMode, hash);
        await load();
      }
      input.value = '';
      await openDoc(doc, file);
    } catch (error) {
      console.error(error);
      state.error = error.message === 'UNSUPPORTED_FORMAT' ? 'Yalnızca PDF veya EPUB açılabilir.'
        : error.message === 'LOCAL_STORAGE_FULL' ? 'Yerel depolama dolu; belge kaydedilemedi.' : 'Belge açılamadı.';
      render();
    }
  }

  async function saveLocalDocumentViaPage(file, mode, hash) {
    // The existing single-file path stores the blob for "this device"; the page reuses it
    // instead of keeping a second copy of the same logic.
    return saveLocalDocument({ ownerId: ownerId(), file, mode, hash });
  }

  async function addFilesPicked(fileList) {
    for (const file of fileList || []) {
      const hash = await hashFile(file).catch(() => '');
      if (!hash) continue;
      if (state.docs.some((doc) => doc.hash === hash)) continue;
      await saveLocalDocumentViaPage(file, 'session', hash);
    }
    await load();
  }

  function askRelink(row) {
    state.relinkKey = row.key;
    state.relinkDocId = row.doc?.id || null;
    const input = document.getElementById('docRelinkFile');
    if (!input) return;
    input.value = '';
    input.click();
  }

  async function relinkPicked(file) {
    if (!file) return;
    const docId = state.relinkDocId;
    const row = rows().find((item) => item.key === state.relinkKey);
    if (!docId || !row) return;
    try {
      const hash = await hashFile(file);
      const doc = state.docs.find((item) => item.id === docId);
      if (doc?.hash && hash !== doc.hash) {
        state.error = 'Seçilen dosya farklı; eski notlar uygulanmadı. Aynı içeriğe sahip dosyayı seçin.';
        render();
        return;
      }
      let folderId = null;
      let relativePath = file.name;
      const sourceFolder = folderOf(doc?.detachedFrom);
      if (sourceFolder) {
        const match = (state.files.get(sourceFolder.id) || []).find((entry) => entry.name === file.name && Number(entry.size) === Number(file.size));
        if (match) { folderId = sourceFolder.id; relativePath = match.relativePath; }
      }
      const updated = await updateFolderDocumentLink(docId, ownerId(), {
        folderId, relativePath, filename: file.name, size: file.size, lastModified: file.lastModified, hash,
      });
      sessionPicked.set(docId, file);
      state.error = '';
      await load();
      const next = rows().find((item) => item.doc?.id === docId) || { kind: 'detached', doc: updated, status: 'ready' };
      await openDoc(updated, file, next);
      toast(t('Belge yeniden bağlandı; notlar korundu.'));
    } catch (error) {
      console.error(error);
      state.error = 'Dosya yeniden bağlanamadı.';
      render();
    }
  }

  async function resolveFile(row) {
    if (row.kind === 'folder') {
      return readFolderFile(row.folder, row.file.relativePath);
    }
    if (row.kind === 'standalone') {
      const full = await getLocalDocument(row.doc.id, ownerId());
      if (full?.blob) return full.blob;
    }
    const picked = sessionPicked.get(row.doc?.id);
    if (picked) return picked;
    throw Object.assign(new Error('REPICK_REQUIRED'), { repick: true });
  }

  async function openDoc(doc, file, row = null, options = {}) {
    const owner = ownerId();
    const hash = await hashFile(file);
    if (doc?.hash && doc.hash !== hash) {
      state.error = 'Dosyanın içeriği değişmiş; eski notlar uygulanmadı. “Yeniden bağla” ile aynı içeriği seçin veya bağlantıyı kaldırın.';
      render();
      return;
    }
    let record = doc;
    if (!record) {
      record = await registerFolderDocument({
        ownerId: owner, hash, format: row?.format || 'pdf', title: row?.title || file.name,
        filename: file.name, size: file.size, lastModified: file.lastModified,
        folderId: row?.folder?.id || null, relativePath: row?.relativePath || file.name,
      });
    } else if (record.folderId && (!record.hash || Number(record.size) !== Number(file.size) || Number(record.lastModified) !== Number(file.lastModified))) {
      record = await updateFolderDocumentLink(record.id, owner, {
        folderId: record.folderId, relativePath: record.relativePath, filename: record.filename || file.name,
        size: file.size, lastModified: file.lastModified, hash,
      });
    }
    saveScroll();
    await openDocument(record, file, options);
  }

  // Notlarım links here with the document id and, for a note, the annotation id. The note
  // target is resolved after the reader has loaded its annotations; opening the document's
  // saved reading position must not win over the note's own anchor.
  async function openDocById(docId, noteId = null) {
    const id = String(docId || '');
    if (!id) return;
    let row = rows().find((item) => String(item.doc?.id) === id);
    if (!row) {
      const doc = state.docs.find((item) => String(item.id) === id);
      if (!doc) {
        state.error = 'Belge bulunamadı; bağlantı kaldırılmış olabilir.';
        render();
        return;
      }
      row = {
        kind: doc.folderId ? 'folder' : 'detached', key: `d:${doc.id}`, doc,
        folder: folderOf(doc.folderId) || null, title: doc.title,
        relativePath: doc.relativePath || doc.filename || '', format: doc.format,
        size: doc.size, lastModified: doc.lastModified, status: 'relink',
      };
    }
    await openRow(row, noteId);
    // Consume the one-shot link so closing the reader and returning to /documents does not
    // reopen the document, while a reload of that address still shows the right page.
    if (window.location.search.includes('doc=')) window.history.replaceState(window.history.state, '', '/documents');
  }

  async function openRow(row, noteId = null) {
    if (!enabled()) return;
    state.error = '';
    try {
      const file = await resolveFile(row);
      if (row.kind === 'folder' && !row.doc) {
        await openDoc(null, file, row, { noteId });
        return;
      }
      await openDoc(row.doc, file, row, { noteId });
    } catch (error) {
      if (error.repick) {
        if (row.folder?.mode === 'fallback') {
          state.error = 'Bu tarayıcıdosya erişimini saklamıyor; klasörü yeniden seçin.';
          render();
          requestFolderRepick(row.folder);
          return;
        }
        state.error = 'Dosyayı açmak için izin gerekiyor.';
      } else if (error.message === 'PERMISSION_REQUIRED') {
        state.error = 'Klasör izni gerekiyor. “İzni yenile” ile yalnızca okuma izni verin.';
      } else {
        state.error = 'Belge açılamadı.';
        console.error(error);
      }
      render();
    }
  }

  async function exportBackup() {
    try {
      const includeFiles = document.getElementById('localDocsIncludeFiles')?.checked === true;
      const payload = await exportLocalData(ownerId(), { includeFiles });
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = el('a', { href: url, download: `libread-yerel-yedek-${new Date().toISOString().slice(0, 10)}.json` });
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(t('Yerel yedek dışa aktarıldı.'));
    } catch (error) {
      console.error(error);
      state.error = 'Yerel yedek oluşturulamadı.';
      render();
    }
  }

  async function importBackup(file) {
    if (!file) return;
    try {
      const payload = JSON.parse(await file.text());
      await importLocalData(ownerId(), payload);
      state.loaded = false;
      await load();
      toast(t('Yerel yedek geri yüklendi. Dosyalar pakette değilse yeniden bağlayın.'));
    } catch (error) {
      console.error(error);
      state.error = 'Yedek geçersiz veya içe aktarılamadı.';
      render();
    }
  }

  // ---------- page state / scroll ----------
  const scrollKey = () => `libdocs:scroll:${ownerId()}`;

  function saveScroll() {
    try { sessionStorage.setItem(scrollKey(), String(window.scrollY)); } catch { /* storage disabled */ }
  }

  function restoreScroll() {
    let top = 0;
    try { top = Number(sessionStorage.getItem(scrollKey()) || 0); } catch { top = 0; }
    if (Number.isFinite(top) && top > 0) window.requestAnimationFrame(() => window.scrollTo({ top }));
  }

  async function show({ restore = false, docId = null, noteId = null } = {}) {
    if (!page) return;
    page.hidden = false;
    document.body.classList.add('documents-mode');
    document.getElementById('mainContent').hidden = true;
    render();
    renderSidebar();
    // Re-reading IndexedDB is cheap and keeps the list honest after another tab changed it.
    // Disk is only read on an explicit refresh/scan, never just by opening the page.
    await load();
    if (docId) await openDocById(docId, noteId);
    if (restore) restoreScroll();
  }

  function hide() {
    if (!page) return;
    page.hidden = true;
    document.body.classList.remove('documents-mode');
    document.getElementById('mainContent').hidden = false;
    if (sidebarSlot) sidebarSlot.hidden = true;
  }

  return {
    show,
    hide,
    refreshLanguage: () => { if (!page.hidden) { render(); renderSidebar(); } },
    beforeOpen: saveScroll,
    afterClose: restoreScroll,
    reset: () => {
      state.loaded = false;
      state.data = null;
      state.docs = [];
      state.folders = [];
      state.files = new Map();
      state.permissions = new Map();
      sessionPicked.clear();
      if (sidebarSlot) sidebarSlot.replaceChildren();
    },
    isVisible: () => !page?.hidden,
    get ownerId() { return ownerId(); },
  };
}

function stripExtension(name) {
  return String(name || '').replace(/\.(pdf|epub)$/i, '');
}

