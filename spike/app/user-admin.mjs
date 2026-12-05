// Institution administrator: manage this institution's own local accounts.
//
//   GET   /api/admin/users?q=&offset=         list (admin, librarian)
//   GET   /api/admin/users/<id>               one account (admin, librarian)
//   POST  /api/admin/users                    create (admin)
//   POST  /api/admin/users/import             create from CSV (admin)
//   PATCH /api/admin/users/<id>               name / role (admin)
//   POST  /api/admin/users/<id>/password      new temporary password (admin)
//   POST  /api/admin/users/<id>/disable       stop sign-in (admin)
//
// Boundaries, each checked here and covered by test/user-admin.integration.mjs:
//   - only the signed-in tenant: RLS plus an explicit tenant_id filter;
//   - the actor's role is re-read from the database, not trusted from the cookie;
//   - off unless the deployment turns it on (LOCAL_USER_ADMIN=1): a tenant that is
//     LibEdge's but carries no mark must not gain local passwords by default;
//   - institutions provisioned by LibEdge are read-only here even then: their
//     accounts come from LibEdge and a local password would be a second way in;
//   - nobody changes their own role or disables themselves, so an administrator
//     always remains;
//   - changing a role, resetting a password or disabling ends that user's sessions
//     (the role travels inside the session cookie).
import { randomBytes, randomInt, scrypt } from 'node:crypto';

export const ROLES = ['reader', 'librarian', 'publisher', 'admin'];
// A spreadsheet must not be able to mint administrators.
export const IMPORT_ROLES = ['reader', 'librarian', 'publisher'];
export const IMPORT_LIMIT = 500;
export const PAGE_SIZE = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// ASCII only: sign-in lower-cases the typed address with Turkish rules, so other
// letters could be stored in a form that never matches.
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
// No 0/O, 1/l/I: temporary passwords get read aloud and retyped.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRSTUVWXYZ23456789';

const ROLE_ALIASES = {
  reader: 'reader', okuyucu: 'reader',
  librarian: 'librarian', 'kütüphaneci': 'librarian', kutuphaneci: 'librarian',
  publisher: 'publisher', 'yayıncı': 'publisher', yayinci: 'publisher',
  admin: 'admin', 'yönetici': 'admin', yonetici: 'admin',
};

export function temporaryPassword(length = 14) {
  return Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

// Same format as hashPassword() in server.mjs, but off the event loop: an import
// hashes hundreds of passwords and must not stall other readers.
function hashAsync(password) {
  const salt = randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    scrypt(String(password), salt, 64, (error, key) => {
      if (error) reject(error);
      else resolve(`scrypt$${salt}$${key.toString('hex')}`);
    });
  });
}

export function normalizeAccount(input, { roles = ROLES } = {}) {
  const email = String(input?.email || '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return { error: 'INVALID_EMAIL', email };
  const name = String(input?.name || '').replace(/\s+/g, ' ').trim().slice(0, 120) || email;
  const rawRole = String(input?.role || 'reader').trim().toLocaleLowerCase('tr') || 'reader';
  // "ADMIN" lower-cases to "admın" under Turkish rules, so try both.
  const role = ROLE_ALIASES[rawRole] || ROLE_ALIASES[String(input?.role || '').trim().toLowerCase()];
  if (!role || !roles.includes(role)) return { error: 'INVALID_ROLE', email };
  return { email, name, role };
}

// Small CSV reader: "," or ";" (Turkish Excel), quoted fields, optional header row.
// Columns: e-mail, name, role.
const HEADER_CELL = /^(e[- ]?posta|e[- ]?mail|mail)( adresi| address)?$/;
// Only a recognisable header is dropped: any other first line without an address is a
// broken row and has to be reported, not swallowed.
const isHeader = (cell = '') => [cell.toLocaleLowerCase('tr'), cell.toLowerCase()].some((v) => HEADER_CELL.test(v));

export function parseCsv(text) {
  const source = String(text || '').replace(/^﻿/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] || '';
  const delimiter = (firstLine.match(/;/g)?.length || 0) > (firstLine.match(/,/g)?.length || 0) ? ';' : ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let startLine = 1;
  const endRow = () => {
    row.push(field);
    if (row.some((value) => value.trim())) rows.push({ line: startLine, values: row.map((value) => value.trim()) });
    row = [];
    field = '';
  };
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (char === '\n') line += 1;
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && !field.trim()) { quoted = true; field = ''; }
    else if (char === delimiter) { row.push(field); field = ''; }
    else if (char === '\n') { endRow(); startLine = line; }
    else if (char !== '\r') field += char;
  }
  endRow();
  if (rows.length && isHeader(rows[0].values[0])) rows.shift();
  return rows.map(({ line: at, values }) => ({ line: at, email: values[0] || '', name: values[1] || '', role: values[2] || '' }));
}

