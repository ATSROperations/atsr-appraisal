/* End-to-end check of the blind appraisal flow against a real server and a throwaway database.
   Run: npm test (runs after the scoring checks). Proves who can see what at each stage. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atsr-flow-'));
const DB_PATH = path.join(dir, 'test.db');
const PORT = 3999;
process.env.DB_PATH = DB_PATH;
const { openDb } = require('./db.js');
const db = openDb();
const hash = bcrypt.hashSync('password-123', 4);
const mk = (email, name, access) => db.prepare('INSERT INTO users (email, name, access, pass_hash, must_change) VALUES (?, ?, ?, ?, 0)').run(email, name, access, hash).lastInsertRowid;
const U = { owner: mk('owner@t', 'Olive Owner', 'owner'), ceo: mk('ceo@t', 'Cy Reviewer', 'admin'), mgr: mk('mgr@t', 'Max Manager', 'member'),
  emp: mk('emp@t', 'Eve Employee', 'member'), peer: mk('peer@t', 'Pat Peer', 'member'), other: mk('other@t', 'Otto Other', 'member') };
db.close();

const base = `http://127.0.0.1:${PORT}`;
const jar = {};
async function call(who, method, url, body) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: jar[who] || '' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.get('set-cookie');
  if (set) jar[who] = set.split(';')[0];
  let data = {}; try { data = await res.json(); } catch (e) {}
  return { status: res.status, data };
}
const ok = async (...a) => { const r = await call(...a); assert.ok(r.status < 300, `${a[1]} ${a[2]} as ${a[0]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const refused = async (code, ...a) => { const r = await call(...a); assert.strictEqual(r.status, code, `${a[1]} ${a[2]} as ${a[0]} should be ${code}, got ${r.status}`); };

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), DB_PATH }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => srv.stdout.once('data', r));
  try {
    for (const [who, email] of [['owner', 'owner@t'], ['ceo', 'ceo@t'], ['mgr', 'mgr@t'], ['emp', 'emp@t'], ['peer', 'peer@t'], ['other', 'other@t']]) await ok(who, 'POST', '/api/login', { email, password: 'password-123' });

    await require('./flow-checks.js')({ ok, refused, U });
    console.log('Blind flow checks passed.');
  } finally {
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e.message || e); process.exit(1); });
