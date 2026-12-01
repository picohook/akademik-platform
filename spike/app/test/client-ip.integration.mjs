// Who the server thinks a request came from, over real HTTP.
//
// Why this file exists. clientIp() is the only source of identity for the login limiter
// (LOGIN_MAX_ATTEMPTS / 15 minutes), the SSO limiter (SSO_RATE_LIMIT) and the `ip` column of
// user_sessions. It used to read the FIRST entry of X-Forwarded-For, which the client writes
// itself: a request could send a fresh value every time and never meet the limiter, or send
// somebody else's address and get that address locked out. A unit test cannot see this - the
// bug is in which header the server believes - so this file starts the real server process
// (demo mode, no database) on a random port and drives it over HTTP.
//
// The trust model it pins down is the one the deployment has (docs/DEPLOY.md "Varyant 2";
// docs/TODO.md §Altyapı; docs/contracts/libedge-elibrary-v1.md §7.1): the app listens on
// 0.0.0.0 inside a container published only to 127.0.0.1:3001, and the only thing in front of
// it is the Cloudflare Tunnel (cloudflared), which writes CF-Connecting-IP. So:
//   - CF-Connecting-IP, when it is a single well-formed address, is the client;
//   - otherwise the connection's own address (req.socket.remoteAddress) is the client;
//   - X-Forwarded-For is never an identity. Not even as a fallback.
// Deliberately no "trust the header only from loopback" check: behind Docker's port
// forwarding the connection address is the bridge gateway, not 127.0.0.1, so such a check
// would discard the header in production and put every reader in one bucket.
//
// Run by hand (no docker, no database, demo users only):
//   node test/client-ip.integration.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
// Which server.mjs to drive. Defaults to the real one; SERVER_UNDER_TEST lets a RED check run
// this same file against an older copy (e.g. `git show HEAD:spike/app/server.mjs > old.mjs`),
// so the assertions are proven to fail without the fix rather than assumed to.
const SERVER_PATH = process.env.SERVER_UNDER_TEST
  ? path.resolve(process.env.SERVER_UNDER_TEST)
  : path.join(appDir, 'server.mjs');

// The demo credentials the server seeds itself with in demo mode. No production account, no
// real password: server.mjs falls back to these when DATABASE_URL is unset.
const DEMO_EMAIL = 'reader@example.edu.tr';
const DEMO_PASSWORD = 'demo1234';
const LOGIN_MAX_ATTEMPTS = 8;
const SSO_RATE_LIMIT_MAX = 20;

let httpPort;
let checks = 0;

const check = (condition, message) => { assert.ok(condition, message); checks += 1; };

