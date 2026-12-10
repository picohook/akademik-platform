import { randomId } from './random-id.mjs';
// Linking a folder from the user's computer, read-only.
//
// Two browser paths:
//   * File System Access API (Chromium): the directory handle is kept in IndexedDB, so the
//     next visit can ask for permission again and re-read the folder. Permission is never
//     assumed: it is queried every time, and `requestPermission` runs only from a click.
//   * Fallback (Safari, Firefox): `<input type="file" webkitdirectory>` gives File objects for
//     this session only. Metadata is persisted, the files are not, and a reload asks for the
//     folder again.
//
// The folder's contents are never copied into IndexedDB: only names, sizes and timestamps.
// Supported files are listed; nothing is uploaded and no network request is made.
import { openLocalDb, value, done } from './local-documents.mjs';

export const MAX_FILES = 2000;
export const MAX_DEPTH = 8;
const FOLDERS = 'folders';
const FOLDER_FILES = 'folderFiles';
const supported = /\.(pdf|epub)$/i;

// Fallback mode has no persistent handle: File objects live for this page load only.
const sessionFiles = new Map();

export function folderPickerSupported() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export function formatOf(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.epub')) return 'epub';
  if (lower.endsWith('.pdf')) return 'pdf';
  return '';
}

function byOwner(db, store, ownerId) {
  return value(db.transaction(store, 'readonly').objectStore(store).index('ownerId').getAll(ownerId));
}

export async function listFolders(ownerId) {
  if (!ownerId) return [];
  const db = await openLocalDb();
  try { return await byOwner(db, FOLDERS, ownerId); } finally { db.close(); }
}

export async function getFolder(id, ownerId) {
  const db = await openLocalDb();
  try {
    const row = await value(db.transaction(FOLDERS, 'readonly').objectStore(FOLDERS).get(id));
    return row && String(row.ownerId) === String(ownerId) ? row : null;
  } finally { db.close(); }
}

export async function listFolderFiles(ownerId, folderId = null) {
  if (!ownerId) return [];
  const db = await openLocalDb();
  try {
    const rows = await byOwner(db, FOLDER_FILES, ownerId);
    return folderId ? rows.filter((row) => String(row.folderId) === String(folderId)) : rows;
  } finally { db.close(); }
}

export async function saveFolder({ ownerId, name, mode, handle = null, includeSubfolders = true }) {
  if (!ownerId) throw new Error('OWNER_REQUIRED');
  const row = {
    id: randomId(), ownerId, name: String(name || 'Klasör').trim(),
    mode, includeSubfolders: Boolean(includeSubfolders),
    handle: mode === 'fs' ? handle : null,
    linkedAt: new Date().toISOString(), lastScanAt: null,
  };
  const db = await openLocalDb();
  try {
    const tx = db.transaction(FOLDERS, 'readwrite');
    tx.objectStore(FOLDERS).put(row);
    await done(tx);
  } finally { db.close(); }
  return row;
}

export async function updateFolder(id, ownerId, patch) {
  const db = await openLocalDb();
  try {
    const tx = db.transaction(FOLDERS, 'readwrite');
    const row = await value(tx.objectStore(FOLDERS).get(id));
    if (!row || String(row.ownerId) !== String(ownerId)) throw new Error('FOLDER_NOT_FOUND');
    const next = { ...row, ...patch, id: row.id, ownerId: row.ownerId };
    tx.objectStore(FOLDERS).put(next);
    await done(tx);
    return next;
  } finally { db.close(); }
}

export async function removeFolder(id, ownerId) {  const db = await openLocalDb();
  try {
    const tx = db.transaction([FOLDERS, FOLDER_FILES], 'readwrite');
    tx.objectStore(FOLDERS).delete(id);
    const rows = await value(tx.objectStore(FOLDER_FILES).index('folderId').getAll(id));
    for (const row of rows) {
      if (String(row.ownerId) === String(ownerId)) tx.objectStore(FOLDER_FILES).delete(row.key);
    }
    await done(tx);
    sessionFiles.delete(id);
  } finally { db.close(); }
}

// Replaces the metadata rows for one folder with the result of a scan. Rows that disappear
// from the scan stay in the store as `present: 0`, so their notes remain reachable and the
// list can offer "re-link" instead of hiding the document.
export async function saveFolderScan(folderId, ownerId, entries) {
  const now = new Date().toISOString();
  const db = await openLocalDb();
  try {
    const tx = db.transaction(FOLDER_FILES, 'readwrite');
    const stored = await value(tx.objectStore(FOLDER_FILES).index('folderId').getAll(folderId));
    const seen = new Set();
    for (const entry of entries) {
      const key = `${folderId}::${entry.relativePath}`;
      seen.add(key);
      const previous = stored.find((row) => row.key === key);
      tx.objectStore(FOLDER_FILES).put({
        key, folderId, ownerId, relativePath: entry.relativePath, name: entry.name,
        format: entry.format, size: Number(entry.size) || 0,
        lastModified: Number(entry.lastModified) || 0,
        present: 1, scannedAt: now,
        ...(previous?.docId ? { docId: previous.docId } : {}),
      });
    }
    for (const row of stored) {
      if (!seen.has(row.key)) tx.objectStore(FOLDER_FILES).put({ ...row, present: 0, scannedAt: now });
    }
    await done(tx);
    return entries.length;
  } finally { db.close(); }
}

