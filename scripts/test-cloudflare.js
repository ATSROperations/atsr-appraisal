/* Runs the same blind-flow checks against the Cloudflare version, in Cloudflare's local runtime (wrangler dev,
   with a throwaway local D1 database). Needs wrangler: npx installs it on first run. Run: npm run test:cloudflare */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const PORT = 8799;
const base = `http://127.0.0.1:${PORT}`;
const OWNER = 'operations@atsrpl.com.au';
const INITIAL = 'first-time-pass-123';
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'atsr-cf-'));
const devVars = path.join(root, '.dev.vars');
const hadDevVars = fs.existsSync(devVars);
if (!hadDevVars) fs.writeFileSync(devVars, `OWNER_INITIAL_PASSWORD=${INITIAL}\n`);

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
  const dev = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state, '--log-level', 'warn'],
    { cwd: root, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  let out = '';
  dev.stdout.on('data', (d) => { out += d; }); dev.stderr.on('data', (d) => { out += d; });
  try {
    for (let i = 0; ; i++) {
      try { const r = await fetch(base + '/api/me'); if (r.status === 401) break; } catch (e) {}
      if (i > 120) throw new Error('wrangler dev did not start:\n' + out);
      await new Promise((r) => setTimeout(r, 500));
    }
    // Static files and security headers
    const page = await fetch(base + '/');
    assert.strictEqual(page.status, 200); assert.ok((await page.text()).includes('rules.js'));
    assert.ok((page.headers.get('content-security-policy') || '').includes("default-src 'self'"), 'security headers on the page');

    // Owner bootstrap: only the owner email with the initial password, only once
    await refused(401, 'owner', 'POST', '/api/login', { email: 'someone@else.com', password: INITIAL });
    await ok('owner', 'POST', '/api/login', { email: OWNER, password: INITIAL });
    let me = await ok('owner', 'GET', '/api/me');
    assert.ok(me.mustChange && me.access === 'owner');
    await ok('owner', 'POST', '/api/me/password', { current: INITIAL, next: 'owner-own-password-1' });
    await refused(401, 'x', 'POST', '/api/login', { email: OWNER, password: INITIAL }); // initial password no longer works
    await ok('x', 'POST', '/api/login', { email: OWNER, password: 'owner-own-password-1' });

    // People, signed in with the temporary passwords the app hands out
    const U = { owner: me.id };
    for (const [key, name, access] of [['ceo', 'Cy Reviewer', 'admin'], ['mgr', 'Max Manager', 'member'], ['emp', 'Eve Employee', 'member'], ['peer', 'Pat Peer', 'member'], ['other', 'Otto Other', 'member']]) {
      const r = await ok('owner', 'POST', '/api/users', { name, email: `${key}@t.com`, access });
      U[key] = r.id;
      await ok(key, 'POST', '/api/login', { email: `${key}@t.com`, password: r.tempPassword });
    }
    await require('./flow-checks.js')({ ok, refused, U });
    console.log('Cloudflare version: blind flow checks passed.');
  } finally {
    try { if (process.platform === 'win32') dev.kill(); else process.kill(-dev.pid); } catch (e) {}
    if (!hadDevVars) fs.rmSync(devVars, { force: true });
    fs.rmSync(state, { recursive: true, force: true });
  }
})().then(() => process.exit(0), (e) => { console.error(e.message || e); process.exit(1); });
