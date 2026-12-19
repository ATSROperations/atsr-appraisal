/* ATSR Appraisal: internal web app. Node.js + Express + SQLite.
   Run behind Nginx on the Hetzner server. See README.md. */
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const Calc = require('./public/calc.js');
const Rules = require('./public/rules.js');
const { openDb } = require('./scripts/db.js');

const PORT = Number(process.env.PORT || 3100);
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
const SESSION_DAYS = 7;
// Deadlines and the self-assessment opening date are checked against the date in this time zone.
const TIME_ZONE = process.env.TIME_ZONE || 'Asia/Dhaka';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());
const db = openDb();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '300kb' }));

// Security headers (no external scripts, styles or fonts are loaded)
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});

// ---------- sessions
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function setSessionCookie(res, token, maxAgeSec) {
  const parts = [`atsr_sid=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (COOKIE_SECURE) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

// Passwords. New ones are bcrypt. Accounts moved from the Cloudflare version keep their PBKDF2 hash
// ("pbkdf2$rounds$salt$hash", with AUTH_PEPPER if one was set there) and switch to bcrypt at their next password change.
function checkPassword(password, stored) {
  password = String(password || '');
  stored = String(stored || '');
  if (stored.startsWith('pbkdf2$')) {
    const [, iters, salt, hash] = stored.split('$');
    if (!salt || !hash) return false;
    const pepper = process.env.AUTH_PEPPER;
    const key = pepper ? crypto.createHmac('sha256', pepper).update(password).digest() : Buffer.from(password, 'utf8');
    const want = Buffer.from(hash, 'base64');
    const got = crypto.pbkdf2Sync(key, Buffer.from(salt, 'base64'), Number(iters), want.length, 'sha256');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  return stored.startsWith('$2') && bcrypt.compareSync(password, stored);
}

app.use((req, res, next) => {
  const token = parseCookies(req).atsr_sid;
  if (token) {
    const row = db.prepare(`SELECT u.id, u.email, u.name, u.access, u.active, u.must_change, s.expires
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(hashToken(token));
    if (row && row.active && row.expires > Date.now()) req.user = row;
  }
  next();
});

// Mutating API calls must be JSON (blocks cross-site form posts)
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'JSON required' });
  }
  next();
});

const requireAuth = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please sign in' }));
const requireAdmin = (req, res, next) =>
  req.user && ['owner', 'admin'].includes(req.user.access) ? next() : res.status(403).json({ error: 'Owner or admin only' });
const isAdmin = (u) => ['owner', 'admin'].includes(u.access);

// ---------- auth
const attempts = new Map(); // ip -> [timestamps]
app.post('/api/login', (req, res) => {
  const ip = req.ip;
  const now = Date.now();
  const recent = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (recent.length >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { email, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(String(email || '').trim());
  if (!user || !user.active || !checkPassword(password, user.pass_hash)) {
    recent.push(now); attempts.set(ip, recent);
    return res.status(401).json({ error: 'Email or password is incorrect' });
  }
  attempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)')
    .run(hashToken(token), user.id, now + SESSION_DAYS * 864e5);
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(now);
  setSessionCookie(res, token, SESSION_DAYS * 86400);
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req).atsr_sid;
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  const { id, email, name, access, must_change } = req.user;
  res.json({ id, email, name, access, mustChange: !!must_change });
});

app.post('/api/me/password', requireAuth, (req, res) => {
  const { current, next: nextPw } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!checkPassword(current, user.pass_hash)) return res.status(400).json({ error: 'Current password is incorrect' });
  if (String(nextPw || '').length < 10) return res.status(400).json({ error: 'Use at least 10 characters' });
  db.prepare('UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?').run(bcrypt.hashSync(nextPw, 12), user.id);
  res.json({ ok: true });
});

// ---------- users (owner/admin)
const tempPassword = () => crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, 'x');
const GRANTABLE = ['admin', 'member'];

