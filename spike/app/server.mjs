import { readOpsStatus } from './ops-status.mjs';
import { createLibraryApi } from './library-api.mjs';
import { createUserAdmin } from './user-admin.mjs';
import { sortBooks } from './public/library-model.mjs';
import { createStorage, serveStoredAsset } from './storage.mjs';
import { updateGlobalWork, writeGlobalCover } from './catalog-edit.mjs';
import { describeBookEdit, describeCollectionEdit } from './audit-changes.mjs';
import { addSharedCollectionWork, collectionIsShared, removeSharedCollectionWork } from './catalog-collections.mjs';
import { APP_CSP, appCsp } from './security-headers.mjs';
import { grantAllows, diagnoseAccess } from './public/access-rules.mjs';
import { assetVersionToken, versionShellAssets } from './asset-version.mjs';
import { LOGO_PATH, brandingFrom, institutionHtml, institutionManifest, readLogo } from './branding.mjs';
import { normalizeBookVariant } from './public/book-variants.mjs';
import { mutateAnnotation, memoryAnnotationMutations, purgeAnnotationReceipts } from './annotation-sync.mjs';
import { currentTenant, runWithTenant } from './tenant-context.mjs';
import { handleBridgeRequest } from './libedge-bridge-api.mjs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createHash, createHmac, randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import Busboy from 'busboy';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { indexAsset } from './indexer.mjs';
import { createDownloadService, startDownloadMaintenance } from './download-tickets.mjs';
import { watermarkDownload, inspectWatermarkable } from './social-watermark.mjs';
import { createAiSelection } from './ai-selection.mjs';
import { CEILINGS as AI_CEILINGS, createSettingsStore, validateSettings } from './ai-settings.mjs';
import { CEILINGS as TRANSLATION_CEILINGS, DEFAULTS as TRANSLATION_DEFAULTS, createTranslationSettingsStore, validateTranslationSettings } from './translation-settings.mjs';
import { createTranslationService } from './translation-service.mjs';
import { createLocalDocsSettings, normalizeLocalDocsSetting } from './local-docs-settings.mjs';
import {
  buildSnippet,
  catalogMatches,
  findSnippetAnchor,
  foldSearch,
  foldWords,
  normalizeSearch,
} from './public/search.mjs';
import { withBridgeAdmin } from './libedge-bridge-db.mjs';
import { REJECTION_MESSAGE, handleCallback, readCallbackForm, startUrl } from './sso/callback.mjs';
import { sessionCookieHeader, readSsoSession, sessionHoursFrom, signSsoSession,
  startSsoMaintenance } from './sso/session.mjs';
import {
  STATE_COOKIE,
  clearStateCookieHeader,
  newStateValue,
  stateCookieHeader,
} from './sso/state.mjs';
import { loadPublicKeys } from './sso/test-keys.mjs';

function chapterNumberFromHref(href) {
  const base = decodeURIComponent(String(href || '').split('/').pop() || '');
  const match = base.match(/chapter[\s_-]*(\d+)/i);
  return match ? Number(match[1]) : null;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOAD_DIR = path.join(PUBLIC_DIR, 'uploads');
const assetStorage = createStorage({ publicDir: PUBLIC_DIR });
if (assetStorage.driver === 'r2' && !process.env.DATABASE_URL) throw new Error('R2 requires database mode');
const OCR_DIR = path.join(PUBLIC_DIR, 'ocr');
const PORT = Number(process.env.PORT || 3000);
const TENANT_ID = process.env.DEMO_TENANT_ID || '11111111-1111-1111-1111-111111111111';

// The env tenant exists only to give session-less work a starting point
// (login, health, maintenance). It is NOT a fallback inside withTenant.
function requestTenant() {
  const tenantId = currentTenant();
  if (!tenantId) {
    throw new Error('no tenant bound to this request: wrap session-bound work in runWithTenant()');
  }
  return tenantId;
}
const USER_ID = process.env.DEMO_USER_ID || '22222222-2222-2222-2222-222222222222';
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-only-session-secret-change-me';
const SESSION_COOKIE = 'akademik_session';
const CSRF_COOKIE = 'akademik_csrf';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
const loginAttempts = new Map();
const demoSessions = new Map();
const DEMO_EMAIL = process.env.DEMO_EMAIL || 'reader@example.edu.tr';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'demo1234';
// BRAND_MODE unset = the LibEdge face, unchanged. 'institution' = branding.mjs.
function readBranding() {
  try {
    return brandingFrom(process.env);
  } catch (error) {
    console.error('[brand]', error.message);
    process.exit(1);
  }
}
const BRANDING = readBranding();
const BRAND_NAME = BRANDING.name;
const BRAND_TAGLINE = BRANDING.tagline;
// A logo is cosmetic: a bad or missing file is reported, and the library starts without it.
let brandLogo = null;
if (BRANDING.logoFile) {
  try {
    brandLogo = readLogo(BRANDING.logoFile);
  } catch (error) {
    console.error(`[brand] BRAND_LOGO_FILE not used: ${error.message}`);
  }
}
// No real release number as a fallback: an unset APP_VERSION must look obviously
// wrong (v0-dev) instead of silently reporting a plausible release (see docs/DEPLOY.md).
const APP_VERSION = process.env.APP_VERSION || '0-dev';
const BUILD_SHA = process.env.BUILD_SHA || '';
const BUILD_DATE = process.env.BUILD_DATE || '';
const ASSET_VERSION = assetVersionToken(BUILD_SHA, APP_VERSION);
const APP_ENV = process.env.APP_ENV || (process.env.NODE_ENV === 'production' ? 'production' : 'development');
// Prototype-only local switch. Production default remains off until the stored platform
// setting is enabled by an admin. Never enables local content in production by accident.
const LOCAL_DOCS_PROTOTYPE = process.env.LOCAL_DOCUMENTS_PROTOTYPE === '1' && APP_ENV !== 'production';
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || '';
function integerEnv(name, fallback, min, max) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}
const ANNOTATION_RECEIPT_RETENTION_DAYS = integerEnv('ANNOTATION_RECEIPT_RETENTION_DAYS', 90, 1, 3650);
const ANNOTATION_TOMBSTONE_RETENTION_DAYS = integerEnv('ANNOTATION_TOMBSTONE_RETENTION_DAYS', 365, ANNOTATION_RECEIPT_RETENTION_DAYS, 3650);
// Safe by default: per-title watermark=false never disables B2B download stamps.
const B2B_DOWNLOADS = process.env.SOCIAL_DRM_B2B !== 'false';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.epub': 'application/epub+zip',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

const demoBooks = [
  {
    id: '33333333-3333-3333-3333-333333333333',
    title: 'Demo PDF — Dummy PDF file',
    subtitle: 'One-page English test document',
    language: 'en',
    abstract:
      'One-page English PDF used to verify reader, search, download and accessibility flows.',
    subjects: ['Demo', 'Platform testing'],
    publisher: 'Academic Platform test fixture',
    publication_year: null,
    asset_id: '55555555-5555-5555-5555-555555555555',
    storage_key: 'seed/sample.pdf',
    page_count: 1,
  },
];

const demoAnnotations = [];
const mutateDemoAnnotation = memoryAnnotationMutations(demoAnnotations);
// Demo mode holds its fixtures in memory, so it must carry the same grant
// db/seed.sql gives the demo tenant. It used to be an empty array, and that
// went unnoticed only because grantAllows() returned true on an empty list -
// in demo mode every book was readable by everyone. With the decision
// fail-closed, an empty list means "no access", so the fixture has to exist.
// Any demo user inherits it through subject_type 'tenant'.
const demoGrants = [{
  id: '77777777-7777-7777-7777-777777777777',
  tenant_id: TENANT_ID,
  subject_type: 'tenant',
  subject_id: TENANT_ID,
  scope_type: 'all',
  scope_id: null,
  scope_key: null,
  source: 'trial',
  status: 'active',
}];
const demoGrantAudit = [];
const demoGroups = [];
const demoGroupMembers = [];
const demoCollections = [{ id: 'demo-collection', tenant_id: TENANT_ID, title: 'Demo koleksiyonu', slug: 'demo-koleksiyonu', visibility: 'tenant', description: null, created_at: new Date().toISOString() }];
const demoCollectionItems = [{ collection_id: 'demo-collection', work_id: demoBooks[0].id, tenant_id: TENANT_ID, position: 0 }];
const demoUsage = [];
const demoProgress = new Map();
const demoHashes = new Set();

let pool = null;
if (process.env.DATABASE_URL) {
  try {
    const pg = await import('pg');
    pool = new pg.default.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
    console.log('[db] PostgreSQL pool created');
  } catch (error) {
    console.warn('[db] pg unavailable, falling back to demo mode:', error.message);
  }
} else {
  console.log('[db] DATABASE_URL not set, demo mode');
}

// The LibEdge bridge's catalog half runs as a different role (`akademik_catalog`, 022),
// so it cannot share the app pool: the role is the authorisation, and a pool is bound
// to one role by its connection string. Leaving DATABASE_CATALOG_URL unset is a valid
// state - the bridge simply answers 503 on the catalog path - which is why this is not
// fatal and why it is logged at startup either way. A wrong URL here is not detected
// here; the first catalog request that cannot connect reports it.
let catalogPool = null;
if (process.env.DATABASE_CATALOG_URL) {
  try {
    const pg = await import('pg');
    catalogPool = new pg.default.Pool({ connectionString: process.env.DATABASE_CATALOG_URL, max: 3 });
    console.log('[db] catalog pool created');
  } catch (error) {
    console.warn('[db] catalog pool unavailable, catalog endpoints will answer 503:', error.message);
  }
} else {
  console.log('[db] DATABASE_CATALOG_URL not set, the bridge catalog path will answer 503');
}

async function withTenant(fn) {
  const tenantId = requestTenant();
  const client = await pool.connect();
  try {
    await client.query("select set_config('app.tenant_id', $1, false)", [tenantId]);
    return await fn(client);
  } finally {
    client.release();
  }
}

// One transaction, one bound tenant (contract 2.3: steps 5-11 are atomic). This is the
// shape withBridgeTenant has, on the app pool instead of the bridge pool: the tenant is
// bound inside the transaction and the transaction is what the advisory lock of 2.6 lives
// for. withTenant above cannot be used for that - it releases the connection after the
// statement, which would drop `pg_advisory_xact_lock` (an xact lock, held to commit) at the
// first await, and would commit the jti insert before the user and session rows existed.
//
// The bind is transaction-local. A plain `set_config(..., false)` would survive the commit
// and leak the tenant to whichever request reused the connection - 024/025 are the record
// of exactly that trap - so this uses `true` and does not need to reset anything.
async function withSsoSession(tenantId, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('app.tenant_id', $1, true)", [String(tenantId)]);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// One transaction, one bound tenant, for a write that must not survive a failed
// companion write (the collection mutations below write the row and its audit line
// together: an audit insert that fails has to take the mutation with it, otherwise the
// trail claims nothing happened while the row is there).
//
// Same shape as withSsoSession: begin first, then bind the tenant with
// `set_config(..., true)`. The `true` matters - a session-level bind
// (`set_config(..., false)`, the one withTenant uses) would outlive the commit and leak
// the tenant of this request to whichever request picks the connection up next; see the
// comment on withSsoSession and migrations 024/025. withTenantSearch still binds at
// session level while also opening a transaction; that is an open item (the pg_trgm
// threshold only needs the transaction), and it is deliberately not changed here.
async function withTenantTx(fn) {
  const tenantId = requestTenant();
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await fn(client, tenantId);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// Search needs a transaction so pg_trgm's word-similarity threshold stays local.
async function withTenantSearch(fn) {
  const tenantId = requestTenant();
  const client = await pool.connect();
  try {
    await client.query("select set_config('app.tenant_id', $1, false)", [tenantId]);
    await client.query('begin');
    await client.query("select set_config('pg_trgm.word_similarity_threshold', '0.35', true)");
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function canManage(role) {
  return role === 'admin' || role === 'librarian' || role === 'publisher';
}

function canManageAccess(role) {
  return role === 'admin' || role === 'librarian';
}

function canEditBook(auth, book) {
  if (!book || !auth) return false;
  if (auth.role === 'admin' || auth.role === 'librarian') return true;
  return auth.role === 'publisher' && book.metadata?.uploaded_by === auth.userId;
}

function parseAuthors(value) {
  const items = Array.isArray(value) ? value : String(value || '').split(';');  return items.map((item) => {
    if (item && typeof item === 'object') {
      return {
        family: String(item.family || item.last || '').trim(),
        given: String(item.given || item.first || '').trim(),
      };
    }
    const text = String(item || '').trim();
    if (!text) return null;
    if (text.includes(',')) {
      const [family, ...given] = text.split(',');
      return { family: family.trim(), given: given.join(',').trim() };
    }
    const parts = text.split(/\s+/);
    return { family: parts.pop(), given: parts.join(' ') };
  }).filter((author) => author && author.family);
}

function parseCookies(header) {
  const cookies = {};
  String(header || '').split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index < 0) return;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  });
  return cookies;
}

// Who this request is from, for the login limiter, the SSO limiter and the `ip` column of
// user_sessions. One identity, three consumers: they must agree, or a client can be counted
// against one address and recorded under another.
//
// Only two sources are trusted, and neither is a header a client can choose freely:
//
//  1. `cf-connecting-ip`. The app listens on 0.0.0.0 inside a container published to
//     127.0.0.1:3001, and the only thing in front of it is the Cloudflare Tunnel
//     (docs/DEPLOY.md "Varyant 2", docs/TODO.md "Altyapı", contract §7.1), which *sets* this
//     header - a request arriving from the internet cannot, and Cloudflare replaces whatever
//     the client sent. It must be a single, well-formed address. Anything else (a list, a
//     hostname, "1.2.3.4:443", empty) is not something the tunnel wrote, so it is ignored
//     rather than used as key material: a client that could choose its key would be choosing
//     its own bucket again.
//  2. The connection's own address, when the header is absent or unusable. That is the tunnel
//     container in a deployment (and the Docker bridge gateway when the port is forwarded), so
//     it preserves the old single-bucket behaviour instead of inventing a new one.
//
// X-Forwarded-For is deliberately NOT read, not even as a fallback. The client writes it, so
// keying on it let anyone send a fresh value per request and never meet LOGIN_MAX_ATTEMPTS or
// the SSO start/failure budgets, and let anyone send a victim's address and have that address
// locked out.
// There is also deliberately no "trust the header only when the connection is loopback" rule:
// behind Docker's port forwarding req.socket.remoteAddress is the bridge gateway rather than
// 127.0.0.1, so that rule would discard the header in production and put every reader in one
// bucket - a lockout for everyone, which is worse than the bug it would fix.
const TRUSTED_CLIENT_IP_HEADER = 'cf-connecting-ip';

function clientIp(req) {
  const forwarded = req.headers[TRUSTED_CLIENT_IP_HEADER];
  // A repeated header arrives as an array; either way there must be exactly one value, and it
  // must parse as an address. isIP() rejects "1.2.3.4:443", hostnames, and "a, b" alike.
  const candidate = typeof forwarded === 'string' ? forwarded.trim() : '';
  if (candidate && net.isIP(candidate) !== 0) return candidate;
  const socketAddress = req.socket?.remoteAddress;
  return String(socketAddress || 'unknown').trim();
}

function isSecureRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
}

function loginRateStatus(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry) return 0;
  if (entry.reset <= now) {
    loginAttempts.delete(ip);
    return 0;
  }
  return entry.count >= LOGIN_MAX_ATTEMPTS ? Math.ceil((entry.reset - now) / 1000) : 0;
}

function recordLoginFailure(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.reset <= now) {
    loginAttempts.set(ip, { count: 1, reset: now + LOGIN_WINDOW });
    return;
  }
  entry.count += 1;
  if (entry.count >= LOGIN_MAX_ATTEMPTS) entry.reset = now + LOGIN_WINDOW;
}

function clearLoginFailures(ip) {
  loginAttempts.delete(ip);
}

function requireCsrf(req, auth) {
  const header = req.headers['x-csrf-token'];
  const cookie = parseCookies(req.headers.cookie)[CSRF_COOKIE];
  return Boolean(auth.csrf && header && cookie && header === auth.csrf && cookie === auth.csrf);
}

function signSession(user) {
  const payload = {
    sub: user.id,
    tenant: user.tenant_id || TENANT_ID,
    email: user.email,
    name: user.display_name || user.email,
    role: user.role || 'reader',
    ver: Number(user.session_version || 0),
    sid: user.session_id,
    csrf: user.csrf,
    exp: Date.now() + SESSION_TTL,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function readSession(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;
  const expected = createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  if (signature.length !== expected.length
    || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.sub || !payload.exp || payload.exp < Date.now()) return null;
    return {
      userId: payload.sub,
      tenantId: payload.tenant,
      email: payload.email,
      displayName: payload.name,
      role: payload.role,
      sessionVersion: Number(payload.ver || 0),
      sessionId: payload.sid,
      csrf: payload.csrf,
      // An SSO cookie carries a flag; the password path's cookies do not, so an older
      // cookie keeps working unchanged. `tenantId` is already above.
      sso: payload.sso === true,
    };
  } catch {
    return null;
  }
}

function setSessionCookie(res, user, secure = false) {
  const maxAge = Math.floor(SESSION_TTL / 1000);
  const secureFlag = secure ? ' Secure;' : '';
  const session = encodeURIComponent(signSession(user));
  res.setHeader('set-cookie', [
    `${SESSION_COOKIE}=${session}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge};${secureFlag}`,
    `${CSRF_COOKIE}=${encodeURIComponent(user.csrf)}; SameSite=Lax; Path=/; Max-Age=${maxAge};${secureFlag}`,
  ]);
}

function clearSessionCookie(res, secure = false) {
  const secureFlag = secure ? ' Secure;' : '';
  res.setHeader('set-cookie', [
    // One attribute set for both session kinds: an SSO cookie is cleared by the same
    // header as a password one, because the name and path are the same. A cookie is only
    // removed when the attributes match what set it; HttpOnly and SameSite=Lax are on both
    // sides, and `Secure` only appears when the request was secure - which is when it was
    // set as well.
    `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0;${secureFlag}`,
    `${CSRF_COOKIE}=; SameSite=Lax; Path=/; Max-Age=0;${secureFlag}`,
  ]);
}

function scryptAsync(password, salt, length) {
  return new Promise((resolve, reject) => {
    scrypt(String(password), salt, length, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

async function verifyPassword(password, stored) {
  if (!stored) return false;
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  const candidate = await scryptAsync(password, salt, expected.length);
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

function sessionLimitError(max, code = 'SESSION_LIMIT') {
  const error = new Error(code === 'TENANT_SEAT_LIMIT' ? 'tenant seat limit reached' : 'session limit reached');
  error.code = code;
  error.limit = max;
  return error;
}

async function createSession(user, req) {
  const max = Number(user.max_sessions || 3);
  const id = randomUUID();
  if (!pool) {
    const sessions = demoSessions.get(user.id) || [];
    if (sessions.length >= max) throw sessionLimitError(max);
    sessions.push(id);
    demoSessions.set(user.id, sessions);
    return id;
  }
  // A session belongs to the tenant the user was found in, not the env tenant.
  return runWithTenant(user.tenant_id || TENANT_ID, () => withTenant(async (client) => {
    await client.query('begin');
    try {
      // Serialize login seat checks for the whole tenant, then for the user.
      // Different users could otherwise pass the tenant count concurrently.
      await client.query('select pg_advisory_xact_lock(hashtext($1::text))', [`tenant:${user.tenant_id || TENANT_ID}`]);
      await client.query('select pg_advisory_xact_lock(hashtext($1::text))', [user.id]);
      await client.query(
        "delete from user_sessions where user_id = $1 and last_seen_at < now() - interval '7 days'",
        [user.id],
      );
      const { rows } = await client.query(
        `select count(*)::int as count
           from user_sessions
          where user_id = $1
            and last_seen_at >= now() - interval '2 hours'`,
        [user.id],
      );
      if (rows[0].count >= max) throw sessionLimitError(max);
      const { rows: grantRows } = await client.query(
        `select seat_limit
           from grants
          where tenant_id = $1
            and status = 'active'
            and valid_from <= now()
            and (valid_to is null or valid_to > now())
            and ((subject_type = 'tenant' and subject_id = $1)
              or (subject_type = 'user' and subject_id = $2)
              or (subject_type = 'group' and subject_id in (
                select group_id from user_group_members where user_id = $2
              )))`,
        [user.tenant_id || TENANT_ID, user.id],
      );
      const seatLimit = tenantSeatLimit(grantRows);
      if (seatLimit) {
        const { rows: tenantRows } = await client.query(
          `select count(*)::int as count
             from user_sessions
            where tenant_id = $1
              and last_seen_at >= now() - interval '2 hours'`,
          [user.tenant_id || TENANT_ID],
        );
        if (tenantRows[0].count >= seatLimit) throw sessionLimitError(seatLimit, 'TENANT_SEAT_LIMIT');
      }
      await client.query(
        `insert into user_sessions (id, user_id, tenant_id, ip, user_agent)
         values ($1, $2, $3, $4, $5)`,
        [id, user.id, user.tenant_id || TENANT_ID, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 300)],
      );
      await client.query('commit');
      return id;
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    }
  }));
}

async function deleteSession(sessionId, userId) {
  if (!sessionId) return;
  if (!pool) {
    const sessions = demoSessions.get(userId) || [];
    demoSessions.set(userId, sessions.filter((id) => id !== sessionId));
    return;
  }
  await withTenant(async (client) => {
    await client.query(
      'delete from user_sessions where id = $1 and user_id = $2',
      [sessionId, userId],
    );
  });
}

async function deleteAllSessions(userId) {
  if (!pool) {
    demoSessions.delete(userId);
    return;
  }
  await withTenant(async (client) => {
    await client.query('delete from user_sessions where user_id = $1', [userId]);
  });
}

async function sessionIsValid(auth) {
  if (!auth.sessionId) return false;
  if (!pool) return (demoSessions.get(auth.userId) || []).includes(auth.sessionId);
  // An SSO session lives in libedge_sessions and is read through its tenant binding (see
  // sso/session.mjs): the row, not the cookie, decides whether it is still alive. The
  // password path keeps using user_sessions below.
  if (auth.sso) return await ssoSessionIsValid(auth);
  try {
    return await withTenant(async (client) => {
      const { rows } = await client.query(
        `select u.session_version, s.id
           from users u
           join user_sessions s on s.id = $2 and s.user_id = u.id
          where u.id = $1
          limit 1`,
        [auth.userId, auth.sessionId],
      );
      if (!rows[0] || Number(rows[0].session_version) !== auth.sessionVersion) return false;
      await client.query(
        'update user_sessions set last_seen_at = now() where id = $1',
        [auth.sessionId],
      );
      return true;
    });
  } catch (error) {
    console.warn('[auth] session check failed:', error.message);
    return false;
  }
}

// The SSO half of sessionIsValid. The cookie is already verified (HMAC) and carries the
// tenant; the row is then read through that binding, so a session id from another tenant
// returns zero rows rather than existing. `readSsoSession` never binds a tenant it was not
// given, and the binding is not taken from the session id - see the comment there.
//
// The `ver` comparison against users.session_version is repeated on this path too: an
// admin's "sign out everywhere" bumps the column, and an SSO session must respect it just
// as a password session does.
async function ssoSessionIsValid(auth) {
  try {
    // The password path's binding helper needs app.tenant_id in the async context, so the
    // tenant from the signed cookie is installed with runWithTenant first. The tenant is
    // never derived from the session id: it comes from the HMAC-verified payload, and a
    // cookie naming the wrong tenant simply reads zero rows under RLS.
    return await runWithTenant(auth.tenantId, async () => {
      const row = await readSsoSession({ sid: auth.sessionId, tenant: auth.tenantId }, {
        withTenant: (_tenantId, fn) => withTenant(fn),
      });
      if (!row) return false;
      // The row's user has to be the cookie's user, and still active, and still at the
      // same session_version - the same three facts the password path checks.
      if (row.userId !== auth.userId) return false;
      return await withTenant(async (client) => {
        const { rows } = await client.query(
          'select session_version from users where id = $1', [auth.userId]);
        if (!rows[0]) return false;
        return Number(rows[0].session_version) === auth.sessionVersion;
      });
    });
  } catch (error) {
    // Same policy as the password path: a session check that cannot run is a rejection,
    // not an exception, because the caller is a browser that cannot do anything with a 500.
    console.warn('[auth] sso session check failed:', error.message);
    return false;
  }
}

// Resolves a login email to its tenant without exposing other tenants' rows to
// the app role. SECURITY DEFINER runs with the rights of the owner (a
// superuser in the dev container, the table owner on EC2), so it can see across
// RLS - which is why it takes one email and returns one uuid, nothing else.
// It is the narrowest thing that lets login work before a tenant is known.
async function tenantForLogin(email) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query('select app.tenant_for_login($1) as tenant_id', [email]);
    return rows[0]?.tenant_id || null;
  } catch (error) {
    // Before 018 is applied the function does not exist (42883), and on a database that never had
    // it the "app" schema does not exist either (3F000). Falling back to the env tenant keeps
    // single-tenant deployments working and is no worse than the previous behaviour.
    if (error.code === '42883' || error.code === '3F000') {
      console.warn('[auth] app.tenant_for_login missing; falling back to DEMO_TENANT_ID');
      return TENANT_ID;
    }
    throw error;
  } finally {
    client.release();
  }
}

async function loginUser(emailValue, passwordValue) {
  const email = String(emailValue || '').trim().toLocaleLowerCase('tr');
  const password = String(passwordValue || '');
  if (!email || !password) return null;

  if (!pool) {
    const isLibrarian = email === 'librarian@example.edu.tr';
    if (password === DEMO_PASSWORD && (email === DEMO_EMAIL || isLibrarian)) {
      return {
        id: isLibrarian ? '44444444-4444-4444-4444-444444444444' : USER_ID,
        tenant_id: TENANT_ID,
        email,
        display_name: isLibrarian ? 'Demo Kütüphaneci' : 'Demo Okuyucu',
        role: isLibrarian ? 'librarian' : 'reader',
        session_version: 0,
        max_sessions: 3,
      };
    }
    return null;
  }

  // Password derivation must not occupy a scarce database connection.
  // Login is the one place the tenant cannot come from a session. `users` is
  // under RLS, so an app-role query cannot see another tenant's rows - but
  // guessing tenants in a loop would be worse. The email is resolved to its
  // tenant by a function that runs with elevated rights and returns one row,
  // then the ordinary RLS-scoped read runs inside that tenant. A miss and a
  // bad password stay indistinguishable to the caller.
  const tenantId = await tenantForLogin(email);
  if (!tenantId) {
    // Still hash something, so a missing account does not answer faster than a
    // wrong password for an existing one. Same 64-byte length as a real
    // scrypt hash, otherwise the timings differ by an order of magnitude.
    await verifyPassword(password, `scrypt$${randomBytes(16).toString('hex')}$${'0'.repeat(128)}`);
    return null;
  }
  const row = await runWithTenant(tenantId, () => withTenant(async (client) => {
    const { rows } = await client.query(
      `select id, tenant_id, email, display_name, role, password_hash, session_version, max_sessions
         from users
        where tenant_id = $1 and lower(email) = lower($2)
        limit 1`,
      [tenantId, email],
    );
    return rows[0] || null;
  }));
  if (!row || !await verifyPassword(password, row.password_hash)) return null;
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    email: row.email,
    display_name: row.display_name,
    role: row.role,
    session_version: row.session_version,
    max_sessions: row.max_sessions,
  };
}


function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

async function changePassword(userId, currentPassword, newPassword) {
  if (String(newPassword || '').length < 8) throw new Error('password too short');
  if (!pool) {
    if (String(currentPassword || '') !== DEMO_PASSWORD) return false;
    demoSessions.delete(userId);
    return true;
  }
  return withTenant(async (client) => {
    const { rows } = await client.query(
      'select password_hash from users where id = $1 limit 1',
      [userId],
    );
    if (!rows[0] || !await verifyPassword(currentPassword, rows[0].password_hash)) return false;
    await client.query(
      'update users set password_hash = $1, session_version = session_version + 1 where id = $2',
      [hashPassword(newPassword), userId],
    );
    await client.query('delete from user_sessions where user_id = $1', [userId]);
    return true;
  });
}

async function revokeAllSessions(userId) {
  if (!pool) {
    demoSessions.delete(userId);
    return true;
  }
  return withTenant(async (client) => {
    await client.query(
      'update users set session_version = session_version + 1 where id = $1',
      [userId],
    );
    await client.query('delete from user_sessions where user_id = $1', [userId]);
    return true;
  });
}

function normalizeTags(value) {
  const items = Array.isArray(value) ? value : String(value || '').split(/[;,]/);
  return [...new Set(items.map((item) => String(item || '').trim()).filter(Boolean))].slice(0, 20);
}

function asBool(value, fallback = true) {
  if (value === undefined) return fallback;
  return value !== false && value !== 'false' && value !== 0 && value !== '0';
}

async function readJson(req, limit = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('payload too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function deleteUploadedBook(id) {
  if (!pool) {
    const index = demoBooks.findIndex((book) => book.id === id);
    if (index < 0) return { status: 'not_found', keys: [] };
    const [book] = demoBooks.splice(index, 1);
    if (book.sha256) demoHashes.delete(book.sha256);
    return { status: 'ok', keys: [book.storage_key] };
  }
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select a.storage_key, a.source_system
         from works w
         join editions e on e.work_id = w.id
         join assets a on a.edition_id = e.id
        where w.id = $1
        limit 50`,
      [id],
    );
    if (!rows.length) return { status: 'not_found', keys: [] };
    if (rows.some((row) => !['upload', 'ingest'].includes(row.source_system))) {
      return { status: 'not_uploaded', keys: [] };
    }
    await client.query('delete from works where id = $1', [id]);
    return { status: 'ok', keys: rows.map((row) => row.storage_key).filter(Boolean) };
  });
}

// Fail-closed: no grant, no access.
//
// This returned true for an empty grant list, so any user whose grants failed
// to match saw the whole catalogue. It hid a real defect in production - the
// single grants row names subject_id 11111111-... while the catalogue is under
// 5799f2a5-..., so it matches nobody, and the admin saw 13 works only because
// this returned true. Access that cannot be decided must be denied.
// (the rules live in access-rules.mjs, shared with the bridge's access diagnosis)
async function activeGrants(auth, dbClient = null) {
  if (!auth) return [];
  // The tenant a user's grants belong to is the tenant they signed in to, not
  // the one this process was started with.
  const tenantId = auth.tenantId || requestTenant();
  if (!pool) {
    return demoGrants.filter((grant) => grant.status === 'active'
      && grant.tenant_id === tenantId
      && ((grant.subject_type === 'tenant' && grant.subject_id === tenantId)
        || (grant.subject_type === 'user' && grant.subject_id === auth.userId)
        || (grant.subject_type === 'group'
          && demoGroupMembers.some((member) => member.group_id === grant.subject_id && member.user_id === auth.userId))));
  }
  try {
    const grantClock = dbClient ? 'clock_timestamp()' : 'now()';
    const load = async (client) => {
      const { rows } = await client.query(
        `select id, subject_type, subject_id, scope_type, scope_id, scope_key, seat_limit
           from grants
          where tenant_id = $1
            and status = 'active'
            and valid_from <= ${grantClock}
            and (valid_to is null or valid_to > ${grantClock})
            and ((subject_type = 'tenant' and subject_id = $1)
              or (subject_type = 'user' and subject_id = $2)
              or (subject_type = 'group' and subject_id in (
                select group_id from user_group_members where user_id = $2
              )))`,
        [tenantId, auth.userId || null],
      );
      return rows;
    };
    return dbClient ? await load(dbClient) : await withTenant(load);
  } catch (error) {
    console.warn('[grants] lookup failed:', error.message);
    throw new Error('grant lookup failed');
  }
}

async function listGrants() {
  if (!pool) return demoGrants;
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select g.id, g.subject_type, g.subject_id, g.scope_type, g.scope_id, g.scope_key,
              g.seat_limit, g.source, g.status, g.valid_from, g.valid_to, g.created_at,
              coalesce(u.email, ug.name) as subject_email
         from grants g
         left join users u on g.subject_type = 'user' and u.id = g.subject_id
         left join user_groups ug on g.subject_type = 'group' and ug.id = g.subject_id
        where g.tenant_id = $1
        order by g.created_at desc`,
      [requestTenant()],
    );
    return rows;
  });
}

