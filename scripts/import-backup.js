/* Loads a backup file (Users > Download backup, from the Cloudflare or the Hetzner version) into this server's database.
   Used once, to move the app from Cloudflare to Hetzner. Everyone keeps their sign-in and password.
   Stop the service first. The database must be new (no appraisals and no users yet), unless you add --replace.
   Usage: sudo -u atsr-appraisal env DB_PATH=/opt/atsr-appraisal/data/appraisal.db node scripts/import-backup.js <backup.json> [--replace] */
const fs = require('fs');
const { openDb } = require('./db.js');

const file = process.argv[2];
const replace = process.argv.includes('--replace');
if (!file || !fs.existsSync(file)) {
  console.log('Usage: node scripts/import-backup.js <backup.json> [--replace]');
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
if (data.app !== 'atsr-appraisal' || !data.tables) { console.error('This is not an ATSR appraisal backup file.'); process.exit(1); }
if (data.schema !== 3) { console.error(`This backup is from layout ${data.schema}; this server expects 3.`); process.exit(1); }

const db = openDb();
const TABLES = ['users', 'staff', 'appraisals', 'appraisal_peers', 'appraisal_log', 'kpi_sets'];
const has = db.prepare('SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM appraisals) AS appraisals').get();
if ((has.users || has.appraisals) && !replace) {
  console.error(`This database already has ${has.users} users and ${has.appraisals} appraisals. Nothing was changed.`);
  console.error('To overwrite it with the backup, run again with --replace (a copy of the current database is kept first).');
  process.exit(1);
}
const dbFile = db.name;
if (replace) {
  db.pragma('wal_checkpoint(TRUNCATE)');
  const copy = `${dbFile}.before-import-${Date.now()}`;
  fs.copyFileSync(dbFile, copy);
  console.log(`Copy of the current database kept at ${copy}`);
}

const counts = {};
db.pragma('foreign_keys = OFF');
db.transaction(() => {
  db.exec('DELETE FROM sessions');
  for (const t of [...TABLES].reverse()) db.exec(`DELETE FROM ${t}`);
  for (const t of TABLES) {
    const cols = db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((c) => c.name);
    const rows = Array.isArray(data.tables[t]) ? data.tables[t] : [];
    for (const row of rows) {
      const keys = Object.keys(row).filter((k) => cols.includes(k));
      db.prepare(`INSERT INTO ${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => row[k]));
    }
    counts[t] = rows.length;
  }
})();
db.pragma('foreign_keys = ON');
const problems = db.pragma('foreign_key_check');
console.log(`Imported from the ${data.source || 'unknown'} version, exported ${data.exported_at || '(date unknown)'}:`);
for (const t of TABLES) console.log(`  ${t}: ${counts[t]}`);
if (problems.length) console.log(`Warning: ${problems.length} rows point to records that are not in the backup.`);
if (data.source === 'cloudflare' && (data.tables.users || []).some((u) => String(u.pass_hash).startsWith('pbkdf2$'))) {
  console.log('Passwords from Cloudflare keep working. If AUTH_PEPPER was set there, put the same value in .env before starting.');
}
console.log('Done. Start the service again.');
