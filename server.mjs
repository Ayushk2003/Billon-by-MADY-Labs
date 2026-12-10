import { createHash, randomBytes, scrypt as scryptCallback, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { allowed, applyCommand, projectState } from './dist/commands.mjs';
import { canEditOrder, initial } from './dist/model.mjs';

const host = process.env.BILLON_HOST || '127.0.0.1';
const port = Number(process.env.BILLON_PORT || 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('BILLON_PORT must be between 1 and 65535.');
const origin = new URL(process.env.BILLON_ORIGIN || `http://${host.includes(':') ? '[' + host + ']' : host}:${port}`);
const secure = origin.protocol === 'https:';
if (!['http:', 'https:'].includes(origin.protocol) || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) {
  throw Error('BILLON_ORIGIN must be the base HTTP or HTTPS origin.');
}
if (!secure && !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) {
  throw Error('Network access requires an HTTPS BILLON_ORIGIN served by a TLS reverse proxy.');
}
if (!secure && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw Error('HTTP is available only on a loopback BILLON_HOST.');
}

const scrypt = promisify(scryptCallback);
const roles = new Set(['manager', 'cashier', 'kitchen']);
let configuredUsers;
try {
  configuredUsers = JSON.parse(process.env.BILLON_USERS || 'null');
} catch {
  throw Error('BILLON_USERS must be a JSON array of staff accounts.');
}
if (!Array.isArray(configuredUsers) || !configuredUsers.length || configuredUsers.length > 100) {
  throw Error('BILLON_USERS must contain 1–100 staff accounts, including a manager.');
}
const users = new Map();
for (const account of configuredUsers) {
  const { username, password, role } = account || {};
  if (typeof username !== 'string' || !/^[a-zA-Z0-9_.-]{1,48}$/.test(username) || users.has(username)
      || typeof password !== 'string' || password.length < 12 || password.length > 256 || !roles.has(role)) {
    throw Error('Staff accounts require unique usernames, passwords of 12–256 characters, and a manager, cashier, or kitchen role.');
  }
  const salt = randomBytes(16);
  users.set(username, { role, salt, hash: scryptSync(password, salt, 64) });
}
if (![...users.values()].some(user => user.role === 'manager')) throw Error('Configure at least one manager.');
configuredUsers = undefined;
delete process.env.BILLON_USERS;

process.umask(0o077);
const db = new DatabaseSync(process.env.BILLON_DB || fileURLToPath(new URL('./.billon.sqlite', import.meta.url)));
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS outlet (id INTEGER PRIMARY KEY CHECK (id = 1), snapshot TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS commands (
    actor TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
    PRIMARY KEY (actor, key)
  );
  CREATE TABLE IF NOT EXISTS guest_links (
    table_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL,
    order_id INTEGER, fingerprint TEXT
  );
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, role TEXT NOT NULL, action TEXT NOT NULL
  );
`);
db.prepare('INSERT OR IGNORE INTO outlet VALUES (1, ?)').run(JSON.stringify(initial));
const readState = db.prepare('SELECT snapshot FROM outlet WHERE id = 1');
const writeState = db.prepare('UPDATE outlet SET snapshot = ? WHERE id = 1');
const getCommand = db.prepare('SELECT fingerprint, result FROM commands WHERE actor = ? AND key = ?');
const saveCommand = db.prepare('INSERT INTO commands VALUES (?, ?, ?, ?)');
const recordAudit = db.prepare('INSERT INTO audit (at, actor, role, action) VALUES (?, ?, ?, ?)');
const recentAudit = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 200');
const allAudit = db.prepare('SELECT * FROM audit ORDER BY id');
const getGuestLink = db.prepare('SELECT * FROM guest_links WHERE token_hash = ?');
const saveGuestLink = db.prepare('INSERT OR REPLACE INTO guest_links (table_id, token_hash, expires) VALUES (?, ?, ?)');
const finishGuestLink = db.prepare('UPDATE guest_links SET order_id = ?, fingerprint = ? WHERE token_hash = ?');
const state = () => JSON.parse(readState.get().snapshot);

function backup() {
  db.exec('BEGIN');
  try {
    return { version: 1, exportedAt: new Date().toISOString(), state: state(), audit: allAudit.all() };
  } finally {
    db.exec('ROLLBACK');
  }
}

const sessionLifetime = 12 * 60 * 60;
const cookieName = secure ? '__Host-billon' : 'billon_session';
const sessions = new Map();
const loginAttempts = new Map();
const fallback = { salt: randomBytes(16), hash: randomBytes(64) };
const digest = value => createHash('sha256').update(value).digest('hex');
const cookie = (token, age) => `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;

function error(status, message) {
  return Object.assign(new Error(message), { status });
}

function currentSession(request) {
  const token = (request.headers.cookie || '').split(';').map(item => item.trim())
    .find(item => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const key = digest(token);
  const session = sessions.get(key);
  if (!session || session.expires <= Date.now()) {
    sessions.delete(key);
    return null;
  }
  return { key, ...session };
}

function authenticated(request) {
  const session = currentSession(request);
  if (!session) throw error(401, 'Sign in to the outlet workspace.');
  return session;
}

function manager(request) {
  const session = authenticated(request);
  if (session.role !== 'manager') throw error(403, 'This action requires a manager.');
  return session;
}

function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (cause) {
    db.exec('ROLLBACK');
    throw cause;
  }
}

function apply(snapshot, type, payload, now) {
  try {
    return applyCommand(snapshot, type, payload, now) ?? null;
  } catch (cause) {
    if (cause.name !== 'Error') throw cause;
    throw error(422, cause.message);
  }
}

const tableInUse = (snapshot, table) => snapshot.orders.some(order => order.source === 'Dine-in' && order.table === table && canEditOrder(order));

function issueGuestLink(session, table) {
  if (session.role !== 'manager' && session.role !== 'cashier') throw error(403, 'This action requires a manager or cashier.');
  if (typeof table !== 'string' || !/^T[1-8]$/.test(table)) throw error(422, 'Choose an available table.');
  const token = randomBytes(32).toString('hex');
  const expires = Date.now() + 30 * 60 * 1000;
  const now = new Date().toISOString();
  return transaction(() => {
    if (tableInUse(state(), table)) throw error(409, 'This table already has an open order. Ask staff to add items.');
    saveGuestLink.run(table, digest(token), expires);
    recordAudit.run(now, session.username, session.role, 'guest-link');
    return { url: new URL('/guest.html#' + token, origin).href, table, expiresAt: new Date(expires).toISOString() };
  });
}

function guestLink(request) {
  const token = request.headers['x-billon-guest-token'];
  const link = typeof token === 'string' && /^[a-f0-9]{64}$/.test(token) ? getGuestLink.get(digest(token)) : null;
  if (!link || link.expires <= Date.now()) throw error(410, 'This table link is no longer active. Ask staff for a new one.');
  return link;
}

function guestMenu(request) {
  const link = guestLink(request);
  const items = link.order_id === null
    ? state().menu.filter(item => item.active).map(({ id, name, price }) => ({ id, name, price }))
    : [];
  return { table: link.table_id, expiresAt: new Date(link.expires).toISOString(), orderId: link.order_id, items };
}

function guestOrder(request, lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 20) throw error(422, 'Choose between 1 and 20 different menu items.');
  const items = new Map();
  let count = 0;
  for (const line of lines) {
    const { id, qty } = line || {};
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || !Number.isInteger(qty) || qty < 1 || qty > 20 || items.has(id)) {
      throw error(422, 'Choose up to 20 of each available menu item.');
    }
    items.set(id, qty);
    count += qty;
  }
  if (count > 40) throw error(422, 'Guest orders can have at most 40 items. Ask staff for a larger order.');
  const fingerprint = digest(JSON.stringify([...items].sort()));
  const now = new Date().toISOString();
  return transaction(() => {
    const link = guestLink(request);
    const table = link.table_id;
    if (link.order_id !== null) {
      if (link.fingerprint !== fingerprint) throw error(409, 'This link already created an order. Ask staff to add items.');
      return { orderId: link.order_id, table };
    }
    const snapshot = state();
    if (tableInUse(snapshot, table)) throw error(409, 'This table already has an open order. Ask staff to add items.');
    const orderId = apply(snapshot, 'order', { source: 'Dine-in', table }, now);
    snapshot.orders.at(-1).guestRequested = true;
    for (const [id, qty] of items) {
      for (let i = 0; i < qty; i++) apply(snapshot, 'line', { orderId, id, delta: 1 }, now);
    }
    writeState.run(JSON.stringify(snapshot));
    finishGuestLink.run(orderId, fingerprint, link.token_hash);
    recordAudit.run(now, 'Guest ' + table, 'guest', 'guest-order');
    return { orderId, table };
  });
}