async function logUsage(action, book, auth) {
  if (!book?.asset_id) return;
  const event = {
    action,
    asset_id: book.asset_id,
    user_id: auth?.userId || null,
    occurred_at: new Date().toISOString(),
  };
  if (!pool) {
    demoUsage.push(event);
    return;
  }
  try {
    await withTenant(async (client) => {
      await client.query(
        `insert into audit_events (tenant_id, actor_id, action, object_type, object_id, payload)
         values ($1, $2, $3, 'asset', $4, $5::jsonb)`,
        [requestTenant(), auth?.userId || null, action, book.asset_id, JSON.stringify({ book_id: book.id })],
      );
    });
  } catch (error) {
    console.warn('usage log failed', error.message);
  }
}

async function logGrantAudit(client, auth, grantId, action, detail) {
  if (!pool) {
    demoGrantAudit.unshift({
      id: randomUUID(), grant_id: grantId, action, actor_user_id: auth?.userId || null,
      detail, created_at: new Date().toISOString(),
    });
    return;
  }
  await client.query(
    `insert into grant_audit (tenant_id, grant_id, action, actor_user_id, detail)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [requestTenant(), grantId, action, auth?.userId || null, JSON.stringify(detail || {})],
  );
}

async function listCollections() {
  if (!pool) return demoCollections.map((collection) => ({
    id: collection.id, title: collection.title,
    item_count: demoCollectionItems.filter((item) => item.collection_id === collection.id).length,
  }));
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select c.id, c.title, count(ci.work_id)::int as item_count
         from collections c
         left join collection_items ci on ci.collection_id = c.id
        where c.tenant_id = $1
          and c.archived_at is null
        group by c.id, c.title
        order by c.title`,
      [requestTenant()],
    );
    return rows;
  });
}

// Read-only admin workspace. It deliberately does not write catalogue rows: the app
// role has SELECT on collections/collection_items but not INSERT/DELETE, so collection
// mutations remain a separate schema/role decision.
async function adminWorkspace() {
  const tenantId = requestTenant();
  if (!pool) {
    const demoUser = { id: USER_ID, email: 'reader@example.edu.tr', display_name: 'Demo Okuyucu', role: 'reader' };
    return {
      tenant: { id: tenantId, name: 'Demo kurum', status: 'active' },
      collections: demoCollections.map((collection) => ({
        id: collection.id, title: collection.title, visibility: collection.visibility,
        item_count: demoCollectionItems.filter((item) => item.collection_id === collection.id).length,
      })),
      // One entry per work; a work with a second file (added in the panel) lists both under `assets`.
      works: [...new Map(demoBooks.map((book) => [book.id, book])).values()].map((book) => ({
        id: book.id, title: book.title, subtitle: book.subtitle || null,
        content_type: book.content_type || 'monograph',
        language: book.language, publisher: book.publisher,
        subjects: book.subjects || [],
        collection_ids: demoCollectionItems.filter((item) => item.work_id === book.id).map((item) => item.collection_id),
        assets: demoBooks.filter((variant) => variant.id === book.id).map((variant) => ({
          id: variant.asset_id, format: variant.format || 'pdf', storage_key: variant.storage_key, access_status: 'open',
          allow_copy: variant.allow_copy !== false, allow_download: variant.allow_download !== false,
          allow_print: variant.allow_print !== false, watermark: variant.watermark !== false,
        })),
      })),
      users: [{ ...demoUser, group_ids: [] }],
      groups: demoGroups.map((group) => ({
        id: group.id, name: group.name,
        member_count: demoGroupMembers.filter((member) => member.group_id === group.id).length,
      })),
    };
  }
  return withTenant(async (client) => {
    const works = (await client.query(
      `select w.id as work_id, w.title, w.subtitle, w.language, w.subjects, w.content_type,
              (w.tenant_id is null) as shared,
              e.publisher, e.publication_year,
              a.id as asset_id, a.format, a.storage_key, a.access_status, a.page_count,
              a.allow_copy, a.allow_download, a.allow_print, a.watermark,
              coalesce((select array_agg(distinct ci.collection_id::text)
                          from collection_items ci where ci.work_id = w.id), '{}') as collection_ids
         from works w
         left join editions e on e.work_id = w.id
         left join assets a on a.edition_id = e.id
        where (w.tenant_id is null or w.tenant_id = $1)
          and w.withdrawn_at is null
        order by w.title, e.created_at, a.format`,
      [tenantId],
    )).rows;
    const grouped = new Map();
    for (const row of works) {
      if (!grouped.has(row.work_id)) {
        grouped.set(row.work_id, {
          id: row.work_id, title: row.title, subtitle: row.subtitle, language: row.language,
          content_type: row.content_type, shared: row.shared === true,
          publisher: row.publisher, publication_year: row.publication_year,
          subjects: row.subjects || [], collection_ids: row.collection_ids || [], assets: [],
        });
      }
      if (row.asset_id) {
        grouped.get(row.work_id).assets.push({
          id: row.asset_id, format: row.format, storage_key: row.storage_key,
          access_status: row.access_status, page_count: row.page_count,
          allow_copy: row.allow_copy, allow_download: row.allow_download,
          allow_print: row.allow_print, watermark: row.watermark,
        });
      }
    }
    const collections = (await client.query(
      `select c.id, c.title, c.visibility, c.archived_at, (c.tenant_id is null) as shared,
              count(ci.work_id)::int as item_count
         from collections c
         left join collection_items ci on ci.collection_id = c.id
        where c.tenant_id = $1 or c.tenant_id is null
        group by c.id, c.title, c.visibility, c.archived_at, c.tenant_id
        order by c.title`,
      [tenantId],
    )).rows;
    const users = (await client.query(
      `select id, email, display_name, role
         from users where tenant_id = $1 order by display_name, email limit 200`,
      [tenantId],
    )).rows;
    const groups = (await client.query(
      `select g.id, g.name, count(m.user_id)::int as member_count
         from user_groups g
         left join user_group_members m on m.group_id = g.id
        where g.tenant_id = $1
        group by g.id, g.name
        order by g.name`,
      [tenantId],
    )).rows;
    const memberships = (await client.query(
      `select m.user_id, m.group_id
         from user_group_members m
         join user_groups g on g.id = m.group_id
        where g.tenant_id = $1`,
      [tenantId],
    )).rows;
    const groupIds = new Map();
    for (const member of memberships) {
      const key = String(member.user_id);
      if (!groupIds.has(key)) groupIds.set(key, []);
      groupIds.get(key).push(String(member.group_id));
    }
    // The tenant name is part of the panel's scope line: an administrator must be able to
    // see which institution they are acting for without guessing from the URL.
    const tenant = (await client.query('select id, name, status from tenants where id = $1', [tenantId])).rows[0];
    return {
      tenant: tenant || { id: tenantId, name: '', status: 'active' },
      collections,
      works: [...grouped.values()],
      users: users.map((user) => ({ ...user, group_ids: groupIds.get(String(user.id)) || [] })),
      groups,
    };
  });
}

// Read-only tenant activity feed. Rows come from audit_events, which RLS already scopes to the
// signed-in tenant; the explicit tenant_id filter keeps that true even if a policy is relaxed.
// `work` events are collected from three places: catalogue edits (object_type work), asset
// reads/downloads (object_type asset) and collection membership changes (payload.work_id).
// Pagination is keyset-based on (created_at, id), so equal timestamps cannot skip or repeat.
function activityCursor(row) {
  if (!row) return null;
  return Buffer.from(JSON.stringify([new Date(row.created_at).toISOString(), String(row.id)]), 'utf8').toString('base64url');
}
function parseActivityCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const at = new Date(parsed[0]);
    if (Number.isNaN(at.getTime()) || !/^\d+$/.test(String(parsed[1]))) return null;
    return { at, id: String(parsed[1]) };
  } catch { return null; }
}

// The file-check button: a small per-person budget, so it cannot be used to hammer the storage.
const ASSET_CHECK_LIMIT = { max: 30, window: 60 * 1000 };
const assetCheckAttempts = new Map();
function assetCheckBudget(who) {
  const now = Date.now();
  const key = String(who || 'anonymous');
  const entry = assetCheckAttempts.get(key);
  if (!entry || entry.reset <= now) {
    if (assetCheckAttempts.size > 1000) for (const [k, v] of assetCheckAttempts) if (v.reset <= now) assetCheckAttempts.delete(k);
    assetCheckAttempts.set(key, { count: 1, reset: now + ASSET_CHECK_LIMIT.window });
    return 0;
  }
  if (entry.count >= ASSET_CHECK_LIMIT.max) return Math.ceil((entry.reset - now) / 1000);
  entry.count += 1;
  return 0;
}

// status: 'ok' (file found), 'missing' (record exists, file does not), 'unreadable' (the storage did not answer).
// null when the asset is not visible to this tenant.
async function checkAssetFile(assetId) {
  let key = null;
  if (!pool) {
    key = findBook(assetId)?.storage_key || null;
    if (!findBook(assetId)) return null;
  } else {
    const found = await withTenant(async (client) => {
      const { rows } = await client.query(
        `select a.storage_key
           from assets a
           join editions e on e.id = a.edition_id
           join works w on w.id = e.work_id
          where a.id = $1 and (w.tenant_id is null or w.tenant_id = $2)
          limit 1`,
        [assetId, requestTenant()],
      );
      return rows[0] || null;
    });
    if (!found) return null;
    key = found.storage_key;
  }
  const checkedAt = new Date().toISOString();
  if (!key) return { status: 'missing', size: null, checked_at: checkedAt };
  try {
    const info = await assetStorage.info(key);
    return { status: 'ok', size: Number.isFinite(Number(info?.size)) ? Number(info.size) : null, checked_at: checkedAt };
  } catch (error) {
    // ENOENT (local) / NotFound (R2) mean the file is gone; anything else means we could not tell. The storage key is never returned.
    const gone = error?.code === 'ENOENT' || error?.name === 'NotFound' || error?.$metadata?.httpStatusCode === 404;
    return { status: gone ? 'missing' : 'unreadable', size: null, checked_at: checkedAt };
  }
}

// Book views and downloads: reader traffic, not administrative changes.
const READ_EVENT_ACTIONS = ['book.view', 'book.download'];