async function freePort() {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const value = socket.address().port;
  await new Promise((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
  return value;
}

// A server that is up is a server that said so. Watching the startup line instead of polling
// the port keeps a slow start from looking like a failed request.
async function startServer() {
  httpPort = await freePort();
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: appDir,
    env: { ...process.env, PORT: String(httpPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${log}`)), 60_000);
    const poll = setInterval(() => {
      if (log.includes('[web] http://localhost:')) {
        clearInterval(poll);
        clearTimeout(timer);
        resolve();
      }
    }, 50);
    child.once('exit', (code) => {
      clearInterval(poll);
      clearTimeout(timer);
      reject(new Error(`server exited with ${code}:\n${log}`));
    });
  });
  child.log = () => log;
  return child;
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 5000))]);
}


// The client surface the checks need: a real HTTP request, a chosen CF-Connecting-IP and a
// chosen X-Forwarded-For. `undefined` means the header is not sent at all.
const agent = new http.Agent({ keepAlive: false });

function request(method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port: httpPort,
      method,
      path: urlPath,
      agent,
      headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, body: json, text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function login(ip, { password = 'definitely-the-wrong-password', xff } = {}) {
  const headers = {};
  if (ip !== undefined) headers['cf-connecting-ip'] = ip;
  if (xff !== undefined) headers['x-forwarded-for'] = xff;
  return request('POST', '/api/login', {
    headers,
    body: { email: DEMO_EMAIL, password },
  });
}

// ---------------------------------------------------------------------------
// (a) A rotating X-Forwarded-For must not buy a fresh bucket
// ---------------------------------------------------------------------------
// Before the fix this was 8 × 401 and then 401s forever: every request arrived with a new
// X-Forwarded-For, so recordLoginFailure() wrote to a new key each time and loginRateStatus()
// never reached 8. The identity has to be something the client cannot pick.
async function rotatingForwardedFor() {
  const client = '203.0.113.7';
  const statuses = [];
  for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i += 1) {
    statuses.push((await login(client, { xff: `10.0.0.${i + 1}, 198.51.100.${i + 1}` })).status);
  }
  check(statuses.every((status) => status === 401),
    `(a) the first ${LOGIN_MAX_ATTEMPTS} failures are 401, got ${statuses.join(',')}`);
  const limited = await login(client, { xff: '10.0.0.99, 198.51.100.99' });
  check(limited.status === 429,
    `(a) a rotating X-Forwarded-For must not buy a fresh bucket: got ${limited.status}`);
  check(Number(limited.headers['retry-after']) > 0,
    `(a) the 429 carries a Retry-After, got ${limited.headers['retry-after']}`);
  // The identity really was the address the tunnel wrote: a different CF-Connecting-IP is not
  // locked out by the first client's failures.
  check((await login('203.0.113.8', { password: DEMO_PASSWORD })).status === 200,
    '(a) another client address logs in cleanly');
}

// ---------------------------------------------------------------------------
// (b) Two valid CF-Connecting-IP values keep two separate counters
// ---------------------------------------------------------------------------
async function separateCounters() {
  const a = '198.51.100.31';
  const b = '198.51.100.32';
  const aFailures = [];
  for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i += 1) {
    aFailures.push((await login(a, { xff: '192.0.2.1' })).status);
  }
  check(aFailures.every((status) => status === 401),
    `(b) A's ${LOGIN_MAX_ATTEMPTS} failures are 401, got ${aFailures.join(',')}`);
  check((await login(a, { xff: '192.0.2.2' })).status === 429, '(b) A is limited on its ninth');
  // B has its own budget: A's eight failures must not lock B out.
  const bFailures = [];
  for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i += 1) {
    bFailures.push((await login(b, { xff: '192.0.2.3' })).status);
  }
  check(bFailures.every((status) => status === 401),
    `(b) B's eight failures are its own 401s, got ${bFailures.join(',')}`);
  check((await login(b, { xff: '192.0.2.4' })).status === 429, '(b) B is limited on its own ninth');
  check((await login('198.51.100.33', { password: DEMO_PASSWORD })).status === 200,
    '(b) a third address logs in cleanly while A and B are locked');
}

// ---------------------------------------------------------------------------
// (c) A malformed CF-Connecting-IP is ignored
// ---------------------------------------------------------------------------
// Anything that is not a single IP address (a list, a malformed literal) cannot be something
// Cloudflare wrote, so it must not become key material either: a client that could choose its
// key would be choosing its own bucket again. Every malformed value below would be a fresh
// bucket if it were believed, so the ninth failure is what tells the two apart.
async function malformedForwardedHeader() {
  // Eight failures under one list-valued header, then one under another. A list is not something
  // the tunnel writes, so it must be ignored and the connection address used instead: if either
  // value were believed the ninth would be a 401, because the key would have changed.
  for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i += 1) {
    check((await login('not-an-address, 198.51.100.77', { xff: `192.0.2.${i + 100}` })).status === 401,
      `(c) failure ${i + 1} under a list-valued header is a normal 401`);
  }
  const ninth = await login('2001:db8::not', { xff: '192.0.2.200' });
  check(ninth.status === 429,
    `(c) a different malformed value is not a fresh bucket: got ${ninth.status} ${ninth.text.slice(0, 80)}`);
  // And the fallback is not a lockout for everyone: a well-formed CF-Connecting-IP still has its
  // own budget, which is what keeps one abuser from locking the tunnel address out for all.
  check((await login('203.0.113.201', { password: DEMO_PASSWORD })).status === 200,
    '(c) a valid CF-Connecting-IP is unaffected by the malformed attempts');
}

// ---------------------------------------------------------------------------
// (d) No CF-Connecting-IP: the connection address is the identity
// ---------------------------------------------------------------------------
// A request that carries neither a usable CF-Connecting-IP nor anything else identifying has to be
// counted against the connection it came in on. That address is shared by everyone behind the
// tunnel, which is exactly why the tunnel's header exists - but when it is missing the server must
// still bound the request rather than answer every one of them.
async function connectionAddress() {
  // Eight failures with no header at all and a rotating X-Forwarded-For. Each must be counted
  // against the connection address, which is the only thing left to count against.
  const statuses = [];
  for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i += 1) {
    statuses.push((await login(undefined, { xff: `172.16.${i}.9` })).status);
  }
  check(statuses.every((status) => status === 401),
    `(d) eight headerless failures are 401, got ${statuses.join(',')}`);
  const limited = await login(undefined, { xff: '172.16.9.9' });
  check(limited.status === 429,
    `(d) the connection address is the key, so the ninth request is 429: got ${limited.status}`);
  check(limited.body?.error === 'too many attempts',
    `(d) and it is the limiter answering, got ${JSON.stringify(limited.body).slice(0, 80)}`);
  // A CF-Connecting-IP the tunnel did write is still its own identity, even though the
  // connection address is in the limiter.
  check((await login('198.51.100.44', { password: DEMO_PASSWORD })).status === 200,
    '(d) a request with a valid CF-Connecting-IP has its own bucket');
}

// ---------------------------------------------------------------------------
// The SSO limiter uses the same identity
// ---------------------------------------------------------------------------
// /auth/libedge/start is rate-limited even when SSO is not configured - that is what bounds the
// unauthenticated work - so the counter can be driven without a database. Keyed on
// X-Forwarded-For, a rotating array would keep it under the limit forever.
//
// The first batch has no CF-Connecting-IP, so the connection address is the key and its budget
// is spent. The second batch carries the tunnel's header, so its budget is untouched: two
// identities, two budgets, one client.
const SSO_STARTS_BEFORE_LIMIT = SSO_RATE_LIMIT_MAX;

async function ssoStart(ip, xff) {
  const headers = { 'x-forwarded-for': xff };
  if (ip !== undefined) headers['cf-connecting-ip'] = ip;
  return request('GET', '/auth/libedge/start?ctx=institution', { headers });
}

async function ssoLimiterSharesTheIdentity() {
  // A rotating X-Forwarded-For on every request, no CF-Connecting-IP: the connection address is
  // the key. Keyed on the array, the requests would be one start per value and nothing would
  // ever be refused. With a fixed key the count climbs, so what is asserted is an upper bound
  // on how many starts this address gets - not an exact index, which the earlier checks in this
  // file legitimately consume. 60 attempts against a 20-request window makes the conclusion
  // unambiguous either way.
  const attempts = 60;
  const statuses = [];
  for (let i = 0; i < attempts; i += 1) {
    statuses.push((await ssoStart(undefined, `10.9.8.${i + 1}`)).status);
  }
  const started = statuses.filter((status) => status === 302).length;
  check(started <= SSO_STARTS_BEFORE_LIMIT,
    `sso: one rotating client gets at most ${SSO_STARTS_BEFORE_LIMIT} starts, saw ${started} of ${attempts}`);
  check(statuses.filter((status) => status === 429).length >= attempts - SSO_STARTS_BEFORE_LIMIT,
    `sso: and the rest are 429s, got ${statuses.join(',')}`);
  check(statuses[attempts - 1] === 429,
    `sso: a brand-new X-Forwarded-For value is still refused, got ${statuses[attempts - 1]}`);
  // The tunnel's header is a different identity with its own budget.
  check((await ssoStart('203.0.113.61', '10.9.8.201')).status === 302,
    'sso: a CF-Connecting-IP has its own budget');
}

// ---------------------------------------------------------------------------
// The session row records the same identity
// ---------------------------------------------------------------------------
// createSession() writes clientIp(req) into user_sessions.ip, which is what an administrator
// sees and what ip_institution_id is resolved from. It must be the same value the limiter keyed
// on, not a second, spoofable one. In demo mode there is no row to read, so the observable is
// the bucket the login filled: the address that signed in is the address whose limit applies.
async function sessionRecordsForwardedAddress() {
  const client = '203.0.113.90';
  const signedIn = await request('POST', '/api/login', {
    headers: { 'cf-connecting-ip': client, 'x-forwarded-for': '192.0.2.55, 10.0.0.4' },
    body: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
  });
  // Demo mode keeps at most user.max_sessions (3) sessions per user in memory, so a 429 here is
  // the seat cap and not a verdict on identity. The check that matters is below and needs no
  // session at all: the address that just signed in owns the bucket the limiter counts. If a
  // seat was free, its cookie is used and freed again.
  check(signedIn.status === 200 || signedIn.status === 429,
    `session: login answered 200 or 429, got ${signedIn.status} ${signedIn.text.slice(0, 120)}`);
  const cookies = signedIn.status === 200
    ? (signedIn.headers['set-cookie'] || []).filter((line) => /^akademik_session=/i.test(line))
    : [];
  check(signedIn.status !== 200 || cookies.length === 1, 'session: a session cookie was set');
  try {
    if (cookies.length) {
      check((await request('GET', '/api/me', { headers: { cookie: cookieHeader(cookies) } })).status === 200,
        'session: the new session is usable');
    }
    for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i += 1) {
      const status = (await login(client, { xff: `198.18.0.${i + 1}` })).status;
      check(status === 401, `session: wrong password ${i + 1} is 401, got ${status}`);
    }
    check((await login(client, { xff: '198.18.1.1' })).status === 429,
      'session: the address that signed in is the address the limiter counts (one clientIp)');
  } finally {
    if (cookies.length) await request('POST', '/api/logout', { headers: { cookie: cookieHeader(cookies) } });
  }
}