export async function deleteFolderFile(folderId, relativePath, ownerId) {
  const db = await openLocalDb();
  try {
    const tx = db.transaction(FOLDER_FILES, 'readwrite');
    const row = await value(tx.objectStore(FOLDER_FILES).get(`${folderId}::${relativePath}`));
    if (row && String(row.ownerId) === String(ownerId)) tx.objectStore(FOLDER_FILES).delete(row.key);
    await done(tx);
  } finally { db.close(); }
}

// ---- scanning ----
// `collectHandleEntries` and `collectFileListEntries` are pure enough to unit test with a
// fake directory handle: they only call `values()`, `getFile()` and read `kind` / `name`.
export async function collectHandleEntries(directory, { includeSubfolders = true, limit = MAX_FILES } = {}) {
  const out = [];
  async function walk(dir, prefix, depth) {
    if (out.length >= limit) return;
    for await (const entry of dir.values()) {
      if (entry.kind === 'directory') {
        if (includeSubfolders && depth < MAX_DEPTH) await walk(entry, `${prefix}${entry.name}/`, depth + 1);
      } else if (entry.kind === 'file' && supported.test(entry.name)) {
        const file = await entry.getFile();
        out.push({
          name: entry.name, relativePath: `${prefix}${entry.name}`,
          format: formatOf(entry.name), size: file.size, lastModified: file.lastModified,
          handle: entry,
        });
      }
      if (out.length >= limit) return;
    }
  }
  await walk(directory, '', 0);
  return out.slice(0, limit);
}

export function collectFileListEntries(files) {
  const list = [...(files || [])].filter((file) => supported.test(file.name));
  const paths = list.map((file) => String(file.webkitRelativePath || file.name));
  // `<input webkitdirectory>` always prefixes the selected folder's name. Strip it when every
  // path shares it, so the tree starts at the folder the user chose.
  const root = paths.length ? paths[0].split('/')[0] : '';
  const uniform = root && paths.every((path) => path.split('/')[0] === root);
  return list.map((file, index) => {
    const full = paths[index];
    const relativePath = uniform && full.includes('/') ? full.slice(root.length + 1) : full;
    return {
      name: file.name, relativePath, format: formatOf(file.name),
      size: file.size, lastModified: file.lastModified, file,
    };
  });
}

export async function folderPermission(folder, { request = false } = {}) {
  const handle = folder?.handle;
  if (!handle || typeof handle.queryPermission !== 'function') return 'unsupported';
  const options = { mode: 'read' };
  let state = await handle.queryPermission(options);
  if (state === 'prompt' && request) state = await handle.requestPermission(options);
  return state;
}

// Scans a linked folder. fs mode reads from the stored handle after checking permission;
// fallback mode needs the File objects from a new pick, which the page supplies.
export async function scanFolder(folder, { request = false, files = null, limit = MAX_FILES } = {}) {
  if (folder.mode === 'fallback') {
    const entries = files ? collectFileListEntries(files) : [];
    if (entries.length) {
      const map = new Map(entries.map((entry) => [entry.relativePath, entry.file]));
      sessionFiles.set(folder.id, map);
      return entries;
    }
    // No new pick: report the metadata we stored, so the page can show the file list and ask
    // for the folder again instead of pretending the contents are readable.
    const stored = await listFolderFiles(folder.ownerId, folder.id);
    return stored.filter((row) => row.present).map((row) => ({ ...row, missingFile: true }));
  }
  const permission = await folderPermission(folder, { request });
  if (permission !== 'granted') {
    const error = new Error('PERMISSION_REQUIRED');
    error.permission = permission;
    throw error;
  }
  return collectHandleEntries(folder.handle, { includeSubfolders: folder.includeSubfolders !== false, limit });
}

export async function readFolderFile(folder, relativePath) {
  const key = String(relativePath || '');
  if (folder.mode === 'fallback') {
    const file = sessionFiles.get(folder.id)?.get(key);
    if (!file) {
      const error = new Error('REPICK_REQUIRED');
      error.repick = true;
      throw error;
    }
    return file;
  }
  const permission = await folderPermission(folder, { request: false });
  if (permission !== 'granted') {
    const error = new Error('PERMISSION_REQUIRED');
    error.permission = permission;
    throw error;
  }
  const parts = key.split('/').filter(Boolean);
  let dir = folder.handle;
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  const handle = await dir.getFileHandle(parts[parts.length - 1]);
  return handle.getFile();
}

export async function pickDirectory() {
  if (!folderPickerSupported()) {
    const error = new Error('UNSUPPORTED');
    error.unsupported = true;
    throw error;
  }
  return window.showDirectoryPicker({ mode: 'read', id: 'libread-local-documents' });
}

// Hierarchical view for the sidebar: folders are separate roots; their scanned files become a
// nested tree of directories.
export function buildTree(entries) {
  const root = { name: '', dirs: new Map(), files: [] };
  for (const entry of entries) {
    const parts = String(entry.relativePath || entry.name || '').split('/').filter(Boolean);
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { name: part, dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    node.files.push({ ...entry, name: parts[parts.length - 1] || entry.name });
  }
  return root;
}

export function hasSessionFile(folderId, relativePath) {
  return sessionFiles.get(String(folderId))?.has(String(relativePath)) === true;
}

export async function clearSessionFolderFiles(folderId) {
  sessionFiles.delete(String(folderId));
}