app.get('/api/users', requireAuth, requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT id, email, name, access, active, created_at FROM users ORDER BY name').all());
});
app.post('/api/users', requireAuth, requireAdmin, (req, res) => {
  const { email, name, access } = req.body || {};
  if (!email || !name || !GRANTABLE.includes(access)) return res.status(400).json({ error: 'Name, email and access (admin or team member) are required' });
  const pw = tempPassword();
  let info;
  try {
    info = db.prepare('INSERT INTO users (email, name, access, pass_hash, must_change) VALUES (?, ?, ?, ?, 1)')
      .run(String(email).trim(), String(name).trim(), access, bcrypt.hashSync(pw, 12));
  } catch (e) {
    return res.status(400).json({ error: 'That email already has an account' });
  }
  res.json({ ok: true, id: info.lastInsertRowid, tempPassword: pw });
});
app.patch('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'Not found' });
  if (target.access === 'owner') return res.status(403).json({ error: 'The owner account cannot be changed here' });
  const { access, active, name } = req.body || {};
  if (access !== undefined && !GRANTABLE.includes(access)) return res.status(400).json({ error: 'Invalid access' });
  db.prepare('UPDATE users SET access = COALESCE(?, access), active = COALESCE(?, active), name = COALESCE(?, name) WHERE id = ?')
    .run(access ?? null, active === undefined ? null : active ? 1 : 0, name ?? null, target.id);
  if (active === false) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  res.json({ ok: true });
});
app.post('/api/users/:id/reset', requireAuth, requireAdmin, (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'Not found' });
  if (target.access === 'owner' && req.user.access !== 'owner') return res.status(403).json({ error: 'Only the owner can reset the owner password' });
  const pw = tempPassword();
  db.prepare('UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ?').run(bcrypt.hashSync(pw, 12), target.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  res.json({ ok: true, tempPassword: pw });
});

// ---------- backup: everything except sign-in sessions, as JSON. Owner only.
// The same file comes out of the Cloudflare version; scripts/import-backup.js loads it into this server's database.
app.get('/api/export', requireAuth, (req, res) => {
  if (req.user.access !== 'owner') return res.status(403).json({ error: 'Owner only' });
  const tables = {};
  for (const t of ['users', 'staff', 'appraisals', 'appraisal_peers', 'appraisal_log', 'kpi_sets']) tables[t] = db.prepare(`SELECT * FROM ${t} ORDER BY id`).all();
  res.setHeader('Cache-Control', 'no-store');
  res.json({ app: 'atsr-appraisal', schema: 3, source: 'hetzner', exported_at: new Date().toISOString(), tables });
});

// ---------- team (the people being appraised; owner/admin only)
const activeUser = (id) => (id ? db.prepare('SELECT id, name, access FROM users WHERE id = ? AND active = 1').get(id) : null);
function staffLinks(body, selfId) {
  const out = {};
  for (const k of ['user_id', 'manager_user_id']) {
    if (body[k] === undefined) continue;
    if (body[k] === null || body[k] === '') { out[k] = null; continue; }
    const u = activeUser(Number(body[k]));
    if (!u) return { error: 'That sign-in account does not exist or is turned off' };
    out[k] = u.id;
  }
  if (out.user_id) {
    const taken = db.prepare('SELECT id, name FROM staff WHERE user_id = ? AND id IS NOT ?').get(out.user_id, selfId ?? null);
    if (taken) return { error: `That sign-in account is already linked to ${taken.name}` };
  }
  return out;
}
app.get('/api/staff', requireAuth, requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT * FROM staff ORDER BY active DESC, name').all());
});
app.post('/api/staff', requireAuth, requireAdmin, (req, res) => {
  const { name, role_title, start_date } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Name is required' });
  const links = staffLinks(req.body || {});
  if (links.error) return res.status(400).json(links);
  let info;
  try {
    info = db.prepare('INSERT INTO staff (name, role_title, start_date, user_id, manager_user_id) VALUES (?, ?, ?, ?, ?)')
      .run(String(name).trim(), role_title || '', start_date || '', links.user_id ?? null, links.manager_user_id ?? null);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) return res.status(400).json({ error: 'That sign-in account is already linked to someone on the team' });
    throw e;
  }
  res.json({ ok: true, id: info.lastInsertRowid });
});
// Only someone with no appraisals can be deleted. Anyone else is turned off (Active unticked), so their history stays.
app.delete('/api/staff/:id', requireAuth, requireAdmin, (req, res) => {
  const cur = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const n = db.prepare('SELECT COUNT(*) AS n FROM appraisals WHERE staff_id = ?').get(cur.id).n;
  if (n) return res.status(409).json({ error: `${cur.name} has ${n} appraisal${n > 1 ? 's' : ''}, so they can't be deleted. Untick Active instead.` });
  db.prepare('DELETE FROM staff WHERE id = ?').run(cur.id);
  res.json({ ok: true });
});
app.patch('/api/staff/:id', requireAuth, requireAdmin, (req, res) => {
  const cur = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const { name, role_title, start_date, active } = req.body || {};
  const links = staffLinks(req.body || {}, cur.id);
  if (links.error) return res.status(400).json(links);
  db.prepare('UPDATE staff SET name = ?, role_title = ?, start_date = ?, active = ?, user_id = ?, manager_user_id = ? WHERE id = ?')
    .run(name ?? cur.name, role_title ?? cur.role_title, start_date ?? cur.start_date, active === undefined ? cur.active : active ? 1 : 0,
      links.user_id !== undefined ? links.user_id : cur.user_id, links.manager_user_id !== undefined ? links.manager_user_id : cur.manager_user_id, cur.id);
  res.json({ ok: true });
});