async function adminActivity({
  objectType, objectId, limit = 50, from = null, to = null, actorId = null, action = null, cursor = null,
  excludeReads = false,
} = {}) {
  const bounded = Math.max(1, Math.min(Number(limit) || 50, 50));
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const filtered = objectType && objectId && uuid.test(String(objectId));
  const actor = actorId && uuid.test(String(actorId)) ? String(actorId) : null;
  const actionPrefix = /^[a-z0-9_.:-]{1,60}$/i.test(String(action || '')) ? String(action) : null;
  const cursorValue = parseActivityCursor(cursor);
  if (!pool) {
    const rows = [...demoGrantAudit].map((row) => ({
      id: row.id, action: `grant.${row.action}`, object_type: 'grant', object_id: row.grant_id,
      actor_email: null, actor_id: row.actor_user_id, payload: row.detail || {}, created_at: row.created_at,
    })).filter((row) => (!filtered || (row.object_type === objectType && String(row.object_id) === String(objectId)))
      && (!actor || row.actor_id === actor)
      && (!actionPrefix || String(row.action).startsWith(actionPrefix))
      && (!excludeReads || !READ_EVENT_ACTIONS.includes(row.action))
      && (!from || new Date(row.created_at) >= new Date(from))
      && (!to || new Date(row.created_at) < new Date(to))
      && (!cursorValue || (new Date(row.created_at) < cursorValue.at
        || (new Date(row.created_at).getTime() === cursorValue.at.getTime() && String(row.id) < cursorValue.id))))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || String(b.id).localeCompare(String(a.id)));
    const page = rows.slice(0, bounded);
    return { events: page, nextCursor: rows.length > bounded ? activityCursor(page.at(-1)) : null };
  }
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select ev.id, ev.action, ev.object_type, ev.object_id, ev.payload, ev.created_at,
              ev.actor_id, coalesce(u.display_name, u.email) as actor_email
         from audit_events ev
         left join users u on u.id = ev.actor_id and u.tenant_id = ev.tenant_id
        where ev.tenant_id = $1
          and ($2::timestamptz is null or ev.created_at >= $2::timestamptz)
          and ($3::timestamptz is null or ev.created_at < $3::timestamptz)
          and ($4::uuid is null or ev.actor_id = $4::uuid)
          and ($5::text is null or ev.action like $5::text || '%')
          and ($6::timestamptz is null or (ev.created_at, ev.id) < ($6::timestamptz, $7::bigint))
          and ($8::text is null or (
                ($8 = 'work' and (
                   (ev.object_type = 'work' and ev.object_id = $9::uuid)
                   or (ev.object_type = 'asset' and ev.object_id in (
                         select a.id from assets a join editions e on e.id = a.edition_id where e.work_id = $9::uuid))
                   or (ev.object_type = 'collection' and ev.payload->>'work_id' = $9::text)))
             or ($8 = 'collection' and ev.object_type = 'collection' and ev.object_id = $9::uuid)))
          and ($11::boolean is not true or ev.action <> all($12::text[]))
        order by ev.created_at desc, ev.id desc
        limit $10`,
      [requestTenant(), from || null, to || null, actor, actionPrefix,
        cursorValue?.at || null, cursorValue?.id || null, filtered ? objectType : null,
        filtered ? objectId : null, bounded + 1, excludeReads, READ_EVENT_ACTIONS],
    );
    const page = rows.slice(0, bounded);
    return { events: page, nextCursor: rows.length > bounded ? activityCursor(page.at(-1)) : null };
  });
}

function collectionSlug(title) {
  const base = String(title || '').toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return base || `koleksiyon-${randomUUID().slice(0, 8)}`;
}

async function auditCollection(client, auth, tenantId, collectionId, action, detail) {
  await client.query(
    `insert into audit_events (tenant_id, actor_id, action, object_type, object_id, payload)
     values ($1, $2, $3, 'collection', $4, $5::jsonb)`,
    [tenantId, auth.userId, action, collectionId, JSON.stringify(detail || {})],
  );
}

// Server-side input limits. The browser limits the same fields, but a limit that only
// the browser enforces is not a limit: this endpoint is reachable with curl and with a
// stolen CSRF token. 200/2000 are generous for a collection name and its blurb; the item
// cap is the one that matters for storage - one collection could otherwise be filled with
// rows until the database said stop, and one tenant's mistake would degrade the catalogue
// for everyone sharing it.
const COLLECTION_TITLE_MAX = 200;
const COLLECTION_DESCRIPTION_MAX = 2000;
const COLLECTION_ITEMS_MAX = 5000;

function collectionText(body) {
  const title = String(body?.title || '').trim();
  if (!title) throw Object.assign(new Error('title required'), { statusCode: 400 });
  if (title.length > COLLECTION_TITLE_MAX) {
    throw Object.assign(new Error(`title too long: max ${COLLECTION_TITLE_MAX} characters`), { statusCode: 400, code: 'title_too_long' });
  }
  // description is absent-safe: undefined/null stay null, an empty string stays empty.
  const description = body?.description === undefined || body?.description === null ? null : String(body.description);
  if (description !== null && description.length > COLLECTION_DESCRIPTION_MAX) {
    throw Object.assign(new Error(`description too long: max ${COLLECTION_DESCRIPTION_MAX} characters`), { statusCode: 400, code: 'description_too_long' });
  }
  return { title, description };
}

// The four collection write routes below share one failure shape. A statusCode set by the
// handler means the message was written for the client ("title required", "not found"), so
// it is returned as-is; anything else - a driver error, a constraint violation, a bug -
// is an unexpected failure, and its message can carry SQL, table names or row data. Those
// answer 500 with a fixed body and the detail goes to the server log only.
function collectionError(error, res, route) {
  if (error?.statusCode) {
    json(res, error.statusCode, { error: error.message });
    return;
  }
  console.error('[admin-collections] %s failed: %s: %s', route, error?.name || 'Error', String(error?.message || error).slice(0, 500));
  json(res, 500, { error: 'internal error' });
}

async function createAdminCollection(auth, body) {
  const { title, description } = collectionText(body);
  const visibility = ['public', 'tenant', 'private'].includes(body?.visibility) ? body.visibility : 'tenant';
  if (!pool) {
    const collection = {
      id: randomUUID(), tenant_id: requestTenant(), title, slug: collectionSlug(title),
      description, visibility, created_at: new Date().toISOString(),
    };
    demoCollections.push(collection);
    return collection;
  }
  return withTenantTx(async (client, tenantId) => {
    const { rows } = await client.query(
      `insert into collections (tenant_id, title, slug, description, visibility)
       values ($1, $2, $3, $4, $5)
       returning id, title, slug, description, visibility, created_at`,
      [tenantId, title, collectionSlug(title), description, visibility],
    );
    const collection = rows[0];
    await auditCollection(client, auth, tenantId, collection.id, 'collection.create', { title, visibility });
    return collection;
  });
}

async function updateAdminCollection(auth, collectionId, body) {
  const { title, description } = collectionText(body);
  const visibility = ['public', 'tenant', 'private'].includes(body?.visibility) ? body.visibility : 'tenant';
  if (!pool) {
    const collection = demoCollections.find((row) => row.id === collectionId && row.tenant_id === requestTenant());
    if (!collection) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
    Object.assign(collection, { title, description, visibility });
    return collection;
  }
  return withTenantTx(async (client, tenantId) => {
    // The old values are read inside the same transaction, so the log can say what changed.
    const previous = await client.query(
      'select title, description, visibility from collections where id = $1 and tenant_id = $2 for update',
      [collectionId, tenantId],
    );
    const { rows } = await client.query(
      `update collections set title = $1, description = $2, visibility = $3, slug = $4
        where id = $5 and tenant_id = $6
        returning id, title, slug, description, visibility, created_at`,
      [title, description, visibility, collectionSlug(title), collectionId, tenantId],
    );
    if (!rows[0]) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
    const changes = describeCollectionEdit(previous.rows[0], rows[0]);
    await auditCollection(client, auth, tenantId, collectionId, 'collection.update', { title, visibility, ...(changes ? { changes } : {}) });
    return rows[0];
  });
}

// ---- bulk access settings (copy / download / print / watermark) --------------------------
// One call changes the four per-title flags for a set of works: either the listed works or every work in
// a collection. It first answers with a preview (how many titles would change) and only writes when the
// caller sends apply: true, so a mistyped request cannot change a catalogue. Shared-catalogue records
// (tenant_id null) belong to every institution and are never touched here; they are counted and reported.
const BULK_PERMISSION_KEYS = ['allow_copy', 'allow_download', 'allow_print', 'watermark'];
const BULK_PERMISSION_WORKS_MAX = 500;
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function badBulkRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function parseBulkPermissions(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badBulkRequest('invalid request');
  const set = body.set;
  if (!set || typeof set !== 'object' || Array.isArray(set)) throw badBulkRequest('set required');
  const keys = Object.keys(set);
  if (!keys.length) throw badBulkRequest('set required');
  for (const key of keys) {
    if (!BULK_PERMISSION_KEYS.includes(key)) throw badBulkRequest(`unknown setting: ${key}`);
    if (typeof set[key] !== 'boolean') throw badBulkRequest(`${key} must be true or false`);
  }
  const hasWorks = body.work_ids !== undefined;
  const hasCollection = body.collection_id !== undefined;
  if (hasWorks === hasCollection) throw badBulkRequest('give work_ids or collection_id');
  let workIds = null;
  let collectionId = null;
  if (hasWorks) {
    if (!Array.isArray(body.work_ids) || !body.work_ids.length) throw badBulkRequest('work_ids required');
    if (body.work_ids.length > BULK_PERMISSION_WORKS_MAX) throw badBulkRequest(`at most ${BULK_PERMISSION_WORKS_MAX} works at a time`);
    workIds = [...new Set(body.work_ids.map(String))];
  } else {
    collectionId = String(body.collection_id || '');
    if (!collectionId) throw badBulkRequest('collection_id required');
  }
  return { set: Object.fromEntries(keys.map((key) => [key, set[key]])), workIds, collectionId, apply: body.apply === true };
}

async function bulkSetAssetPermissions(auth, body) {
  const { set, workIds, collectionId, apply } = parseBulkPermissions(body);
  const keys = Object.keys(set);
  if (!pool) {
    let ids;
    if (collectionId) {
      if (!demoCollections.some((row) => row.id === collectionId)) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
      ids = demoCollectionItems.filter((item) => item.collection_id === collectionId).map((item) => item.work_id);
    } else {
      ids = workIds;
    }
    const books = demoBooks.filter((book) => ids.includes(book.id));
    const changing = books.filter((book) => keys.some((key) => (book[key] !== false) !== set[key]));
    if (apply) for (const book of changing) for (const key of keys) book[key] = set[key];
    return { applied: apply, matched: books.length, will_change: changing.length, changed: apply ? changing.length : 0, skipped_shared: 0, skipped_unknown: ids.length - books.length, set };
  }
  return withTenantTx(async (client, tenantId) => {
    let ids = workIds;
    if (collectionId) {
      if (!UUID_TEXT.test(collectionId)) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
      const collection = (await client.query('select id from collections where id = $1 and tenant_id = $2', [collectionId, tenantId])).rows[0];
      if (!collection) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
      ids = (await client.query('select work_id from collection_items where collection_id = $1', [collectionId])).rows.map((row) => row.work_id);
    }
    if (ids.some((id) => !UUID_TEXT.test(String(id)))) throw badBulkRequest('invalid work id');
    const works = (await client.query('select id, tenant_id from works where id = any($1::uuid[]) and withdrawn_at is null', [ids])).rows;
    const own = works.filter((row) => row.tenant_id === tenantId).map((row) => row.id);
    const sharedCount = works.filter((row) => row.tenant_id === null).length;
    const matched = own.length + sharedCount;
    // Anything that is neither this tenant's own work nor a shared one counts as unknown, so another
    // tenant's row is counted the same whether or not row-level security hides it. A shared row is
    // counted as shared only when the query returns it; the write never depends on that (see `own`).
    const skippedUnknown = new Set(ids).size - own.length - sharedCount;
    // $1 = work ids, $2 = tenant, $3.. = the new values in the order of `keys`
    const values = keys.map((key) => set[key]);
    const differs = keys.map((key, i) => `a.${key} is distinct from $${i + 3}`).join(' or ');
    let willChange = 0;
    if (own.length) {
      willChange = (await client.query(
        `select count(distinct e.work_id)::int as n
           from assets a join editions e on e.id = a.edition_id
          where e.work_id = any($1::uuid[]) and e.tenant_id = $2 and (${differs})`,
        [own, tenantId, ...values],
      )).rows[0].n;
    }
    if (!apply || !own.length) {
      return { applied: false, matched, will_change: willChange, changed: 0, skipped_shared: sharedCount, skipped_unknown: skippedUnknown, set };
    }
    await client.query(
      `update assets a set ${keys.map((key, i) => `${key} = $${i + 3}`).join(', ')}
         from editions e
        where a.edition_id = e.id and e.work_id = any($1::uuid[]) and e.tenant_id = $2`,
      [own, tenantId, ...values],
    );
    await client.query(
      `insert into audit_events (tenant_id, actor_id, action, object_type, object_id, payload)
       values ($1, $2, 'assets.permissions.bulk', $3, $4, $5::jsonb)`,
      [tenantId, auth.userId, collectionId ? 'collection' : null, collectionId, JSON.stringify({
        set, works: own.length, changed: willChange, skipped_shared: sharedCount, skipped_unknown: skippedUnknown,
        ...(own.length <= 200 ? { work_ids: own } : {}),
      })],
    );
    return { applied: true, matched, will_change: willChange, changed: willChange, skipped_shared: sharedCount, skipped_unknown: skippedUnknown, set };
  });
}

// Shared (global) collections. Their membership is content every institution reads, so the app's own
// database role cannot write it (022); only a platform administrator may, and the write runs on the
// catalogue pool. Anyone else gets the same 409 the shared works answer with.
async function requireSharedCollectionEditor(auth) {
  if (!await canEditGlobalCatalogue(auth)) throw Object.assign(new Error('shared_record'), { statusCode: 409 });
  if (!catalogPool) throw Object.assign(new Error('catalog_unavailable'), { statusCode: 503 });
}

// Runs inside the catalogue transaction, before it commits (see catalog-collections.mjs): if the audit
// row cannot be written the membership change is rolled back and the caller gets 503, so a change to a
// shared collection never exists without its audit record. (The audit row is written on the app pool, a
// separate connection; a commit that fails after it leaves an audit row for a change that did not
// happen, which is the safe direction for an audit trail.)
async function auditSharedCollection(auth, collectionId, action, detail) {
  try {
    await withTenant((client) => client.query(
      `insert into audit_events (tenant_id, actor_id, action, object_type, object_id, payload)
       values ($1, $2, $3, 'collection', $4, $5::jsonb)`,
      [requestTenant(), auth?.userId || null, action, collectionId, JSON.stringify({ ...detail, shared: true })],
    ));
  } catch (error) {
    console.error('[admin-collections] shared collection audit failed, change rolled back: %s', String(error?.message || error).slice(0, 300));
    throw Object.assign(new Error('audit_unavailable'), { statusCode: 503 });
  }
}

async function addSharedAdminCollectionWork(auth, collectionId, workId) {
  await requireSharedCollectionEditor(auth);
  // An add that changed nothing is not an event: an audit row has to mean "this happened" (beforeCommit
  // only runs for status 'added').
  const result = await addSharedCollectionWork({
    catalogPool, collectionId, workId, max: COLLECTION_ITEMS_MAX,
    beforeCommit: () => auditSharedCollection(auth, collectionId, 'collection.item.add', { work_id: workId }),
  });
  if (result.status === 'collection_not_found') throw Object.assign(new Error('collection not found'), { statusCode: 404 });
  if (result.status === 'work_not_found') throw Object.assign(new Error('work not found'), { statusCode: 404 });
  if (result.status === 'limit') {
    throw Object.assign(new Error(`collection item limit reached: max ${COLLECTION_ITEMS_MAX} items`), { statusCode: 409, code: 'collection_items_limit' });
  }
  return { ok: true };
}

async function removeSharedAdminCollectionWork(auth, collectionId, workId) {
  await requireSharedCollectionEditor(auth);
  const result = await removeSharedCollectionWork({
    catalogPool, collectionId, workId,
    beforeCommit: () => auditSharedCollection(auth, collectionId, 'collection.item.remove', { work_id: workId }),
  });
  if (result.status === 'collection_not_found') throw Object.assign(new Error('collection not found'), { statusCode: 404 });
  if (result.status === 'item_not_found') throw Object.assign(new Error('item not found'), { statusCode: 404 });
  return { ok: true };
}

async function addAdminCollectionWork(auth, collectionId, workId) {
  if (!collectionId || !workId) throw Object.assign(new Error('collection and work required'), { statusCode: 400 });
  if (!pool) {
    const collection = demoCollections.find((row) => row.id === collectionId);
    const work = demoBooks.find((book) => book.id === workId || book.asset_id === workId);
    if (!collection || !work) throw Object.assign(new Error('not found'), { statusCode: 404 });
    const already = demoCollectionItems.some((item) => item.collection_id === collectionId && item.work_id === work.id);
    if (!already && demoCollectionItems.filter((item) => item.collection_id === collectionId).length >= COLLECTION_ITEMS_MAX) {
      throw Object.assign(new Error(`collection item limit reached: max ${COLLECTION_ITEMS_MAX} items`), { statusCode: 409, code: 'collection_items_limit' });
    }
    if (!already) {
      demoCollectionItems.push({ collection_id: collectionId, work_id: work.id, tenant_id: requestTenant(), position: 0 });
    }
    return { ok: true };
  }
  if (await withTenant((client) => collectionIsShared(client, collectionId))) {
    return addSharedAdminCollectionWork(auth, collectionId, workId);
  }
  return withTenantTx(async (client, tenantId) => {
    // The count is read in the same transaction as the insert. A repeated add is a no-op
    // (`on conflict do nothing`), so the cap only refuses when the collection already holds
    // the maximum number of *other* works - re-adding a member never fails on the cap.
    const collection = (await client.query('select id from collections where id = $1 and tenant_id = $2', [collectionId, tenantId])).rows[0];
    if (!collection) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
    const work = (await client.query(
      'select id from works where id = $1 and (tenant_id is null or tenant_id = $2) and withdrawn_at is null',
      [workId, tenantId],
    )).rows[0];
    if (!work) throw Object.assign(new Error('work not found'), { statusCode: 404 });
    const existing = (await client.query(
      'select 1 from collection_items where collection_id = $1 and work_id = $2',
      [collectionId, workId],
    )).rows[0];
    if (!existing) {
      const count = (await client.query(
        'select count(*)::int as n from collection_items where collection_id = $1',
        [collectionId],
      )).rows[0].n;
      if (count >= COLLECTION_ITEMS_MAX) {
        throw Object.assign(new Error(`collection item limit reached: max ${COLLECTION_ITEMS_MAX} items`), { statusCode: 409, code: 'collection_items_limit' });
      }
      // `tenant_id` is the collection's tenant, read from the row selected inside this
      // transaction - never re-read from the request context here. 022 made the membership
      // line carry its own tenant, and a line naming a different tenant than its collection
      // would be invisible to the owning tenant under collection_items_tenant.
      await client.query(
        `insert into collection_items (collection_id, work_id, tenant_id, position)
         values ($1, $2, $3, 0) on conflict (collection_id, work_id) do nothing`,
        [collectionId, workId, tenantId],
      );
      await auditCollection(client, auth, tenantId, collectionId, 'collection.item.add', { work_id: workId });
    }
    // An add that changed nothing is not an event: an audit row has to mean "this happened".
    return { ok: true };
  });
}

async function removeAdminCollectionWork(auth, collectionId, workId) {
  if (!collectionId || !workId) throw Object.assign(new Error('collection and work required'), { statusCode: 400 });
  if (!pool) {
    const index = demoCollectionItems.findIndex((item) => item.collection_id === collectionId && (item.work_id === workId));
    if (index < 0) throw Object.assign(new Error('item not found'), { statusCode: 404 });
    demoCollectionItems.splice(index, 1);
    return { ok: true };
  }
  if (await withTenant((client) => collectionIsShared(client, collectionId))) {
    return removeSharedAdminCollectionWork(auth, collectionId, workId);
  }
  return withTenantTx(async (client, tenantId) => {
    // Scoped through the collection as well as the line: `collection_items` also matches
    // global (tenant_id NULL) lines, and a global collection is not this tenant's to edit.
    const result = await client.query(
      `delete from collection_items ci
        using collections c
        where c.id = ci.collection_id
          and ci.collection_id = $1 and ci.work_id = $2
          and c.tenant_id = $3 and ci.tenant_id = $3`,
      [collectionId, workId, tenantId],
    );
    if (!result.rowCount) throw Object.assign(new Error('item not found'), { statusCode: 404 });
    await auditCollection(client, auth, tenantId, collectionId, 'collection.item.remove', { work_id: workId });
    return { ok: true };
  });
}

async function setAdminCollectionArchived(auth, collectionId, archived) {
  if (!collectionId) throw Object.assign(new Error('collection required'), { statusCode: 400 });
  return withTenantTx(async (client, tenantId) => {
    const collection = (await client.query(
      'select id, title, archived_at from collections where id = $1 and tenant_id = $2 for update',
      [collectionId, tenantId],
    )).rows[0];
    if (!collection) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
    const already = archived ? Boolean(collection.archived_at) : !collection.archived_at;
    if (already) return { ok: true, id: collection.id, archived: Boolean(collection.archived_at) };
    await client.query(
      'update collections set archived_at = case when $3 then now() else null end where id = $1 and tenant_id = $2',
      [collectionId, tenantId, archived],
    );
    await auditCollection(client, auth, tenantId, collectionId,
      archived ? 'collection.archive' : 'collection.unarchive', { title: collection.title });
    return { ok: true, id: collection.id, archived };
  });
}

async function deleteAdminCollection(auth, collectionId) {
  if (!collectionId) throw Object.assign(new Error('collection required'), { statusCode: 400 });
  return withTenantTx(async (client, tenantId) => {
    const collection = (await client.query(
      'select id, title from collections where id = $1 and tenant_id = $2 for update',
      [collectionId, tenantId],
    )).rows[0];
    if (!collection) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
    const items = (await client.query(
      'select count(*)::int as n from collection_items where collection_id = $1',
      [collectionId],
    )).rows[0].n;
    if (items > 0) throw Object.assign(new Error('collection is not empty'), { statusCode: 409, code: 'collection_not_empty' });
    const grants = (await client.query(
      `select count(*)::int as n from grants
        where tenant_id = $1 and scope_type = 'collection' and scope_id = $2`,
      [tenantId, collectionId],
    )).rows[0].n;
    if (grants > 0) throw Object.assign(new Error('collection is referenced by grants'), { statusCode: 409, code: 'collection_has_grants' });
    // Only the collection row is removed. Works, assets, files and grants are untouched.
    await client.query('delete from collections where id = $1 and tenant_id = $2', [collectionId, tenantId]);
    await auditCollection(client, auth, tenantId, collectionId, 'collection.delete', { title: collection.title });
    return { ok: true };
  });
}

async function adminAccessDiagnosis(userId, workId) {  const tenantId = requestTenant();
  if (!pool) {
    const user = { id: USER_ID, email: 'reader@example.edu.tr', display_name: 'Demo Okuyucu', role: 'reader' };
    const work = demoBooks.find((book) => book.id === workId || book.asset_id === workId);
    if (!user || !work) throw Object.assign(new Error('not found'), { statusCode: 404 });
    const { decision, grants } = diagnoseAccess({
      now: new Date(), tenant: { id: tenantId, status: 'active' }, account: null, membership: null,
      readerUser: user, grants: demoGrants, sync: [], workAsked: true,
      work: { id: work.id, title: work.title, publisher: work.publisher, subjects: work.subjects || [], collection_ids: ['demo-collection'] },
    });
    return { user, work: { id: work.id, title: work.title }, decision, grants };
  }
  return withTenant(async (client) => {
    const user = (await client.query(
      'select id, email, display_name, role from users where tenant_id = $1 and id = $2',
      [tenantId, userId],
    )).rows[0];
    if (!user) throw Object.assign(new Error('user not found'), { statusCode: 404 });
    const work = (await client.query(
      `select w.id, w.title, w.subjects, w.withdrawn_at,
              (select e.publisher from editions e where e.work_id = w.id order by e.created_at limit 1) as publisher,
              coalesce((select array_agg(ci.collection_id::text) from collection_items ci where ci.work_id = w.id), '{}') as collection_ids
         from works w where w.id = $1 and (w.tenant_id is null or w.tenant_id = $2)`,
      [workId, tenantId],
    )).rows[0];
    if (!work) throw Object.assign(new Error('work not found'), { statusCode: 404 });
    const grants = (await client.query(
      `select id, subject_type, scope_type, scope_id, scope_key, valid_from, valid_to, source, status, subscription_source_id
         from grants
        where tenant_id = $1
          and ((subject_type = 'tenant' and subject_id = $1)
            or (subject_type = 'user' and subject_id = $2)
            or (subject_type = 'group' and subject_id in (select group_id from user_group_members where user_id = $2)))
        order by created_at desc limit 200`,
      [tenantId, user.id],
    )).rows;
    const { decision, grants: grantRows } = diagnoseAccess({
      now: new Date(), tenant: { id: tenantId, status: 'active' }, account: null, membership: null,
      readerUser: user, grants, sync: [], workAsked: true, work,
    });
    return { user, work: { id: work.id, title: work.title }, decision, grants: grantRows };
  });
}

async function listGroups() {
  if (!pool) {
    return demoGroups.map((group) => ({
      ...group,
      member_count: demoGroupMembers.filter((member) => member.group_id === group.id).length,
    }));
  }
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select g.id, g.name, g.created_at, count(m.user_id)::int as member_count
         from user_groups g
         left join user_group_members m on m.group_id = g.id
        where g.tenant_id = $1
        group by g.id, g.name, g.created_at
        order by g.name`,
      [requestTenant()],
    );
    return rows;
  });
}

async function createGroup(name) {
  const value = String(name || '').trim();
  if (!value) throw new Error('group name required');
  if (!pool) {
    if (demoGroups.some((group) => group.name === value)) throw new Error('group exists');
    const group = { id: randomUUID(), name: value, created_at: new Date().toISOString() };
    demoGroups.push(group);
    return group;
  }
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `insert into user_groups (tenant_id, name) values ($1, $2)
       returning id, name, created_at`,
      [requestTenant(), value],
    );
    return rows[0];
  });
}

async function addGroupMember(groupId, email) {
  const normalized = String(email || '').trim().toLocaleLowerCase('tr');
  if (!groupId || !normalized) throw new Error('group and email required');
  if (!pool) {
    const user = normalized.startsWith('reader') ? USER_ID : '44444444-4444-4444-4444-444444444444';
    if (!demoGroups.some((group) => group.id === groupId)) throw new Error('group not found');
    if (!demoGroupMembers.some((member) => member.group_id === groupId && member.user_id === user)) {
      demoGroupMembers.push({ group_id: groupId, user_id: user });
    }
    return true;
  }
  return withTenant(async (client) => {
    const { rows } = await client.query('select id from users where email = $1 limit 1', [normalized]);
    if (!rows[0]) throw new Error('user not found');
    await client.query(
      'insert into user_group_members (group_id, user_id) values ($1, $2) on conflict do nothing',
      [groupId, rows[0].id],
    );
    return true;
  });
}

async function removeGroupMember(groupId, userId) {
  if (!pool) {
    const index = demoGroupMembers.findIndex((member) => member.group_id === groupId && member.user_id === userId);
    if (index >= 0) demoGroupMembers.splice(index, 1);
    return index >= 0;
  }
  return withTenant(async (client) => {
    const { rowCount } = await client.query(
      'delete from user_group_members where group_id = $1 and user_id = $2',
      [groupId, userId],
    );
    return rowCount > 0;
  });
}

async function createGrant(body, auth) {
  const scopeType = ['all', 'publisher', 'subject', 'collection', 'title'].includes(body.scopeType)
    ? body.scopeType
    : null;
  if (!scopeType) throw new Error('invalid scope');
  const subjectType = ['tenant', 'user', 'group'].includes(body.subjectType) ? body.subjectType : 'tenant';
  let subjectId = requestTenant();
  if (subjectType === 'group') {
    subjectId = String(body.subjectGroup || '').trim();
    if (!subjectId) throw new Error('group required');
    if (pool) {
      const found = await withTenant(async (client) => {
        const { rows } = await client.query('select id from user_groups where id = $1 limit 1', [subjectId]);
        return rows[0];
      });
      if (!found) throw new Error('group not found');
    }
  }
  if (subjectType === 'user') {
    const email = String(body.subjectEmail || '').trim().toLocaleLowerCase('tr');
    if (!email) throw new Error('user email required');
    if (!pool) {
      if (email !== 'reader@example.edu.tr' && email !== 'librarian@example.edu.tr') throw new Error('user not found');
      subjectId = email.startsWith('reader') ? USER_ID : '44444444-4444-4444-4444-444444444444';
    } else {
      const row = await withTenant(async (client) => {
        const { rows } = await client.query('select id from users where email = $1 limit 1', [email]);
        return rows[0];
      });
      if (!row) throw new Error('user not found');
      subjectId = row.id;
    }
  }
  const scopeId = ['title', 'collection'].includes(scopeType) ? (body.scopeId || null) : null;
  const scopeKey = ['publisher', 'subject'].includes(scopeType) ? String(body.scopeKey || '').trim() : null;
  if (['title', 'collection'].includes(scopeType) && !scopeId) throw new Error('scope id required');
  if (['publisher', 'subject'].includes(scopeType) && !scopeKey) throw new Error('scope key required');
  if (scopeType === 'collection') {
    const collection = !pool
      ? demoCollections.find((row) => String(row.id) === String(scopeId))
      : (await withTenant(async (client) => (await client.query(
        'select id, archived_at from collections where id = $1 and tenant_id = $2', [scopeId, requestTenant()],
      )).rows[0]));
    if (!collection) throw Object.assign(new Error('collection not found'), { statusCode: 404 });
    if (collection.archived_at) {
      throw Object.assign(new Error('archived collection cannot receive a new grant'), { statusCode: 409, code: 'collection_archived' });
    }
  }
  const seatLimit = Number(body.seatLimit);
  const grant = {
    id: randomUUID(),
    tenant_id: requestTenant(),
    subject_type: subjectType,
    subject_id: subjectId,
    scope_type: scopeType,
    scope_id: scopeId,
    scope_key: scopeKey,
    seat_limit: Number.isFinite(seatLimit) && seatLimit > 0 ? seatLimit : null,
    source: ['subscription', 'trial', 'purchase', 'manual'].includes(body.source) ? body.source : 'manual',
    status: 'active',
    valid_to: body.validTo || null,
    created_at: new Date().toISOString(),
  };
  if (!pool) {
    demoGrants.unshift(grant);
    await logGrantAudit(null, auth, grant.id, 'create', {
      subjectType, scopeType, scopeKey, scopeId,
    });
    return grant;
  }
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `insert into grants
         (tenant_id, subject_type, subject_id, scope_type, scope_id, scope_key,
          seat_limit, source, status, valid_to)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9)
       returning id, subject_type, subject_id, scope_type, scope_id, scope_key,
                 seat_limit, source, status, valid_from, valid_to, created_at`,
      [requestTenant(), subjectType, subjectId, scopeType, scopeId, scopeKey, grant.seat_limit, grant.source, grant.valid_to],
    );
    await logGrantAudit(client, auth, rows[0].id, 'create', {
      subjectType, scopeType, scopeKey, scopeId,
    });
    return rows[0];
  });
}

async function deleteGrant(id, auth) {
  if (!pool) {
    const index = demoGrants.findIndex((grant) => grant.id === id);
    if (index < 0) return false;
    const [grant] = demoGrants.splice(index, 1);
    await logGrantAudit(null, auth, id, 'revoke', { scopeType: grant.scope_type });
    return true;
  }
  return withTenant(async (client) => {
    const { rows, rowCount } = await client.query(
      'delete from grants where id = $1 and tenant_id = $2 returning scope_type, scope_key, scope_id, subject_type, subject_id',
      [id, requestTenant()],
    );
    if (rowCount > 0) await logGrantAudit(client, auth, id, 'revoke', rows[0] || {});
    return rowCount > 0;
  });
}

async function grantAuditLog(limit = 50) {
  if (!pool) return demoGrantAudit.slice(0, limit);
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select a.id, a.grant_id, a.action, a.actor_user_id, a.detail, a.created_at,
              u.email as actor_email
         from grant_audit a
         left join users u on u.id = a.actor_user_id
        where a.tenant_id = $1
        order by a.created_at desc
        limit $2`,
      [requestTenant(), limit],
    );
    return rows;
  });
}

async function grantUsage() {
  if (!pool) {
    const seats = [...demoSessions.values()].reduce((total, list) => total + list.length, 0);
    const limits = demoGrants.map((grant) => Number(grant.seat_limit)).filter((value) => value > 0);
    return { activeSessions: seats, seatLimit: limits.length ? Math.min(...limits) : null };
  }
  return withTenant(async (client) => {
    const { rows: sessionRows } = await client.query(
      `select count(*)::int as count from user_sessions
        where tenant_id = $1 and last_seen_at >= now() - interval '2 hours'`,
      [requestTenant()],
    );
    const { rows: grantRows } = await client.query(
      `select seat_limit from grants
        where tenant_id = $1 and status = 'active'
          and valid_from <= now() and (valid_to is null or valid_to > now())`,
      [requestTenant()],
    );
    return { activeSessions: sessionRows[0].count, seatLimit: tenantSeatLimit(grantRows) };
  });
}

function tenantSeatLimit(grants) {
  const limits = grants.map((grant) => Number(grant.seat_limit)).filter((value) => Number.isFinite(value) && value > 0);
  return limits.length ? Math.min(...limits) : null;
}

// `dbClient` is passed by the download ticket service, which is already inside a
// transaction on a tenant-bound connection: re-reading through withTenant() there
// would take a second connection and could not see the caller's uncommitted state.
async function canAccessBook(book, auth, dbClient = null) {
  if (!book) return false;
  return grantAllows(book, await activeGrants(auth, dbClient));
}

async function usageCsv() {
  if (!pool) return 'title,publisher,language,readers,progress_rows,avg_percent,annotations\n';
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select w.title, e.publisher, w.language,
              count(distinct rp.user_id)::int as readers,
              count(rp.asset_id)::int as progress_rows,
              coalesce(round(avg(rp.percent), 1), 0) as avg_percent,
              (select count(*)::int from annotations an
                 join assets a2 on a2.id = an.asset_id
                where a2.edition_id = e.id) as annotations
         from works w
         join editions e on e.work_id = w.id
         left join assets a on a.edition_id = e.id
         left join reading_progress rp on rp.asset_id = a.id
        where (w.tenant_id is null or w.tenant_id = $1)
        group by w.id, w.title, e.id, e.publisher, w.language
        order by readers desc, w.title`,
      [requestTenant()],
    );
    const escape = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    return [
      'title,publisher,language,readers,progress_rows,avg_percent,annotations',
      ...rows.map((row) => [
        escape(row.title), escape(row.publisher), escape(row.language),
        row.readers, row.progress_rows, row.avg_percent, row.annotations,
      ].join(',')),
    ].join('\n') + '\n';
  });
}