// Only the name=value pairs: res.headers['set-cookie'] is an array of full Set-Cookie strings.
function cookieHeader(setCookie) {
  return setCookie.map((line) => line.split(';')[0].trim()).filter(Boolean).join('; ');
}

async function main() {
  // Each check runs on its own server process: the limiters and the demo session store are
  // per-process state, so one check's counters must never decide another check's result, and a
  // check can only fail on its own assertions. Ordering between them then carries no information.
  const scenarios = [
    ['(a) rotating X-Forwarded-For', rotatingForwardedFor],
    ['(b) two CF-Connecting-IP values, two counters', separateCounters],
    ['(c) malformed CF-Connecting-IP ignored', malformedForwardedHeader],
    ['(d) the connection address is the identity', connectionAddress],
    ['sso limiter', ssoLimiterSharesTheIdentity],
    ['session identity', sessionRecordsForwardedAddress],
  ];
  for (const [label, run] of scenarios) {
    // CLIENT_IP_ONLY="(c)" runs just the scenarios whose label contains that text. Used to show
    // that each one fails on its own without the fix, instead of only the first one failing.
    if (process.env.CLIENT_IP_ONLY && !label.includes(process.env.CLIENT_IP_ONLY)) continue;
    const child = await startServer();
    try {
      await run();
    } catch (error) {
      console.error(`server output for ${label}:\n${child.log?.() ?? '(none)'}`);
      throw error;
    } finally {
      await stopServer(child);
    }
    console.log(`  ok - ${label}`);
  }
  console.log(`\n  ok - ${checks} checks\n`);
}

main().catch((error) => {
  // Printed on one line on purpose: the first failing check is the finding, and a stack trace
  // above it only makes the CI log harder to read.
  console.error(`${error.name}: ${error.message}`);
  console.error(`  using ${SERVER_PATH}`);
  process.exitCode = 1;
});

