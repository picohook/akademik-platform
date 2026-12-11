// What an admin edit changed, for the audit log: field names, and the old and new value of the short,
// harmless ones. Long or private fields (subjects, authors) are recorded by name only. Nothing here is a
// secret: only catalogue fields an administrator already sees on the edit form.
const SCALARS = [
  // body key, key on the stored book, label stored in the log
  ['title', 'title', 'title'],
  ['subtitle', 'subtitle', 'subtitle'],
  ['language', 'language', 'language'],
  ['publisher', 'publisher', 'publisher'],
  ['year', 'publication_year', 'publication_year'],
];
const FLAGS = ['allow_copy', 'allow_download', 'allow_print', 'watermark'];
const MAX_TEXT = 200;

const text = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const clean = String(value).trim();
  return clean ? clean.slice(0, MAX_TEXT) : null;
};
const flag = (value) => value === true || value === 'true' || value === 1 || value === '1';
const listOf = (value) => (Array.isArray(value) ? value : String(value ?? '').split(/[;,]/))
  .map((item) => String(item).trim()).filter(Boolean);

// before: the book as stored; body: the PATCH body; parseAuthors: the server's own parser.
// Returns null when nothing actually changed.
export function describeBookEdit(before, body, parseAuthors) {
  if (!before || !body || typeof body !== 'object') return null;
  const fields = [];
  const changes = {};
  for (const [bodyKey, storedKey, label] of SCALARS) {
    if (body[bodyKey] === undefined) continue;
    let from = text(before[storedKey]);
    let to = text(body[bodyKey]);
    if (label === 'language') { from = from?.toLowerCase() ?? null; to = to?.toLowerCase() ?? null; }
    if (label === 'publication_year') { from = from === null ? null : Number(from); to = to === null ? null : Number(to); }
    if (from === to) continue;
    fields.push(label);
    changes[label] = { from, to };
  }
  for (const key of FLAGS) {
    if (body[key] === undefined) continue;
    const from = before[key] === undefined ? null : flag(before[key]);
    const to = flag(body[key]);
    if (from === to) continue;
    fields.push(key);
    changes[key] = { from, to };
  }
  if (body.subjects !== undefined
    && JSON.stringify(listOf(before.subjects)) !== JSON.stringify(listOf(body.subjects))) fields.push('subjects');
  if (body.authors !== undefined && typeof parseAuthors === 'function'
    && JSON.stringify(parseAuthors(before.metadata?.authors ?? [])) !== JSON.stringify(parseAuthors(body.authors))) fields.push('authors');
  return fields.length ? { fields, changes } : null;
}

// collection.update: the title and visibility before and after; the description is only flagged
// (it can be long).
export function describeCollectionEdit(before, after) {
  if (!before || !after) return null;
  const changes = {};
  for (const key of ['title', 'visibility']) {
    const from = text(before[key]);
    const to = text(after[key]);
    if (from !== to) changes[key] = { from, to };
  }
  if (text(before.description) !== text(after.description)) changes.description = { changed: true };
  return Object.keys(changes).length ? changes : null;
}