function marcRecord(book, base) {
  const author = book.metadata?.authors?.[0];
  const family = author && typeof author === 'object' ? author.family : '';
  const given = author && typeof author === 'object' ? author.given : '';
  const lines = [];
  lines.push(`001 ${book.id}`);
  lines.push('040 ##$aAkademik Platform$cAkademik Platform');
  if (family) lines.push(`100 1#$a${family}${given ? `, ${given}` : ''}`);
  lines.push(`245 10$a${book.title}${book.subtitle ? ` :$b${book.subtitle}` : ''}`);
  if (book.publisher || book.publication_year) {
    lines.push(`260 ##$a${book.publisher || ''}${book.publication_year ? `$c${book.publication_year}` : ''}`);
  }
  (book.subjects || []).slice(0, 6).forEach((subject) => lines.push(`650 #0$a${subject}`));
  lines.push(`856 40$u${base}/api/books/${book.id}/file$zPDF`);
  return `${lines.join('\n')}\n`;
}

async function sushiResponse(url) {
  let params = Object.fromEntries(url.searchParams.entries());
  if (params.request) {
    try {
      params = { ...params, ...JSON.parse(params.request) };
    } catch { /* keep query */ }
  }
  const reportId = String(params.report || params.report_id || 'IR').toUpperCase();
  const begin = params.begin_date || `${new Date().toISOString().slice(0, 7)}-01`;
  const end = params.end_date || new Date().toISOString().slice(0, 10);
  const customer = String(params.customer_id || process.env.SUSHI_CUSTOMER_ID || 'anonymous');
  const esc = escapeXml;
  let rows = [];
  if (!pool) {
    rows = demoBooks.map((book) => ({
      title: book.title,
      asset_id: book.asset_id,
      requests: demoUsage.filter((event) => event.asset_id === book.asset_id).length,
    })).filter((row) => row.requests > 0);
  } else {
    rows = await withTenant(async (client) => {
      const { rows: result } = await client.query(
        `select w.title, ev.object_id as asset_id, count(*)::int as requests
           from audit_events ev
           join assets a on a.id = ev.object_id
           join editions e on e.id = a.edition_id
           join works w on w.id = e.work_id
          where ev.tenant_id = $1
            and ev.action in ('book.view', 'book.download')
            and ev.created_at >= $2::date
            and ev.created_at < ($3::date + interval '1 day')
          group by w.title, ev.object_id
          order by requests desc`,
        [requestTenant(), begin, end],
      );
      return result;
    });
  }
  const items = rows.map((row) => `<ReportItem>
    <ItemIdentifier><Type>Online_Resource</Type><Value>${esc(row.asset_id)}</Value></ItemIdentifier>
    <ItemName>${esc(row.title)}</ItemName>
    <ItemDataType>Book</ItemDataType>
    <ItemPerformance><Instance>
      <MetricType>Total_Item_Requests</MetricType>
      <Count>${Number(row.requests) || 0}</Count>
    </Instance></ItemPerformance>
  </ReportItem>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ReportResponse xmlns="http://www.niso.org/schemas/counter">
  <Report>
    <ReportHeader>
      <ReportName>Item Requests</ReportName>
      <ReportID>${esc(reportId)}</ReportID>
      <Release>5</Release>
      <InstitutionName>Akademik Platform</InstitutionName>
      <CustomerID>${esc(customer)}</CustomerID>
      <ReportPeriod><BeginDate>${esc(begin)}</BeginDate><EndDate>${esc(end)}</EndDate></ReportPeriod>
      <Created>${new Date().toISOString()}</Created>
    </ReportHeader>
    <ReportItems>${items}</ReportItems>
  </Report>
</ReportResponse>`;
}

function oaiDate(value) {
  return new Date(value || Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

async function oaiRecords() {
  if (!pool) {
    return demoBooks.map((book) => ({
      id: book.id,
      title: book.title,
      subtitle: book.subtitle,
      language: book.language || 'tr',
      subjects: book.subjects || [],
      metadata: book.metadata || {},
      publisher: book.publisher,
      publication_year: book.publication_year,
      created_at: book.created_at || new Date().toISOString(),
      format: book.format,
    }));
  }
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select distinct on (w.id)
              w.id, w.title, w.subtitle, w.language, w.subjects, w.metadata, w.created_at,
              e.publisher, e.publication_year, e.isbn13, e.doi,
              a.format, a.access_status
         from works w
         left join editions e on e.work_id = w.id
         left join assets a on a.edition_id = e.id
        where w.tenant_id is null or w.tenant_id = $1
        order by w.id, a.format`,
      [requestTenant()],
    );
    return rows.filter((row) => row.access_status !== 'restricted');
  });
}

function oaiRecord(record, includeMetadata = true) {
  const identifier = `oai:akademik:${record.id}`;
  const author = record.metadata?.authors?.[0];
  const creator = author && typeof author === 'object'
    ? [author.given, author.family].filter(Boolean).join(' ')
    : (author || '');
  const header = `<header><identifier>${escapeXml(identifier)}</identifier><datestamp>${oaiDate(record.created_at)}</datestamp></header>`;
  if (!includeMetadata) return header;
  return `<record>${header}<metadata><oai_dc:dc
    xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/"
    xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${escapeXml(record.title)}</dc:title>
    ${record.subtitle ? `<dc:description>${escapeXml(record.subtitle)}</dc:description>` : ''}
    ${creator ? `<dc:creator>${escapeXml(creator)}</dc:creator>` : ''}
    ${record.publisher ? `<dc:publisher>${escapeXml(record.publisher)}</dc:publisher>` : ''}
    ${record.publication_year ? `<dc:date>${record.publication_year}</dc:date>` : ''}
    <dc:identifier>${escapeXml(identifier)}</dc:identifier>
    <dc:language>${escapeXml(record.language || 'tr')}</dc:language>
    ${(record.subjects || []).map((subject) => `<dc:subject>${escapeXml(subject)}</dc:subject>`).join('')}
    <dc:type>${escapeXml(record.format === 'epub' ? 'text' : 'text')}</dc:type>
  </oai_dc:dc></metadata></record>`;
}

async function oaiResponse(url, req) {
  const base = `${req.headers['x-forwarded-proto'] || (isSecureRequest(req) ? 'https' : 'http')}://${req.headers.host || 'localhost'}/oai`;
  const verb = url.searchParams.get('verb');
  const prefix = `<?xml version="1.0" encoding="UTF-8"?>\n<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.openarchives.org/OAI/2.0/ http://www.openarchives.org/OAI/2.0/OAI-PMH.xsd"><responseDate>${oaiDate()}</responseDate><request verb="${escapeXml(verb || '')}">${escapeXml(base)}</request>`;
  const close = '</OAI-PMH>';
  if (!verb) return `${prefix}<error code="badVerb">Missing verb</error>${close}`;
  if (verb === 'Identify') {
    return `${prefix}<Identify><repositoryName>Akademik Platform</repositoryName><baseURL>${escapeXml(base)}</baseURL><protocolVersion>2.0</protocolVersion><adminEmail>library@example.edu.tr</adminEmail><earliestDatestamp>1970-01-01T00:00:00Z</earliestDatestamp><deletedRecord>no</deletedRecord><granularity>YYYY-MM-DDThh:mm:ssZ</granularity></Identify>${close}`;
  }
  if (verb === 'ListMetadataFormats') {
    return `${prefix}<ListMetadataFormats><metadataFormat><metadataPrefix>oai_dc</metadataPrefix><schema>http://www.openarchives.org/OAI/2.0/oai_dc.xsd</schema><metadataNamespace>http://www.openarchives.org/OAI/2.0/oai_dc/</metadataNamespace></metadataFormat></ListMetadataFormats>${close}`;
  }
  if (verb === 'ListSets') return `${prefix}<ListSets></ListSets>${close}`;
  const records = await oaiRecords();
  const identifier = url.searchParams.get('identifier');
  if (verb === 'GetRecord') {
    if (!identifier) return `${prefix}<error code="badArgument">identifier required</error>${close}`;
    const id = identifier.replace(/^oai:akademik:/, '');
    const record = records.find((item) => item.id === id);
    if (!record) return `${prefix}<error code="idDoesNotExist">Unknown identifier</error>${close}`;
    return `${prefix}<GetRecord>${oaiRecord(record)}</GetRecord>${close}`;
  }
  if (verb === 'ListIdentifiers' || verb === 'ListRecords') {
    if (url.searchParams.get('metadataPrefix') !== 'oai_dc') {
      return `${prefix}<error code="cannotDisseminateFormat">Only oai_dc is supported</error>${close}`;
    }
    const from = url.searchParams.get('from');
    const until = url.searchParams.get('until');
    const filtered = records.filter((record) => {
      const day = oaiDate(record.created_at).slice(0, 10);
      return (!from || day >= from.slice(0, 10)) && (!until || day <= until.slice(0, 10));
    });
    const body = filtered.map((record) => oaiRecord(record, verb === 'ListRecords')).join('');
    return `${prefix}<${verb}>${body}</${verb}>${close}`;
  }
  return `${prefix}<error code="badVerb">Unsupported verb</error>${close}`;
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function opdsTokenAuth(req, url) {
  const configured = process.env.OPDS_API_KEY;
  const email = String(process.env.OPDS_USER_EMAIL || '').trim().toLocaleLowerCase('tr');
  if (!configured || !email) return null;
  const header = String(req.headers.authorization || '');
  const supplied = url.searchParams.get('api_key')
    || (header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '');
  if (!supplied || supplied.length !== configured.length
    || !timingSafeEqual(Buffer.from(supplied), Buffer.from(configured))) return null;
  if (!pool) {
    const isLibrarian = email === 'librarian@example.edu.tr';
    if (email !== 'reader@example.edu.tr' && !isLibrarian) return null;
    return {
      userId: isLibrarian ? '44444444-4444-4444-4444-444444444444' : USER_ID,
      tenantId: TENANT_ID,
      email,
      displayName: isLibrarian ? 'Demo Kütüphaneci' : 'Demo Okuyucu',
      role: isLibrarian ? 'librarian' : 'reader',
    };
  }
  // The OPDS client sends an API key, not a cookie, so no session tenant is
  // bound here, and `users` is under FORCE row level security: resolving the email
  // under the env tenant only ever sees that tenant's rows, while the OPDS user
  // generally lives in another one. The tenant is therefore named explicitly by
  // OPDS_TENANT_ID and the lookup runs inside it. No config means no OPDS, which
  // is the fail-closed reading of what used to happen silently: the feed queried
  // whichever tenant the process was started with.
  const tenantId = String(process.env.OPDS_TENANT_ID || '').trim();
  if (!tenantId) return null;
  return runWithTenant(tenantId, () => withTenant(async (client) => {
    const { rows } = await client.query(
      'select id, tenant_id, email, display_name, role from users where email = $1 limit 1',
      [email],
    );
    if (!rows[0]) return null;
    return {
      userId: rows[0].id,
      tenantId: rows[0].tenant_id,
      email: rows[0].email,
      displayName: rows[0].display_name,
      role: rows[0].role,
    };
  }));
}

async function opdsFeed(auth, req) {
  const books = await listBooks(auth);
  const proto = req.headers['x-forwarded-proto'] || (isSecureRequest(req) ? 'https' : 'http');
  const base = `${proto}://${req.headers.host || 'localhost'}`;
  const updated = new Date().toISOString();
  const entries = books.map((book) => {
    const author = book.metadata?.authors?.[0];
    const authorName = author && typeof author === 'object'
      ? [author.given, author.family].filter(Boolean).join(' ')
      : (author || book.publisher || '');
    const type = book.format === 'epub' ? 'application/epub+zip' : 'application/pdf';
    const href = book.format === 'epub'
      ? `${base}/api/books/${book.id}/book.epub`
      : `${base}/api/books/${book.id}/file`;
    return `<entry>
  <title>${escapeXml(book.title)}</title>
  <id>urn:uuid:${escapeXml(book.id)}</id>
  <updated>${updated}</updated>
  ${authorName ? `<author><name>${escapeXml(authorName)}</name></author>` : ''}
  <dc:language>${escapeXml(book.language || 'tr')}</dc:language>
  ${book.publisher ? `<dc:publisher>${escapeXml(book.publisher)}</dc:publisher>` : ''}
  ${book.subjects?.length ? book.subjects.slice(0, 5).map((subject) => `<category term="${escapeXml(subject)}"/>`).join('\n  ') : ''}
  <link rel="http://opds-spec.org/acquisition" href="${escapeXml(href)}" type="${type}"/>
</entry>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/">
  <id>urn:uuid:${escapeXml(auth?.tenantId || requestTenant())}</id>
  <title>Akademik Platform</title>
  <updated>${updated}</updated>
  <link rel="self" href="${base}/opds" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  ${entries}
</feed>`;
}

async function listBooks(auth) {
  if (!pool) {
    const grants = await activeGrants(auth);
    return demoBooks.filter((book) => grantAllows(book, grants)).map((book) => normalizeBookVariant(exposeCover(book)));
  }
  const books = await withTenant(async (client) => {
    const { rows } = await client.query(
      `select w.id, w.title, w.subtitle, w.language, w.abstract, w.subjects, w.metadata, w.created_at,
              e.id as edition_id, e.edition, e.publisher, e.publication_year,
              (select array_agg(ci.collection_id::text)
                 from collection_items ci
                where ci.work_id = w.id) as collection_ids,
              a.id as asset_id, a.format, a.source_system, a.storage_key, a.page_count,
              a.allow_copy, a.allow_download, a.allow_print, a.watermark
         from works w
         join editions e on e.work_id = w.id
         join assets a on a.edition_id = e.id
        where (w.tenant_id is null or w.tenant_id = $1)
        order by w.created_at desc`,
      [requestTenant()],
    );
    return rows;
  });
  const grants = await activeGrants(auth);
  return books.filter((book) => grantAllows(book, grants)).map((book) => normalizeBookVariant(exposeCover(book)));
}

async function getBook(id, dbClient = null) {
  if (!pool) { const book = findBook(id); return book ? normalizeBookVariant(exposeCover(book)) : null; }
  const load = async (client) => {
    const { rows } = await client.query(
      `select w.id, w.title, w.subtitle, w.language, w.abstract, w.subjects, w.metadata, w.created_at,
              e.id as edition_id, e.edition, e.publisher, e.publication_year,
              (select array_agg(ci.collection_id::text)
                 from collection_items ci
                where ci.work_id = w.id) as collection_ids,
              a.id as asset_id, a.format, a.source_system, a.storage_key, a.page_count,
              a.allow_copy, a.allow_download, a.allow_print, a.watermark
         from works w
         join editions e on e.work_id = w.id
         join assets a on a.edition_id = e.id
        where (w.id = $1 or a.id = $1)
          and (w.tenant_id is null or w.tenant_id = $2)
        limit 1`,
      [id, requestTenant()],
    );
    return rows[0] ? normalizeBookVariant(exposeCover(rows[0])) : null;
  };
  return dbClient ? load(dbClient) : withTenant(load);
}

// Explain / summarise a selected passage. Off unless LIBREAD_AI_ENABLED=1 and fully
// configured; without a database there is no budget counter, so it stays off then too.
// The admin panel can narrow it and tune its limits (ai-settings.mjs); the token and model stay in
// the environment. get() needs no tenant because /api/config is public.
async function withPlainClient(fn) {
  const client = await pool.connect();
  try { return await fn(client); } finally { client.release(); }
}
const libraryApi = createLibraryApi({ withDb: pool ? withTenant : null, listBooks, getBook, canAccessBook, demoProgress });
// Institution administrators manage their own local accounts; needs a database.
// Creating and changing accounts is opt-in: only a deployment that owns its users sets it.
const userAdmin = pool
  ? createUserAdmin({ withTenant, currentTenant, enabled: process.env.LOCAL_USER_ADMIN === '1' }) : null;
const aiSettings = pool ? createSettingsStore({ withDb: withTenant, withPlain: withPlainClient }) : null;
const localDocsSettings = pool ? createLocalDocsSettings({ withDb: withTenant, withPlain: withPlainClient }) : null;
async function localDocumentsEnabled() {
  if (LOCAL_DOCS_PROTOTYPE) return true;
  if (!localDocsSettings) return false;
  return (await localDocsSettings.get()).enabled === true;
}
const aiSelection = createAiSelection({ withDb: pool ? withTenant : null, settings: aiSettings });
const translationSettings = pool ? createTranslationSettingsStore({ withDb: withTenant, withPlain: withPlainClient }) : null;
const translationService = createTranslationService({ withDb: pool ? withTenant : null, settings: translationSettings });

const downloadService = createDownloadService({
  // A callback, not TENANT_ID: the service is built once at startup but every call
  // runs inside a request, and a request's tenant is bound by runWithTenant().
  // Passing the env tenant here would make the service disagree with withTenant()
  // for anyone outside the env tenant.
  withTenant, getBook, tenantId: requestTenant, b2b: B2B_DOWNLOADS,
  // The authorization decision is the one /file already makes. The service used to
  // carry its own copy of the rule (allowedGrantIds) and the copies disagreed: a
  // tenant whose `download_grants_required` marker was false was allowed to download
  // titles /file refused with 404. Passing canAccessBook() in means "is this book in
  // the catalogue for me?" has exactly one answer.
  access: (book, auth, client) => canAccessBook(book, auth, client),
  // Which grants authorised the book, recorded on the ticket and re-checked on use.
  grantedIds: async (book, auth, client) => (await activeGrants(auth, client))
    .filter(grant => grantAllows(book, [grant]))
    .map(grant => grant.id),
});

// Which tenants a timer sweeps. This runs outside any request, so no tenant is
// bound and nothing can be inferred from the request; the list is read from the
// database instead of the env.
//
// `select id from tenants` returns exactly one row for the app role - tenants_self
// is `using (id = current_setting('app.tenant_id', true)::uuid)`, so the list would
// be whichever tenant that pooled connection last bound, and the sweeper would look
// correct while ignoring every other institution. The list therefore comes from a
// SECURITY DEFINER function that returns ids only (migration 024). Until that is
// applied to a database, the env tenant remains the single tenant a timer covers.
async function maintenanceTenantIds() {
  const client = await pool.connect();
  try {
    const { rows } = await client.query('select tenant_id from app.maintenance_tenants()');
    const ids = rows.map(row => row.tenant_id).filter(Boolean);
    return ids.length ? ids : [TENANT_ID];
  } catch (error) {
    // Not a migration problem, but the same answer a missing migration gets, for
    // three codes rather than one. Measured on PostgreSQL 16 with an empty schema:
    // `select * from app.maintenance_tenants()` fails with 3F000 (invalid_schema_name
    // - schema "app" does not exist), not 42883, because Postgres resolves the schema
    // before the function. 42883 is what remains if the schema exists but the
    // function does not, and 42501 is a missing EXECUTE grant, which is a deployment
    // mistake rather than "no such tenants" but must not silence the sweep either.
    // Catching only 42883 left the sweep throwing on a database that has no
    // `app` schema - which is every database today, and would have been the state
    // the first deploy of that code met. The code was merged but not yet shipped
    // when this was found; v136 runs the commit before it.
    if (error.code === '3F000' || error.code === '42P01' || error.code === '42883' || error.code === '42501') {
      console.warn(`[maintenance] app.maintenance_tenants unavailable (${error.code}); sweeping DEMO_TENANT_ID only`);
      return [TENANT_ID];
    }
    throw error;
  } finally {
    client.release();
  }
}

// `maintenance()` sweeps one tenant's tickets. It is called from a timer, not a
// request, so it must name the tenant itself: withTenant throws when nothing is
// bound, and the previous behaviour - silently reading the env tenant - is what
// the fail-closed change exists to stop. One tenant's failure must not stop the
// others: each is swept inside its own try, and the error is reported with the
// tenant so a broken institution is identifiable.
const downloadMaintenanceService = {
  async maintenance() {
    let ticketsDeleted = 0;
    let limitsDeleted = 0;
    for (const tenantId of await maintenanceTenantIds()) {
      try {
        const result = await runWithTenant(tenantId, () => downloadService.maintenance(tenantId));
        ticketsDeleted += result.ticketsDeleted;
        limitsDeleted += result.limitsDeleted;
      } catch (error) {
        console.warn(`[downloads] maintenance failed for tenant ${tenantId}:`, error.message);
      }
    }
    return { ticketsDeleted, limitsDeleted };
  },
};

// ---- book covers ----
// A cover is one small WebP (the editor's browser shrinks it before sending), stored next to the books under
// book-covers/ and recorded in works.metadata.cover = { key, version, ratio }. The storage key never leaves the
// server: clients see { version, ratio } and fetch the picture from GET /api/books/:id/cover, which applies the
// same access check as the book itself.
const COVER_MAX_BYTES = 400 * 1024;
const COVER_MAX_SIDE = 1200;

function webpSize(buffer) {
  if (buffer.length < 30 || buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP') return null;
  const kind = buffer.toString('latin1', 12, 16);
  let width; let height;
  if (kind === 'VP8 ') { width = buffer.readUInt16LE(26) & 0x3fff; height = buffer.readUInt16LE(28) & 0x3fff; }
  else if (kind === 'VP8L' && buffer[20] === 0x2f) { const bits = buffer.readUInt32LE(21); width = (bits & 0x3fff) + 1; height = ((bits >> 14) & 0x3fff) + 1; }
  else if (kind === 'VP8X') { width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)); height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)); }
  else return null;
  return width > 0 && height > 0 ? { width, height } : null;
}

async function readBytes(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// The row as the browser may see it: no storage key.
function exposeCover(row) {
  const cover = row?.metadata?.cover;
  if (!cover) return row;
  const { key, ...visible } = cover; // eslint-disable-line no-unused-vars
  return { ...row, metadata: { ...row.metadata, cover: visible } };
}

async function readCover(id) {
  if (!pool) return findBook(id)?.metadata?.cover || null;
  return withTenant(async (client) => {
    const { rows } = await client.query(
      "select metadata->'cover' as cover from works where id = $1 and (tenant_id is null or tenant_id = $2)",
      [id, requestTenant()],
    );
    return rows[0]?.cover || null;
  });
}

// cover = null removes it. Returns false when no row of this tenant was changed.
async function writeCover(id, cover) {
  if (!pool) {
    const book = findBook(id);
    if (!book) return false;
    book.metadata = { ...(book.metadata || {}) };
    if (cover) book.metadata.cover = cover; else delete book.metadata.cover;
    return true;
  }
  return withTenant(async (client) => {
    const result = cover
      ? await client.query(
        "update works set metadata = jsonb_set(coalesce(metadata, '{}'::jsonb), '{cover}', $1::jsonb) where id = $2 and tenant_id = $3",
        [JSON.stringify(cover), id, requestTenant()])
      : await client.query(
        "update works set metadata = coalesce(metadata, '{}'::jsonb) - 'cover' where id = $1 and tenant_id = $2",
        [id, requestTenant()]);
    return result.rowCount > 0;
  });
}

// The global catalogue is LibEdge's. A staff session (contract 3.2: the staff context is given only to verified staff) whose role is
// admin may edit it, through the catalog pool; nobody else can, and the database enforces that for the app role.
let staffTenantId = null;
async function isStaffTenant(tenantId) {
  if (!pool || !tenantId) return false;
  if (!staffTenantId) {
    const { rows } = await pool.query("select tenant_id as id from app.libedge_tenant_by_ref('staff', 'libedge')");
    staffTenantId = rows[0]?.id || null;
  }
  return staffTenantId !== null && String(staffTenantId) === String(tenantId);
}

async function canEditGlobalCatalogue(auth) {
  return auth?.role === 'admin' && await isStaffTenant(auth.tenantId);
}

async function workIsGlobal(id) {
  if (!pool) return false;
  return withTenant(async (client) => (await client.query('select 1 from works where id = $1 and tenant_id is null', [id])).rowCount > 0);
}

async function auditCatalogEdit(auth, workId, action, detail) {
  try {
    await withTenant((client) => client.query(
      `insert into audit_events (tenant_id, actor_id, action, object_type, object_id, payload)
       values ($1, $2, $3, 'work', $4, $5::jsonb)`,
      [requestTenant(), auth?.userId || null, action, workId, JSON.stringify(detail)],
    ));
  } catch (error) {
    console.warn('catalogue edit audit failed', error.message);
  }
}

// A record of the global catalogue is not written from here: the database refuses it (migration 022), which shows up as an
// update that changed no row. Say so, instead of answering "saved" for a change that was not made.
function requireWritten(result) {
  if (result.rowCount === 0) throw Object.assign(new Error('shared catalogue record'), { code: 'shared_record' });
}

async function updateBook(id, body) {
  if (!pool) {
    const book = findBook(id);
    if (!book) return null;
    if (body.title !== undefined) book.title = String(body.title).trim();
    if (body.subtitle !== undefined) book.subtitle = body.subtitle ? String(body.subtitle).trim() : null;
    if (body.language !== undefined) book.language = String(body.language).toLowerCase();
    if (body.publisher !== undefined) book.publisher = body.publisher || null;
    if (body.year !== undefined) book.publication_year = Number(body.year);
    if (body.subjects !== undefined) book.subjects = Array.isArray(body.subjects) ? body.subjects : [];
    if (body.authors !== undefined) {
      book.metadata = { ...(book.metadata || {}), authors: parseAuthors(body.authors) };
    }
    if (body.allow_copy !== undefined) book.allow_copy = asBool(body.allow_copy);
    if (body.allow_download !== undefined) book.allow_download = asBool(body.allow_download);
    if (body.allow_print !== undefined) book.allow_print = asBool(body.allow_print);
    if (body.watermark !== undefined) book.watermark = asBool(body.watermark);
    return book;
  }

  return withTenant(async (client) => {
    const workSets = [];
    const workValues = [];
    let workIndex = 1;
    const addWork = (column, value) => {
      workSets.push(`${column} = $${workIndex}`);
      workValues.push(value);
      workIndex += 1;
    };

    if (body.title !== undefined) addWork('title', String(body.title).trim());
    if (body.subtitle !== undefined) addWork('subtitle', body.subtitle ? String(body.subtitle).trim() : null);
    if (body.language !== undefined) addWork('language', String(body.language).toLowerCase());
    if (body.subjects !== undefined) {
      addWork('subjects', Array.isArray(body.subjects)
        ? body.subjects
        : String(body.subjects).split(/[;,]/).map((item) => item.trim()).filter(Boolean));
    }

    // The tenant comes from the session bound by runWithTenant(), not from the
    // process env. Every other query in this file already reads requestTenant();
    // these four were the exception, so a write was aimed at whichever tenant
    // the process was started with rather than the one the caller signed in to.
    if (workSets.length) {
      workValues.push(id, requestTenant());
      const written = await client.query(
        `update works set ${workSets.join(', ')}
          where id = $${workIndex} and tenant_id = $${workIndex + 1}`,
        workValues,
      );
      requireWritten(written);
    }

    if (body.authors !== undefined) {
      requireWritten(await client.query(
        `update works
            set metadata = jsonb_set(coalesce(metadata, '{}'::jsonb), '{authors}', $1::jsonb)
          where id = $2 and tenant_id = $3`,
        [JSON.stringify(parseAuthors(body.authors)), id, requestTenant()],
      ));
    }

    const editionSets = [];
    const editionValues = [];
    let editionIndex = 1;
    if (body.publisher !== undefined) {
      editionSets.push(`publisher = $${editionIndex}`);
      editionValues.push(body.publisher || null);
      editionIndex += 1;
    }
    if (body.year !== undefined) {
      editionSets.push(`publication_year = $${editionIndex}`);
      editionValues.push(Number(body.year));
      editionIndex += 1;
    }
    if (editionSets.length) {
      editionValues.push(id, requestTenant());
      requireWritten(await client.query(
        `update editions set ${editionSets.join(', ')}
          where work_id = $${editionIndex} and tenant_id = $${editionIndex + 1}`,
        editionValues,
      ));
    }

    const assetSets = [];
    const assetValues = [];
    let assetIndex = 1;
    const addAsset = (column, value) => {
      assetSets.push(`${column} = $${assetIndex}`);
      assetValues.push(value);
      assetIndex += 1;
    };
    if (body.allow_copy !== undefined) addAsset('allow_copy', asBool(body.allow_copy));
    if (body.allow_download !== undefined) addAsset('allow_download', asBool(body.allow_download));
    if (body.allow_print !== undefined) addAsset('allow_print', asBool(body.allow_print));
    if (body.watermark !== undefined) addAsset('watermark', asBool(body.watermark));
    if (assetSets.length) {
      assetValues.push(id, requestTenant());
      await client.query(
        `update assets set ${assetSets.join(', ')}
          where edition_id in (
            select id from editions where work_id = $${assetIndex} and tenant_id = $${assetIndex + 1}
          )`,
        assetValues,
      );
    }

    const { rows } = await client.query(
      `select w.id, w.title, w.subtitle, w.language, w.abstract, w.subjects, w.metadata, w.created_at,
              e.publisher, e.publication_year,
              (select array_agg(ci.collection_id::text)
                 from collection_items ci
                where ci.work_id = w.id) as collection_ids,
              a.id as asset_id, a.format, a.source_system, a.storage_key, a.page_count,
              a.allow_copy, a.allow_download, a.allow_print, a.watermark
         from works w
         join editions e on e.work_id = w.id
         join assets a on a.edition_id = e.id
        where (w.id = $1 or a.id = $1)
          and (w.tenant_id is null or w.tenant_id = $2)
        limit 1`,
      [id, requestTenant()],
    );
    return rows[0] || null;
  });
}


async function searchBooks(query, auth) {
  const q = String(query || '').trim();
  if (!q) return listBooks(auth);
  if (!pool) {
    const grants = await activeGrants(auth);
    return demoBooks.filter((book) =>
      grantAllows(book, grants)
      && catalogMatches([book.title, book.subtitle, book.abstract, ...(book.subjects || []), JSON.stringify(book.metadata?.authors || []), book.publisher, book.publication_year], q),
    );
  }
  const books = await withTenant(async (client) => {
    // Language-aware: use the work's own FTS dictionary, fold Turkish
    // diacritics for substring and trigram matching, and rank stem hits first.
    const { rows } = await client.query(
      `select w.id, w.title, w.subtitle, w.language, w.abstract, w.subjects, w.metadata, w.created_at,
              e.id as edition_id, e.edition, e.publisher, e.publication_year,
              (select array_agg(ci.collection_id::text)
                 from collection_items ci
                where ci.work_id = w.id) as collection_ids,
              a.id as asset_id, a.format, a.source_system, a.storage_key, a.page_count,
              a.allow_copy, a.allow_download, a.allow_print, a.watermark,
              ts_rank(ts.vector, ts.query) as rank,
              (folded.folded_text like '%' || q.folded || '%') as phrase_hit
         from works w
         join editions e on e.work_id = w.id
         join assets a on a.edition_id = e.id
         cross join lateral (
           select case
                    when lower(coalesce(w.language, 'tr')) like 'en%' then 'english'::regconfig
                    when lower(coalesce(w.language, 'tr')) like 'tr%' then 'turkish'::regconfig
                    else 'simple'::regconfig
                  end as cfg,
                  concat_ws(' ', w.title, w.subtitle, coalesce(w.abstract, ''),
                            array_to_string(w.subjects, ' ')) as document
         ) lang
         cross join lateral (
           select concat_ws(' ', e.publisher, e.publication_year::text,
             (select string_agg(case when jsonb_typeof(author) = 'string' then author #>> '{}'
               else concat_ws(' ', author->>'given', author->>'family') end, ' ')
              from jsonb_array_elements(case when jsonb_typeof(w.metadata->'authors') = 'array'
                then w.metadata->'authors' else '[]'::jsonb end) author)) as document
         ) extra
         cross join lateral (
           select to_tsvector(lang.cfg, extra.document) as extra_vector,
                  to_tsvector(lang.cfg, lang.document) as vector,
                  websearch_to_tsquery(lang.cfg, $2) as query
         ) ts
         cross join lateral (
           select translate(lower(extra.document), 'çğıöşü', 'cgiosu') as extra_text,
                  translate(lower(lang.document), 'çğıöşü', 'cgiosu') as folded_text,
                  translate(lower(coalesce(w.title, '')), 'çğıöşü', 'cgiosu') as folded_title
         ) folded
         cross join lateral (
           select translate(lower($2), 'çğıöşü', 'cgiosu') as folded
         ) q
        where (w.tenant_id is null or w.tenant_id = $1)
          and (
            folded.folded_text like '%' || q.folded || '%'
            or ts.vector @@ ts.query
            or word_similarity(q.folded, folded.folded_title) >= 0.55
            or folded.extra_text like '%' || q.folded || '%'
            or (ts.vector || ts.extra_vector) @@ ts.query
            or (q.folded !~ '^[0-9]+$' and word_similarity(q.folded, folded.extra_text) >= 0.55)
          )
        order by (folded.folded_text like '%' || q.folded || '%'
                    or ts.vector @@ ts.query
                    or word_similarity(q.folded, folded.folded_title) >= 0.55) desc,
                 phrase_hit desc,
                 greatest(ts_rank(ts.vector, ts.query),
                          word_similarity(q.folded, folded.folded_title)) desc,
                 w.created_at desc
        limit 50`,
      [requestTenant(), q],
    );
    return rows;
  });
  const grants = await activeGrants(auth);
  return books.filter((book) => grantAllows(book, grants)).map((book) => normalizeBookVariant(exposeCover(book)));
}

async function listAnnotations(assetId, userId, { all = false } = {}) {
  if (!pool) {
    return demoAnnotations.filter((item) => item.user_id === userId && (all || item.asset_id === assetId));
  }
  return withTenant(async (client) => {
    // `all` backs the "Notlarım" page: the signed-in reader's own notes across books. It is
    // scoped to user_id and to the session tenant by RLS; it is never an admin view.
    const { rows } = await client.query(
      all
        ? `select id, asset_id, anchor, color, note, selected_text, tags, status, created_at, updated_at, version
             from annotations
            where user_id = $1 and status = 'active'
            order by created_at desc
            limit 500`
        : `select id, asset_id, anchor, color, note, selected_text, tags, status, created_at, updated_at, version
             from annotations
            where asset_id = $1 and user_id = $2
            order by created_at asc`,
      all ? [userId] : [assetId, userId],
    );
    return rows;
  });
}

async function annotationMutation(method, id, body, userId) {
  const context = { method, id, body, userId, tenantId: TENANT_ID };
  if (!pool) return mutateDemoAnnotation(context);
  return withTenant(async client => {
    // withTenant leases a connection; this unit needs an explicit transaction.
    await client.query('begin');
    await client.query("select set_config('app.user_id', $1, true)", [userId]);
    try {
      const result = await mutateAnnotation(client, context);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  });
}

async function getProgress(assetId, userId) {
  if (!pool) return demoProgress.get(`${userId}:${assetId}`) || null;
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select asset_id, anchor, percent, updated_at
         from reading_progress
        where asset_id = $1 and user_id = $2`,
      [assetId, userId],
    );
    return rows[0] || null;
  });
}

async function saveProgress(body, userId) {
  if (!body.assetId || !body.anchor) throw new Error('assetId and anchor are required');
  const row = {
    asset_id: body.assetId,
    anchor: body.anchor,
    percent: Number(body.percent || 0),
    updated_at: new Date().toISOString(),
  };
  if (!pool) {
    row.user_id = userId;
    demoProgress.set(`${userId}:${body.assetId}`, row);
    return row;
  }
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `insert into reading_progress (tenant_id, user_id, asset_id, anchor, percent, updated_at)
       values ($1, $2, $3, $4::jsonb, $5, now())
       on conflict (user_id, asset_id)
       do update set anchor = excluded.anchor, percent = excluded.percent, updated_at = now()
       returning asset_id, anchor, percent, updated_at`,
      [requestTenant(), userId, body.assetId, JSON.stringify(body.anchor), Number(body.percent || 0)],
    );
    return rows[0];
  });
}

function findBook(id) {
  return demoBooks.find((book) => book.id === id || book.asset_id === id);
}

async function resolveStorageKey(id) {
  if (!pool) return findBook(id)?.storage_key || null;
  return withTenant(async (client) => {
    const { rows } = await client.query(
      `select a.storage_key
         from assets a
         join editions e on e.id = a.edition_id
         join works w on w.id = e.work_id
        where (w.id = $1 or a.id = $1)
          and (w.tenant_id is null or w.tenant_id = $2)
        limit 1`,
      [id, requestTenant()],
    );
    return rows[0]?.storage_key || null;
  });
}

async function listOcrPages(assetId) {
  const dir = path.join(PUBLIC_DIR, 'ocr', assetId);
  try {
    const files = await readdir(dir);
    return files
      .map((name) => /^page-(\d{3})\.hocr$/.exec(name))
      .filter(Boolean)
      .map((match) => Number(match[1]))
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

async function detectUploadFormat(destination) {
  const handle = await open(destination, 'r');
  const magic = Buffer.alloc(5);
  await handle.read(magic, 0, 5, 0);
  await handle.close();
  if (magic.toString('latin1') === '%PDF-') return 'pdf';
  if (magic[0] === 0x50 && magic[1] === 0x4b) {
    try {
      const zip = await JSZip.loadAsync(await readFile(destination));
      const mimetype = zip.file('mimetype');
      if (mimetype && (await mimetype.async('string')).trim() === 'application/epub+zip') {
        return 'epub';
      }
    } catch {
      return null;
    }
  }
  return null;
}

// Admin-facing message for an EPUB that cannot be stamped. The client shows this
// verbatim on a 422, so it names the real consequence instead of the parser error.
const UPLOAD_EPUB_UNSTAMPABLE = 'EPUB indirilemiyor: dosya filigran eklenemeyecek şekilde biçimlendirilmiş';

// Audit payloads are readable by tenant admins, so a raw error string must not
// carry identity (the stamping lines contain user id/email) or file contents.
// Watermark failures are short and structural; anything else is clamped.
function deliveryErrorDetail(message) {
  const text = typeof message === 'string' ? message : '';
  const scrubbed = text
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/[\w.+-]+@[\w.-]+/g, '<email>')
    .trim();
  return scrubbed.slice(0, 200) || 'unknown delivery error';
}

// Reads one uploaded PDF/EPUB from a multipart request into PUBLIC_DIR, checks it (size, real format, an EPUB that
// can be watermarked) and counts the pages. Shared by "new work" (handleUpload) and "add a file to a work".
// On any rejection the stored file is removed again; on success the caller owns it.
async function receiveUploadedFile(req) {
  const MAX_BYTES = 300 * 1024 * 1024;
  const fields = {};
  let fileMeta = null;
  let writePromise = null;

  const busboy = Busboy({
    headers: req.headers,
    limits: { fileSize: MAX_BYTES, files: 1, fields: 30 },
  });

  busboy.on('field', (name, value) => {
    fields[name] = value;
  });

  busboy.on('file', (name, file, info) => {
    if (fileMeta) {
      file.resume();
      return;
    }
    const id = randomUUID();
    const storageKey = `uploads/${id}.upload`;
    const destination = path.join(PUBLIC_DIR, storageKey);
    const hash = createHash('sha256');
    let bytes = 0;
    let truncated = false;
    file.on('data', (chunk) => {
      hash.update(chunk);
      bytes += chunk.length;
    });
    file.on('limit', () => {
      truncated = true;
    });

    const stream = createWriteStream(destination);
    file.pipe(stream);
    fileMeta = {
      id,
      storageKey,
      destination,
      filename: info.filename || 'upload.pdf',
      mimeType: info.mimeType,
      truncated: () => truncated,
    };
    writePromise = new Promise((resolve, reject) => {
      stream.on('finish', resolve);
      stream.on('error', reject);
      file.on('error', reject);
    }).then(() => {
      fileMeta.sha256 = hash.digest('hex');
      fileMeta.size = bytes;
    });
  });

  const parsed = new Promise((resolve, reject) => {
    busboy.on('close', resolve);
    busboy.on('error', reject);
    req.on('error', reject);
  });

  req.pipe(busboy);
  await parsed;
  if (writePromise) await writePromise;

  if (!fileMeta) throw new Error('PDF or EPUB file is required');
  if (fileMeta.truncated()) {
    await unlink(fileMeta.destination).catch(() => {});
    throw new Error('file too large');
  }
  if (fileMeta.size < 5) {
    await unlink(fileMeta.destination).catch(() => {});
    throw new Error('empty file');
  }

  const format = await detectUploadFormat(fileMeta.destination);
  if (!format) {
    await unlink(fileMeta.destination).catch(() => {});
    throw new Error('not a PDF or EPUB');
  }
  const finalKey = `uploads/${fileMeta.id}.${format}`;
  const finalPath = path.join(PUBLIC_DIR, finalKey);
  await rename(fileMeta.destination, finalPath);
  fileMeta.storageKey = finalKey;
  fileMeta.destination = finalPath;

  let pageCount = null;
  if (format === 'pdf' && fileMeta.size <= 150 * 1024 * 1024) {
    try {
      const buffer = await readFile(fileMeta.destination);
      const pdf = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
      pageCount = pdf.getPageCount();
    } catch (error) {
      console.warn('[upload] page count failed:', error.message);
    }
  }

  // An EPUB that cannot be stamped is readable online but never downloadable, and
  // the only symptom is a 409 much later. Reject it at ingest instead: the same
  // parse/validate path as a real download, run against the stored bytes.
  if (format === 'epub') {
    let stampable = null;
    try {
      stampable = await inspectWatermarkable(await readFile(fileMeta.destination), 'epub');
    } catch (error) {
      await unlink(fileMeta.destination).catch(() => {});
      console.warn('[upload] EPUB rejected, cannot be watermarked:', error.message);
      throw Object.assign(new Error(`${UPLOAD_EPUB_UNSTAMPABLE}: ${error.message}`), {
        statusCode: 422, code: 'EPUB_UNSTAMPABLE',
      });
    }
    if (!stampable.documents?.length) console.warn('[upload] EPUB stamped no documents');
  }
  return { fields, fileMeta, format, pageCount };
}

async function handleUpload(req, auth) {
  const { fields, fileMeta, format, pageCount } = await receiveUploadedFile(req);

  const title = String(fields.title || path.basename(fileMeta.filename, path.extname(fileMeta.filename))).trim() || 'Adsız';
  const subtitle = fields.subtitle ? String(fields.subtitle).trim() : null;
  const language = fields.language === 'en' ? 'en' : 'tr';
  const publisher = fields.publisher ? String(fields.publisher).trim() : null;
  const year = fields.year ? Number(fields.year) : null;
  // The panel offers book / article / thesis; anything else falls back to the old default
  // instead of writing an arbitrary value into a constrained column.
  const contentType = ['monograph', 'article', 'thesis'].includes(fields.contentType)
    ? fields.contentType : 'monograph';
  const subjects = String(fields.subjects || '')
    .split(/[;,]/)
    .map((item) => item.trim())
    .filter(Boolean);
  const authors = parseAuthors(fields.authors);

  if (!pool) {
    if (demoHashes.has(fileMeta.sha256)) {
      await unlink(fileMeta.destination).catch(() => {});
      throw new Error('already uploaded');
    }
    const assetId = randomUUID();
    const workId = randomUUID();
    demoHashes.add(fileMeta.sha256);
    const book = {
      id: workId,
      title,
      subtitle,
      language,
      content_type: contentType,
      abstract: null,
      subjects,
      publisher,
      publication_year: year,
      asset_id: assetId,
      storage_key: fileMeta.storageKey,
      sha256: fileMeta.sha256,
      source_system: 'upload',
      format,
      page_count: pageCount,
      metadata: { authors },
    };
    demoBooks.unshift(book);
    return book;
  }

  let committed = false;
  let remoteKey = null;
  try {
    const book = await withTenant(async (client) => {
      const duplicate = await client.query(
        "select id from assets where source_system = 'upload' and source_id = $1 limit 1",
        [fileMeta.sha256],
      );
      if (duplicate.rowCount > 0) throw new Error('already uploaded');
      if (assetStorage.driver === 'r2') {
        remoteKey = await assetStorage.put(fileMeta.storageKey, await readFile(fileMeta.destination),
          format === 'epub' ? 'application/epub+zip' : 'application/pdf');
        fileMeta.storageKey = remoteKey;
      }

      await client.query('begin');
      try {
        const work = await client.query(
          `insert into works (tenant_id, content_type, title, subtitle, language, abstract, subjects, metadata)
           values ($1, $2, $3, $4, $5, null, $6, $7::jsonb)
           returning id`,
          [requestTenant(), contentType, title, subtitle, language, subjects, JSON.stringify({ uploaded: true, authors, uploaded_by: auth?.userId || null })],
        );
        const edition = await client.query(
          `insert into editions (tenant_id, work_id, publisher, publication_year, license_note, rights_note)
           values ($1, $2, $3, $4, $5, $6)
           returning id`,
          [
            requestTenant(),
            work.rows[0].id,
            publisher,
            Number.isFinite(year) ? year : null,
            'Uploaded by operator; rights confirmed.',
            'Local scaffold upload.',
          ],
        );
        const asset = await client.query(
          `insert into assets
             (tenant_id, edition_id, format, storage_key, page_count, quality_score,
              source_system, source_id, source_checksum, harvested_at, access_status)
           values ($1, $2, $3, $4, $5, null, 'upload', $6, $6, now(), 'open')
           returning id`,
          [requestTenant(), edition.rows[0].id, format, fileMeta.storageKey, pageCount, fileMeta.sha256],
        );
        await client.query('commit');
        committed = true;
        return { workId: work.rows[0].id, assetId: asset.rows[0].id };
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      }
    });

    const saved = await getBook(book.workId);
    if (!saved) throw new Error('book insert failed');
    if (format === 'pdf' || format === 'epub') {
      // Indexed under the institution that owns the new work (the request's tenant), not the server's default tenant.
      void indexAsset({
        pool,
        tenantId: requestTenant(),
        assetId: saved.asset_id,
        storageKey: fileMeta.storageKey,
        publicDir: PUBLIC_DIR,
      }).catch((error) => console.warn('[index] upload indexing failed:', error.message));
    }
    return saved;
  } catch (error) {
    if (!committed) {
      await unlink(fileMeta.destination).catch(() => {});
      if (remoteKey) await assetStorage.remove(remoteKey).catch(() => console.warn('[storage] failed upload orphan requires cleanup'));
    }
    throw error;
  } finally {
    if (assetStorage.driver === 'r2') await unlink(fileMeta.destination).catch(() => {});
  }
}

// "Add a file to a work": one more file (the other format, e.g. an EPUB next to a PDF) on a work of THIS institution.
//  - the file goes to the work's first edition (one is created if the work has none); a format that edition already has is refused;
//  - a format that ANY edition of the work already has is refused;
//  - it inherits the most restrictive access settings among the work's existing files, so adding an EPUB never opens a restricted PDF;
//  - works of the shared catalogue are not changed from here (409 shared_record);
//  - the audit record and the new file are written in one transaction.
function addAssetError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

async function handleAddWorkAsset(req, auth, workId) {
  // Checked before the body is read, so a refused request does not store a large file first.
  try {
    if (!pool) {
      if (!demoBooks.some((book) => book.id === workId)) throw addAssetError('work not found', 404);
    } else {
      const work = await withTenant((client) => client.query(
        'select tenant_id from works where id = $1 and (tenant_id is null or tenant_id = $2)',
        [workId, requestTenant()],
      ));
      if (!work.rows[0]) throw addAssetError('work not found', 404);
      if (work.rows[0].tenant_id === null) throw addAssetError('shared_record', 409);
    }
  } catch (error) {
    req.resume();
    throw error;
  }

  const { fileMeta, format, pageCount } = await receiveUploadedFile(req);

  if (!pool) {
    const siblings = demoBooks.filter((book) => book.id === workId);
    if (siblings.some((book) => (book.format || 'pdf') === format)) {
      await unlink(fileMeta.destination).catch(() => {});
      throw addAssetError('format_exists', 409);
    }
    if (demoHashes.has(fileMeta.sha256)) {
      await unlink(fileMeta.destination).catch(() => {});
      throw new Error('already uploaded');
    }
    demoHashes.add(fileMeta.sha256);
    const added = {
      ...siblings[0], asset_id: randomUUID(), storage_key: fileMeta.storageKey, sha256: fileMeta.sha256,
      source_system: 'upload', format, page_count: pageCount,
    };
    demoBooks.push(added);
    return { work_id: workId, edition_id: siblings[0].edition_id || null, asset_id: added.asset_id, format, page_count: pageCount };
  }

  let committed = false;
  let remoteKey = null;
  try {
    const result = await withTenantTx(async (client, tenantId) => {
      // Lock the work row: two people adding at once cannot both create an edition or both add the same format.
      const work = await client.query('select id from works where id = $1 and tenant_id = $2 for update', [workId, tenantId]);
      if (!work.rows[0]) throw addAssetError('work not found', 404);
      let edition = (await client.query('select id from editions where work_id = $1 order by created_at, id limit 1', [workId])).rows[0];
      // Every file of the work, in whichever edition it sits (imported catalogues keep one edition per file): the same-format
      // check and the inherited access settings must not depend on which edition happens to be first.
      const siblings = (await client.query(
        `select a.id, a.format, a.access_status, a.allow_copy, a.allow_download, a.allow_print, a.watermark
           from assets a join editions e on e.id = a.edition_id
          where e.work_id = $1 order by a.created_at, a.id`,
        [workId],
      )).rows;
      if (siblings.some((asset) => asset.format === format)) throw addAssetError('format_exists', 409);
      const duplicate = await client.query(
        "select id from assets where source_system = 'upload' and source_id = $1 limit 1",
        [fileMeta.sha256],
      );
      if (duplicate.rowCount > 0) throw new Error('already uploaded');
      if (!edition) {
        edition = (await client.query(
          `insert into editions (tenant_id, work_id, license_note, rights_note)
           values ($1, $2, 'Uploaded by operator; rights confirmed.', 'Local scaffold upload.')
           returning id`,
          [tenantId, workId],
        )).rows[0];
      }
      if (assetStorage.driver === 'r2') {
        remoteKey = await assetStorage.put(fileMeta.storageKey, await readFile(fileMeta.destination),
          format === 'epub' ? 'application/epub+zip' : 'application/pdf');
        fileMeta.storageKey = remoteKey;
      }
      // The most restrictive settings among the existing files win: a new file never opens what any existing file keeps closed.
      const sibling = siblings.length ? {
        access_status: siblings.some((a) => a.access_status === 'restricted') ? 'restricted'
          : siblings.some((a) => a.access_status === 'embargoed') ? 'embargoed' : 'open',
        allow_copy: siblings.every((a) => a.allow_copy),
        allow_download: siblings.every((a) => a.allow_download),
        allow_print: siblings.every((a) => a.allow_print),
        watermark: siblings.some((a) => a.watermark),
      } : null;
      const inserted = await client.query(
        `insert into assets
           (tenant_id, edition_id, format, storage_key, page_count, quality_score,
            source_system, source_id, source_checksum, harvested_at,
            access_status, allow_copy, allow_download, allow_print, watermark)
         values ($1, $2, $3, $4, $5, null, 'upload', $6, $6, now(), $7, $8, $9, $10, $11)
         returning id`,
        [tenantId, edition.id, format, fileMeta.storageKey, pageCount, fileMeta.sha256,
          sibling?.access_status ?? 'open', sibling?.allow_copy ?? true, sibling?.allow_download ?? true,
          sibling?.allow_print ?? true, sibling?.watermark ?? true],
      );
      await client.query(
        `insert into audit_events (tenant_id, actor_id, action, object_type, object_id, payload)
         values ($1, $2, 'work.asset.add', 'work', $3, $4::jsonb)`,
        [tenantId, auth?.userId || null, workId, JSON.stringify({
          asset_id: inserted.rows[0].id, edition_id: edition.id, format, page_count: pageCount, inherited_access: Boolean(sibling),
        })],
      );
      return { assetId: inserted.rows[0].id, editionId: edition.id, tenantId };
    });
    committed = true;
    // Indexed under the institution that owns the work (the request's tenant), not the demo default.
    void indexAsset({
      pool, tenantId: result.tenantId, assetId: result.assetId, storageKey: fileMeta.storageKey, publicDir: PUBLIC_DIR,
    }).catch((error) => console.warn('[index] added file indexing failed:', error.message));
    return { work_id: workId, edition_id: result.editionId, asset_id: result.assetId, format, page_count: pageCount };
  } catch (error) {
    if (!committed) {
      await unlink(fileMeta.destination).catch(() => {});
      if (remoteKey) await assetStorage.remove(remoteKey).catch(() => console.warn('[storage] failed upload orphan requires cleanup'));
    }
    // The same file is already stored somewhere (the index is unique over all institutions).
    if (error?.code === '23505') throw new Error('already uploaded');
    throw error;
  } finally {
    if (assetStorage.driver === 'r2') await unlink(fileMeta.destination).catch(() => {});
  }
}

async function servePdf(req, res, storageKey) {
  return serveStoredAsset(assetStorage, req, res, storageKey);
}

// The public demo (/demo/): the real reader page, with a script that answers its API in the browser (public/demo/shim.js), so a
// visitor's notes never leave their browser. The server's part is small and public by design: that page, the script, and two fixed
// public-domain NASA files (named by fixed ids, so nothing else in the catalogue is reachable this way).
const DEMO_DIR = path.join(PUBLIC_DIR, 'demo');
const DEMO_FILES = new Map([
  ['/demo/shim.js', { file: 'shim.js', type: 'text/javascript; charset=utf-8' }],
  ['/demo/guide.js', { file: 'guide.js', type: 'text/javascript; charset=utf-8' }],
  ['/demo/CREDITS.md', { file: 'CREDITS.md', type: 'text/markdown; charset=utf-8' }],
]);
const DEMO_BOOK_FILES = new Map([
  ['de000000-0000-4000-8000-00000000b001/book.epub', { file: 'earth-at-night.epub', type: 'application/epub+zip' }],
  ['de000000-0000-4000-8000-00000000b002/file', { file: 'earth-as-art.pdf', type: 'application/pdf' }],
]);

async function serveDemoFile(req, res, entry, { cache = 'public, max-age=3600' } = {}) {
  const filePath = path.join(DEMO_DIR, entry.file);
  let info;
  try { info = await stat(filePath); } catch { json(res, 404, { error: 'not found' }); return; }
  const headers = { 'content-type': entry.type, 'accept-ranges': 'bytes', 'cache-control': cache, 'x-content-type-options': 'nosniff' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  let start = 0;
  let end = info.size - 1;
  let status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), info.size - 1); }
    else { start = Math.max(0, info.size - Number(range[2])); }
    if (start > end || start >= info.size) { res.writeHead(416, { 'content-range': `bytes */${info.size}` }); res.end(); return; }
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${info.size}`;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(filePath, { start, end }).pipe(res);
}

async function serveDemo(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) { json(res, 405, { error: 'method not allowed' }); return; }
  if (pathname === '/demo/') {
    let html;
    try { html = await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8'); } catch { json(res, 404, { error: 'not found' }); return; }
    if (ASSET_VERSION) html = versionShellAssets(html, ASSET_VERSION);
    // the script goes first, so it is in place before the page's own scripts run
    html = html.replace('<head>', '<head><script src="/demo/shim.js"></script><script src="/demo/guide.js" defer></script>');
    const body = Buffer.from(html, 'utf8');
    res.writeHead(200, {
      'content-type': MIME['.html'], 'content-length': body.length, 'cache-control': 'no-cache',
      'cloudflare-cdn-cache-control': 'no-store', 'cdn-cache-control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  const entry = DEMO_FILES.get(pathname);
  if (!entry) { json(res, 404, { error: 'not found' }); return; }
  const noStore = entry.file === 'shim.js' || entry.file === 'guide.js';
  await serveDemoFile(req, res, entry, noStore ? { cache: 'no-cache' } : undefined);
}

// Paths owned by the two full-page areas (reader workspace and admin panel). They are
// answered with index.html so a reload, a bookmark or a shared link reaches the same screen;
// the client router then picks the view. Kept as one expression on purpose: it is the list
// the tests walk, and /api, /demo, /opds and static files must never match it.
const APP_PAGE_PATH = /^\/(?:admin(?:\/(?:works(?:\/[^/]+)?|collections(?:\/[^/]+)?|files|users(?:\/[^/]+)?|settings|system|audit))?|documents|favorites|history|notes)\/?$/;

async function serveStatic(req, res, pathname) {  const requested = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.resolve(PUBLIC_DIR, '.' + requested);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    json(res, 403, { error: 'forbidden' });
    return;
  }
  // Check the *resolved* path, not the raw URL: encoded slashes/dots must not
  // escape an allowed prefix into uploads/ or ocr/.
  const relative = '/' + path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/');
  const allowedFiles = new Set([
    '/book-variants.mjs', '/board-clip.mjs', '/book-links.mjs', '/library.mjs', '/library-model.mjs', '/library.css', '/library-designs.mjs', '/library-covers.mjs','/reader-appearance.mjs','/subject-groups.mjs','/library-designs.css', '/design-init.js',
    '/index.html', '/app.js', '/styles.css', '/i18n.mjs', '/citations.mjs', '/pdf-structure.mjs',
    '/search.mjs', '/epub-engine.mjs', '/epub-touch-bridge.js', '/random-id.mjs', '/offline.mjs', '/downloads.mjs', '/ocr-layer.mjs', '/read-aloud.mjs', '/read-aloud-sources.mjs', '/local-documents.mjs', '/admin-workspace.mjs', '/sw.js', '/manifest.webmanifest',
    '/router.mjs', '/admin-panel.mjs', '/admin-users.mjs', '/admin-warnings.mjs', '/documents-page.mjs', '/local-folders.mjs', '/notes-page.mjs', '/ui.mjs', '/access-rules.mjs', '/shell.css',
    // Browsers request /favicon.ico on their own when a page declares no icon,
    // and Safari still prefers it over <link rel="icon">. It is the only file at
    // the root that is not a module, so it is listed explicitly.
    '/favicon.ico',
  ]);
  const allowedPrefixes = ['/icons/', '/vendor/', '/covers/'];
  if (relative.includes('..') || (!allowedFiles.has(relative) && !allowedPrefixes.some((prefix) => relative.startsWith(prefix)))) {
    json(res, 404, { error: 'not found' });
    return;
  }
  let info;
  try {
    info = await stat(filePath);
  } catch {
    json(res, 404, { error: 'not found' });
    return;
  }
  if (!info.isFile()) {
    json(res, 404, { error: 'not found' });
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const noCache = ['.html', '.js', '.mjs', '.css', '.hocr'].includes(ext);
  // Cloudflare may keep a response for hours whatever the origin says. Two things must never be kept there:
  // the page itself and the service worker (they name the build), and a script or style requested under a
  // build token that is not the running one: this server answers it with the CURRENT file, so an edge that
  // stored it would pair the old page with new code under the old URL. The CDN-specific header is the one
  // Cloudflare documents for overriding its own caching of an origin response.
  const requestedToken = new URL(req.url, 'http://localhost').searchParams.get('v');
  const wrongToken = Boolean(ASSET_VERSION && requestedToken && requestedToken !== ASSET_VERSION && ['.js', '.mjs', '.css'].includes(ext));
  const edgeNever = ext === '.html' || relative === '/sw.js' || wrongToken;
  const edgeHeaders = edgeNever ? { 'cloudflare-cdn-cache-control': 'no-store', 'cdn-cache-control': 'no-store' } : {};
  // index.html is the one file served with a mutable body: the asset version
  // token is stamped in at response time so it always matches the running build.
  if (ext === '.html' && (ASSET_VERSION || BRANDING.institution)) {
    let html;
    try {
      html = await readFile(filePath, 'utf8');
    } catch {
      json(res, 404, { error: 'not found' });
      return;
    }
    if (BRANDING.institution) html = institutionHtml(html, { name: BRAND_NAME, logoUrl: brandLogo?.url });
    const body = Buffer.from(versionShellAssets(html, ASSET_VERSION), 'utf8');
    res.writeHead(200, {
      'content-type': MIME[ext],
      'content-length': body.length,
      'cache-control': 'no-cache',
      ...edgeHeaders,
    });
    res.end(body);
    return;
  }
  if (BRANDING.institution && relative === '/manifest.webmanifest') {
    const body = Buffer.from(institutionManifest(await readFile(filePath, 'utf8'), { name: BRAND_NAME }), 'utf8');
    res.writeHead(200, { 'content-type': MIME[ext], 'content-length': body.length, 'cache-control': 'no-cache' });
    res.end(body);
    return;
  }
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': info.size,
    'cache-control': ext === '.pdf' ? 'private, max-age=0' : (wrongToken ? 'no-store' : (noCache ? 'no-cache' : 'public, max-age=3600')),
    ...edgeHeaders,
  });
  createReadStream(filePath).pipe(res);
}

await mkdir(UPLOAD_DIR, { recursive: true });

if (BRANDING.institution) {
  // Fail at startup, not on the first visitor, if index.html and branding.mjs drifted apart.
  institutionHtml(await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8'), { name: BRAND_NAME });
  console.log(`[brand] institution mode: ${BRAND_NAME}${brandLogo ? ' (with logo)' : ''}`);
  if (process.env.LIBEDGE_SSO_PUBLIC_KEYS) console.log('[brand] LibEdge sign-in is off in institution mode; LIBEDGE_SSO_PUBLIC_KEYS is ignored');
}

// The very first statement in the request handler binds the tenant, so every
// withTenant call anywhere below it - through download-tickets, annotation
// sync, uploads - reads the signed-in user's tenant without being changed.
const BRIDGE_PREFIX = '/api/libedge/v1';

const server = http.createServer(async (req, res) => {
  // The bridge is answered before any tenant is bound, and deliberately outside
  // runWithTenant. Its callers have no session and no cookie: a LibEdge worker signs in
  // as nobody. Binding the session tenant (or the demo tenant) first would give the
  // bridge a tenant context it never asked for, and any future bridge code that reached
  // for requestTenant() would then read an arbitrary tenant's rows and appear to work.
  // Outside the binding, that mistake throws instead. The bridge's own tenant comes from
  // the request path and is bound in libedge-bridge-db.mjs for the duration of one
  // transaction.
  if (isBridgePath(req.url)) {
    return handleBridgeRoute(req, res);
  }
  const boundTenant = readSession(req)?.tenantId || TENANT_ID;
  // /opds carries no session cookie. Re-binding the request to the OPDS tenant
  // once the token has been checked is what makes listBooks and opdsFeed agree
  // with the tenant opdsTokenAuth resolved; otherwise the feed queries the env
  // tenant and returns an empty catalogue to a correctly authenticated client.
  const opdsTenant = await opdsTenantFor(req);
  return runWithTenant(opdsTenant || boundTenant, () => handleRequest(req, res));
});

// Prefix check on the raw path, before parsing: the bridge must be recognisable even
// when the URL is malformed, otherwise a request that `new URL` rejects would be
// answered by the app's 400 instead of the bridge's error shape.
function isBridgePath(rawUrl) {
  const path = String(rawUrl || '').split('?')[0];
  return path === BRIDGE_PREFIX || path.startsWith(`${BRIDGE_PREFIX}/`);
}

// Everything below is translation between http and handleBridgeRequest; no bridge
// decision is made here. The body is read before the call because the request stream is
// the server's, and the status and headers are set from what comes back because the
// response stream is too.
async function handleBridgeRoute(req, res) {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    // A malformed URL is still a bridge request: the answer is the contract's error
    // shape, not a bare string, or LibEdge parses it as a crash.
    json(res, 400, { error: 'INVALID_BODY', detail: 'malformed url' });
    return;
  }
  // Still percent-encoded, on purpose. `url.pathname` is the raw path as Node parsed it,
  // and the bridge decodes each segment exactly once (see splitPath in
  // libedge-bridge-api.mjs). Decoding here as well would decode twice: a ref written
  // `a%2525b` would arrive as `a%`, and - worse - an encoded `%2F` would become a real
  // separator that the route table and every later reader could not tell from one the
  // caller sent. Removing the prefix from the raw path also keeps the slice exact: the
  // prefix is ASCII, so a later byte never changes the offset.
  const pathname = url.pathname.slice(BRIDGE_PREFIX.length) || '/';

  const requestId = String(req.headers['x-request-id'] || '').trim() || randomUUID();
  res.setHeader('x-request-id', requestId);
  res.setHeader('cache-control', 'no-store');

  let body = {};
  try {
    body = await readBridgeBody(req);
  } catch (error) {
    // readJson throws on oversized or unparseable bodies. Both are the caller's fault
    // and both get INVALID_BODY rather than an unhandled rejection.
    json(res, 400, { error: 'INVALID_BODY', request_id: requestId, detail: error.message });
    return;
  }

  const query = {};
  for (const [key, value] of url.searchParams) {
    if (!(key in query)) query[key] = value;
  }

  let answer;
  try {
    answer = await handleBridgeRequest({
      env: process.env,
      pool,
      catalogPool,
      method: req.method,
      pathname,
      // Only the headers the bridge reads, lower-cased: handing it the whole set would
      // invite a later reader to trust something the contract does not define.
      headers: {
        authorization: req.headers.authorization,
        'x-libedge-actor': req.headers['x-libedge-actor'],
      },
      body,
      query,
      requestId,
      now: new Date(),
    });
  } catch (error) {
    // handleBridgeRequest turns every expected failure into an answer; anything thrown
    // here is a bug or a broken connection, and it must still be a JSON body so the
    // caller does not retry against a parse error. The message is logged, not returned:
    // a database error can name a column and a table.
    console.error('[bridge] unhandled error', requestId, error?.message, error?.code, error?.routine);
    json(res, 500, { error: 'INTERNAL', request_id: requestId });
    return;
  }
  json(res, answer.status, answer.body);
}

// A GET has no body and readJson would return {} for an empty stream, but a caller that
// sends one anyway must not have it silently dropped.
async function readBridgeBody(req) {
  if (req.method === 'GET' || req.method === 'DELETE' || req.method === 'HEAD') return {};
  return readJson(req);
}

// Cheap enough to run on every request: it only touches env, and only for a GET
// of /opds. The API key itself is not checked here and must not be: binding a
// tenant is not authorising anything. opdsTokenAuth stays the gate, and a request
// without a valid key is rejected before any book is read.
async function opdsTenantFor(req) {
  if (req.method !== 'GET') return null;
  const pathname = String(req.url || '').split('?')[0];
  if (pathname !== '/opds') return null;
  if (!String(process.env.OPDS_API_KEY || '').trim()) return null;
  return String(process.env.OPDS_TENANT_ID || '').trim() || null;
}

// ---------------------------------------------------------------------------
// Reader-side SSO (contract 2.1-2.6)
// ---------------------------------------------------------------------------
//
// The configuration is read once, at startup, and a bad value stops the process. That is
// the opposite of how the bridge treats a missing catalog URL, and deliberately so: the
// bridge can answer 503 for a path nobody uses yet, while a reader SSO that boots with no
// keys would fail every sign-in with a generic rejection and no clue where to look.
//
// LIBEDGE_SSO_PUBLIC_KEYS unset is a valid state - the e-library simply has no SSO button
// yet - and is treated as "disabled", not as an error. What is NOT allowed is production
// starting with the repository's test key loaded; loadPublicKeys refuses that.
const SSO_ISSUER = process.env.LIBEDGE_SSO_ISSUER || 'libedge';
const SSO_AUDIENCE = process.env.LIBEDGE_SSO_AUDIENCE || 'elibrary.libedge.com';
const SSO_HANDOFF_URL = process.env.LIBEDGE_SSO_HANDOFF_URL
  || 'https://libedge.com/elibrary/handoff';
const SSO_SESSION_HOURS = ssoSessionHours();
// 12 hours, in milliseconds. Nothing else in this file may be called before the SSO
// configuration is read: `ssoSessionHours()` exits the process on a bad value, and a top-level
// `const` below it would still be in its temporal dead zone when the callback handler runs.
const SSO_SESSION_TTL_MS = SSO_SESSION_HOURS * 3600_000;
// Two budgets, one identity (clientIp; never X-Forwarded-For).
//
// Counter accounting, explicitly:
//   GET  /auth/libedge/start     -> +1 in ssoStartAttempts
//   POST callback, success       -> +1 then -1 in ssoFailureAttempts; ssoStartAttempts unchanged
//   POST callback, any failure   -> +1 in ssoFailureAttempts; ssoStartAttempts unchanged
//
// Therefore SSO_START_LIMIT=120 is 120 successful logins per IP per 15 minutes, not 60:
// one successful browser flow spends one start, and the successful callback deliberately
// does NOT spend a second start. The earlier "60 logins" figure belonged to the old design
// where start and callback shared the same 20/15m attempt budget (two requests per login);
// that shared budget stopped a campus NAT after ten readers and is no longer used here.
// If a future change makes the callback consume a start slot, the ceiling becomes 60 - the
// small-limit tests below pin the current contract.
function ssoTestLimit(name, fallback) {
  // Test-only seam for the small-limit HTTP test. Production always uses the literals below.
  if (process.env.NODE_ENV !== 'test') return fallback;
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}
const SSO_START_LIMIT = { max: ssoTestLimit('SSO_START_LIMIT_MAX', 120), window: 15 * 60 * 1000 };
const SSO_FAILURE_LIMIT = { max: ssoTestLimit('SSO_FAILURE_LIMIT_MAX', 20), window: 15 * 60 * 1000 };


// The research board on the main LibEdge site can receive a passage from the reader. Off unless the
// inbox address is set; the address must be https (plain http only for a local test server).
function boardInboxUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
    return (url.protocol === 'https:' || local) && url.pathname === '/api/inbox' && !url.username && !url.password && !url.search && !url.hash ? url.href : null;
  } catch { return null; }
}
// An institution's own deployment has no tie to the LibEdge site: no board, and no
// LibEdge page may read its users' book lists.
const BOARD_INBOX_URL = BRANDING.institution ? null : boardInboxUrl(process.env.LIBEDGE_BOARD_INBOX_URL);
// Pages of the LibEdge site that may read the signed-in user's book list (read only, with cookies).
const BOARD_ORIGINS = BRANDING.institution ? [] : String(process.env.LIBEDGE_BOARD_ORIGINS || 'https://libedge.com,https://www.libedge.com').split(',').map((item) => item.trim()).filter(Boolean);
const ssoStartAttempts = new Map();
const ssoFailureAttempts = new Map();

// The reason page for a rejected handoff. Deliberately plain: no error code, no reason, no
// echo of anything the browser sent. The single message comes from callback.mjs so the
// string a reader sees and the string the tests assert are the same string.
function rejectionPage(message) {
  return `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><title>Giriş yapılamadı</title></head>
<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;line-height:1.5">
<h1>Giriş yapılamadı</h1>
<p>${message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>
<p><a href="${SSO_HANDOFF_URL}">LibEdge'e dön</a></p>
</body></html>`;
}

let ssoKeys = null;
if (process.env.LIBEDGE_SSO_PUBLIC_KEYS) {
  try {
    ssoKeys = loadPublicKeys(process.env.LIBEDGE_SSO_PUBLIC_KEYS);
    console.log(`[sso] ${ssoKeys.size} handoff key(s) loaded`);
  } catch (error) {
    // Fatal, including the test-key-in-production case: see sso/test-keys.mjs.
    console.error('[sso]', error.message);
    process.exit(1);
  }
} else {
  console.log('[sso] LIBEDGE_SSO_PUBLIC_KEYS not set, reader SSO disabled');
}

function ssoSessionHours() {
  try {
    return sessionHoursFrom(process.env.LIBEDGE_SSO_SESSION_HOURS);
  } catch (error) {
    console.error('[sso]', error.message);
    process.exit(1);
  }
}

// Per-IP budgets for the two SSO endpoints (7.4). Separate from the password-login limiter
// so hammering one route cannot lock a reader out of the other. Start is bounded because it
// is unauthenticated work (state minting and audit); callback verification is bounded by a
// smaller failure-only budget. A successful callback releases its reserved failure slot:
// campus NAT success traffic must not spend the abuse budget, while failed handoffs still do.
function ssoBudgetStatus(bucket, limit, ip) {
  const now = Date.now();
  const entry = bucket.get(ip);
  if (!entry || entry.reset <= now) return 0;
  return entry.count >= limit.max ? Math.ceil((entry.reset - now) / 1000) : 0;
}

function recordSsoBudget(bucket, limit, ip) {
  const now = Date.now();
  const entry = bucket.get(ip);
  if (!entry || entry.reset <= now) {
    bucket.set(ip, { count: 1, reset: now + limit.window });
    return;
  }
  entry.count += 1;
}

function refundSsoBudget(bucket, ip) {
  const entry = bucket.get(ip);
  if (!entry || entry.reset <= Date.now()) return;
  entry.count = Math.max(0, entry.count - 1);
}

const ssoStartStatus = (ip) => ssoBudgetStatus(ssoStartAttempts, SSO_START_LIMIT, ip);
const recordSsoStart = (ip) => recordSsoBudget(ssoStartAttempts, SSO_START_LIMIT, ip);
const ssoFailureStatus = (ip) => ssoBudgetStatus(ssoFailureAttempts, SSO_FAILURE_LIMIT, ip);
const recordSsoFailure = (ip) => recordSsoBudget(ssoFailureAttempts, SSO_FAILURE_LIMIT, ip);
const refundSsoFailure = (ip) => refundSsoBudget(ssoFailureAttempts, ip);

// application/x-www-form-urlencoded, from the callback's form POST (2.1/4). Read with a
// hard cap: this endpoint is unauthenticated and reachable from any page.
async function readForm(req, limit = 8192) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('payload too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  return Object.fromEntries(params);
}

// GET /auth/libedge/start (2.1/2): mint the state, put it in `__Host-sso_state`, and send
// the browser to LibEdge with only its hash. The state is generated per request, never
// reused, and never appears in a URL or a log.
function ssoStart(req, res, url) {
  // The start route is the unauthenticated half of the flow, so it is the one that has to be
  // bounded. Same identity as the callback: clientIp() (never X-Forwarded-For) and a 429
  // with Retry-After. Its budget is separate and deliberately larger: one successful reader
  // login spends one start, not one of the callback failure slots.
  const ip = clientIp(req);
  const retryAfter = ssoStartStatus(ip);
  if (retryAfter > 0) {
    res.setHeader('retry-after', String(retryAfter));
    json(res, 429, { error: 'too many attempts', retryAfter });
    return;
  }
  recordSsoStart(ip);
  const state = newStateValue();
  const target = startUrl({
    handoffBase: SSO_HANDOFF_URL,
    state,
    ctxHint: url.searchParams.get('ctx'),
  });
  res.writeHead(302, {
    location: target,
    'set-cookie': stateCookieHeader(state),
    'cache-control': 'no-store',
    // The hash is a credential for the handoff window; no referrer, ever.
    'referrer-policy': 'no-referrer',
  });
  res.end();
}

// POST /auth/libedge/callback (2.1/3-5). Session fixation is handled by the row: this
// always creates a new libedge_sessions row and a new cookie, and whatever session the
// browser had before is neither reused nor trusted.
async function ssoCallback(req, res) {
  const ip = clientIp(req);
  const retryAfter = ssoFailureStatus(ip);
  if (retryAfter > 0) {
    res.setHeader('retry-after', String(retryAfter));
    json(res, 429, { error: 'too many attempts', retryAfter });
    return;
  }
  // Reserve a callback-failure slot for the duration of this attempt. A successful handoff
  // refunds it below; every failure path keeps it. Successful campus-NAT traffic therefore
  // does not fill the 20/15m abuse budget.
  recordSsoFailure(ip);

  let form;
  try {
    form = await readForm(req);
  } catch (error) {
    json(res, error.status || 400, { error: 'bad request' });
    return;
  }

  const cookieState = parseCookies(req.headers.cookie)[STATE_COOKIE] || null;

  // 2.3: steps 5-11 run in ONE transaction, with the tenant bound inside it. `withTenant`
  // above is deliberately *not* used here: it binds and then releases the connection per
  // statement, so `pg_advisory_xact_lock` would be released before the inserts that need it
  // protected, and a failure after the jti insert could not roll that insert back. This
  // helper is the same shape as withBridgeTenant but on the app pool, so the SSO write path
  // runs as the application role under RLS rather than as the bridge role.
  //
  // The bind is transaction-local (`set_config(..., true)`), so it cannot leak to the next
  // request that picks this connection up: commit or rollback ends it either way.
  //
  // `withAdmin` runs unbound - that is where 2.3/7 resolves the tenant - and withSession
  // runs bound. The tenant is never read from a request context here: handleCallback gets
  // it from app.libedge_tenant_by_ref and passes it in, so nothing below can run in a
  // tenant the token was not verified against.
  const result = await handleCallback({
    ...readCallbackForm(form),
    cookieState,
    pool,
    withAdmin: (fn) => withBridgeAdmin(pool, fn),
    withSession: (tenantId, fn) => withSsoSession(tenantId, fn),
    keys: ssoKeys,
    issuer: SSO_ISSUER,
    audience: SSO_AUDIENCE,
    sessionHours: SSO_SESSION_HOURS,
    ip,
  });

  // The state cookie has done its job either way, and a rejected handoff must not leave a
  // nonce lying around for the next attempt to reuse.
  const clearState = clearStateCookieHeader();

  if (!result.ok) {
    if (result.reason !== 'state_mismatch' && result.reason !== 'expired') {
      // Not logged per-request on purpose for the two expected-by-arrival reasons; the
      // audit table already has every attempt.
      console.warn(`[sso] reject: ${result.reason}`);
    }
    res.writeHead(403, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'set-cookie': clearState,
    });
    res.end(rejectionPage(REJECTION_MESSAGE));
    return;
  }

  const { session } = result;
  // `csrf` is a fresh value, not one taken from the request: the point is that the browser
  // did not choose it.
  const csrf = randomBytes(18).toString('base64url');
  // The cookie carries the user's session_version, because `readSession` compares it with
  // users.session_version on every request (sessionIsValid) and a mismatch is a silent 401.
  // It arrives on `session`, read inside the sign-in transaction, and is not queried again
  // here: a second read outside that transaction could see a version bump that landed after
  // the session was issued, and would sign a cookie that fails its own check on the first
  // request - while the row it belongs to is perfectly valid.
  const signed = signSsoSession({
    secret: SESSION_SECRET,
    session,
    user: { email: session.email, display_name: session.email },
    csrf,
  });

  const secure = isSecureRequest(req) || APP_ENV === 'production';
  // The CSRF cookie must not outlive the session it belongs to, so its Max-Age is the
  // session's remaining lifetime. That value is taken from the constant above rather than
  // recomputed here: a reference to a `let` declared further down the file would be read in
  // its temporal dead zone inside this handler.
  const csrfMaxAge = Number.isFinite(session.expiresAt)
    ? Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000))
    : SSO_SESSION_TTL_MS / 1000;
  // This handoff succeeded: give the reserved failure slot back. The start budget remains
  // spent (one per reader login), which is the bounded part of the success path.
  refundSsoFailure(ip);
  res.writeHead(303, {
    location: '/',
    'cache-control': 'no-store',
    'set-cookie': [
      sessionCookieHeader(signed, session.expiresAt, { secure }),
      `${CSRF_COOKIE}=${encodeURIComponent(csrf)}; SameSite=Lax; Path=/; Max-Age=${csrfMaxAge};${
        secure ? ' Secure;' : ''}`,
      clearState,
    ],
  });
  res.end();
}

async function handleRequest(req, res) {
  const requestStarted = performance.now();
  let url;
  let pathname;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'bad request' }));
    return;
  }

  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('cross-origin-opener-policy', 'same-origin');
  if (/\/download(?:-ticket)?$/.test(pathname)) {
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
  }
  res.setHeader('content-security-policy', BOARD_INBOX_URL ? appCsp([new URL(BOARD_INBOX_URL).origin]) : APP_CSP);
  // The board's library section lists the user's own books from the LibEdge site: that one read-only
  // call may carry cookies from those pages. Everything else stays same-origin.
  if (pathname === '/api/books' && req.method === 'GET') {
    res.setHeader('vary', 'Origin');
    const origin = req.headers.origin;
    if (origin && BOARD_ORIGINS.includes(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-credentials', 'true');
    }
  }

  try {
    if (pathname === '/sushi' && req.method === 'GET') {
      const apiKey = process.env.SUSHI_API_KEY;
      if (apiKey && url.searchParams.get('api_key') !== apiKey) {
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('SUSHI api_key required');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store' });
      res.end(await sushiResponse(url));
      return;
    }
    if (pathname === '/oai' && req.method === 'GET') {
      const token = process.env.OAI_TOKEN;
      if (token && url.searchParams.get('token') !== token) {
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('OAI token required');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'public, max-age=300' });
      res.end(await oaiResponse(url, req));
      return;
    }
    if (pathname === '/api/health') {
      json(res, 200, { ok: true, mode: pool ? 'db' : 'demo', tenantId: TENANT_ID });
      return;
    }
    if (brandLogo && pathname === LOGO_PATH && ['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(200, { 'content-type': brandLogo.type, 'content-length': brandLogo.body.length, 'cache-control': 'public, max-age=3600' });
      res.end(req.method === 'HEAD' ? undefined : brandLogo.body);
      return;
    }
    // The public demo and the LibEdge sign-in belong to the LibEdge deployment only.
    if (BRANDING.institution && (pathname === '/demo' || pathname.startsWith('/demo/') || pathname.startsWith('/auth/libedge/'))) {
      json(res, 404, { error: 'not found' });
      return;
    }
    if (pathname === '/demo') { res.writeHead(301, { location: '/demo/' }); res.end(); return; }
    if (pathname === '/demo/' || pathname.startsWith('/demo/')) { await serveDemo(req, res, pathname); return; }
    const demoBook = /^\/api\/books\/([0-9a-f-]{36}\/(?:file|book\.epub))$/.exec(pathname);
    if (!BRANDING.institution && demoBook && DEMO_BOOK_FILES.has(demoBook[1]) && ['GET', 'HEAD'].includes(req.method)) {
      await serveDemoFile(req, res, DEMO_BOOK_FILES.get(demoBook[1]));
      return;
    }
    // Reader-side SSO (contract 2.1). Both routes are unauthenticated by nature - the
    // start is what creates the state, and the callback is what creates the session - so
    // both are rate-limited per IP and both are refused when SSO is not configured, rather
    // than 404ing and leaving a reader to guess why the LibEdge button does nothing.
    if (pathname === '/auth/libedge/start' && req.method === 'GET') {
      ssoStart(req, res, url);
      return;
    }
    if (pathname === '/auth/libedge/callback' && req.method === 'POST') {
      if (!pool || !ssoKeys) {
        // 503, not 403: the reader's token may be perfectly good, and the distinction is
        // what tells an operator to look at configuration rather than at LibEdge.
        json(res, 503, { error: 'sso unavailable' });
        return;
      }
      await ssoCallback(req, res);
      return;
    }
    // Deliberately unauthenticated: the footer needs brand/version/build values
    // before login. Decision (2026-10-26): keep it public as-is — the build
    // metadata is low-sensitivity and /api/health already exposes mode/tenantId.
    // Revisit only if the deployment SHA must stop being enumerable.
    if (pathname === '/api/config' && req.method === 'GET') {
      json(res, 200, {
        brandName: BRAND_NAME,
        brandTagline: BRAND_TAGLINE,
        mode: pool ? 'db' : 'demo',
        version: APP_VERSION,
        buildSha: BUILD_SHA,
        buildDate: BUILD_DATE,
        environment: APP_ENV,
        supportEmail: SUPPORT_EMAIL,
        aiSelection: await aiSelection.isEnabled(),
        translationEnabled: await translationService.isEnabled(),
        translationProvider: 'Cloudflare Workers AI',
        localDocumentsEnabled: await localDocumentsEnabled(),
        boardInbox: BOARD_INBOX_URL,
      });
      return;
    }
    if (pathname === '/api/login' && req.method === 'POST') {
      const ip = clientIp(req);
      const retryAfter = loginRateStatus(ip);
      if (retryAfter > 0) {
        res.setHeader('retry-after', String(retryAfter));
        json(res, 429, { error: 'too many attempts', retryAfter });
        return;
      }
      const body = await readJson(req);
      const user = await loginUser(body.email, body.password);
      if (!user) {
        recordLoginFailure(ip);
        json(res, 401, { error: 'invalid credentials' });
        return;
      }
      clearLoginFailures(ip);
      let sessionId;
      try {
        sessionId = await createSession(user, req);
      } catch (error) {
        if (error.code === 'SESSION_LIMIT' || error.code === 'TENANT_SEAT_LIMIT') {
          json(res, 429, {
            error: error.code === 'TENANT_SEAT_LIMIT' ? 'tenant seat limit reached' : 'session limit reached',
            limit: error.limit,
          });
          return;
        }
        throw error;
      }
      const csrf = randomBytes(18).toString('base64url');
      setSessionCookie(res, { ...user, session_id: sessionId, csrf }, isSecureRequest(req));
      json(res, 200, {
        id: user.id,
        email: user.email,
        displayName: user.display_name || user.email,
        role: user.role,
      });
      return;
    }
    if (pathname === '/api/logout' && req.method === 'POST') {
      const session = readSession(req);
      if (session?.sessionId) await deleteSession(session.sessionId, session.userId);
      clearSessionCookie(res, isSecureRequest(req));
      json(res, 200, { ok: true });
      return;
    }
    if (pathname === '/api/me' && req.method === 'GET') {
      const session = readSession(req);
      if (!session || !(await sessionIsValid(session))) {
        json(res, 401, { error: 'authentication required' });
        return;
      }
      json(res, 200, {
        id: session.userId,
        email: session.email,
        displayName: session.displayName,
        role: session.role,
      });
      return;
    }

    const sessionAuth = readSession(req);
    const tokenAuth = pathname === '/opds' && req.method === 'GET'
      ? await opdsTokenAuth(req, url)
      : null;
    const auth = sessionAuth || tokenAuth;
    if (!auth && (pathname.startsWith('/api/') || pathname.startsWith('/ocr/') || pathname === '/opds')) {
      json(res, 401, { error: 'authentication required' });
      return;
    }
    if (sessionAuth && !(await sessionIsValid(sessionAuth))) {
      clearSessionCookie(res, isSecureRequest(req));
      json(res, 401, { error: 'session revoked' });
      return;
    }
    const downloadRoute = pathname.match(/^\/api\/books\/([^/]+)\/(download-ticket|download)$/);
    if (downloadRoute && pool) {
      // Budget all authenticated ticket traffic before CSRF/body/query denial
      // auditing, so invalid requests cannot grow audit_events without bound.
      const limited = await downloadService.checkRequest(auth);
      if (limited) {
        res.setHeader('retry-after', String(limited.retryAfter));
        json(res, limited.status, limited.body);
        return;
      }
    }
    if (sessionAuth && ['POST', 'PATCH', 'DELETE', 'PUT'].includes(req.method) && !requireCsrf(req, sessionAuth)) {
      if (pool && /^\/api\/books\/[^/]+\/download(?:-ticket)?$/.test(pathname)) {
        await downloadService.auditDenied(auth, 'csrf_invalid');
      }
      json(res, 403, { error: 'csrf token missing or invalid' });
      return;
    }
    const libraryResult = await libraryApi(pathname, req.method, auth);
    if (libraryResult) { json(res, libraryResult.status, libraryResult.body); return; }
    if (pathname.startsWith('/api/ocr/') && req.method === 'GET') {
      const assetId = pathname.slice('/api/ocr/'.length);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)) {
        json(res, 400, { error: 'invalid asset id' });
        return;
      }
      json(res, 200, { assetId, pages: await listOcrPages(assetId) });
      return;
    }
    const searchMatch = pathname.match(/^\/api\/books\/([^/]+)\/search$/);
    if (searchMatch && req.method === 'GET') {
      const bookId = decodeURIComponent(searchMatch[1]);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bookId)) {
        json(res, 400, { error: 'invalid book id' });
        return;
      }
      const book = await getBook(bookId);
      if (!book) {
        json(res, 404, { error: 'book not found' });
        return;
      }
      if (!await canAccessBook(book, auth)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const query = normalizeSearch(url.searchParams.get('q') || '');
      const flag = (name) => ['1', 'true', 'on'].includes(
        String(url.searchParams.get(name) || '').toLocaleLowerCase('tr'),
      );
      const whole = flag('whole');
      const fuzzy = flag('fuzzy');
      if (!pool || !query) {
        json(res, 200, { indexed: false, results: [] });
        return;
      }
      try {
        const foldedQuery = foldSearch(query);
        const language = String(book.language || 'tr').toLocaleLowerCase('tr');
        const english = language.startsWith('en');
        const tsColumnName = english ? 'text_tsv_en' : 'text_tsv';
        const tsColumn = `p.${tsColumnName}`;
        const tsConfig = english ? 'english' : 'turkish';
        const wordQuery = foldWords(query);
        const data = await withTenantSearch(async (client) => {
          // Only the top 100 candidate pages get hit counts and text, so large
          // books do not decompress every page on each search.
          const wordFilter = whole ? "and text_words like '% ' || $4 || ' %'" : '';
          const stemBranch = whole ? '' : `union all
               select page_no, 1 as tier from asset_pages
                where asset_id = $1 and ${tsColumnName} @@ websearch_to_tsquery('${tsConfig}', $2)`;
          const { rows } = await client.query(
            `with candidates as (
               select page_no, 0 as tier from asset_pages
                where asset_id = $1 and text_search like '%' || $2 || '%' ${wordFilter}
               union all
               select page_no, 0 as tier from asset_pages
                where asset_id = $1 and text_fold like '%' || $3 || '%' ${wordFilter}
               ${stemBranch}
             ),
             top as (
               select page_no, min(tier) as tier
                 from candidates
                group by page_no
                order by min(tier), page_no
                limit 100
             )
             select p.page_no, p.source, p.locator, top.tier,
                    (length(p.text_search) - length(replace(p.text_search, $2, '')))
                      / greatest(length($2), 1) as exact_hits,
                    (length(p.text_fold) - length(replace(p.text_fold, $3, '')))
                      / greatest(length($3), 1) as folded_hits,
                    (length(p.text_words) - length(replace(p.text_words, ' ' || $4 || ' ', ' ')))
                      / greatest(length($4) + 1, 1) as word_hits,
                    case when ${tsColumn} @@ websearch_to_tsquery('${tsConfig}', $2)
                         then 1 else 0 end as stem_hits,
                    (case when a.anchor > 46 then '…' else '' end) ||
                    substring(p.text_content from greatest(a.anchor - 45, 1) for 90 + length($2)) ||
                    (case when a.anchor + 45 + length($2) < length(p.text_content)
                          then '…' else '' end) as snippet
               from top
               join asset_pages p on p.page_no = top.page_no and p.asset_id = $1
               cross join lateral (
                 select coalesce(
                   nullif(strpos(p.text_fold, $3), 0),
                   nullif(strpos(p.text_fold, left($3, 4)), 0),
                   1
                 ) as anchor
               ) a
              order by top.tier, p.page_no`,
            [book.asset_id, query, foldedQuery, wordQuery],
          );
          const indexed = rows.length > 0 || (await client.query(
            'select exists(select 1 from asset_pages where asset_id = $1) as present',
            [book.asset_id],
          )).rows[0].present;
          // Typo tolerance is a fallback tier: only run it when the indexed
          // tiers are thin, since word similarity over every page is costly.
          let fuzzyRows = [];
          if (fuzzy && !whole && rows.length < 3) {
            ({ rows: fuzzyRows } = await client.query(
              `select page_no, text_content, source, locator,
                      word_similarity($2, text_fold) as score
                 from asset_pages
                where asset_id = $1
                  and length($2) >= 4
                  and word_similarity($2, text_fold) >= 0.6
                order by score desc, page_no
                limit 20`,
              [book.asset_id, foldedQuery],
            ));
          }
          return { indexed, rows, fuzzyRows };
        });

        const results = data.rows.map((row) => {
          const exactHits = Number(row.exact_hits);
          const foldedHits = Number(row.folded_hits);
          const wordHits = Number(row.word_hits);
          const stemHits = Number(row.stem_hits);
          const matchType = whole && wordHits > 0
            ? 'word'
            : exactHits > 0
              ? 'exact'
              : foldedHits > 0
                ? 'folded'
                : stemHits > 0
                  ? 'stem'
                  : 'fuzzy';
          const matches = matchType === 'word'
            ? wordHits
            : matchType === 'exact'
              ? exactHits
              : matchType === 'folded'
                ? foldedHits
                : 1;
          return {
            page: row.page_no,
            href: row.locator || null,
            chapter: chapterNumberFromHref(row.locator),
            snippet: row.snippet,
            source: row.source,
            matches,
            matchType,
          };
        });
        const seenPages = new Set(results.map((item) => item.page));
        for (const row of data.fuzzyRows) {
          if (seenPages.has(row.page_no)) continue;
          const anchor = findSnippetAnchor(row.text_content, query);
          results.push({
            page: row.page_no,
            href: row.locator || null,
            chapter: chapterNumberFromHref(row.locator),
            snippet: buildSnippet(row.text_content, anchor.index, anchor.length),
            source: row.source,
            matches: 1,
            matchType: 'fuzzy',
            fuzzyScore: Math.round(Number(row.score) * 100) / 100,
          });
        }
        json(res, 200, { indexed: data.indexed, results });
      } catch (error) {
        console.warn('[search] index unavailable:', error.message);
        json(res, 200, { indexed: false, results: [] });
      }
      return;
    }
    if (pathname === '/api/password' && req.method === 'POST') {
      if (!pool) {
        json(res, 501, { error: 'password change requires database mode' });
        return;
      }
      const body = await readJson(req);
      try {
        const changed = await changePassword(auth.userId, body.currentPassword, body.newPassword);
        if (!changed) {
          json(res, 400, { error: 'current password is incorrect' });
          return;
        }
        clearSessionCookie(res, isSecureRequest(req));
        json(res, 200, { ok: true, relogin: true });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return;
    }
    if (pathname === '/api/logout-all' && req.method === 'POST') {
      if (!pool) {
        json(res, 501, { error: 'session revocation requires database mode' });
        return;
      }
      await revokeAllSessions(auth.userId);
      clearSessionCookie(res, isSecureRequest(req));
      json(res, 200, { ok: true });
      return;
    }
    if (pathname === '/api/upload' && req.method === 'POST') {
      if (!canManage(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const book = await handleUpload(req, auth);
      json(res, 201, book);
      return;
    }
    if (/^\/api\/admin\/works\/[^/]+\/assets$/.test(pathname) && req.method === 'POST') {
      if (!canManage(auth.role)) {
        req.resume();
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const workId = decodeURIComponent(pathname.split('/')[4]);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workId)) {
        req.resume();
        json(res, 400, { error: 'invalid request' });
        return;
      }
      json(res, 201, await handleAddWorkAsset(req, auth, workId));
      return;
    }
    if (pathname === '/api/admin/works/permissions' && req.method === 'POST') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      let body;
      try {
        body = await readJson(req, 100_000);
      } catch (error) {
        // readJson throws a plain Error for an oversized body and a SyntaxError for bad JSON.
        // Both are the caller's fault, not a server failure.
        if (error?.message === 'payload too large') json(res, 413, { error: 'payload too large' });
        else json(res, 400, { error: 'invalid request' });
        return;
      }
      try {
        json(res, 200, await bulkSetAssetPermissions(auth, body));
      } catch (error) {
        collectionError(error, res, 'POST /api/admin/works/permissions');
      }
      return;
    }
    // One file, on demand: is the stored file really there? (HEAD / stat only: no bytes are read, nothing is written.)
    if (pathname.startsWith('/api/admin/assets/') && pathname.endsWith('/check') && req.method === 'POST') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const assetId = decodeURIComponent(pathname.slice('/api/admin/assets/'.length, -'/check'.length));
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)) {
        json(res, 400, { error: 'invalid request' });
        return;
      }
      const wait = assetCheckBudget(auth.userId || auth.tenantId);
      if (wait) {
        res.setHeader('retry-after', String(wait));
        json(res, 429, { error: 'too many requests' });
        return;
      }
      try {
        const result = await checkAssetFile(assetId);
        if (!result) { json(res, 404, { error: 'asset not found' }); return; }
        json(res, 200, result);
      } catch (error) {
        console.error('POST /api/admin/assets/:id/check', error.message);
        json(res, 500, { error: 'internal error' });
      }
      return;
    }
    if (pathname === '/api/admin/collections' && req.method === 'POST') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      try {
        json(res, 201, await createAdminCollection(auth, await readJson(req, 10_000)));
      } catch (error) {
        collectionError(error, res, 'POST /api/admin/collections');
      }
      return;
    }
    if (pathname.startsWith('/api/admin/collections/') && pathname.endsWith('/archive') && req.method === 'POST') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const collectionId = decodeURIComponent(pathname.slice('/api/admin/collections/'.length, -'/archive'.length));
      try {
        const body = await readJson(req, 1000);
        if (typeof body?.archived !== 'boolean') { json(res, 400, { error: 'invalid_field', field: 'archived' }); return; }
        json(res, 200, await setAdminCollectionArchived(auth, collectionId, body.archived));
      } catch (error) {
        collectionError(error, res, 'POST /api/admin/collections/:id/archive');
      }
      return;
    }
    if (pathname.startsWith('/api/admin/collections/') && pathname.split('/').length === 5 && req.method === 'DELETE') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const collectionId = decodeURIComponent(pathname.slice('/api/admin/collections/'.length));
      try {
        json(res, 200, await deleteAdminCollection(auth, collectionId));
      } catch (error) {
        collectionError(error, res, 'DELETE /api/admin/collections/:id');
      }
      return;
    }
    if (pathname.startsWith('/api/admin/collections/') && req.method === 'PATCH') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const collectionId = decodeURIComponent(pathname.slice('/api/admin/collections/'.length));
      try {
        json(res, 200, await updateAdminCollection(auth, collectionId, await readJson(req, 10_000)));
      } catch (error) {
        collectionError(error, res, 'PATCH /api/admin/collections/:id');
      }
      return;
    }
    if (pathname.startsWith('/api/admin/collections/') && pathname.endsWith('/items') && req.method === 'POST') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const collectionId = decodeURIComponent(pathname.slice('/api/admin/collections/'.length, -'/items'.length));
      try {
        json(res, 201, await addAdminCollectionWork(auth, collectionId, String((await readJson(req, 10_000))?.workId || '').trim()));
      } catch (error) {
        collectionError(error, res, 'POST /api/admin/collections/:id/items');
      }
      return;
    }
    if (pathname.startsWith('/api/admin/collections/') && pathname.includes('/items/') && req.method === 'DELETE') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const match = pathname.match(/^\/api\/admin\/collections\/([^/]+)\/items\/([^/]+)$/);
      if (!match) { json(res, 400, { error: 'invalid path' }); return; }
      try {
        json(res, 200, await removeAdminCollectionWork(auth, decodeURIComponent(match[1]), decodeURIComponent(match[2])));
      } catch (error) {
        collectionError(error, res, 'DELETE /api/admin/collections/:id/items/:workId');
      }
      return;
    }
    if (pathname === '/api/admin/ops-status') {
      if (auth.role !== 'admin' || auth.tenantId !== TENANT_ID) {
        json(res, 403, { error: 'yetkiniz yok' }); return;
      }
      res.setHeader('cache-control', 'no-store');
      if (req.method !== 'GET') { json(res, 405, { error: 'method not allowed' }); return; }
      json(res, 200, await readOpsStatus());
      return;
    }
    if (pathname === '/api/admin/workspace' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      json(res, 200, {
        ...(await adminWorkspace()),
        scope: {
          role: auth.role,
          tenantId: auth.tenantId,
          platform: auth.role === 'admin' && auth.tenantId === TENANT_ID,
          // may this person change the membership of shared collections? (platform administrator + catalogue role)
          shared_collections_editable: Boolean(catalogPool) && await canEditGlobalCatalogue(auth),
        },
      });
      return;
    }
    // Read-only activity feed for the panel's history pages. Tenant-scoped by RLS and by the
    // explicit tenant filter; the optional object filter is a UUID, never a free-form column.
    if (pathname === '/api/admin/activity' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const requestedType = url.searchParams.get('objectType');
      if (requestedType && !['work', 'collection'].includes(requestedType)) {
        // An unknown filter must not silently turn into "show everything".
        json(res, 400, { error: 'objectType must be work or collection' });
        return;
      }
      const objectType = requestedType || null;
      const objectId = objectType ? String(url.searchParams.get('objectId') || '').trim() : null;
      if (objectType && !objectId) {
        json(res, 400, { error: 'objectId is required' });
        return;
      }
      if (objectType && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(objectId)) {
        // A malformed filter must not silently turn into "show everything".
        json(res, 400, { error: 'objectId must be a uuid' });
        return;
      }
      try {
        const from = String(url.searchParams.get('from') || '').trim() || null;
        const to = String(url.searchParams.get('to') || '').trim() || null;
        if (from && Number.isNaN(new Date(from).getTime())) { json(res, 400, { error: 'from must be an ISO date' }); return; }
        if (to && Number.isNaN(new Date(to).getTime())) { json(res, 400, { error: 'to must be an ISO date' }); return; }
        const actorId = String(url.searchParams.get('actorId') || '').trim() || null;
        if (actorId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actorId)) {
          json(res, 400, { error: 'actorId must be a uuid' }); return;
        }
        const action = String(url.searchParams.get('action') || '').trim() || null;
        if (action && !/^[a-z0-9_.:-]{1,60}$/i.test(action)) { json(res, 400, { error: 'invalid action filter' }); return; }
        // scope=changes: administrative changes only (book views and downloads left out, in SQL, so pages stay full)
        const scopeParam = String(url.searchParams.get('scope') || '').trim();
        if (scopeParam && scopeParam !== 'changes') { json(res, 400, { error: 'invalid scope' }); return; }
        const page = await adminActivity({
          objectType, objectId, from, to, actorId, action, excludeReads: scopeParam === 'changes',
          limit: url.searchParams.get('limit') || 25,
          cursor: url.searchParams.get('cursor') || null,
        });
        json(res, 200, {
          scope: objectType ? { objectType, objectId } : { objectType: null },
          events: page.events,
          nextCursor: page.nextCursor,
        });
      } catch (error) {
        json(res, error.statusCode || 400, { error: error.message });
      }
      return;
    }
    if (pathname === '/api/admin/access-diagnosis' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const userId = String(url.searchParams.get('userId') || '').trim();
      const workId = String(url.searchParams.get('workId') || '').trim();
      if (!userId || !workId) {
        json(res, 400, { error: 'userId and workId are required' });
        return;
      }
      try {
        json(res, 200, await adminAccessDiagnosis(userId, workId));
      } catch (error) {
        json(res, error.statusCode || 400, { error: error.message });
      }
      return;
    }
    if (pathname === '/api/admin/users' || pathname.startsWith('/api/admin/users/')) {
      // Session and CSRF were checked above; roles and tenant are checked in the module.
      res.setHeader('cache-control', 'no-store');
      if (!userAdmin) { json(res, 501, { error: 'database required' }); return; }
      const result = await userAdmin({
        method: req.method, pathname, search: url.searchParams, auth,
        readBody: () => readJson(req, 200_000),
      });
      json(res, result.status, result.body);
      return;
    }
    if (pathname === '/api/collections' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      json(res, 200, await listCollections());
      return;
    }
    if (pathname === '/api/groups' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      json(res, 200, await listGroups());
      return;
    }
    if (pathname === '/api/groups' && req.method === 'POST') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      try {
        json(res, 201, await createGroup((await readJson(req)).name));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return;
    }
    if (pathname.startsWith('/api/groups/') && pathname.endsWith('/members') && req.method === 'POST') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const groupId = decodeURIComponent(pathname.slice('/api/groups/'.length, -'/members'.length));
      try {
        await addGroupMember(groupId, (await readJson(req)).email);
        json(res, 201, { ok: true });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return;
    }
    if (pathname.startsWith('/api/groups/') && pathname.endsWith('/members') && req.method === 'DELETE') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const groupId = decodeURIComponent(pathname.slice('/api/groups/'.length, -'/members'.length));
      const email = String(url.searchParams.get('email') || '').trim().toLocaleLowerCase('tr');
      if (!email) {
        json(res, 400, { error: 'email required' });
        return;
      }
      let userId = null;
      if (!pool) {
        userId = email.startsWith('reader') ? USER_ID : '44444444-4444-4444-4444-444444444444';
      } else {
        userId = await withTenant(async (client) => {
          const { rows } = await client.query('select id from users where email = $1 limit 1', [email]);
          return rows[0]?.id || null;
        });
      }
      if (!userId || !await removeGroupMember(groupId, userId)) {
        json(res, 404, { error: 'member not found' });
        return;
      }
      json(res, 200, { ok: true });
      return;
    }
    if (pathname === '/api/grants' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      json(res, 200, await listGrants());
      return;
    }
    if (pathname === '/api/grants/usage' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      json(res, 200, await grantUsage());
      return;
    }
    if (pathname === '/api/grants/audit' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      json(res, 200, await grantAuditLog(50));
      return;
    }
    if (pathname === '/api/grants' && req.method === 'POST') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      try {
        json(res, 201, await createGrant(await readJson(req), auth));
      } catch (error) {
        json(res, error.statusCode || 400, { error: error.message });
      }
      return;
    }
    if (pathname.startsWith('/api/grants/') && req.method === 'DELETE') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const id = decodeURIComponent(pathname.slice('/api/grants/'.length));
      if (!await deleteGrant(id, auth)) {
        json(res, 404, { error: 'grant not found' });
        return;
      }
      json(res, 200, { ok: true });
      return;
    }
    if (pathname === '/api/reports/usage.csv' && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="usage.csv"',
        'cache-control': 'no-store',
      });
      res.end(await usageCsv());
      return;
    }
    if (pathname === '/opds' && req.method === 'GET') {
      const feed = await opdsFeed(auth, req);
      res.writeHead(200, {
        'content-type': 'application/atom+xml;profile=opds-catalog;kind=acquisition; charset=utf-8',
        'cache-control': 'private, max-age=60',
      });
      res.end(feed);
      return;
    }
    const ticketRoute = pathname.match(/^\/api\/books\/([^/]+)\/(download-ticket|download)$/);
    if (ticketRoute) {
      if (!pool) {
        json(res, 503, { error: 'downloads require database-backed tickets' });
        return;
      }
      if (req.method !== 'POST' || url.search) {
        const denied = await downloadService.auditDenied(auth, url.search ? 'url_parameters_forbidden' : 'post_required', true);
        json(res, denied.status, denied.body);
        return;
      }
      const bookId = ticketRoute[1];
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bookId)) {
        const denied = await downloadService.auditDenied(auth, 'invalid_book_id', false, 400);
        json(res, denied.status, denied.body);
        return;
      }
      let body;
      try { body = await readJson(req, 4096); }
      catch {
        const denied = await downloadService.auditDenied(auth, 'invalid_body', false, 400);
        json(res, denied.status, denied.body);
        return;
      }
      const result = ticketRoute[2] === 'download-ticket'
        ? await downloadService.issue(bookId, auth, body)
        : await downloadService.consume(bookId, auth, body);
      if (result.status !== 200) {
        if (result.retryAfter) res.setHeader('retry-after', String(result.retryAfter));
        json(res, result.status, result.body);
        return;
      }
      const book = result.book;
      let validStorageKey = true;
      let storageKeyError = '';
      try { assetStorage.validate(book.storage_key); } catch (error) { validStorageKey = false; storageKeyError = error.message; }
      if (!validStorageKey) {
        // A stored key the reader cannot serve is a data defect, not a user action:
        // record why, so the operator does not have to guess from a bare 409.
        console.warn('[download] invalid storage key:', storageKeyError);
        await downloadService.auditDenied(auth, 'invalid_storage_key', false, 403,
          { error: deliveryErrorDetail(storageKeyError) }, book);
        json(res, 409, { error: 'download unavailable' });
        return;
      }
      const format = book.format === 'epub' ? 'epub' : 'pdf';
      let payload;
      try {
        const source = await assetStorage.read(book.storage_key);
        payload = result.watermark ? await watermarkDownload(source, format, auth) : source;
      } catch (error) {
        // No fallback to unwatermarked bytes after a stamp/parse/read failure.
        // The reason must survive: a malformed source file (e.g. XHTML that is not
        // well-formed) is otherwise indistinguishable from a storage outage, which
        // is exactly how a permanently undownloadable title stayed invisible.
        console.warn(`[download] ${format} delivery failed:`, error.message);
        await downloadService.auditDenied(auth, 'delivery_failed', false, 403,
          { format, error: deliveryErrorDetail(error.message) }, book);
        json(res, 409, { error: 'download unavailable' });
        return;
      }
      await logUsage('book.download', book, auth);
      const filename = `${book.title.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) || 'kitap'}.${format}`;
      res.writeHead(200, {
        'content-type': format === 'epub' ? 'application/epub+zip' : 'application/pdf',
        'content-length': payload.length,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'cache-control': 'no-store',
      });
      res.end(payload);
      return;
    }
    if (pathname === '/api/books' && req.method === 'GET') {
      json(res, 200, sortBooks(await listBooks(auth), url.searchParams.get('sort')));
      return;
    }
    // Covers. Must stay above the generic /api/books/:id PATCH and DELETE routes below.
    const coverMatch = /^\/api\/books\/([^/]+)\/cover$/.exec(pathname);
    if (coverMatch && ['GET', 'PUT', 'DELETE'].includes(req.method)) {
      const book = await getBook(decodeURIComponent(coverMatch[1]));
      if (req.method === 'GET') {
        const cover = book && await canAccessBook(book, auth) ? await readCover(book.id) : null;
        if (!cover?.key) { json(res, 404, { error: 'cover not found' }); return; }
        let opened;
        try { opened = await assetStorage.open(cover.key); }
        catch { json(res, 404, { error: 'cover not found' }); return; }
        res.writeHead(200, {
          'content-type': 'image/webp',
          'content-length': opened.length,
          'x-content-type-options': 'nosniff',
          // the page asks for ?v=<version>, so a new cover is a new URL
          'cache-control': 'private, max-age=86400',
        });
        try { await pipeline(opened.body, res); } catch { res.destroy(); }
        return;
      }
      if (!book) { json(res, 404, { error: 'book not found' }); return; }
      if (!canEditBook(auth, book)) { json(res, 403, { error: 'yetkiniz yok' }); return; }
      const viaCatalog = await workIsGlobal(book.id);
      if (viaCatalog && !await canEditGlobalCatalogue(auth)) { json(res, 409, { error: 'shared_record' }); return; }
      if (viaCatalog && !catalogPool) { json(res, 503, { error: 'catalog_unavailable' }); return; }
      const previous = await readCover(book.id);
      if (req.method === 'DELETE') {
        if (!await (viaCatalog ? writeGlobalCover({ catalogPool, id: book.id, cover: null }) : writeCover(book.id, null))) { json(res, 409, { error: 'cover not changed' }); return; }
        if (previous?.key) await assetStorage.remove(previous.key).catch(() => console.warn('[cover] old file needs cleanup'));
        json(res, 200, { ok: true });
        return;
      }
      let bytes;
      try { bytes = await readBytes(req, COVER_MAX_BYTES); }
      catch { json(res, 413, { error: 'cover too large' }); return; }
      const size = webpSize(bytes);
      if (!size || size.width > COVER_MAX_SIDE || size.height > COVER_MAX_SIDE) {
        json(res, 415, { error: 'cover must be a WebP image of at most 1200 px' });
        return;
      }
      const stored = await assetStorage.put(`book-covers/${book.id}-${randomBytes(6).toString('hex')}.webp`, bytes, 'image/webp');
      const cover = { key: stored, version: Date.now(), ratio: Number((size.width / size.height).toFixed(5)) };
      if (!await (viaCatalog ? writeGlobalCover({ catalogPool, id: book.id, cover }) : writeCover(book.id, cover))) {
        await assetStorage.remove(stored).catch(() => {});
        json(res, 409, { error: 'cover not changed' });
        return;
      }
      if (previous?.key) await assetStorage.remove(previous.key).catch(() => console.warn('[cover] old file needs cleanup'));
      json(res, 200, { version: cover.version, ratio: cover.ratio });
      return;
    }
    if (pathname.startsWith('/api/books/') && req.method === 'PATCH') {
      const id = pathname.slice('/api/books/'.length);
      const existing = await getBook(id);
      if (!existing) {
        json(res, 404, { error: 'book not found' });
        return;
      }
      if (!canEditBook(auth, existing)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      if (await workIsGlobal(existing.id)) {
        if (!await canEditGlobalCatalogue(auth)) { json(res, 409, { error: 'shared_record' }); return; }
        if (!catalogPool) { json(res, 503, { error: 'catalog_unavailable' }); return; }
        const body = await readJson(req);
        const result = await updateGlobalWork({ catalogPool, id: existing.id, body, parseAuthors });
        if (result.status === 'not_found') { json(res, 404, { error: 'book not found' }); return; }
        if (result.status === 'not_global') { json(res, 409, { error: 'shared_record' }); return; }
        if (result.status === 'updated') {
          const edit = describeBookEdit(existing, body, parseAuthors);
          await auditCatalogEdit(auth, existing.id, 'catalog.work.update', { fields: result.fields, ...(edit ? { changes: edit.changes } : {}) });
        }
        json(res, 200, await getBook(existing.id));
        return;
      }
      let book;
      const body = await readJson(req);
      try { book = await updateBook(id, body); }
      catch (error) {
        if (error?.code !== 'shared_record') throw error;
        json(res, 409, { error: 'shared_record' });
        return;
      }
      if (!book) {
        json(res, 404, { error: 'book not found' });
        return;
      }
      // A change to a tenant's own work was not logged at all before; the audit log now records it.
      const edit = describeBookEdit(existing, body, parseAuthors);
      if (edit) await auditCatalogEdit(auth, existing.id, 'work.update', { fields: edit.fields, changes: edit.changes });
      json(res, 200, book);
      return;
    }
    if (pathname.startsWith('/api/books/') && req.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/books/'.length));
      const existing = await getBook(id);
      if (!existing) {
        json(res, 404, { error: 'book not found' });
        return;
      }
      if (!canEditBook(auth, existing)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const result = await deleteUploadedBook(id);
      if (result.status === 'not_found') {
        json(res, 404, { error: 'book not found' });
        return;
      }
      if (result.status === 'not_uploaded') {
        json(res, 409, { error: 'only platform-managed titles can be deleted' });
        return;
      }
      for (const key of result.keys) {
        await assetStorage.remove(key).catch(() => console.warn('[storage] deleted title has an orphaned file; cleanup required')); 
      }
      json(res, 200, { ok: true });
      return;
    }
    if (pathname === '/api/search' && req.method === 'GET') {
      json(res, 200, sortBooks(await searchBooks(url.searchParams.get('q'), auth), url.searchParams.get('sort')));
      return;
    }
    const marcMatch = pathname.match(/^\/api\/books\/([^/]+)\/marc$/);
    if (marcMatch && req.method === 'GET') {
      if (!canManageAccess(auth.role)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const bookId = decodeURIComponent(marcMatch[1]);
      const book = await getBook(bookId);
      if (!book || !await canAccessBook(book, auth)) {
        json(res, 404, { error: 'book not found' });
        return;
      }
      const proto = req.headers['x-forwarded-proto'] || (isSecureRequest(req) ? 'https' : 'http');
      const base = `${proto}://${req.headers.host || 'localhost'}`;
      res.writeHead(200, {
        'content-type': 'application/marc; charset=utf-8',
        'content-disposition': `attachment; filename="book-${book.id}.mrc"`,
        'cache-control': 'no-store',
      });
      res.end(marcRecord(book, base));
      return;
    }
    const ocrMatch = pathname.match(/^\/ocr\/([0-9a-f-]{36})\/(page-\d{3})\.hocr$/i);
    if (ocrMatch && req.method === 'GET') {
      const assetId = ocrMatch[1];
      const book = await getBook(assetId);
      if (!book || !await canAccessBook(book, auth)) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      const ocrPath = path.resolve(OCR_DIR, assetId, `${ocrMatch[2]}.hocr`);
      if (!ocrPath.startsWith(OCR_DIR + path.sep)) {
        json(res, 404, { error: 'not found' });
        return;
      }
      let info;
      try {
        info = await stat(ocrPath);
      } catch {
        json(res, 404, { error: 'not found' });
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': info.size,
        'cache-control': 'private, no-cache',
      });
      createReadStream(ocrPath).pipe(res);
      return;
    }
    const bookFile = pathname.startsWith('/api/books/')
      && (pathname.endsWith('/file') || pathname.endsWith('/book.epub'))
      && req.method === 'GET';
    if (bookFile) {
      const epubFile = pathname.endsWith('/book.epub');
      const suffix = epubFile ? '/book.epub' : '/file';
      const id = pathname.slice('/api/books/'.length, -suffix.length);
      const book = await getBook(id);
      if (!book || !await canAccessBook(book, auth)) {
        json(res, 404, { error: 'book not found' });
        return;
      }
      const storageKey = book.storage_key;
      if (!storageKey || (epubFile && !storageKey.toLowerCase().endsWith('.epub'))) {
        json(res, 404, { error: 'book not found' });
        return;
      }
      if (!req.headers.range) await logUsage('book.view', book, auth);
      res.setHeader('server-timing', `app;dur=${(performance.now() - requestStarted).toFixed(1)}`);
      await servePdf(req, res, storageKey);
      return;
    }
    const annotationBase = pathname.startsWith('/api/annotations/v1') ? '/api/annotations/v1' : '/api/annotations';
    if (pathname === annotationBase && req.method === 'GET') {
      if (url.searchParams.has('ownerId') && url.searchParams.get('ownerId') !== auth.userId) { json(res, 403, { error: 'annotation owner mismatch' }); return; }
      const all = url.searchParams.get('all') === '1';
      if (all && url.searchParams.has('assetId')) { json(res, 400, { error: 'assetId and all are mutually exclusive' }); return; }
      json(res, 200, await listAnnotations(url.searchParams.get('assetId'), auth.userId, { all }));
      return;
    }
    if ((pathname === annotationBase && req.method === 'POST')
        || (pathname.startsWith(annotationBase + '/') && ['PATCH', 'DELETE'].includes(req.method))) {
      const id = req.method === 'POST' ? null : pathname.slice(annotationBase.length + 1);
      const result = await annotationMutation(req.method, id, await readJson(req), auth.userId);
      json(res, result.status, result.body);
      return;
    }
    if (pathname === '/api/progress' && req.method === 'GET') {
      json(res, 200, await getProgress(url.searchParams.get('assetId'), auth.userId));
      return;
    }
    if (pathname === '/api/progress' && req.method === 'POST') {
      json(res, 200, await saveProgress(await readJson(req), auth.userId));
      return;
    }
    // Translation is a separate, default-off platform feature. These routes are
    // backend only: the existing panel files are deliberately untouched.
    if (pathname === '/api/admin/translation-settings') {
      if (!translationSettings || auth.role !== 'admin' || auth.tenantId !== TENANT_ID) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      res.setHeader('cache-control', 'no-store');
      if (req.method === 'GET') {
        const [stored, status, usage] = await Promise.all([
          translationSettings.get(), translationService.current(), translationSettings.usage(30),
        ]);
        const today = new Date().toISOString().slice(0, 10);
        const globalToday = usage.find((row) => row.day === today && row.scope === 'global') || {};
        const used = Number(globalToday.used || 0);
        const attempts = Number(globalToday.attempts || 0);
        const samples = Number(globalToday.samples || 0);
        const latency = Number(globalToday.latency_ms || 0);
        const usageSummary = {
          day: today,
          successful: used,
          attempts,
          measured: samples > 0,
          failures: samples > 0 ? Number(globalToday.failures || 0) : null,
          timeouts: samples > 0 ? Number(globalToday.timeouts || 0) : null,
          samples,
          averageLatencyMs: samples > 0 ? Math.round(latency / samples) : null,
          remaining: {
            global: Math.max(0, Number(status.cfg.perGlobalDay || 0) - used),
            globalAttempts: Math.max(0, Number(status.cfg.perGlobalAttemptsDay || 0) - attempts),
            perUserDay: Number(status.cfg.perUserDay || 0),
            perUserAttemptsDay: Number(status.cfg.perUserAttemptsDay || 0),
          },
        };
        json(res, 200, {
          envEnabled: translationService.enabled,
          active: status.active,
          ceilings: TRANSLATION_CEILINGS,
          defaults: TRANSLATION_DEFAULTS,
          stored: stored ?? TRANSLATION_DEFAULTS,
          effective: {
            enabled: status.cfg.enabled,
            perMinute: status.cfg.perMinute,
            perUserDay: status.cfg.perUserDay,
            perGlobalDay: status.cfg.perGlobalDay,
            perUserAttemptsDay: status.cfg.perUserAttemptsDay,
            perGlobalAttemptsDay: status.cfg.perGlobalAttemptsDay,
          },
          usageSummary,
          usage,
        });
        return;
      }
      if (req.method === 'PUT') {
        const checked = validateTranslationSettings(await readJson(req, 10_000));
        if (!checked.ok) {
          json(res, 400, checked);
          return;
        }
        await translationSettings.save(auth.userId, checked.value);
        json(res, 200, { ok: true, stored: checked.value });
        return;
      }
      json(res, 405, { error: 'method not allowed' });
      return;
    }
    if (pathname === '/api/translation' && req.method === 'POST') {
      const controller = new AbortController();
      const abort = () => { if (!controller.signal.aborted) controller.abort(); };
      req.on('aborted', abort);
      const onClose = () => { if (!res.writableEnded) abort(); };
      res.on('close', onClose);
      try {
        const result = await translationService.handle({
          userId: auth.userId,
          body: await readJson(req, 20_000),
          signal: controller.signal,
        });
        if (res.writableEnded || res.destroyed) return;
        if (result.retryAfter) res.setHeader('retry-after', String(result.retryAfter));
        res.setHeader('cache-control', 'no-store');
        json(res, result.status, result.body);
        return;
      } finally {
        req.off('aborted', abort);
        res.off('close', onClose);
      }
    }
    // Platform settings: administrators of the deployment's own tenant only. A librarian, a
    // publisher, or an admin of some other tenant cannot see or change them.
    if (pathname === '/api/admin/ai' || pathname === '/api/admin/audit') {
      if (!aiSettings || auth.role !== 'admin' || auth.tenantId !== TENANT_ID) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      res.setHeader('cache-control', 'no-store');
      if (pathname === '/api/admin/ai' && req.method === 'GET') {
        const [stored, status, usage, collections] = await Promise.all([
          aiSettings.get(), aiSelection.current(), aiSettings.usage(30),
          withTenant(async (client) => (await client.query('select id, title from collections order by title')).rows),
        ]);
        // Counts and settings only. The token, account id and model name stay on the server.
        json(res, 200, {
          envEnabled: aiSelection.enabled,
          active: status.active,
          ceilings: AI_CEILINGS,
          stored,
          effective: {
            enabled: status.cfg.switchedOn, perMinute: status.cfg.perMinute, perUserDay: status.cfg.perUserDay,
            perGlobalDay: status.cfg.perGlobalDay, collectionIds: status.cfg.allowedCollections,
          },
          collections,
          usage,
        });
        return;
      }
      if (pathname === '/api/admin/ai' && req.method === 'PUT') {
        const checked = validateSettings(await readJson(req, 10_000));
        if (!checked.ok) {
          json(res, 400, checked);
          return;
        }
        const known = new Set((await withTenant(async (client) => (await client.query('select id from collections')).rows)).map((row) => String(row.id).toLowerCase()));
        const unknown = checked.value.collectionIds.find((id) => !known.has(id));
        if (unknown) {
          json(res, 400, { ok: false, error: 'invalid_field', field: 'collectionIds' });
          return;
        }
        await aiSettings.save(auth.userId, checked.value);
        json(res, 200, { ok: true, stored: checked.value });
        return;
      }
      if (pathname === '/api/admin/audit' && req.method === 'GET') {
        json(res, 200, await aiSettings.audit(50));
        return;
      }
      json(res, 405, { error: 'method not allowed' });
      return;
    }
    if (pathname === '/api/admin/local-documents') {
      if (!localDocsSettings || auth.role !== 'admin' || auth.tenantId !== TENANT_ID) {
        json(res, 403, { error: 'yetkiniz yok' });
        return;
      }
      res.setHeader('cache-control', 'no-store');
      if (req.method === 'GET') {
        json(res, 200, { ...(await localDocsSettings.get()), prototype: LOCAL_DOCS_PROTOTYPE });
        return;
      }
      if (req.method === 'PUT') {
        const body = await readJson(req, 1000);
        if (typeof body?.enabled !== 'boolean') {
          json(res, 400, { error: 'invalid_field', field: 'enabled' });
          return;
        }
        await localDocsSettings.save(auth.userId, normalizeLocalDocsSetting(body));
        json(res, 200, { ok: true, ...normalizeLocalDocsSetting(body) });
        return;
      }
      json(res, 405, { error: 'method not allowed' });
      return;
    }
    if (pathname === '/api/ai/selection' && req.method === 'POST') {
      // Session and CSRF were checked above. The book must pass the same access decision
      // as /file; the AI module then adds its own gates (collection, copy policy, budget).
      const body = await readJson(req, 20_000);
      const book = typeof body?.bookId === 'string' ? await getBook(body.bookId) : null;
      if (!book || !await canAccessBook(book, auth)) {
        json(res, 404, { error: 'book not found' });
        return;
      }
      const result = await aiSelection.handle({ userId: auth.userId, book, body });
      if (result.retryAfter) res.setHeader('retry-after', String(result.retryAfter));
      res.setHeader('cache-control', 'no-store');
      json(res, result.status, result.body);
      return;
    }
    if (pathname.startsWith('/api/')) {
      json(res, 404, { error: 'api route not found' });
      return;
    }
    // A reload of /admin/works/<id> must show that screen, not a 404. The page itself is
    // the same shell; the client router reads the address. Only the two known areas are
    // rewritten, so a typo still 404s instead of pretending to be a page.
    if (APP_PAGE_PATH.test(pathname)) {
      await serveStatic(req, res, '/index.html');
      return;
    }
    await serveStatic(req, res, pathname);
  } catch (error) {
    console.error('[request]', error);
    const status = Number.isInteger(error.statusCode) ? error.statusCode
      : error.message === 'already uploaded' ? 409
        : error.message === 'file too large' ? 413
          : /PDF|empty|required/.test(error.message || '') ? 400
            : 500;
    json(res, status, { error: error.message || 'internal error' });
  }
}

