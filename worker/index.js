/* ATSR Appraisal: Cloudflare version (Workers + D1). Same API and the same rules as server.js, which is the
   Hetzner version. The browser app (public/) and the rules (public/rules.js, public/calc.js) are shared by both.

   Settings (wrangler.jsonc "vars", or Worker > Settings > Variables and Secrets)
     OWNER_EMAIL             the owner's sign-in email                         (in wrangler.jsonc)
     OWNER_NAME              the owner's name                                  (in wrangler.jsonc)
     OWNER_INITIAL_PASSWORD  secret. Works once, to create the owner account at the first sign-in. (required)
     AUTH_PEPPER             secret, optional. Long random text mixed into every password hash. Set it before
                             anyone signs in and never change it, or every password stops working.
     TIME_ZONE               deadlines are checked against the date here       (in wrangler.jsonc)
   Binding: D1 database as DB (created by the first deploy). */
import Calc from '../public/calc.js';
import Rules from '../public/rules.js';

const SESSION_DAYS = 7;
const ITERATIONS = 50000; // PBKDF2 rounds that fit the free plan. Stored per hash, so it can be raised later.
const COOKIE = 'atsr_sid';
const SUGGESTED_KPIS = [
  { name: 'Reconciliation timeliness: bank landing to "RPL Inv - Received" updated in GHL and Xero/Zoho within 1 business day', weight: 35 },
  { name: 'Verification accuracy: RTO invoices checked; no duplicate or wrong-amount payments this year', weight: 35 },
  { name: 'Month-end close: reconciliation, credit ledger and refund invoices done by working day 5', weight: 30 },
  { name: 'Payment execution and records: RTO paid within SLA; Date and Amount Paid recorded; receipt sent (optional)', weight: '' },
  { name: 'Data integrity: received never exceeds invoiced; overpayments in the credit ledger (optional)', weight: '' },
];
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
    access TEXT NOT NULL CHECK (access IN ('owner','admin','member')), pass_hash TEXT NOT NULL,
    must_change INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS staff (id INTEGER PRIMARY KEY, name TEXT NOT NULL, role_title TEXT DEFAULT '', start_date TEXT DEFAULT '',
    user_id INTEGER, manager_user_id INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS appraisals (id INTEGER PRIMARY KEY, staff_id INTEGER NOT NULL, manager_id INTEGER, reviewer_id INTEGER,
    period_start TEXT DEFAULT '', period_end TEXT DEFAULT '', talk_date TEXT DEFAULT '',
    self_open TEXT DEFAULT '', self_due TEXT DEFAULT '', peer_due TEXT DEFAULT '', manager_due TEXT DEFAULT '', review_due TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','released','final')),
    template TEXT NOT NULL, mgr TEXT NOT NULL, self TEXT NOT NULL, fee TEXT NOT NULL, blind TEXT, review TEXT NOT NULL DEFAULT '{"notes":""}',
    self_status TEXT NOT NULL DEFAULT 'draft', self_submitted_at TEXT, manager_status TEXT NOT NULL DEFAULT 'draft', manager_submitted_at TEXT,
    released_at TEXT, released_by INTEGER, composite REAL, band TEXT, created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS appraisal_peers (id INTEGER PRIMARY KEY, appraisal_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft', answers TEXT NOT NULL DEFAULT '{}', submitted_at TEXT, UNIQUE (appraisal_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS appraisal_log (id INTEGER PRIMARY KEY, appraisal_id INTEGER NOT NULL, user_id INTEGER, action TEXT NOT NULL,
    at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS kpi_sets (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kpis TEXT NOT NULL)`,
];

// ---------------------------------------------------------------- small helpers
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const deny = (what) => fail(403, `You cannot ${what} at this stage`);
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
});
const enc = new TextEncoder();
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const nowIso = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const norm = (s) => String(s || '').trim().toLowerCase();
function tempPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [...randomBytes(12)].map((b) => abc[b % abc.length]).join('');
}
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}
// Prepared statements. D1 refuses undefined, so it becomes null.
const P = (env, sql, params) => env.DB.prepare(sql).bind(...params.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)));
const one = (env, sql, ...p) => P(env, sql, p).first();
const all = async (env, sql, ...p) => (await P(env, sql, p).all()).results || [];
const run = (env, sql, ...p) => P(env, sql, p).run();

// ---------------------------------------------------------------- passwords
async function keyMaterial(password, env) {
  if (!env.AUTH_PEPPER) return enc.encode(password);
  const k = await crypto.subtle.importKey('raw', enc.encode(env.AUTH_PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(password)));
}
async function derive(password, salt, iterations, env) {
  const k = await crypto.subtle.importKey('raw', await keyMaterial(password, env), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, k, 256));
}
async function hashPassword(password, env) {
  const salt = randomBytes(16);
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(await derive(password, salt, ITERATIONS, env))}`;
}
async function checkPassword(password, stored, env) {
  const [algo, iters, salt, hash] = String(stored || '').split('$');
  if (algo !== 'pbkdf2' || !salt || !hash) return false;
  return sameBytes(await derive(String(password), unb64(salt), Number(iters), env), unb64(hash));
}

// ---------------------------------------------------------------- set-up (once per running copy)
let ready = null;
async function ensureSchema(env) {
  if (!env.DB) fail(500, 'The database is not connected. Check the DB binding in wrangler.jsonc.');
  if (!ready) {
    ready = (async () => {
      await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
      // One team member per sign-in account. Skipped while duplicates exist; it applies once they are deleted on the Team page.
      try { await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS staff_user_once ON staff(user_id) WHERE user_id IS NOT NULL').run(); } catch (e) { console.warn('Duplicate sign-in links on the team: ' + e.message); }
      const n = await one(env, 'SELECT COUNT(*) AS n FROM kpi_sets');
      if (!n.n) await run(env, 'INSERT INTO kpi_sets (name, kpis) VALUES (?, ?)', 'Accounts and verification (suggested)', JSON.stringify(SUGGESTED_KPIS));
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}
const today = (env) => new Intl.DateTimeFormat('en-CA', { timeZone: env.TIME_ZONE || 'Asia/Dhaka' }).format(new Date());

// ---------------------------------------------------------------- sessions
function cookieOf(req) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}
const sessionCookie = (token, maxAge) => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
async function currentUser(req, env) {
  const token = cookieOf(req);
  if (!token) return null;
  const row = await one(env, `SELECT u.id, u.email, u.name, u.access, u.active, u.must_change, s.expires
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, await sha256(token));
  return row && row.active && row.expires > Date.now() ? row : null;
}
const isAdmin = (u) => Rules.isAdminAccess(u);
const needAdmin = (u) => { if (!isAdmin(u)) fail(403, 'Owner or admin only'); };
const activeUser = (env, id) => (id ? one(env, 'SELECT id, name, access FROM users WHERE id = ? AND active = 1', Number(id)) : null);

// ---------------------------------------------------------------- appraisal records
const REC_SQL = `SELECT a.*, s.name AS staff_name, s.role_title, s.start_date, s.user_id AS employee_user_id,
    m.name AS manager_name, r.name AS reviewer_name
  FROM appraisals a JOIN staff s ON s.id = a.staff_id LEFT JOIN users m ON m.id = a.manager_id LEFT JOIN users r ON r.id = a.reviewer_id`;
const JSON_COLS = ['template', 'mgr', 'self', 'fee', 'blind', 'review'];
function parseRec(a) {
  if (!a) return null;
  for (const k of JSON_COLS) a[k] = a[k] ? JSON.parse(a[k]) : null;
  a.score = a.composite; a.outcome = a.band;
  return a;
}
const loadRec = async (env, id) => parseRec(await one(env, `${REC_SQL} WHERE a.id = ?`, Number(id)));
const loadPeers = async (env, id) => (await all(env, `SELECT p.user_id, p.status, p.answers, p.submitted_at, u.name FROM appraisal_peers p
  JOIN users u ON u.id = p.user_id WHERE p.appraisal_id = ? ORDER BY u.name`, id)).map((p) => ({ ...p, answers: JSON.parse(p.answers || '{}') }));
const loadLog = (env, id) => all(env, `SELECT l.action, l.at, u.name FROM appraisal_log l LEFT JOIN users u ON u.id = l.user_id
  WHERE l.appraisal_id = ? ORDER BY l.id DESC LIMIT 60`, id);
const log = (env, appraisalId, userId, action) => run(env, 'INSERT INTO appraisal_log (appraisal_id, user_id, action) VALUES (?, ?, ?)', appraisalId, userId, action);
async function saveRec(env, rec) {
  const r = Calc.score(rec.template, rec.mgr, rec.fee);
  await run(env, `UPDATE appraisals SET manager_id = ?, reviewer_id = ?, period_start = ?, period_end = ?, talk_date = ?,
      self_open = ?, self_due = ?, peer_due = ?, manager_due = ?, review_due = ?, status = ?, template = ?, mgr = ?, self = ?, fee = ?, blind = ?, review = ?,
      self_status = ?, self_submitted_at = ?, manager_status = ?, manager_submitted_at = ?, released_at = ?, released_by = ?, composite = ?, band = ?,
      updated_at = datetime('now') WHERE id = ?`,
  rec.manager_id, rec.reviewer_id, rec.period_start, rec.period_end, rec.talk_date,
  rec.self_open, rec.self_due, rec.peer_due, rec.manager_due, rec.review_due, rec.status,
  JSON.stringify(rec.template), JSON.stringify(rec.mgr), JSON.stringify(rec.self), JSON.stringify(rec.fee),
  rec.blind ? JSON.stringify(rec.blind) : null, JSON.stringify(rec.review || { notes: '' }),
  rec.self_status, rec.self_submitted_at, rec.manager_status, rec.manager_submitted_at, rec.released_at, rec.released_by, r.score, r.outcome, rec.id);
  return r;
}

const { cleanTemplate, cleanForm } = Rules; // keep only the fields we expect (shared with the Hetzner version)
const str = (v, n = 4000) => String(v ?? '').slice(0, n);
const numStr = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? '' : String(v).slice(0, 12));
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
const ratingsLeft = (form) => { const n = Rules.unrated(form); return n ? `Rate all ${Rules.RATED.length} statements before submitting (${n} left)` : ''; };
async function checkPeople(env, staff, managerId, reviewerId) {
  const m = await activeUser(env, managerId), r = await activeUser(env, reviewerId);
  if (!m) fail(400, 'Choose the manager who will give the evaluation');
  if (!r || !isAdmin(r)) fail(400, 'Choose a reviewer (an owner or admin)');
  if (staff.user_id && (m.id === staff.user_id || r.id === staff.user_id)) fail(400, 'The person being appraised cannot be their own manager or reviewer');
  return { m, r };
}
async function setPeers(env, rec, ids, actor) {
  const want = [];
  for (const id of [...new Set((Array.isArray(ids) ? ids : []).map(Number))]) {
    if (id && id !== rec.employee_user_id && id !== rec.manager_id && (await activeUser(env, id))) want.push(id);
  }
  const have = (await all(env, 'SELECT user_id FROM appraisal_peers WHERE appraisal_id = ?', rec.id)).map((p) => p.user_id);
  for (const id of want) if (!have.includes(id)) await run(env, 'INSERT INTO appraisal_peers (appraisal_id, user_id) VALUES (?, ?)', rec.id, id);
  for (const id of have) if (!want.includes(id)) await run(env, 'DELETE FROM appraisal_peers WHERE appraisal_id = ? AND user_id = ?', rec.id, id);
  if (actor && (want.length !== have.length || want.some((id) => !have.includes(id)))) await log(env, rec.id, actor.id, `Peers set (${want.length})`);
}
// Loads one appraisal and what this user may do with it. Answers 404 if they have no part in it.
async function ctx(env, user, id) {
  const rec = await loadRec(env, id);
  const peers = rec ? await loadPeers(env, rec.id) : [];
  const c = rec ? Rules.can(user, rec, peers, today(env)) : null;
  if (!rec || !c.involved) fail(404, 'Not found');
  return { rec, peers, c };
}
async function staffLinks(env, body, selfId) {
  const out = {};
  for (const k of ['user_id', 'manager_user_id']) {
    if (body[k] === undefined) continue;
    if (body[k] === null || body[k] === '') { out[k] = null; continue; }
    const u = await activeUser(env, body[k]);
    if (!u) fail(400, 'That sign-in account does not exist or is turned off');
    out[k] = u.id;
  }
  if (out.user_id) {
    const taken = await one(env, 'SELECT id, name FROM staff WHERE user_id = ? AND id IS NOT ?', out.user_id, selfId ?? null);
    if (taken) fail(400, `That sign-in account is already linked to ${taken.name}`);
  }
  return out;
}

// ---------------------------------------------------------------- the API
async function api(req, env, path, method) {
  await ensureSchema(env);
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !(req.headers.get('content-type') || '').includes('application/json')) fail(415, 'JSON required');
  let b = {};
  if (method !== 'GET') { try { b = (await req.json()) || {}; } catch (e) { b = {}; } }

  // ----- sign-in
  if (path === '/api/login' && method === 'POST') {
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';
    const since = Date.now() - 15 * 60 * 1000;
    await run(env, 'DELETE FROM login_attempts WHERE at < ?', since);
    if ((await one(env, 'SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ?', ip)).n >= 10) fail(429, 'Too many attempts. Try again in 15 minutes.');
    const email = String(b.email || '').trim(), password = String(b.password || '');
    let user = await one(env, 'SELECT * FROM users WHERE email = ? COLLATE NOCASE', email);
    // First sign-in: the owner account is created from OWNER_INITIAL_PASSWORD. It only works while there is no owner
    // (or the owner's password was set to 'reset' in the D1 console, to recover a lost owner password).
    const owner = await one(env, `SELECT id, pass_hash FROM users WHERE access = 'owner' AND active = 1 ORDER BY id LIMIT 1`);
    const bootstrap = env.OWNER_INITIAL_PASSWORD && norm(email) === norm(env.OWNER_EMAIL) && password === env.OWNER_INITIAL_PASSWORD
      && (!owner || owner.pass_hash === 'reset');
    if (bootstrap) {
      const hash = await hashPassword(password, env);
      if (user) await run(env, `UPDATE users SET access = 'owner', pass_hash = ?, must_change = 1, active = 1 WHERE id = ?`, hash, user.id);
      else await run(env, `INSERT INTO users (email, name, access, pass_hash, must_change) VALUES (?, ?, 'owner', ?, 1)`, email, env.OWNER_NAME || 'Owner', hash);
      user = await one(env, 'SELECT * FROM users WHERE email = ? COLLATE NOCASE', email);
    } else if (!user || !user.active || !(await checkPassword(password, user.pass_hash, env))) {
      await run(env, 'INSERT INTO login_attempts (ip, at) VALUES (?, ?)', ip, Date.now());
      fail(401, 'Email or password is incorrect');
    }
    const token = hex(randomBytes(32));
    await run(env, 'INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)', await sha256(token), user.id, Date.now() + SESSION_DAYS * 864e5);
    await run(env, 'DELETE FROM sessions WHERE expires < ?', Date.now());
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
  }
  if (path === '/api/logout' && method === 'POST') {
    const token = cookieOf(req);
    if (token) await run(env, 'DELETE FROM sessions WHERE token_hash = ?', await sha256(token));
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
  }

  const me = await currentUser(req, env);
  if (!me) fail(401, 'Please sign in');
  if (path === '/api/me' && method === 'GET') return json({ id: me.id, email: me.email, name: me.name, access: me.access, mustChange: !!me.must_change });
  if (path === '/api/me/password' && method === 'POST') {
    const u = await one(env, 'SELECT * FROM users WHERE id = ?', me.id);
    if (!(await checkPassword(b.current, u.pass_hash, env))) fail(400, 'Current password is incorrect');
    if (String(b.next || '').length < 10) fail(400, 'Use at least 10 characters');
    if (String(b.next).length > 128) fail(400, 'Use at most 128 characters');
    await run(env, 'UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?', await hashPassword(String(b.next), env), me.id);
    return json({ ok: true });
  }

  // ----- backup: everything except sign-in sessions, as JSON. Owner only. Used to move the data to the Hetzner server.
  if (path === '/api/export' && method === 'GET') {
    if (me.access !== 'owner') fail(403, 'Owner only');
    const tables = {};
    for (const t of ['users', 'staff', 'appraisals', 'appraisal_peers', 'appraisal_log', 'kpi_sets']) tables[t] = await all(env, `SELECT * FROM ${t} ORDER BY id`);
    return json({ app: 'atsr-appraisal', schema: 3, source: 'cloudflare', exported_at: new Date().toISOString(), tables });
  }

  let m;
  // ----- users (owner/admin)
  if (path === '/api/users') {
    needAdmin(me);
    if (method === 'GET') return json(await all(env, 'SELECT id, email, name, access, active, created_at FROM users ORDER BY name'));
    if (method === 'POST') {
      if (!b.email || !b.name || !['admin', 'member'].includes(b.access)) fail(400, 'Name, email and access (admin or team member) are required');
      if (await one(env, 'SELECT id FROM users WHERE email = ? COLLATE NOCASE', String(b.email).trim())) fail(400, 'That email already has an account');
      const pw = tempPassword();
      const info = await run(env, 'INSERT INTO users (email, name, access, pass_hash, must_change) VALUES (?, ?, ?, ?, 1)',
        String(b.email).trim(), String(b.name).trim(), b.access, await hashPassword(pw, env));
      return json({ ok: true, id: info.meta.last_row_id, tempPassword: pw });
    }
  }
  if ((m = path.match(/^\/api\/users\/(\d+)(\/reset)?$/))) {
    needAdmin(me);
    const target = await one(env, 'SELECT * FROM users WHERE id = ?', Number(m[1]));
    if (!target) fail(404, 'Not found');
    if (m[2] && method === 'POST') {
      if (target.access === 'owner' && me.access !== 'owner') fail(403, 'Only the owner can reset the owner password');
      const pw = tempPassword();
      await run(env, 'UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ?', await hashPassword(pw, env), target.id);
      await run(env, 'DELETE FROM sessions WHERE user_id = ?', target.id);
      return json({ ok: true, tempPassword: pw });
    }
    if (!m[2] && method === 'PATCH') {
      if (target.access === 'owner') fail(403, 'The owner account cannot be changed here');
      if (b.access !== undefined && !['admin', 'member'].includes(b.access)) fail(400, 'Invalid access');
      await run(env, 'UPDATE users SET access = COALESCE(?, access), active = COALESCE(?, active), name = COALESCE(?, name) WHERE id = ?',
        b.access ?? null, b.active === undefined ? null : b.active ? 1 : 0, b.name ?? null, target.id);
      if (b.active === false) await run(env, 'DELETE FROM sessions WHERE user_id = ?', target.id);
      return json({ ok: true });
    }
  }

  // ----- team (owner/admin)
  if (path === '/api/staff') {
    needAdmin(me);
    if (method === 'GET') return json(await all(env, 'SELECT * FROM staff ORDER BY active DESC, name'));
    if (method === 'POST') {
      if (!b.name) fail(400, 'Name is required');
      const links = await staffLinks(env, b);
      let info;
      try {
        info = await run(env, 'INSERT INTO staff (name, role_title, start_date, user_id, manager_user_id) VALUES (?, ?, ?, ?, ?)',
          String(b.name).trim(), b.role_title || '', b.start_date || '', links.user_id ?? null, links.manager_user_id ?? null);
      } catch (e) {
        if (/UNIQUE/.test(String(e.message))) fail(400, 'That sign-in account is already linked to someone on the team');
        throw e;
      }
      return json({ ok: true, id: info.meta.last_row_id });
    }
  }
  // Only someone with no appraisals can be deleted. Anyone else is turned off (Active unticked), so their history stays.
  if ((m = path.match(/^\/api\/staff\/(\d+)$/)) && method === 'DELETE') {
    needAdmin(me);
    const cur = await one(env, 'SELECT * FROM staff WHERE id = ?', Number(m[1]));
    if (!cur) fail(404, 'Not found');
    const n = (await one(env, 'SELECT COUNT(*) AS n FROM appraisals WHERE staff_id = ?', cur.id)).n;
    if (n) fail(409, `${cur.name} has ${n} appraisal${n > 1 ? 's' : ''}, so they can't be deleted. Untick Active instead.`);
    await run(env, 'DELETE FROM staff WHERE id = ?', cur.id);
    return json({ ok: true });
  }
  if ((m = path.match(/^\/api\/staff\/(\d+)$/)) && method === 'PATCH') {
    needAdmin(me);
    const cur = await one(env, 'SELECT * FROM staff WHERE id = ?', Number(m[1]));
    if (!cur) fail(404, 'Not found');
    const links = await staffLinks(env, b, cur.id);
    await run(env, 'UPDATE staff SET name = ?, role_title = ?, start_date = ?, active = ?, user_id = ?, manager_user_id = ? WHERE id = ?',
      b.name ?? cur.name, b.role_title ?? cur.role_title, b.start_date ?? cur.start_date, b.active === undefined ? cur.active : b.active ? 1 : 0,
      links.user_id !== undefined ? links.user_id : cur.user_id, links.manager_user_id !== undefined ? links.manager_user_id : cur.manager_user_id, cur.id);
    return json({ ok: true });
  }

  // ----- KPI sets
  if (path === '/api/kpi-sets') {
    needAdmin(me);
    if (method === 'GET') return json((await all(env, 'SELECT id, name, kpis FROM kpi_sets ORDER BY name')).map((r) => ({ ...r, kpis: JSON.parse(r.kpis) })));
    if (method === 'POST') {
      if (!b.name || !Array.isArray(b.kpis)) fail(400, 'Name and KPIs required');
      const clean = b.kpis.filter((k) => k.name).map((k) => ({ name: String(k.name), weight: k.weight ?? '' }));
      await run(env, 'INSERT INTO kpi_sets (name, kpis) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET kpis = excluded.kpis', String(b.name).trim(), JSON.stringify(clean));
      return json({ ok: true });
    }
  }

  // ----- appraisals. Who can see and change what is decided in public/rules.js.
  if (path === '/api/appraisals' && method === 'GET') {
    const t = today(env);
    const recs = (await all(env, `${REC_SQL} ORDER BY a.updated_at DESC`)).map(parseRec);
    const peerRows = await all(env, 'SELECT appraisal_id, user_id, status FROM appraisal_peers');
    return json(recs.map((rec) => Rules.listRow(me, rec, peerRows.filter((p) => p.appraisal_id === rec.id), t)).filter(Boolean));
  }
  if (path === '/api/appraisals' && method === 'POST') {
    needAdmin(me);
    const staff = await one(env, 'SELECT * FROM staff WHERE id = ?', Number(b.staff_id));
    if (!staff) fail(400, 'Choose a team member');
    const people = await checkPeople(env, staff, b.manager_id, b.reviewer_id);
    const talk = isoDate(b.talk_date);
    const d = Rules.defaultDates(talk);
    for (const k of Object.keys(d)) if (isoDate(b[k])) d[k] = isoDate(b[k]);
    const info = await run(env, `INSERT INTO appraisals (staff_id, manager_id, reviewer_id, period_start, period_end, talk_date, self_open, self_due, peer_due,
        manager_due, review_due, template, mgr, self, fee, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    staff.id, people.m.id, people.r.id, isoDate(b.period_start), isoDate(b.period_end), talk, d.self_open, d.self_due, d.peer_due, d.manager_due, d.review_due,
    JSON.stringify(Calc.blankTemplate(b.kpis)), JSON.stringify(Calc.blankForm('mgr')), JSON.stringify(Calc.blankForm('self')),
    JSON.stringify({ current: '', effective: '', ceoNotes: '' }), me.id);
    const id = info.meta.last_row_id;
    await log(env, id, me.id, 'Created');
    await setPeers(env, await loadRec(env, id), b.peer_ids, null);
    return json({ ok: true, id });
  }

  if ((m = path.match(/^\/api\/appraisals\/(\d+)(\/[a-z/-]+)?$/))) {
    const { rec, peers, c } = await ctx(env, me, m[1]);
    const sub = m[2] || '';
    if (!sub && method === 'GET') return json(Rules.view(me, rec, peers, c.seeLog ? await loadLog(env, rec.id) : [], today(env)));
    if (!sub && method === 'DELETE') {
      if (!c.remove) deny('delete the appraisal');
      await env.DB.batch([P(env, 'DELETE FROM appraisal_log WHERE appraisal_id = ?', [rec.id]), P(env, 'DELETE FROM appraisal_peers WHERE appraisal_id = ?', [rec.id]),
        P(env, 'DELETE FROM appraisals WHERE id = ?', [rec.id])]);
      return json({ ok: true });
    }
    if (!sub && method === 'PUT') {
      // Saves whichever parts are sent. Each part is checked on its own.
      if (b.template !== undefined) { if (!c.editTemplate) deny('change the KPI list'); rec.template = cleanTemplate(b.template); }
      if (b.self !== undefined) { if (!c.editSelf) deny('change the self-assessment'); rec.self = cleanForm(b.self, 'self', rec.template); }
      if (b.mgr !== undefined) { if (!c.editMgr) deny('change the evaluation'); rec.mgr = cleanForm(b.mgr, 'mgr', rec.template); }
      if (b.fee !== undefined) { if (!c.editFee) deny('change the fee review'); rec.fee = { current: numStr(b.fee.current), effective: isoDate(b.fee.effective), ceoNotes: str(b.fee.ceoNotes) }; }
      if (b.review !== undefined) { if (!c.editReview) deny('change the review notes'); rec.review = { notes: str(b.review.notes, 8000) }; }
      if (b.dates !== undefined) {
        if (!c.editDates) deny('change the dates');
        for (const k of [...Rules.DATE_FIELDS, 'period_start', 'period_end']) if (b.dates[k] !== undefined) rec[k] = isoDate(b.dates[k]);
      }
      if (b.people !== undefined) {
        if (!c.editPeople) deny('change the manager or reviewer');
        const staff = await one(env, 'SELECT * FROM staff WHERE id = ?', rec.staff_id);
        const people = await checkPeople(env, staff, b.people.manager_id ?? rec.manager_id, b.people.reviewer_id ?? rec.reviewer_id);
        if (people.m.id !== rec.manager_id) await log(env, rec.id, me.id, `Manager changed to ${people.m.name}`);
        if (people.r.id !== rec.reviewer_id) await log(env, rec.id, me.id, `Reviewer changed to ${people.r.name}`);
        rec.manager_id = people.m.id; rec.reviewer_id = people.r.id;
      }
      if (b.peer_ids !== undefined) {
        if (!c.editPeople || rec.status !== 'open') deny('change the peers');
        await setPeers(env, rec, b.peer_ids, me);
      }
      await saveRec(env, rec);
      return json({ ok: true });
    }
    if (method === 'POST' && sub === '/submit-self') {
      if (!c.submitSelf) deny('submit the self-assessment');
      if (ratingsLeft(rec.self)) fail(400, ratingsLeft(rec.self));
      rec.self_status = 'submitted'; rec.self_submitted_at = nowIso();
      await saveRec(env, rec); await log(env, rec.id, me.id, 'Self-assessment submitted');
      return json({ ok: true });
    }
    if (method === 'POST' && sub === '/submit-manager') {
      if (!c.submitMgr) deny('submit the evaluation');
      const r = Calc.score(rec.template, rec.mgr, rec.fee);
      if (r.score === null) fail(400, 'Enter at least one Output KPI before submitting');
      if (!r.weightsOk) fail(400, `KPI weights total ${r.weightTotal}%. They must total 100%.`);
      if (ratingsLeft(rec.mgr)) fail(400, ratingsLeft(rec.mgr));
      rec.manager_status = 'submitted'; rec.manager_submitted_at = nowIso();
      await saveRec(env, rec); await log(env, rec.id, me.id, "Manager's evaluation submitted");
      return json({ ok: true });
    }
    if (method === 'POST' && sub === '/send-back') {
      const reason = str(b.reason, 200).trim();
      if (!reason) fail(400, 'Give a reason for sending it back');
      if (b.which === 'self') { if (!c.sendBackSelf) deny('send the self-assessment back'); rec.self_status = 'draft'; rec.self_submitted_at = null; }
      else if (b.which === 'mgr') { if (!c.sendBackMgr) deny('send the evaluation back'); rec.manager_status = 'draft'; rec.manager_submitted_at = null; }
      else fail(400, 'Choose which form to send back');
      await saveRec(env, rec); await log(env, rec.id, me.id, `${b.which === 'self' ? 'Self-assessment' : "Manager's evaluation"} sent back: ${reason}`);
      return json({ ok: true });
    }
    // The reviewer has compared both forms and spoken with the manager. From here the manager can see the self-assessment.
    // The manager's evaluation as it stood (given blind) is kept alongside any later changes.
    if (method === 'POST' && sub === '/release') {
      if (!c.release) deny('release the self-assessment');
      rec.blind = JSON.parse(JSON.stringify(rec.mgr));
      rec.status = 'released'; rec.released_at = nowIso(); rec.released_by = me.id;
      await saveRec(env, rec); await log(env, rec.id, me.id, `Self-assessment released to ${rec.manager_name || 'the manager'}`);
      return json({ ok: true });
    }
    if (method === 'POST' && sub === '/finalise') {
      if (!c.finalise) deny('finalise the appraisal');
      const r = Calc.score(rec.template, rec.mgr, rec.fee);
      if (r.score === null) fail(400, 'Enter at least one Output KPI before finalising');
      if (!r.weightsOk) fail(400, `KPI weights total ${r.weightTotal}%. They must total 100%.`);
      rec.status = 'final';
      await saveRec(env, rec); await log(env, rec.id, me.id, 'Finalised');
      return json({ ok: true });
    }
    if (method === 'POST' && sub === '/reopen') {
      if (!c.reopen) deny('reopen the appraisal');
      const reason = str(b.reason, 200).trim();
      if (!reason) fail(400, 'Give a reason for reopening');
      rec.status = 'released';
      await saveRec(env, rec); await log(env, rec.id, me.id, `Reopened: ${reason}`);
      return json({ ok: true });
    }
    // ----- a peer's own answers
    if (sub === '/peer' || sub === '/peer/submit') {
      const row = await one(env, 'SELECT * FROM appraisal_peers WHERE appraisal_id = ? AND user_id = ?', rec.id, me.id);
      if (!row) fail(404, 'Not found');
      if (row.status === 'submitted' || rec.status === 'final') deny('change your peer feedback');
      if (sub === '/peer' && method === 'PUT') {
        const answers = Object.fromEntries(Rules.PEER_QUESTIONS.map((q) => [q.id, str((b.answers || {})[q.id], 3000)]));
        await run(env, 'UPDATE appraisal_peers SET answers = ? WHERE id = ?', JSON.stringify(answers), row.id);
        return json({ ok: true });
      }
      if (sub === '/peer/submit' && method === 'POST') {
        const a = JSON.parse(row.answers || '{}');
        if (!String(a.strengths || '').trim() && !String(a.improve || '').trim() && !String(a.together || '').trim()) fail(400, 'Answer at least one question before submitting');
        await run(env, `UPDATE appraisal_peers SET status = 'submitted', submitted_at = ? WHERE id = ?`, nowIso(), row.id);
        await log(env, rec.id, me.id, 'Peer feedback submitted');
        return json({ ok: true });
      }
    }
  }
  fail(404, 'Not found');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await api(req, env, url.pathname, req.method.toUpperCase());
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e && e.stack ? e.stack : e);
      return json({ error: 'Something went wrong on the server' }, 500);
    }
  },
};