// ---------- KPI sets
app.get('/api/kpi-sets', requireAuth, requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT id, name, kpis FROM kpi_sets ORDER BY name').all().map((r) => ({ ...r, kpis: JSON.parse(r.kpis) })));
});
app.post('/api/kpi-sets', requireAuth, requireAdmin, (req, res) => {
  const { name, kpis } = req.body || {};
  if (!name || !Array.isArray(kpis)) return res.status(400).json({ error: 'Name and KPIs required' });
  const clean = kpis.filter((k) => k.name).map((k) => ({ name: String(k.name), weight: k.weight ?? '' }));
  db.prepare('INSERT INTO kpi_sets (name, kpis) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET kpis = excluded.kpis').run(String(name).trim(), JSON.stringify(clean));
  res.json({ ok: true });
});

// ---------- appraisals
// Who can see and change what is decided in public/rules.js. Nothing is sent to a browser unless Rules.view() includes it.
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
const loadRec = (id) => parseRec(db.prepare(`${REC_SQL} WHERE a.id = ?`).get(id));
const loadPeers = (id) => db.prepare(`SELECT p.user_id, p.status, p.answers, p.submitted_at, u.name FROM appraisal_peers p JOIN users u ON u.id = p.user_id WHERE p.appraisal_id = ? ORDER BY u.name`)
  .all(id).map((p) => ({ ...p, answers: JSON.parse(p.answers || '{}') }));
const loadLog = (id) => db.prepare(`SELECT l.action, l.at, u.name FROM appraisal_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.appraisal_id = ? ORDER BY l.id DESC LIMIT 60`).all(id);
function log(appraisalId, userId, action) {
  db.prepare('INSERT INTO appraisal_log (appraisal_id, user_id, action) VALUES (?, ?, ?)').run(appraisalId, userId, action);
}
function saveRec(rec) {
  const r = Calc.score(rec.template, rec.mgr, rec.fee);
  db.prepare(`UPDATE appraisals SET manager_id = @manager_id, reviewer_id = @reviewer_id, period_start = @period_start, period_end = @period_end,
      talk_date = @talk_date, self_open = @self_open, self_due = @self_due, peer_due = @peer_due, manager_due = @manager_due, review_due = @review_due,
      status = @status, template = @template, mgr = @mgr, self = @self, fee = @fee, blind = @blind, review = @review,
      self_status = @self_status, self_submitted_at = @self_submitted_at, manager_status = @manager_status, manager_submitted_at = @manager_submitted_at,
      released_at = @released_at, released_by = @released_by, composite = @composite, band = @band, updated_at = datetime('now') WHERE id = @id`)
    .run({
      id: rec.id, manager_id: rec.manager_id, reviewer_id: rec.reviewer_id, period_start: rec.period_start, period_end: rec.period_end,
      talk_date: rec.talk_date, self_open: rec.self_open, self_due: rec.self_due, peer_due: rec.peer_due, manager_due: rec.manager_due, review_due: rec.review_due,
      status: rec.status, template: JSON.stringify(rec.template), mgr: JSON.stringify(rec.mgr), self: JSON.stringify(rec.self), fee: JSON.stringify(rec.fee),
      blind: rec.blind ? JSON.stringify(rec.blind) : null, review: JSON.stringify(rec.review || { notes: '' }),
      self_status: rec.self_status, self_submitted_at: rec.self_submitted_at, manager_status: rec.manager_status, manager_submitted_at: rec.manager_submitted_at,
      released_at: rec.released_at, released_by: rec.released_by, composite: r.score, band: r.outcome,
    });
  return r;
}
const nowIso = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

