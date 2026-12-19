/* Opens (and on first run creates) the SQLite database. Upgrades a v1/v2 database to the v3 layout in place. */
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const Calc = require('../public/calc.js');
const Rules = require('../public/rules.js');

const SCHEMA = 3;
const SUGGESTED_KPIS = [
  { name: 'Reconciliation timeliness: bank landing to "RPL Inv - Received" updated in GHL and Xero/Zoho within 1 business day', weight: 35 },
  { name: 'Verification accuracy: RTO invoices checked; no duplicate or wrong-amount payments this year', weight: 35 },
  { name: 'Month-end close: reconciliation, credit ledger and refund invoices done by working day 5', weight: 30 },
  { name: 'Payment execution and records: RTO paid within SLA; Date and Amount Paid recorded; receipt sent (optional)', weight: '' },
  { name: 'Data integrity: received never exceeds invoiced; overpayments in the credit ledger (optional)', weight: '' },
];

const USERS_SQL = `(
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('owner','admin','member')), pass_hash TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`;
const APPRAISALS_SQL = `(
  id INTEGER PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff(id),
  manager_id INTEGER REFERENCES users(id), reviewer_id INTEGER REFERENCES users(id),
  period_start TEXT DEFAULT '', period_end TEXT DEFAULT '', talk_date TEXT DEFAULT '',
  self_open TEXT DEFAULT '', self_due TEXT DEFAULT '', peer_due TEXT DEFAULT '', manager_due TEXT DEFAULT '', review_due TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','released','final')),
  template TEXT NOT NULL, mgr TEXT NOT NULL, self TEXT NOT NULL, fee TEXT NOT NULL, blind TEXT, review TEXT NOT NULL DEFAULT '{"notes":""}',
  self_status TEXT NOT NULL DEFAULT 'draft', self_submitted_at TEXT,
  manager_status TEXT NOT NULL DEFAULT 'draft', manager_submitted_at TEXT,
  released_at TEXT, released_by INTEGER, composite REAL, band TEXT, created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`;

