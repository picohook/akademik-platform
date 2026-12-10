// Local-only documents. Nothing here calls the network or the corporate catalogue.
// Stored records intentionally live outside the downloaded-book stores in offline.mjs.
import { randomId } from './random-id.mjs';
const DB_NAME = 'libread-local-documents';
const DB_VERSION = 2;
const DOCS = 'documents';
const NOTES = 'annotations';
const PROGRESS = 'progress';
// Linked folders (v2). Only metadata and directory/file handles are stored here; the files
// themselves stay in the folder the reader picked. See local-folders.mjs.
const FOLDERS = 'folders';
const FOLDER_FILES = 'folderFiles';
const sessionDocuments = new Map();
const sessionNotes = new Map();
const sessionProgress = new Map();

export function openLocalDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DOCS)) {
        const docs = db.createObjectStore(DOCS, { keyPath: 'id' });
        docs.createIndex('ownerId', 'ownerId');
      }
      if (!db.objectStoreNames.contains(NOTES)) {
        const notes = db.createObjectStore(NOTES, { keyPath: 'id' });
        notes.createIndex('docId', 'docId');
        notes.createIndex('ownerId', 'ownerId');
      }
      if (!db.objectStoreNames.contains(PROGRESS)) db.createObjectStore(PROGRESS, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(FOLDERS)) {
        const folders = db.createObjectStore(FOLDERS, { keyPath: 'id' });
        folders.createIndex('ownerId', 'ownerId');
      }
      if (!db.objectStoreNames.contains(FOLDER_FILES)) {
        const files = db.createObjectStore(FOLDER_FILES, { keyPath: 'key' });
        files.createIndex('folderId', 'folderId');
        files.createIndex('ownerId', 'ownerId');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const openDb = openLocalDb;

export function value(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function read(store, key) {
  const db = await openDb();
  try {
    const tx = db.transaction(store, 'readonly');
    return await value(tx.objectStore(store).get(key));
  } finally { db.close(); }
}

async function readByOwner(store, ownerId) {
  const db = await openDb();
  try {
    const tx = db.transaction(store, 'readonly');
    return await value(tx.objectStore(store).index('ownerId').getAll(ownerId));
  } finally { db.close(); }
}

async function write(store, row) {
  const db = await openDb();
  try {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(row);
    await done(tx);
    return row;
  } catch (error) {
    if (error?.name === 'QuotaExceededError') throw new Error('LOCAL_STORAGE_FULL');
    throw error;
  } finally { db.close(); }
}

export async function hashFile(file) {
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function documentFormat(file) {
  const name = String(file?.name || '').toLowerCase();
  if (name.endsWith('.epub')) return 'epub';
  if (name.endsWith('.pdf')) return 'pdf';
  return '';
}

function publicDocument(row) {
  const { blob, ...rest } = row;
  return { ...rest, hasFile: Boolean(blob) };
}

export async function listLocalDocuments(ownerId) {
  const persistent = ownerId ? await readByOwner(DOCS, ownerId) : [];
  const session = ownerId ? [...sessionDocuments.values()].filter((row) => row.ownerId === ownerId) : [];
  return [...persistent, ...session].map(publicDocument).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function saveLocalDocument({ ownerId, file, mode = 'session', title, hash = null }) {
  if (!ownerId) throw new Error('OWNER_REQUIRED');
  const format = documentFormat(file);
  if (!format) throw new Error('UNSUPPORTED_FORMAT');
  const digest = hash || await hashFile(file);
  const row = {
    id: randomId(), ownerId, hash: digest, title: String(title || file.name || 'Belge').trim(),
    filename: file.name || '', format, size: file.size, mode,
    createdAt: new Date().toISOString(),
  };
  if (mode === 'session') {
    sessionDocuments.set(row.id, { ...row, blob: file });
    return publicDocument({ ...row, blob: file });
  }
  await write(DOCS, { ...row, blob: file });
  return publicDocument({ ...row, blob: file });
}

export async function findLocalDocumentByHash(ownerId, hash) {  const persistent = ownerId ? await readByOwner(DOCS, ownerId) : [];
  if (persistent.find((row) => row.hash === hash)) return publicDocument(persistent.find((row) => row.hash === hash));
  const session = [...sessionDocuments.values()].find((row) => row.ownerId === ownerId && row.hash === hash);
  return session ? publicDocument(session) : null;
}

export async function getLocalDocument(id, ownerId) {
  const session = sessionDocuments.get(id);
  if (session?.ownerId === ownerId) return session;
  const row = await read(DOCS, id);
  return row?.ownerId === ownerId ? row : null;
}

export async function relinkLocalDocument(id, ownerId, file) {
  const row = await getLocalDocument(id, ownerId);
  if (!row) throw new Error('DOCUMENT_NOT_FOUND');
  const hash = await hashFile(file);
  if (hash !== row.hash) throw new Error('FILE_HASH_MISMATCH');
  const next = { ...row, blob: file, size: file.size, relinkedAt: new Date().toISOString() };
  if (sessionDocuments.has(id)) sessionDocuments.set(id, next); else await write(DOCS, next);
  return publicDocument(next);
}

export async function deleteLocalDocument(id, ownerId) {
  const row = await getLocalDocument(id, ownerId);
  if (!row) return false;
  if (sessionDocuments.has(id)) sessionDocuments.delete(id); else {
    const db = await openDb();
    try {
      const tx = db.transaction([DOCS, NOTES, PROGRESS], 'readwrite');
      tx.objectStore(DOCS).delete(id);
      const notes = await value(tx.objectStore(NOTES).index('docId').getAll(id));
      notes.forEach((note) => tx.objectStore(NOTES).delete(note.id));
      const all = await value(tx.objectStore(PROGRESS).getAll());
      all.filter((item) => item.docId === id).forEach((item) => tx.objectStore(PROGRESS).delete(item.key));
      await done(tx);
    } finally { db.close(); }
  }
  for (const [key, note] of sessionNotes) if (note.docId === id && note.ownerId === ownerId) sessionNotes.delete(key);
  for (const [key, progress] of sessionProgress) if (progress.docId === id && progress.ownerId === ownerId) sessionProgress.delete(key);
  return true;
}

export async function listLocalDocumentNotes(docId, ownerId) {
  const persistent = await (async () => {
    if (!ownerId || !docId) return [];
    const db = await openDb();
    try {
      const tx = db.transaction(NOTES, 'readonly');
      return (await value(tx.objectStore(NOTES).index('docId').getAll(docId))).filter((note) => note.ownerId === ownerId);
    } finally { db.close(); }
  })();
  const session = [...sessionNotes.values()].filter((note) => note.ownerId === ownerId && note.docId === docId);
  return [...persistent, ...session];
}

export async function saveLocalDocumentNote({ ownerId, docId, anchor, color = 'yellow', note = null, selectedText = null, id = null }) {
  if (!ownerId || !docId) throw new Error('OWNER_REQUIRED');
  const now = new Date().toISOString();
  const row = { id: id || `local-${randomId()}`, ownerId, docId, anchor, color, note, selected_text: selectedText,
    status: 'active', created_at: now, updated_at: now, localOnly: true };
  if (sessionDocuments.has(docId)) sessionNotes.set(row.id, row); else await write(NOTES, row);
  return row;
}

export async function deleteLocalDocumentNote(id, ownerId) {
  const note = sessionNotes.get(id) || await read(NOTES, id);
  if (!note || note.ownerId !== ownerId) return false;
  if (sessionNotes.has(id)) sessionNotes.delete(id); else {
    const db = await openDb();
    try { const tx = db.transaction(NOTES, 'readwrite'); tx.objectStore(NOTES).delete(id); await done(tx); } finally { db.close(); }
  }
  return true;
}

export async function saveLocalDocumentProgress(docId, ownerId, anchor) {
  if (!docId || !ownerId || !anchor) return;
  const row = { key: `${ownerId}:${docId}`, ownerId, docId, anchor, updatedAt: new Date().toISOString() };
  if (sessionDocuments.has(docId)) sessionProgress.set(row.key, row); else await write(PROGRESS, row);
}

export async function getLocalDocumentProgress(docId, ownerId) {
  if (!docId || !ownerId) return null;
  if (sessionDocuments.has(docId)) return sessionProgress.get(`${ownerId}:${docId}`)?.anchor || null;
  return (await read(PROGRESS, `${ownerId}:${docId}`))?.anchor || null;
}

function bytesToBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export async function exportLocalData(ownerId, { includeFiles = false } = {}) {
  const docs = await listLocalDocuments(ownerId);
  const payload = { version: 1, exportedAt: new Date().toISOString(), ownerId, includeFiles, documents: [] };
  for (const doc of docs) {
    const row = await getLocalDocument(doc.id, ownerId);
    payload.documents.push({
      ...doc,
      notes: await listLocalDocumentNotes(doc.id, ownerId),
      progress: await getLocalDocumentProgress(doc.id, ownerId),
      ...(includeFiles && row?.blob ? { file: { name: doc.filename, type: row.blob.type, base64: bytesToBase64(new Uint8Array(await row.blob.arrayBuffer())) } } : {}),
    });
  }
  return payload;
}

export async function importLocalData(ownerId, payload) {
  if (!ownerId || !payload || payload.version !== 1 || !Array.isArray(payload.documents)) throw new Error('INVALID_BACKUP');
  const imported = [];
  for (const item of payload.documents) {
    if (!item.hash || !['pdf', 'epub'].includes(item.format)) throw new Error('INVALID_BACKUP');
    const existing = await findLocalDocumentByHash(ownerId, item.hash);
    const id = existing?.id || randomId();
    const row = { id, ownerId, hash: item.hash, title: item.title || item.filename || 'Belge', filename: item.filename || '',
      format: item.format, size: item.size || 0, mode: 'persisted', createdAt: item.createdAt || new Date().toISOString() };
    if (item.file?.base64) {
      row.blob = new Blob([base64ToBytes(item.file.base64)], { type: item.file.type || (item.format === 'epub' ? 'application/epub+zip' : 'application/pdf') });
      row.size = row.blob.size;
    }
    await write(DOCS, row);
    for (const note of item.notes || []) await saveLocalDocumentNote({ ...note, ownerId, docId: id, id: note.id });
    if (item.progress) await saveLocalDocumentProgress(id, ownerId, item.progress);
    imported.push(id);
  }
  return imported;
}

// A document that belongs to a linked folder. The bytes stay in the user's folder; this row
// keeps identity (hash), notes and reading position only. No blob is written, so linking a
// folder never copies its contents into browser storage.
//
// Identity is the folder path, not a fresh UUID: reopening the same file must reuse the row
// the notes were saved against. A caller (or an older build) could still ask twice, so the
// lookup below is the authority and the repair below merges duplicates that already exist.
export async function registerFolderDocument({ ownerId, hash, format, title, filename, size, lastModified, folderId, relativePath, id = null }) {
  if (!ownerId) throw new Error('OWNER_REQUIRED');
  if (!['pdf', 'epub'].includes(format)) throw new Error('UNSUPPORTED_FORMAT');
  let targetId = id || null;
  if (!targetId && folderId && relativePath) {
    const candidates = await readByOwner(DOCS, ownerId);
    const match = candidates.find((row) => row.folderId
      && String(row.folderId) === String(folderId) && row.relativePath === relativePath);
    if (match) targetId = match.id;
  }
  const existing = targetId ? await read(DOCS, targetId) : null;
  const row = {
    id: targetId || randomId(), ownerId, hash, format,
    title: String(title || filename || 'Belge').trim(), filename: filename || '',
    size: Number(size) || 0, mode: 'folder', folderId, relativePath,
    lastModified: Number(lastModified) || 0,
    createdAt: existing?.createdAt || new Date().toISOString(),
  };
  await write(DOCS, row);
  return publicDocument(row);
}

// Older builds created a second document row when the page reopened a folder file without
// refreshing its in-memory list, so notes ended up under an id the next open did not choose.
// This repair merges rows with the same owner + folder + relative path and hash into the oldest
// row and re-points every note and reading position first; nothing is deleted before that. It
// runs on page load, so existing notes become visible again without an export/import. A changed
// file at the same path has a different hash and is not merged, so old notes cannot move onto
// new bytes.
export async function mergeDuplicateFolderDocuments(ownerId) {
  if (!ownerId) return 0;
  const db = await openDb();
  let tx = null;
  try {
    tx = db.transaction([DOCS, NOTES, PROGRESS, FOLDER_FILES], 'readwrite');
    const docs = (await value(tx.objectStore(DOCS).index('ownerId').getAll(ownerId)))
      .filter((row) => row.ownerId === ownerId && row.folderId && row.relativePath);
    const groups = new Map();
    for (const row of docs) {
      const key = `${row.folderId}::${row.relativePath}::${row.hash || ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    let merged = 0;
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      const canonical = group[0];
      const duplicates = new Map(group.slice(1).map((row) => [row.id, row]));
      const newest = group.reduce((best, row) => (Number(row.lastModified) > Number(best.lastModified) ? row : best), canonical);
      tx.objectStore(DOCS).put({
        ...canonical,
        hash: newest.hash || canonical.hash,
        size: Number(newest.size) || canonical.size,
        lastModified: Number(newest.lastModified) || canonical.lastModified,
      });
      const notes = await value(tx.objectStore(NOTES).index('docId').getAll());
      for (const note of notes) {
        if (note.ownerId !== ownerId || !duplicates.has(note.docId)) continue;
        tx.objectStore(NOTES).put({ ...note, docId: canonical.id });
      }
      const progress = await value(tx.objectStore(PROGRESS).getAll());
      const kept = new Map();
      for (const row of progress) {
        if (row.ownerId !== ownerId || (row.docId !== canonical.id && !duplicates.has(row.docId))) continue;
        const key = `${ownerId}:${canonical.id}`;
        const previous = kept.get(key);
        if (!previous || String(row.updatedAt || '') > String(previous.updatedAt || '')) {
          kept.set(key, { ...row, key, docId: canonical.id });
        }
        if (row.key !== key) tx.objectStore(PROGRESS).delete(row.key);
      }
      for (const row of kept.values()) tx.objectStore(PROGRESS).put(row);
      const files = await value(tx.objectStore(FOLDER_FILES).getAll());
      for (const file of files) {
        if (file.ownerId !== ownerId || String(file.folderId) !== String(canonical.folderId)) continue;
        if (duplicates.has(file.docId) || file.relativePath === canonical.relativePath) {
          tx.objectStore(FOLDER_FILES).put({ ...file, docId: canonical.id });
        }
      }
      for (const id of duplicates.keys()) tx.objectStore(DOCS).delete(id);
      merged += duplicates.size;
    }
    await done(tx);
    return merged;
  } catch (error) {
    // An exception after a queued put does not abort the transaction by itself; without this
    // explicit abort the note writes could commit while the source row survives. Roll every
    // write back so a retry starts from the untouched fixture.
    try { tx?.abort(); } catch { /* already aborted or committed */ }
    throw error;
  } finally { db.close(); }
}

// Re-point a record at a file the user picked again (moved or renamed file). Notes and
// progress follow the id, so they are kept. The caller has already compared the hashes.
export async function updateFolderDocumentLink(id, ownerId, { folderId, relativePath, filename, size, lastModified, hash = null }) {
  const row = await read(DOCS, id);
  if (!row || row.ownerId !== ownerId) throw new Error('DOCUMENT_NOT_FOUND');
  const next = {
    ...row, folderId, relativePath, filename: filename || row.filename,
    size: Number(size) || row.size, lastModified: Number(lastModified) || row.lastModified,
    ...(hash ? { hash } : {}), relinkedAt: new Date().toISOString(),
  };
  await write(DOCS, next);
  return publicDocument(next);
}

// "Remove the folder link" is not "delete my notes". Removing the link detaches the records
// (folderId = null) and leaves documents, notes and progress in place; the caller can still
// export them or re-link the file.
export async function detachFolderDocuments(folderId, ownerId) {
  const db = await openDb();
  try {
    const tx = db.transaction(DOCS, 'readwrite');
    const rows = await value(tx.objectStore(DOCS).index('ownerId').getAll(ownerId));
    for (const row of rows.filter((item) => String(item.folderId) === String(folderId))) {
      tx.objectStore(DOCS).put({ ...row, folderId: null, detachedAt: new Date().toISOString() });
    }
    await done(tx);
  } finally { db.close(); }
}

export async function findFolderDocument(ownerId, folderId, relativePath) {
  const rows = await readByOwner(DOCS, ownerId);
  return rows.find((row) => String(row.folderId) === String(folderId) && row.relativePath === relativePath) || null;
}

// One document leaves its folder link; the record and its notes stay. `detachedFrom` keeps
// the folder id so a later re-link can offer to put it back where it came from.
export async function detachFolderDocument(id, ownerId) {
  const row = await read(DOCS, id);
  if (!row || row.ownerId !== ownerId) throw new Error('DOCUMENT_NOT_FOUND');
  const next = { ...row, detachedFrom: row.folderId || row.detachedFrom || null, folderId: null, detachedAt: new Date().toISOString() };
  await write(DOCS, next);
  return publicDocument(next);
}