const { cleanTemplate, cleanForm } = Rules; // keep only the fields we expect (shared with the Cloudflare version)
const str = (v, n = 4000) => String(v ?? '').slice(0, n);
const numStr = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? '' : String(v).slice(0, 12));
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
const ratingsLeft = (form) => { const n = Rules.unrated(form); return n ? `Rate all ${Rules.RATED.length} statements before submitting (${n} left)` : ''; };
function checkPeople(staff, managerId, reviewerId) {
  const m = activeUser(Number(managerId)), r = activeUser(Number(reviewerId));
  if (!m) return { error: 'Choose the manager who will give the evaluation' };
  if (!r || !Rules.isAdminAccess(r)) return { error: 'Choose a reviewer (an owner or admin)' };
  if (staff.user_id && (m.id === staff.user_id || r.id === staff.user_id)) return { error: 'The person being appraised cannot be their own manager or reviewer' };
  return { m, r };
}
function setPeers(rec, ids, actor) {
  const want = [...new Set((Array.isArray(ids) ? ids : []).map(Number))].filter((id) => id && id !== rec.employee_user_id && id !== rec.manager_id && activeUser(id));
  const have = db.prepare('SELECT user_id FROM appraisal_peers WHERE appraisal_id = ?').all(rec.id).map((p) => p.user_id);
  for (const id of want) if (!have.includes(id)) db.prepare('INSERT INTO appraisal_peers (appraisal_id, user_id) VALUES (?, ?)').run(rec.id, id);
  for (const id of have) if (!want.includes(id)) db.prepare('DELETE FROM appraisal_peers WHERE appraisal_id = ? AND user_id = ?').run(rec.id, id);
  if (actor && (want.length !== have.length || want.some((id) => !have.includes(id)))) log(rec.id, actor.id, `Peers set (${want.length})`);
}

// Loads the appraisal and what this user may do with it. Answers 404 if they have no part in it.
function ctx(req, res) {
  const rec = loadRec(req.params.id);
  const peers = rec ? loadPeers(rec.id) : [];
  const c = rec ? Rules.can(req.user, rec, peers, today()) : null;
  if (!rec || !c.involved) { res.status(404).json({ error: 'Not found' }); return null; }
  return { rec, peers, c };
}
const deny = (res, what) => res.status(403).json({ error: `You cannot ${what} at this stage` });

app.get('/api/appraisals', requireAuth, (req, res) => {
  const t = today();
  const recs = db.prepare(`${REC_SQL} ORDER BY a.updated_at DESC`).all().map(parseRec);
  const peerRows = db.prepare('SELECT appraisal_id, user_id, status FROM appraisal_peers').all();
  res.json(recs.map((rec) => Rules.listRow(req.user, rec, peerRows.filter((p) => p.appraisal_id === rec.id), t)).filter(Boolean));
});