function createAll(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users ${USERS_SQL};
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, role_title TEXT DEFAULT '', start_date TEXT DEFAULT '',
      user_id INTEGER REFERENCES users(id), manager_user_id INTEGER REFERENCES users(id),
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS appraisals ${APPRAISALS_SQL};
    CREATE TABLE IF NOT EXISTS appraisal_peers (
      id INTEGER PRIMARY KEY, appraisal_id INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'draft', answers TEXT NOT NULL DEFAULT '{}', submitted_at TEXT, UNIQUE (appraisal_id, user_id));
    CREATE TABLE IF NOT EXISTS appraisal_log (
      id INTEGER PRIMARY KEY, appraisal_id INTEGER NOT NULL, user_id INTEGER, action TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS kpi_sets (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kpis TEXT NOT NULL);
  `);
}

// v2 kept one scorecard per appraisal in a "data" column. v3 splits it into the shared KPI list (template),
// the manager's numbers, the fee, and adds the self-assessment, deadlines and review step.
function migrateToV3(db) {
  db.pragma('foreign_keys = OFF');
  const run = db.transaction(() => {
    db.exec(`CREATE TABLE users_new ${USERS_SQL};
      INSERT INTO users_new (id, email, name, access, pass_hash, must_change, active, created_at)
        SELECT id, email, name, CASE access WHEN 'manager' THEN 'member' ELSE access END, pass_hash, must_change, active, created_at FROM users;
      DROP TABLE users; ALTER TABLE users_new RENAME TO users;
      ALTER TABLE staff ADD COLUMN user_id INTEGER REFERENCES users(id);
      ALTER TABLE staff ADD COLUMN manager_user_id INTEGER REFERENCES users(id);
      ALTER TABLE appraisals RENAME TO appraisals_v2;
      CREATE TABLE appraisals ${APPRAISALS_SQL};`);
    const owner = db.prepare(`SELECT id FROM users WHERE access = 'owner' ORDER BY id LIMIT 1`).get();
    const ins = db.prepare(`INSERT INTO appraisals (id, staff_id, manager_id, reviewer_id, period_start, period_end, talk_date,
        self_open, self_due, peer_due, manager_due, review_due, status, template, mgr, self, fee,
        manager_status, manager_submitted_at, composite, band, created_by, created_at, updated_at)
      VALUES (@id, @staff_id, @manager_id, @reviewer_id, @period_start, @period_end, @talk_date,
        @self_open, @self_due, @peer_due, @manager_due, @review_due, @status, @template, @mgr, @self, @fee,
        @manager_status, @manager_submitted_at, @composite, @band, @created_by, @created_at, @updated_at)`);
    for (const a of db.prepare('SELECT * FROM appraisals_v2').all()) {
      let d = {};
      try { d = JSON.parse(a.data) || {}; } catch (e) {}
      const template = { kpis: [], timeliness: [] };
      const mgr = Calc.blankForm('mgr');
      if (d.v === 2) {
        (d.kpis || []).forEach((k) => { const id = Calc.uid(); template.kpis.push({ id, name: k.name || '', weight: k.weight ?? '' }); mgr.kpis[id] = { met: k.met ?? '', outOf: k.outOf ?? '', evidence: k.evidence || '' }; });
        (d.timeliness || []).forEach((t) => { const id = Calc.uid(); template.timeliness.push({ id, name: t.name || '' }); mgr.timeliness[id] = { onTime: t.onTime ?? '', total: t.total ?? '', source: t.source || '' }; });
        Object.assign(mgr.quality, d.quality || {}); Object.assign(mgr.conditions, d.conditions || {});
        const sm = d.summary || {};
        mgr.open = { achievements: sm.wentWell || '', improve: sm.development || '', goals: sm.goals || '' };
      } else Object.assign(template, Calc.blankTemplate());
      const final = a.status === 'final';
      ins.run(Object.assign({
        id: a.id, staff_id: a.staff_id, manager_id: a.created_by, reviewer_id: owner ? owner.id : null,
        period_start: a.period_start || '', period_end: a.period_end || '', talk_date: a.appraisal_date || '',
        status: final ? 'final' : 'open', template: JSON.stringify(template), mgr: JSON.stringify(mgr), self: JSON.stringify(Calc.blankForm('self')),
        fee: JSON.stringify(Object.assign({ current: '', effective: '', ceoNotes: '' }, d.fee || {})),
        manager_status: final ? 'submitted' : 'draft', manager_submitted_at: final ? a.updated_at : null,
        composite: a.composite, band: a.band, created_by: a.created_by, created_at: a.created_at, updated_at: a.updated_at,
      }, Rules.defaultDates(a.appraisal_date || '')));
    }
    db.exec('DROP TABLE appraisals_v2');
  });
  run();
  db.pragma('foreign_keys = ON');
}

function openDb() {
  const file = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'appraisal.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const version = db.pragma('user_version', { simple: true });
  const hasOld = db.prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('appraisals') WHERE name = 'data'`).get().n > 0;
  if (version < SCHEMA && hasOld) {
    db.pragma('wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(file, `${file}.before-v3`); // safety copy of the old database
    migrateToV3(db);
    console.log('Database upgraded to v3. A copy of the old one is at ' + file + '.before-v3');
  }
  createAll(db);
  // One team member per sign-in account. Skipped while duplicates exist; delete them on the Team page and it applies at the next start.
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS staff_user_once ON staff(user_id) WHERE user_id IS NOT NULL'); } catch (e) { console.warn('Two team members share a sign-in account. Delete the extra one on the Team page.'); }
  db.pragma(`user_version = ${SCHEMA}`);
  if (!db.prepare('SELECT COUNT(*) AS n FROM kpi_sets').get().n) {
    db.prepare('INSERT INTO kpi_sets (name, kpis) VALUES (?, ?)').run('Accounts and verification (suggested)', JSON.stringify(SUGGESTED_KPIS));
  }
  return db;
}

module.exports = { openDb };