const stopDownloadMaintenance = pool ? startDownloadMaintenance(downloadMaintenanceService) : () => {};
server.once('close', stopDownloadMaintenance);
// The catalog pool is idle when no bridge request is in flight, but keeping a socket to
// the database open after the server has closed is exactly what stops a test container
// from being removed cleanly.
server.once('close', () => { if (catalogPool) catalogPool.end().catch(() => {}); });

let annotationMaintenanceTimer;
let annotationMaintenanceStart;
async function runAnnotationMaintenance() {
  if (!pool) return;
  // No request, no session: the tenants come from maintenanceTenantIds(), not from
  // the env. Each tenant gets its own transaction and its own app.tenant_id, so the
  // RLS the purge relies on is the tenant being purged rather than whichever one
  // the process happened to start with. A failing tenant is reported and skipped;
  // the others still run.
  let receiptsDeleted = 0;
  let tombstonesDeleted = 0;
  for (const tenantId of await maintenanceTenantIds()) {
    try {
      const result = await runWithTenant(tenantId, () => withTenant(async (client) => {
        await client.query('begin');
        await client.query("select set_config('app.maintenance', 'on', true)");
        try {
          const purged = await purgeAnnotationReceipts(client, {
            tenantId,
            retentionDays: ANNOTATION_RECEIPT_RETENTION_DAYS,
            tombstoneDays: ANNOTATION_TOMBSTONE_RETENTION_DAYS,
          });
          await client.query('commit');
          return purged;
        } catch (error) {
          await client.query('rollback').catch(() => {});
          throw error;
        }
      }));
      receiptsDeleted += result.receiptsDeleted;
      tombstonesDeleted += result.tombstonesDeleted;
    } catch (error) {
      console.warn(`[annotations] retention failed for tenant ${tenantId}:`, error.message);
    }
  }
  if (receiptsDeleted || tombstonesDeleted) {
    console.log(`[annotations] retention: ${receiptsDeleted} receipts, ${tombstonesDeleted} tombstones`);
  }
}
if (pool) {
  annotationMaintenanceStart = setTimeout(() => {
    runAnnotationMaintenance().catch(error => console.warn('[annotations] retention failed:', error.message));
  }, 60_000);
  annotationMaintenanceStart.unref?.();
  annotationMaintenanceTimer = setInterval(() => {
    runAnnotationMaintenance().catch(error => console.warn('[annotations] retention failed:', error.message));
  }, 6 * 60 * 60 * 1000);
  annotationMaintenanceTimer.unref?.();
}
// The SSO audit sweep (027's 90-day retention, contract 7.5). Only when SSO is actually
// configured: without the keys nothing writes to sso_auth_events, and a database that has
// not had 027 applied should not be warned about a table it does not need yet.
let stopSsoMaintenance = null;
if (pool && ssoKeys) stopSsoMaintenance = startSsoMaintenance(pool);
server.once('close', () => {
  clearTimeout(annotationMaintenanceStart);
  clearInterval(annotationMaintenanceTimer);
  stopSsoMaintenance?.();
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[web] http://localhost:${PORT} (${pool ? 'db' : 'demo'} mode)`);
});