app.post('/api/appraisals', requireAuth, requireAdmin, (req, res) => {
  const b = req.body || {};
  const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(b.staff_id);
  if (!staff) return res.status(400).json({ error: 'Choose a team member' });
  const people = checkPeople(staff, b.manager_id, b.reviewer_id);
  if (people.error) return res.status(400).json(people);
  const talk = isoDate(b.talk_date);
  const dates = Object.assign(Rules.defaultDates(talk), ...['self_open', 'self_due', 'peer_due', 'manager_due', 'review_due'].map((k) => (isoDate(b[k]) ? { [k]: isoDate(b[k]) } : {})));
  const info = db.prepare(`INSERT INTO appraisals (staff_id, manager_id, reviewer_id, period_start, period_end, talk_date, self_open, self_due, peer_due, manager_due, review_due,
      template, mgr, self, fee, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(staff.id, people.m.id, people.r.id, isoDate(b.period_start), isoDate(b.period_end), talk, dates.self_open, dates.self_due, dates.peer_due, dates.manager_due, dates.review_due,
      JSON.stringify(Calc.blankTemplate(b.kpis)), JSON.stringify(Calc.blankForm('mgr')), JSON.stringify(Calc.blankForm('self')),
      JSON.stringify({ current: '', effective: '', ceoNotes: '' }), req.user.id);
  const id = info.lastInsertRowid;
  log(id, req.user.id, 'Created');
  setPeers(loadRec(id), b.peer_ids, null);
  res.json({ ok: true, id });
});

app.get('/api/appraisals/:id', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  res.json(Rules.view(req.user, x.rec, x.peers, x.c.seeLog ? loadLog(x.rec.id) : [], today()));
});

// Saves whichever parts are sent. Each part is checked on its own: template, self, mgr, fee, review, dates, people, peer_ids.
app.put('/api/appraisals/:id', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  const { rec, c } = x;
  const b = req.body || {};
  if (b.template !== undefined) {
    if (!c.editTemplate) return deny(res, 'change the KPI list');
    rec.template = cleanTemplate(b.template);
  }
  if (b.self !== undefined) {
    if (!c.editSelf) return deny(res, 'change the self-assessment');
    rec.self = cleanForm(b.self, 'self', rec.template);
  }
  if (b.mgr !== undefined) {
    if (!c.editMgr) return deny(res, 'change the evaluation');
    rec.mgr = cleanForm(b.mgr, 'mgr', rec.template);
  }
  if (b.fee !== undefined) {
    if (!c.editFee) return deny(res, 'change the fee review');
    rec.fee = { current: numStr(b.fee.current), effective: isoDate(b.fee.effective), ceoNotes: str(b.fee.ceoNotes) };
  }
  if (b.review !== undefined) {
    if (!c.editReview) return deny(res, 'change the review notes');
    rec.review = { notes: str(b.review.notes, 8000) };
  }
  if (b.dates !== undefined) {
    if (!c.editDates) return deny(res, 'change the dates');
    for (const k of [...Rules.DATE_FIELDS, 'period_start', 'period_end']) if (b.dates[k] !== undefined) rec[k] = isoDate(b.dates[k]);
  }
  if (b.people !== undefined) {
    if (!c.editPeople) return deny(res, 'change the manager or reviewer');
    const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(rec.staff_id);
    const people = checkPeople(staff, b.people.manager_id ?? rec.manager_id, b.people.reviewer_id ?? rec.reviewer_id);
    if (people.error) return res.status(400).json(people);
    if (people.m.id !== rec.manager_id) log(rec.id, req.user.id, `Manager changed to ${people.m.name}`);
    if (people.r.id !== rec.reviewer_id) log(rec.id, req.user.id, `Reviewer changed to ${people.r.name}`);
    rec.manager_id = people.m.id; rec.reviewer_id = people.r.id;
  }
  if (b.peer_ids !== undefined) {
    if (!c.editPeople || rec.status !== 'open') return deny(res, 'change the peers');
    setPeers(rec, b.peer_ids, req.user);
  }
  saveRec(rec);
  res.json({ ok: true });
});

app.post('/api/appraisals/:id/submit-self', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  if (!x.c.submitSelf) return deny(res, 'submit the self-assessment');
  if (ratingsLeft(x.rec.self)) return res.status(400).json({ error: ratingsLeft(x.rec.self) });
  x.rec.self_status = 'submitted'; x.rec.self_submitted_at = nowIso();
  saveRec(x.rec); log(x.rec.id, req.user.id, 'Self-assessment submitted');
  res.json({ ok: true });
});

app.post('/api/appraisals/:id/submit-manager', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  if (!x.c.submitMgr) return deny(res, 'submit the evaluation');
  const r = Calc.score(x.rec.template, x.rec.mgr, x.rec.fee);
  if (r.score === null) return res.status(400).json({ error: 'Enter at least one Output KPI before submitting' });
  if (!r.weightsOk) return res.status(400).json({ error: `KPI weights total ${r.weightTotal}%. They must total 100%.` });
  if (ratingsLeft(x.rec.mgr)) return res.status(400).json({ error: ratingsLeft(x.rec.mgr) });
  x.rec.manager_status = 'submitted'; x.rec.manager_submitted_at = nowIso();
  saveRec(x.rec); log(x.rec.id, req.user.id, "Manager's evaluation submitted");
  res.json({ ok: true });
});

app.post('/api/appraisals/:id/send-back', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  const which = (req.body || {}).which;
  const reason = str((req.body || {}).reason, 200).trim();
  if (!reason) return res.status(400).json({ error: 'Give a reason for sending it back' });
  if (which === 'self') {
    if (!x.c.sendBackSelf) return deny(res, 'send the self-assessment back');
    x.rec.self_status = 'draft'; x.rec.self_submitted_at = null;
  } else if (which === 'mgr') {
    if (!x.c.sendBackMgr) return deny(res, 'send the evaluation back');
    x.rec.manager_status = 'draft'; x.rec.manager_submitted_at = null;
  } else return res.status(400).json({ error: 'Choose which form to send back' });
  saveRec(x.rec); log(x.rec.id, req.user.id, `${which === 'self' ? 'Self-assessment' : "Manager's evaluation"} sent back: ${reason}`);
  res.json({ ok: true });
});

// The reviewer has compared both forms and spoken with the manager. From here the manager can see the self-assessment.
// The manager's evaluation as it stood (given blind) is kept alongside any later changes.
app.post('/api/appraisals/:id/release', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  if (!x.c.release) return deny(res, 'release the self-assessment');
  x.rec.blind = JSON.parse(JSON.stringify(x.rec.mgr));
  x.rec.status = 'released'; x.rec.released_at = nowIso(); x.rec.released_by = req.user.id;
  saveRec(x.rec); log(x.rec.id, req.user.id, `Self-assessment released to ${x.rec.manager_name || 'the manager'}`);
  res.json({ ok: true });
});

app.post('/api/appraisals/:id/finalise', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  if (!x.c.finalise) return deny(res, 'finalise the appraisal');
  const r = Calc.score(x.rec.template, x.rec.mgr, x.rec.fee);
  if (r.score === null) return res.status(400).json({ error: 'Enter at least one Output KPI before finalising' });
  if (!r.weightsOk) return res.status(400).json({ error: `KPI weights total ${r.weightTotal}%. They must total 100%.` });
  x.rec.status = 'final';
  saveRec(x.rec); log(x.rec.id, req.user.id, 'Finalised');
  res.json({ ok: true });
});

app.post('/api/appraisals/:id/reopen', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  if (!x.c.reopen) return deny(res, 'reopen the appraisal');
  const reason = str((req.body || {}).reason, 200).trim();
  if (!reason) return res.status(400).json({ error: 'Give a reason for reopening' });
  x.rec.status = 'released';
  saveRec(x.rec); log(x.rec.id, req.user.id, `Reopened: ${reason}`);
  res.json({ ok: true });
});

app.delete('/api/appraisals/:id', requireAuth, (req, res) => {
  const x = ctx(req, res); if (!x) return;
  if (!x.c.remove) return deny(res, 'delete the appraisal');
  db.prepare('DELETE FROM appraisal_log WHERE appraisal_id = ?').run(x.rec.id);
  db.prepare('DELETE FROM appraisal_peers WHERE appraisal_id = ?').run(x.rec.id);
  db.prepare('DELETE FROM appraisals WHERE id = ?').run(x.rec.id);
  res.json({ ok: true });
});

// ---------- peer feedback (a peer's own answers)
function myPeerRow(req, res) {
  const x = ctx(req, res); if (!x) return null;
  const row = db.prepare('SELECT * FROM appraisal_peers WHERE appraisal_id = ? AND user_id = ?').get(x.rec.id, req.user.id);
  if (!row) { res.status(404).json({ error: 'Not found' }); return null; }
  if (row.status === 'submitted' || x.rec.status === 'final') { deny(res, 'change your peer feedback'); return null; }
  return { x, row };
}
const cleanAnswers = (a) => Object.fromEntries(Rules.PEER_QUESTIONS.map((q) => [q.id, str((a || {})[q.id], 3000)]));
app.put('/api/appraisals/:id/peer', requireAuth, (req, res) => {
  const p = myPeerRow(req, res); if (!p) return;
  db.prepare('UPDATE appraisal_peers SET answers = ? WHERE id = ?').run(JSON.stringify(cleanAnswers((req.body || {}).answers)), p.row.id);
  res.json({ ok: true });
});
app.post('/api/appraisals/:id/peer/submit', requireAuth, (req, res) => {
  const p = myPeerRow(req, res); if (!p) return;
  const a = JSON.parse(p.row.answers || '{}');
  if (!String(a.strengths || '').trim() && !String(a.improve || '').trim() && !String(a.together || '').trim()) return res.status(400).json({ error: 'Answer at least one question before submitting' });
  db.prepare(`UPDATE appraisal_peers SET status = 'submitted', submitted_at = ? WHERE id = ?`).run(nowIso(), p.row.id);
  log(p.x.rec.id, req.user.id, 'Peer feedback submitted');
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- static app
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, '127.0.0.1', () => console.log(`ATSR Appraisal running on http://127.0.0.1:${PORT}`));