const fail = (status, code, error) => ({ status, body: { code, error } });

const MESSAGES = {
  INVALID_EMAIL: 'Geçerli bir e-posta adresi yazın (Türkçe karakter olmadan).',
  INVALID_ROLE: 'Geçersiz rol.',
  EMAIL_IN_USE: 'Bu e-posta adresi kullanılamıyor.',
  DUPLICATE_ROW: 'Dosyada aynı adres birden fazla kez geçiyor.',
};

export function createUserAdmin({ withTenant, currentTenant, enabled = false }) {
  // withTenant hands out a pooled connection with the tenant already bound.
  const transaction = (fn) => withTenant(async (client) => {
    await client.query('begin');
    try {
      const result = await fn(client);
      await client.query(result?.status >= 400 ? 'rollback' : 'commit');
      return result;
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    }
  });

  // Who owns this institution's accounts: 'libedge', 'local', or 'off' when this
  // deployment has not turned local management on. Any LibEdge mark wins. Read through
  // to_jsonb so a database without the LibEdge columns (no 021) works.
  const managedBy = async (client) => {
    const { rows } = await client.query(
      `select to_jsonb(t) ->> 'libedge_kind' is not null
           or to_jsonb(t) ->> 'libedge_ref' is not null
           or exists (select 1 from users u
                       where u.tenant_id = t.id and to_jsonb(u) ->> 'libedge_user_id' is not null) as marked
         from tenants t where t.id = $1`, [currentTenant()]);
    if (rows[0]?.marked) return 'libedge';
    return enabled ? 'local' : 'off';
  };

  // Mutations run one at a time, across institutions too: an address must be unique in
  // the whole database, which no constraint enforces. Each runs only after the actor is
  // confirmed to still be an administrator.
  const asAdmin = (auth, fn) => transaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext('user-admin'))");
    const { rows } = await client.query(
      'select role from users where tenant_id = $1 and id = $2', [currentTenant(), auth.userId]);
    if (rows[0]?.role !== 'admin') return fail(403, 'FORBIDDEN', 'yetkiniz yok');
    const managed = await managedBy(client);
    if (managed === 'libedge') {
      return fail(409, 'LIBEDGE_MANAGED', "Bu kurumun kullanıcıları LibEdge'den yönetilir.");
    }
    if (managed === 'off') return fail(409, 'USER_ADMIN_OFF', 'Bu kurulumda kullanıcı yönetimi kapalı.');
    return fn(client);
  });

  const audit = (client, auth, action, userId, payload = {}) => client.query(
    `insert into audit_events (tenant_id, actor_id, action, object_type, object_id, payload)
     values ($1, $2, $3, 'user', $4, $5::jsonb)`,
    [currentTenant(), auth.userId, action, userId, JSON.stringify(payload)]);

  // Sign-in looks an address up across every institution (018) and takes the oldest,
  // so the same address in two places would lock the newer account out.
  const emailTaken = async (client, email) => {
    const here = await client.query(
      'select 1 from users where tenant_id = $1 and lower(email) = $2', [currentTenant(), email]);
    if (here.rowCount) return true;
    const { rows } = await client.query("select to_regprocedure('app.tenant_for_login(text)') is not null as present");
    if (!rows[0].present) return false;
    return Boolean((await client.query('select app.tenant_for_login($1) as id', [email])).rows[0].id);
  };

  const endSessions = async (client, userId) => {
    await client.query(
      'update users set session_version = session_version + 1 where tenant_id = $1 and id = $2',
      [currentTenant(), userId]);
    await client.query('delete from user_sessions where user_id = $1', [userId]);
  };

  const findUser = async (client, userId) => (await client.query(
    'select id, email, display_name, role from users where tenant_id = $1 and id = $2',
    [currentTenant(), userId])).rows[0];

  const insertUser = async (client, auth, account, password, passwordHash) => {
    const { rows } = await client.query(
      `insert into users (tenant_id, email, display_name, role, password_hash)
       values ($1, $2, $3, $4, $5) returning id`,
      [currentTenant(), account.email, account.name, account.role, passwordHash]);
    await audit(client, auth, 'user.create', rows[0].id, { role: account.role });
    return { id: rows[0].id, email: account.email, name: account.name, role: account.role, password };
  };

  const columns = `id, email, display_name, role, password_hash is not null as can_sign_in,
    array(select m.group_id from user_group_members m where m.user_id = users.id) as group_ids`;

  async function list(auth, search) {
    return withTenant(async (client) => {
      const q = String(search.get('q') || '').trim().slice(0, 120);
      const offset = Math.max(0, Number.parseInt(search.get('offset') || '0', 10) || 0);
      // % and _ typed by the user are text, not wildcards.
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      const where = 'tenant_id = $1 and ($2 = \'%%\' or email ilike $2 or display_name ilike $2)';
      const total = (await client.query(`select count(*)::int as n from users where ${where}`, [currentTenant(), like])).rows[0].n;
      const users = (await client.query(
        `select ${columns} from users where ${where} order by display_name, email limit ${PAGE_SIZE} offset $3`,
        [currentTenant(), like, offset])).rows;
      const managed = await managedBy(client);
      return {
        status: 200,
        body: { users, total, offset, pageSize: PAGE_SIZE, managed, canManage: auth.role === 'admin' && managed === 'local' },
      };
    });
  }

  async function one(auth, userId) {
    return withTenant(async (client) => {
      const user = (await client.query(
        `select ${columns} from users where tenant_id = $1 and id = $2`, [currentTenant(), userId])).rows[0];
      if (!user) return fail(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
      const managed = await managedBy(client);
      return { status: 200, body: { user, managed, canManage: auth.role === 'admin' && managed === 'local', self: user.id === auth.userId } };
    });
  }

  async function create(auth, body) {
    const account = normalizeAccount(body);
    if (account.error) return fail(400, account.error, MESSAGES[account.error]);
    const password = temporaryPassword();
    const passwordHash = await hashAsync(password);
    return asAdmin(auth, async (client) => {
      if (await emailTaken(client, account.email)) return fail(409, 'EMAIL_IN_USE', MESSAGES.EMAIL_IN_USE);
      return { status: 201, body: await insertUser(client, auth, account, password, passwordHash) };
    });
  }

  async function importCsv(auth, body) {
    const rows = parseCsv(body?.csv);
    if (!rows.length) return fail(400, 'EMPTY', 'Aktarılacak satır bulunamadı.');
    if (rows.length > IMPORT_LIMIT) return fail(400, 'TOO_MANY', `Bir seferde en fazla ${IMPORT_LIMIT} kullanıcı aktarılabilir.`);
    const skipped = [];
    const ready = [];
    const seen = new Set();
    for (const row of rows) {
      const account = normalizeAccount(row, { roles: IMPORT_ROLES });
      const code = account.error || (seen.has(account.email) ? 'DUPLICATE_ROW' : null);
      if (code) { skipped.push({ line: row.line, email: row.email, code, reason: MESSAGES[code] }); continue; }
      seen.add(account.email);
      const password = temporaryPassword();
      // One at a time: leaves the thread pool free for other requests.
      ready.push({ line: row.line, account, password, passwordHash: await hashAsync(password) });
    }
    return asAdmin(auth, async (client) => {
      const created = [];
      for (const { line, account, password, passwordHash } of ready) {
        if (await emailTaken(client, account.email)) {
          skipped.push({ line, email: account.email, code: 'EMAIL_IN_USE', reason: MESSAGES.EMAIL_IN_USE });
          continue;
        }
        created.push(await insertUser(client, auth, account, password, passwordHash));
      }
      skipped.sort((a, b) => a.line - b.line);
      return { status: 200, body: { created, skipped } };
    });
  }

  async function update(auth, userId, body) {
    return asAdmin(auth, async (client) => {
      const user = await findUser(client, userId);
      if (!user) return fail(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
      const name = body?.name === undefined ? user.display_name
        : String(body.name).replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!name) return fail(400, 'INVALID_NAME', 'Ad boş olamaz.');
      const role = body?.role === undefined ? user.role : String(body.role);
      if (!ROLES.includes(role)) return fail(400, 'INVALID_ROLE', MESSAGES.INVALID_ROLE);
      if (role !== user.role && userId === auth.userId) return fail(409, 'SELF', 'Kendi rolünüzü değiştiremezsiniz.');
      await client.query(
        'update users set display_name = $3, role = $4 where tenant_id = $1 and id = $2',
        [currentTenant(), userId, name, role]);
      if (role !== user.role) await endSessions(client, userId);
      await audit(client, auth, 'user.update', userId, { role, previousRole: user.role });
      return { status: 200, body: { id: userId, name, role } };
    });
  }

  async function resetPassword(auth, userId) {
    // Their own password is changed with the current one (/api/password).
    if (userId === auth.userId) return fail(409, 'SELF', 'Kendi parolanız için "Parola" seçeneğini kullanın.');
    const password = temporaryPassword();
    const passwordHash = await hashAsync(password);
    return asAdmin(auth, async (client) => {
      const user = await findUser(client, userId);
      if (!user) return fail(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
      await client.query(
        'update users set password_hash = $3 where tenant_id = $1 and id = $2',
        [currentTenant(), userId, passwordHash]);
      await endSessions(client, userId);
      await audit(client, auth, 'user.password_reset', userId);
      return { status: 200, body: { id: userId, email: user.email, password } };
    });
  }

  // Not a delete: notes, highlights and history stay. A password reset reopens it.
  async function disable(auth, userId) {
    if (userId === auth.userId) return fail(409, 'SELF', 'Kendi hesabınızı kapatamazsınız.');
    return asAdmin(auth, async (client) => {
      if (!await findUser(client, userId)) return fail(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
      await client.query(
        'update users set password_hash = null where tenant_id = $1 and id = $2', [currentTenant(), userId]);
      await endSessions(client, userId);
      await audit(client, auth, 'user.disable', userId);
      return { status: 200, body: { id: userId } };
    });
  }

  // Returns {status, body}.
  return async function userAdmin({ method, pathname, search, auth, readBody: read }) {
    let badBody = null;
    const readBody = async () => {
      try {
        return await read();
      } catch (error) {
        badBody = error.message === 'payload too large'
          ? fail(413, 'TOO_LARGE', 'Dosya çok büyük.')
          : fail(400, 'BAD_REQUEST', 'İstek okunamadı.');
        throw error;
      }
    };
    try {
      return await route({ method, pathname, search, auth, readBody });
    } catch (error) {
      if (badBody) return badBody;
      // Two requests can still race past the address check; the constraint decides.
      if (error.code === '23505') return fail(409, 'EMAIL_IN_USE', MESSAGES.EMAIL_IN_USE);
      throw error;
    }
  };

  async function route({ method, pathname, search, auth, readBody }) {
    const match = /^\/api\/admin\/users(?:\/([^/]+)(?:\/(password|disable))?)?$/.exec(pathname);
    if (!match) return fail(404, 'NOT_FOUND', 'not found');
    const [, segment, action] = match;
    const isAdmin = auth.role === 'admin';
    const canRead = isAdmin || auth.role === 'librarian';
    if (method === 'GET' ? !canRead : !isAdmin) return fail(403, 'FORBIDDEN', 'yetkiniz yok');

    if (!segment) {
      if (method === 'GET') return list(auth, search);
      if (method === 'POST') return create(auth, await readBody());
    } else if (segment === 'import' && !action) {
      if (method === 'POST') return importCsv(auth, await readBody());
    } else if (UUID.test(segment)) {
      const userId = segment.toLowerCase();
      if (!action && method === 'GET') return one(auth, userId);
      if (!action && method === 'PATCH') return update(auth, userId, await readBody());
      if (action === 'password' && method === 'POST') return resetPassword(auth, userId);
      if (action === 'disable' && method === 'POST') return disable(auth, userId);
    }
    return fail(404, 'NOT_FOUND', 'not found');
  }
}