function json(response, status, value, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  if ((request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw error(415, 'Send an application/json body.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 768 * 1024) {
      request.resume();
      throw error(413, 'Request body is too large.');
    }
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw error(400, 'Invalid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, 'Send a JSON object.');
  return value;
}

async function login(request, response) {
  const { username, password } = await readJson(request);
  if (typeof username !== 'string' || username.length > 48 || typeof password !== 'string' || password.length > 256) {
    throw error(401, 'Invalid username or password.');
  }
  const now = Date.now();
  for (const [key, value] of loginAttempts) if (value.expires <= now) loginAttempts.delete(key);
  const ip = request.socket.remoteAddress;
  const attempts = loginAttempts.get(ip) || { expires: now + 60_000, count: 0 };
  if (attempts.count >= 12) throw error(429, 'Too many sign-in attempts. Try again in one minute.');
  attempts.count++;
  loginAttempts.set(ip, attempts);
  const account = users.get(username);
  const verifier = account || fallback;
  const actual = await scrypt(password, verifier.salt, 64);
  if (!timingSafeEqual(actual, verifier.hash) || !account) throw error(401, 'Invalid username or password.');
  loginAttempts.delete(ip);
  for (const [key, value] of sessions) if (value.expires <= now) sessions.delete(key);
  const previous = currentSession(request);
  if (previous) sessions.delete(previous.key);
  const token = randomBytes(32).toString('hex');
  sessions.set(digest(token), { username, role: account.role, expires: now + sessionLifetime * 1000 });
  json(response, 200, { authenticated: true, username, role: account.role }, { 'Set-Cookie': cookie(token, sessionLifetime) });
}

function mutate(session, { type, payload, idempotencyKey }) {
  if (typeof type !== 'string' || type.length > 64 || !payload || typeof payload !== 'object' || Array.isArray(payload)
      || typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9_-]{12,100}$/.test(idempotencyKey)) {
    throw error(400, 'Send a command type, payload object, and unique idempotency key.');
  }
  if (!allowed(session.role, type)) throw error(403, 'Your role cannot perform this action.');
  const fingerprint = digest(JSON.stringify([type, payload]));
  const now = new Date().toISOString();
  return transaction(() => {
    const snapshot = state();
    const existing = getCommand.get(session.username, idempotencyKey);
    if (existing && existing.fingerprint !== fingerprint) throw error(409, 'The command key was already used for a different action.');
    let result;
    if (existing) {
      result = JSON.parse(existing.result);
    } else {
      result = apply(snapshot, type, payload, now);
      writeState.run(JSON.stringify(snapshot));
      saveCommand.run(session.username, idempotencyKey, fingerprint, JSON.stringify(result));
      recordAudit.run(now, session.username, session.role, type);
    }
    return { state: projectState(snapshot, session.role), result };
  });
}

const dist = new URL('./dist/', import.meta.url);
const media = { txt: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp', ico: 'image/x-icon' };
const staticFiles = new Set(readdirSync(dist, { withFileTypes: true })
  .filter(entry => entry.isFile() && /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(entry.name) && Object.hasOwn(media, entry.name.split('.').at(-1)))
  .map(entry => entry.name));

const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
  response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  try {
    if (request.headers.host !== origin.host) throw error(421, 'Use the configured Billon origin.');
    const path = new URL(request.url, origin).pathname;
    const method = request.method;
    if (path.startsWith('/api/') && method === 'POST' && request.headers.origin !== origin.origin) {
      throw error(403, 'This action requires the Billon origin.');
    }
    if (method === 'GET' && path === '/api/session') {
      const session = currentSession(request);
      return json(response, 200, session
        ? { authenticated: true, username: session.username, role: session.role }
        : { authenticated: false });
    }
    if (method === 'POST' && path === '/api/login') return await login(request, response);
    if (method === 'POST' && path === '/api/logout') {
      const session = currentSession(request);
      if (session) sessions.delete(session.key);
      return json(response, 200, { authenticated: false }, { 'Set-Cookie': cookie('', 0) });
    }
    if (method === 'GET' && path === '/api/state') {
      const session = authenticated(request);
      return json(response, 200, { state: projectState(state(), session.role), role: session.role, username: session.username });
    }
    if (method === 'POST' && path === '/api/commands') {
      authenticated(request);
      const body = await readJson(request);
      return json(response, 200, mutate(authenticated(request), body));
    }
    if (method === 'POST' && path === '/api/guest-links') {
      authenticated(request);
      const { table } = await readJson(request);
      return json(response, 201, issueGuestLink(authenticated(request), table));
    }
    if (method === 'GET' && path === '/api/guest-menu') return json(response, 200, guestMenu(request));
    if (method === 'POST' && path === '/api/guest-order') {
      guestLink(request);
      const { lines } = await readJson(request);
      return json(response, 201, guestOrder(request, lines));
    }
    if (method === 'GET' && path === '/api/audit') {
      manager(request);
      return json(response, 200, { entries: recentAudit.all() });
    }
    if (method === 'GET' && path === '/api/backup') {
      manager(request);
      return json(response, 200, backup(), {
        'Content-Disposition': 'attachment; filename="billon-outlet-export.json"',
      });
    }
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (['GET', 'HEAD'].includes(method) && staticFiles.has(file)) {
      const raw = readFileSync(new URL(file, dist));
      const content = file === 'workspace.html'
        ? Buffer.from(raw.toString('utf8').replace('<html ', '<html data-billon-shared '))
        : raw;
      response.writeHead(200, { 'Content-Type': media[file.split('.').at(-1)], 'Cache-Control': 'no-cache', 'Content-Length': content.length });
      return response.end(method === 'HEAD' ? undefined : content);
    }
    throw error(404, 'Not found.');
  } catch (cause) {
    if (response.destroyed) return;
    const status = cause.status || 500;
    if (status === 500) console.error('Billon request failed:', cause.code || cause.name);
    json(response, status, { error: status === 500 ? 'The outlet server could not complete this request.' : cause.message });
  }
});
server.listen(port, host, () => console.log(`Billon outlet server at ${origin.origin}`));
