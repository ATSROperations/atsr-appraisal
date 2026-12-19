/* ATSR Appraisal front end. Plain JavaScript, no build step. */
(function () {
  'use strict';
  const app = document.getElementById('app');
  const state = { me: null };
  let flushPending = null; // saves unsaved edits on the open appraisal before the page moves on
  const ACCESS_LABEL = { owner: 'Owner', admin: 'Admin', member: 'Team member' };

  // ---------- helpers
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (n === null || n === undefined ? '–' : Number(n).toFixed(2));
  const isAdmin = () => state.me && ['owner', 'admin'].includes(state.me.access);
  const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fdate = (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : iso; };
  const fts = (ts) => (ts ? fdate(String(ts).slice(0, 10)) : '');
  const todayIso = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
  const period = (a) => (a.period_start || a.period_end ? `${fdate(a.period_start) || '?'} to ${fdate(a.period_end) || '?'}` : 'Period not set');
  const ICON = {
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/></svg>',
    print: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/></svg>',
  };

  let inflight = 0; // requests still running, so a form can't be sent twice by double-clicking
  async function api(method, url, body) {
    inflight++;
    try { return await apiCall(method, url, body); } finally { inflight--; }
  }
  async function apiCall(method, url, body) {
    const opt = { method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const res = await fetch(url, opt);
    let data = {};
    try { data = await res.json(); } catch (e) {}
    if (res.status === 401 && url !== '/api/login') { state.me = null; location.hash = '#/login'; }
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status})`);
    return data;
  }

  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }

  function dialog(html, onReady) {
    const d = document.createElement('dialog');
    d.innerHTML = html;
    document.body.appendChild(d);
    d.addEventListener('close', () => d.remove());
    d.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => d.close()));
    // One save per click: while a form's request is running, further submits are ignored and its buttons are greyed out.
    d.querySelectorAll('form').forEach((f) => f.addEventListener('submit', (e) => {
      if (f.dataset.busy) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      f.dataset.busy = '1';
      const btns = [...f.querySelectorAll('button:not([data-close])')];
      btns.forEach((b) => { b.disabled = true; });
      const t = setInterval(() => { if (inflight === 0 || !d.open) { clearInterval(t); delete f.dataset.busy; btns.forEach((b) => { b.disabled = false; }); } }, 120);
    }, true));
    d.showModal();
    if (onReady) onReady(d);
    return d;
  }
  function showSecret(title, who, pw) {
    dialog(`<div class="d-body"><h2>${esc(title)}</h2><p class="muted">Give this temporary password to ${esc(who)}. They will be asked to set their own at first sign-in. It is shown only once.</p><div class="secret">${esc(pw)}</div></div><div class="d-foot"><button class="btn btn-primary" data-close>Done</button></div>`);
  }
  function confirmBox(title, text, okLabel, withReason) {
    return new Promise((resolve) => {
      const d = dialog(`<div class="d-body"><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>${withReason ? '<label class="field">Reason<textarea id="reason" rows="2"></textarea></label>' : ''}</div>
        <div class="d-foot"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-dark" id="ok">${esc(okLabel)}</button></div>`);
      d.querySelector('#ok').addEventListener('click', () => { const r = withReason ? d.querySelector('#reason').value.trim() : true; if (withReason && !r) return; d.close(); resolve(r); });
      d.addEventListener('close', () => resolve(false));
    });
  }

  // ---------- theme
  function setTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('atsr-theme', t); } catch (e) {}
  }

  // ---------- shell
  function shell(active, inner) {
    const me = state.me;
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    app.innerHTML = `
      <header class="topbar"><div class="topbar-inner">
        <a class="brand" href="#/"><img class="logo-on-light" src="/assets/logo-dark-text.png" alt="ATSR"><img class="logo-on-dark" src="/assets/logo-solid-cream.png" alt="ATSR"><span class="app-name">HR</span></a>
        <nav class="main">
          <a href="#/" class="${active === 'home' ? 'active' : ''}">Appraisals</a>
          ${isAdmin() ? `<a href="#/team" class="${active === 'team' ? 'active' : ''}">Team</a><a href="#/users" class="${active === 'users' ? 'active' : ''}">Users</a>` : ''}
          <a href="#/how" class="${active === 'how' ? 'active' : ''}">How it works</a>
        </nav>
        <div class="top-actions">
          <button class="icon-btn" id="theme" title="Switch to ${dark ? 'light' : 'dark'} mode" aria-label="Switch theme">${dark ? ICON.sun : ICON.moon}</button>
          <button class="user-pill" id="user-btn" aria-haspopup="true"><span class="avatar">${esc(initials(me.name))}</span><span class="hide-m">${esc(me.name.split(' ')[0])}</span></button>
        </div>
      </div></header>
      <main class="page">${inner}</main>`;
    app.querySelector('#theme').addEventListener('click', () => { setTheme(dark ? 'light' : 'dark'); route(); });
    app.querySelector('#user-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      const old = document.querySelector('.menu'); if (old) { old.remove(); return; }
      const m = document.createElement('div');
      m.className = 'menu';
      m.innerHTML = `<div class="who"><b>${esc(me.name)}</b><br><span class="muted">${esc(me.email)} · ${esc(ACCESS_LABEL[me.access] || me.access)}</span></div>
        <button id="m-pw">Change password</button><button id="m-out">Sign out</button>`;
      document.body.appendChild(m);
      m.querySelector('#m-pw').addEventListener('click', () => { m.remove(); changePassword(false); });
      m.querySelector('#m-out').addEventListener('click', async () => { await api('POST', '/api/logout', {}); state.me = null; location.hash = '#/login'; });
      setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }));
    });
  }

  // ---------- login
  function viewLogin() {
    app.innerHTML = `<div class="login-wrap"><div class="login">
      <img class="logo" src="/assets/logo-solid-cream.png" alt="ATSR, Australian Training and Skills Recognition">
      <h1>Annual appraisals, <span class="accent">made simple</span></h1>
      <p class="lead">Self-assessment, manager's evaluation and review, each kept separate until it is time to compare.</p>
      <div class="card"><form id="login-form" autocomplete="on">
        <label class="field">Email<input type="email" name="email" autocomplete="username" required></label>
        <label class="field">Password<input type="password" name="password" autocomplete="current-password" required></label>
        <div class="error hidden" id="err"></div>
        <button class="btn btn-primary" type="submit">Sign in</button>
      </form></div>
      <p class="foot">Internal use only. Ask the owner for an account.</p>
    </div></div>`;
    const f = app.querySelector('#login-form');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = app.querySelector('#err');
      err.classList.add('hidden');
      try {
        await api('POST', '/api/login', { email: f.email.value, password: f.password.value });
        state.me = await api('GET', '/api/me');
        location.hash = '#/'; route();
      } catch (x) { err.textContent = x.message; err.classList.remove('hidden'); }
    });
  }

  function changePassword(forced) {
    const d = dialog(`<form class="d-body" id="pw-form"><h2>${forced ? 'Set your own password' : 'Change password'}</h2>
      ${forced ? '<p class="muted">You signed in with a temporary password. Choose your own to continue.</p>' : ''}
      <label class="field">Current password<input type="password" name="current" autocomplete="current-password" required></label>
      <label class="field">New password <span class="hint">At least 10 characters</span><input type="password" name="next" autocomplete="new-password" minlength="10" required></label>
      <div class="error hidden" id="pw-err"></div>
      <div class="btn-row">${forced ? '' : '<button type="button" class="btn btn-ghost" data-close>Cancel</button>'}<button class="btn btn-primary" type="submit">Save password</button></div></form>`);
    if (forced) d.addEventListener('cancel', (e) => e.preventDefault());
    d.querySelector('#pw-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        await api('POST', '/api/me/password', { current: f.current.value, next: f.next.value });
        state.me.mustChange = false; d.close(); toast('Password saved'); if (forced) route();
      } catch (x) { const er = d.querySelector('#pw-err'); er.textContent = x.message; er.classList.remove('hidden'); }
    });
  }

  // ---------- appraisals list
  const STAGE_CHIP = { collecting: 'chip-draft', review: 'chip-warn', released: 'chip-band', final: 'chip-final' };
  const stageChip = (s) => `<span class="chip ${STAGE_CHIP[s] || 'chip-muted'}">${esc(Rules.stageLabel(s))}</span>`;
  function dueChip(t) {
    if (t.kind === 'self-wait') return `<span class="chip chip-muted">Opens ${esc(fdate(t.due)) || 'soon'}</span>`;
    if (!t.due) return '<span class="chip chip-muted">No date set</span>';
    return t.overdue ? `<span class="chip chip-over">Overdue · was due ${esc(fdate(t.due))}</span>` : `<span class="chip chip-band">Due ${esc(fdate(t.due))}</span>`;
  }
  const tick = (on, label) => `<span class="prog ${on ? 'on' : ''}">${on ? '✓' : '○'} ${esc(label)}</span>`;

  async function viewHome() {
    const list = await api('GET', '/api/appraisals');
    const admin = isAdmin();
    const tasks = list.flatMap((a) => a.tasks.map((t) => Object.assign({ id: a.id }, t)));
    tasks.sort((x, y) => (x.due || '9999').localeCompare(y.due || '9999'));
    const full = list.filter((a) => !a.peerOnly);
    const rows = list.map((a) => `<tr class="clickable" data-id="${a.id}">
        <td><div class="person"><span class="avatar">${esc(initials(a.staff_name))}</span><div><b>${esc(a.staff_name)}</b><span class="muted small">${esc(a.role_title || '')}</span></div></div></td>
        <td class="hide-m">${a.roles.map((r) => `<span class="chip chip-muted">${esc(r === 'You' ? 'Your appraisal' : r)}</span>`).join(' ')}</td>
        <td class="hide-m">${a.peerOnly ? `<span class="muted small">Feedback due ${esc(fdate(a.peer_due)) || '–'}</span>` : esc(fdate(a.talk_date)) || '<span class="muted small">Not set</span>'}</td>
        <td>${a.peerOnly ? '<span class="chip chip-muted">Peer feedback</span>' : stageChip(a.stage)}</td>
        <td class="hide-m">${a.peerOnly ? '' : `<div class="progs">${tick(a.self_status === 'submitted', 'Self')}${tick(a.manager_status === 'submitted', 'Manager')}${a.peers_total ? tick(a.peers_done === a.peers_total, `Peers ${a.peers_done}/${a.peers_total}`) : ''}</div>`}</td>
        <td class="num">${a.score === null || a.score === undefined ? '<span class="muted small">–</span>' : Number(a.score).toFixed(1) + '%'}</td>
      </tr>`).join('');
    shell('home', `
      <div class="page-head"><div><div class="eyebrow">Annual appraisals</div><h1>Appraisals</h1><p class="muted">${admin
        ? 'The employee rates themselves, the manager scores the numbers and rates the employee on the same statements, each without seeing the other. The reviewer compares them, then releases the self-assessment to the manager before the talk.'
        : 'Your own appraisal, the evaluations you give your direct reports, and any peer feedback you have been asked for.'}</p></div>
        ${admin ? '<button class="btn btn-primary" id="new">+ New appraisal</button>' : ''}</div>
      ${admin ? `<div class="grid-3">
        <div class="card stat"><div class="icon-box">${ICON.file}</div><div><div class="n">${full.filter((a) => a.stage === 'collecting').length}</div><div class="muted small">Collecting forms</div></div></div>
        <div class="card stat"><div class="icon-box">${ICON.users}</div><div><div class="n">${full.filter((a) => a.stage === 'review' || a.stage === 'released').length}</div><div class="muted small">In review or ready for talk</div></div></div>
        <div class="card stat"><div class="icon-box">${ICON.check}</div><div><div class="n">${full.filter((a) => a.stage === 'final').length}</div><div class="muted small">Final</div></div></div>
      </div>` : ''}
      <div class="card"><h2>Waiting on you</h2>${tasks.length ? `<div class="tasks">${tasks.map((t) => `<a class="task" href="#/a/${t.id}"><span class="task-label">${esc(t.label)}</span>${dueChip(t)}</a>`).join('')}</div>`
        : '<p class="muted task-none">Nothing is waiting on you right now.</p>'}</div>
      <div class="card">${list.length ? `<table class="list"><thead><tr><th>Team member</th><th class="hide-m">Your part</th><th class="hide-m">Appraisal talk</th><th>Stage</th><th class="hide-m">Submitted</th><th>Score</th></tr></thead><tbody>${rows}</tbody></table>`
        : `<p class="muted">${admin ? 'No appraisals yet. Add your team and their sign-in accounts on the Team and Users pages, then start one with New appraisal.' : 'You have no appraisals yet.'}</p>`}</div>`);
    app.querySelectorAll('tr[data-id]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/a/${tr.dataset.id}`; }));
    const nb = app.querySelector('#new');
    if (nb) nb.addEventListener('click', newAppraisal);
  }

  const DATE_LABELS = [['self_open', 'Self-assessment opens'], ['self_due', 'Self-assessment due'], ['peer_due', 'Peer feedback due'], ['manager_due', "Manager's evaluation due"], ['review_due', 'Review and release by']];

  async function newAppraisal() {
    const [sets, list, staffAll, users] = await Promise.all([api('GET', '/api/kpi-sets'), api('GET', '/api/appraisals'), api('GET', '/api/staff'), api('GET', '/api/users')]);
    const staff = staffAll.filter((s) => s.active);
    const people = users.filter((u) => u.active);
    if (!staff.length) { toast('Add a team member first'); location.hash = '#/team'; return; }
    const reviewers = people.filter((u) => u.access !== 'member');
    const defReviewer = (reviewers.find((u) => u.access === 'admin') || reviewers[0] || {}).id;
    const d = dialog(`<form class="d-body" id="na"><h2>New appraisal</h2>
      <label class="field">Team member<select name="staff_id" required>${staff.map((s) => `<option value="${s.id}">${esc(s.name)}${s.role_title ? ' · ' + esc(s.role_title) : ''}</option>`).join('')}</select></label>
      <div class="note-box hidden" id="na-nologin">This person has no sign-in account linked, so they cannot do a self-assessment. Link one on the Team page first.</div>
      <div class="form-grid">
        <label class="field">Manager <span class="hint">Gives the evaluation</span><select name="manager_id" required></select></label>
        <label class="field">Reviewer <span class="hint">Compares, then releases</span><select name="reviewer_id" required>${reviewers.map((u) => `<option value="${u.id}" ${u.id === defReviewer ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>
        <label class="field">Period start<input type="date" name="period_start"></label><label class="field">Period end<input type="date" name="period_end"></label>
        <label class="field full">Appraisal talk date <span class="hint">The other dates are worked back from this. You can change any of them.</span><input type="date" name="talk_date" required></label>
        ${DATE_LABELS.map(([k, l]) => `<label class="field">${l}<input type="date" name="${k}"></label>`).join('')}
      </div>
      <label class="field">Starting KPIs <span class="hint">The manager fills in the numbers. The list can be edited until the manager submits.</span><select name="kpis" id="kpi-src"></select></label>
      <div class="field"><span>Peers <span class="hint">Optional. Written feedback only, read by the reviewer, not scored.</span></span><div class="checks" id="na-peers"></div></div>
      <div class="error hidden" id="na-err"></div>
      <div class="btn-row"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" type="submit">Create</button></div></form>`);
    const f = d.querySelector('#na');
    const src = d.querySelector('#kpi-src');
    const touched = new Set();
    DATE_LABELS.forEach(([k]) => f[k].addEventListener('input', () => touched.add(k)));
    f.talk_date.addEventListener('input', () => { const def = Rules.defaultDates(f.talk_date.value); DATE_LABELS.forEach(([k]) => { if (!touched.has(k)) f[k].value = def[k]; }); });
    function fillPeers() {
      const s = staff.find((x) => x.id === Number(f.staff_id.value));
      const keep = new Set([...d.querySelectorAll('#na-peers input:checked')].map((i) => i.value));
      d.querySelector('#na-peers').innerHTML = people.filter((u) => u.id !== s.user_id && u.id !== Number(f.manager_id.value))
        .map((u) => `<label class="switch"><input type="checkbox" value="${u.id}" ${keep.has(String(u.id)) ? 'checked' : ''}> ${esc(u.name)}</label>`).join('') || '<span class="muted small">No other sign-in accounts yet.</span>';
    }
    function onStaff() {
      const s = staff.find((x) => x.id === Number(f.staff_id.value));
      d.querySelector('#na-nologin').classList.toggle('hidden', !!s.user_id);
      f.manager_id.innerHTML = people.filter((u) => u.id !== s.user_id).map((u) => `<option value="${u.id}" ${u.id === s.manager_user_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('');
      const prev = list.filter((a) => a.staff_id === s.id);
      src.innerHTML = '<option value="blank">Blank (3 empty rows)</option>' +
        sets.map((x) => `<option value="set:${x.id}">${esc(x.name)}</option>`).join('') +
        prev.map((a) => `<option value="prev:${a.id}">Copy from ${esc(period(a))}</option>`).join('');
      fillPeers();
    }
    f.staff_id.addEventListener('change', onStaff); f.manager_id.addEventListener('change', fillPeers); onStaff();
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      let kpis = [];
      const v = src.value;
      if (v.startsWith('set:')) kpis = sets.find((s) => String(s.id) === v.slice(4)).kpis;
      if (v.startsWith('prev:')) kpis = (await api('GET', `/api/appraisals/${v.slice(5)}`)).template.kpis.filter((k) => k.name);
      const body = { staff_id: Number(f.staff_id.value), manager_id: Number(f.manager_id.value), reviewer_id: Number(f.reviewer_id.value),
        period_start: f.period_start.value, period_end: f.period_end.value, talk_date: f.talk_date.value, kpis,
        peer_ids: [...d.querySelectorAll('#na-peers input:checked')].map((i) => Number(i.value)) };
      DATE_LABELS.forEach(([k]) => { body[k] = f[k].value; });
      try { const r = await api('POST', '/api/appraisals', body); d.close(); location.hash = `#/a/${r.id}`; }
      catch (x) { const er = d.querySelector('#na-err'); er.textContent = x.message; er.classList.remove('hidden'); }
    });
  }

  // ---------- one appraisal
  const pctTxt = (n) => (n === null || n === undefined ? '–' : `${Number(n).toFixed(1)}%`);
  const bdt = (n) => (n === null || n === undefined ? '–' : `BDT ${Math.round(n).toLocaleString('en-AU')}`);
  function setPath(obj, path, val) {
    const ks = path.split('.'); const last = ks.pop();
    const tgt = ks.reduce((o, k) => { if (o[k] === undefined || o[k] === null) o[k] = {}; return o[k]; }, obj);
    tgt[last] = val;
  }
  const late = (ts, due) => (ts && due && String(ts).slice(0, 10) > due ? ' <span class="chip chip-over">Late</span>' : '');
  const para = (s) => (s ? esc(s).replace(/\n/g, '<br>') : '<span class="muted">–</span>');

  async function viewAppraisal(id, ui) {
    ui = ui || {};
    const v = await api('GET', `/api/appraisals/${id}`);
    const c = v.can;
    const url = `/api/appraisals/${id}`;
    const first = v.staff_name.split(' ')[0];
    const reload = (keep) => { flushPending = null; return viewAppraisal(id, keep || {}).catch((x) => toast(x.message)); };
    const peerOnly = c.peer && !c.admin; // a peer gets their own form and nothing else
    const users = c.admin ? (await api('GET', '/api/users')).filter((u) => u.active) : [];

    // The measured scorecard (KPI numbers) is the manager's. The employee sees it only once the appraisal is final.
    // The employee's own form is the self-assessment: 1 to 5 ratings and written answers.
    const final = v.status === 'final';
    const mode = c.manager || (c.employee && final && v.mgr) ? 'mgr' : null;
    const selfMode = c.employee && !mode;
    const eT = !!mode && c.editTemplate;
    const eF = mode === 'mgr' && c.editMgr;
    const M = { template: v.template, self: v.self, mgr: v.mgr, fee: v.fee || { current: '', effective: '' }, review: v.review, peer: v.myPeer ? v.myPeer.answers : null,
      dates: Object.fromEntries([...Rules.DATE_FIELDS, 'period_start', 'period_end'].map((k) => [k, v[k] || ''])) };
    const dis = (on) => (on ? '' : 'disabled');
    const selfLabel = c.employee ? 'You' : `${first} (self)`;
    const mgrLabel = v.manager_name || 'Manager';

    // ----- pieces
    const kpiRows = () => M.template.kpis.map((k, i) => { const f = (mode && M[mode].kpis[k.id]) || {}; return mode ? `<div class="kpi-row">
        <div><span class="m-label">KPI and target</span><textarea rows="2" data-path="template.kpis.${i}.name" placeholder="KPI and its target, e.g. receipts updated in GHL within 1 business day" ${dis(eT)}>${esc(k.name)}</textarea></div>
        <div><span class="m-label">Weight %</span><input class="num-in" type="number" min="0" max="100" step="5" data-path="template.kpis.${i}.weight" value="${esc(k.weight)}" aria-label="Weight percent" ${dis(eT)}></div>
        <div><span class="m-label">Met</span><input class="num-in" type="number" min="0" step="1" data-path="${mode}.kpis.${k.id}.met" value="${esc(f.met)}" aria-label="Met" ${dis(eF)}></div>
        <div><span class="m-label">Out of</span><input class="num-in" type="number" min="0" step="1" data-path="${mode}.kpis.${k.id}.outOf" value="${esc(f.outOf)}" aria-label="Out of" ${dis(eF)}></div>
        <div class="calc-cell" id="kp-${i}">–</div>
        <div class="ev"><span class="m-label">Source or evidence</span><textarea rows="2" data-path="${mode}.kpis.${k.id}.evidence" placeholder="Where the numbers come from" ${dis(eF)}>${esc(f.evidence)}</textarea></div>
        ${eT ? `<button class="remove" data-remove="kpis.${i}" title="Remove KPI" aria-label="Remove KPI">×</button>` : '<span></span>'}
      </div>` : `<div class="tpl-row">
        <div><span class="m-label">KPI and target</span><textarea rows="2" data-path="template.kpis.${i}.name" placeholder="KPI and its target" ${dis(c.editTemplate)}>${esc(k.name)}</textarea></div>
        <div><span class="m-label">Weight %</span><input class="num-in" type="number" min="0" max="100" step="5" data-path="template.kpis.${i}.weight" value="${esc(k.weight)}" aria-label="Weight percent" ${dis(c.editTemplate)}></div>
        ${c.editTemplate ? `<button class="remove" data-remove="kpis.${i}" title="Remove KPI" aria-label="Remove KPI">×</button>` : '<span></span>'}
      </div>`; }).join('');

    const tRows = () => M.template.timeliness.map((t, i) => { const f = (mode && M[mode].timeliness[t.id]) || {}; return mode ? `<div class="t-row">
        <div><span class="m-label">Measure</span><textarea rows="2" data-path="template.timeliness.${i}.name" placeholder="A task with a deadline GHL can report on" ${dis(eT)}>${esc(t.name)}</textarea></div>
        <div><span class="m-label">On time</span><input class="num-in" type="number" min="0" step="1" data-path="${mode}.timeliness.${t.id}.onTime" value="${esc(f.onTime)}" aria-label="On time" ${dis(eF)}></div>
        <div><span class="m-label">Total</span><input class="num-in" type="number" min="0" step="1" data-path="${mode}.timeliness.${t.id}.total" value="${esc(f.total)}" aria-label="Total" ${dis(eF)}></div>
        <div class="calc-cell" id="tp-${i}">–</div>
        <div class="ev"><span class="m-label">Source</span><textarea rows="2" data-path="${mode}.timeliness.${t.id}.source" placeholder="GHL report or view" ${dis(eF)}>${esc(f.source)}</textarea></div>
        ${eT ? `<button class="remove" data-remove="timeliness.${i}" title="Remove measure" aria-label="Remove measure">×</button>` : '<span></span>'}
      </div>` : `<div class="tpl-row one">
        <div><span class="m-label">Measure</span><textarea rows="2" data-path="template.timeliness.${i}.name" placeholder="A task with a deadline GHL can report on" ${dis(c.editTemplate)}>${esc(t.name)}</textarea></div>
        ${c.editTemplate ? `<button class="remove" data-remove="timeliness.${i}" title="Remove measure" aria-label="Remove measure">×</button>` : '<span></span>'}
      </div>`; }).join('');

    function scorecard() {
      const f = M.mgr;
      return `
        <section class="card">
          <div class="section-title"><span class="step">1</span><h2>Output</h2><span class="weight-pill">50% of score</span></div>
          <p class="section-intro">Role KPIs, each counted as met out of a total (for example 18 of 20 receipts updated on time), from the records. Weights must total 100%. A KPI with no "out of" is left out.${eT ? ' The KPI list can be edited until you submit.' : ''}</p>
          <div class="rows"><div class="row-head kpi"><span>KPI and target</span><span>Weight %</span><span>Met</span><span>Out of</span><span>%</span><span>Source or evidence</span><span></span></div><div class="rows" id="kpis">${kpiRows()}</div></div>
          ${eT ? '<div class="btn-row add-row"><button class="btn btn-outline btn-sm" id="add-kpi">+ Add KPI</button>' + (isAdmin() ? '<button class="btn btn-ghost btn-sm" id="save-set">Save these KPIs as a set</button>' : '') + '</div>' : ''}
          <div class="total-line"><span>Weights total: <b id="w-total">–</b> <span class="chip" id="w-chip"></span></span><span><b>Output score</b> <b id="output">–</b></span></div>
        </section>
        <section class="card">
          <div class="section-title"><span class="step">2</span><h2>Quality</h2><span class="weight-pill">30% of score</span></div>
          <p class="section-intro">From the QA audit app. Count only the checks assigned to this person, across every audit of files they handled in the period.</p>
          <div class="facts">
            <label class="field">Audits<input type="number" min="0" step="1" data-path="mgr.quality.audits" value="${esc(f.quality.audits)}" ${dis(eF)}></label>
            <label class="field">Checks passed<input type="number" min="0" step="1" data-path="mgr.quality.passed" value="${esc(f.quality.passed)}" ${dis(eF)}></label>
            <label class="field">Checks assigned<input type="number" min="0" step="1" data-path="mgr.quality.assigned" value="${esc(f.quality.assigned)}" ${dis(eF)}></label>
            <div class="field"><span>Quality score</span><div class="big-calc" id="quality">–</div></div>
          </div>
          <label class="field">Notes<textarea rows="2" data-path="mgr.quality.notes" placeholder="Repeat findings, coaching given" ${dis(eF)}>${esc(f.quality.notes)}</textarea></label>
        </section>
        <section class="card">
          <div class="section-title"><span class="step">3</span><h2>Timeliness</h2><span class="weight-pill">20% of score</span></div>
          <p class="section-intro">Tasks with a deadline, done on time out of the total, from GHL reports. The score is the average of the measures with data.</p>
          <div class="rows"><div class="row-head t"><span>Measure</span><span>On time</span><span>Total</span><span>%</span><span>Source</span><span></span></div><div class="rows" id="tms">${tRows()}</div></div>
          ${eT ? '<div class="btn-row add-row"><button class="btn btn-outline btn-sm" id="add-t">+ Add measure</button></div>' : ''}
          <div class="total-line"><span class="muted">A part with no data is left out and the other weights are spread over the rest.</span><span><b>Timeliness score</b> <b id="timeliness">–</b></span></div>
        </section>
        <section class="card">
          <div class="section-title"><span class="step">4</span><h2>Pass or fail conditions</h2></div>
          <p class="section-intro">Not scored. Either one makes the appraisal not successful, whatever the score. Leave taken within entitlement never counts.</p>
          <div class="form-grid">
            <label class="field">No-shows <span class="hint">Away in core hours with no notice and no approved leave. More than ${Calc.SETTINGS.maxNoShows} fails.</span><input type="number" min="0" step="1" data-path="mgr.conditions.noShows" value="${esc(f.conditions.noShows)}" ${dis(eF)}></label>
            <div class="field"><span>&nbsp;</span><label class="switch"><input type="checkbox" data-path="mgr.conditions.conductBreach" ${f.conditions.conductBreach ? 'checked' : ''} ${dis(eF)}> Conduct breach this year</label></div>
            <label class="field full">Notes<textarea rows="2" data-path="mgr.conditions.notes" placeholder="Dates and source for any no-show or breach" ${dis(eF)}>${esc(f.conditions.notes)}</textarea></label>
          </div>
        </section>`;
    }

    // The 1 to 5 ratings and written questions. kind 'self': the employee about themselves. kind 'mgr': the manager about the employee.
    function ratingsForm(kind, steps) {
      const f = M[kind];
      const can = kind === 'self' ? c.editSelf : c.editMgr;
      const self = kind === 'self';
      const item = (q) => { const a = (f.ratings || {})[q.id] || {}; return `<div class="rate-q">
          <div class="rate-head"><div><b>${esc(q.title)}</b><div class="muted small">${esc(q.text)}</div></div>
            <div class="rate-pick" role="radiogroup" aria-label="${esc(q.title)}">${Rules.RATING_SCALE.map(([n, l]) => `<label title="${esc(l)}"><input type="radio" name="r-${kind}-${q.id}" value="${n}" data-path="${kind}.ratings.${q.id}.score" ${Number(a.score) === n ? 'checked' : ''} ${dis(can)}><span>${n}</span></label>`).join('')}</div></div>
          <div class="rate-label muted small" id="rl-${q.id}"></div>
          <textarea rows="2" data-path="${kind}.ratings.${q.id}.comment" placeholder="${self ? 'Why this rating? Give an example.' : 'Why this rating? Give an example you saw.'}" aria-label="Comment on ${esc(q.title)}" ${dis(can)}>${esc(a.comment)}</textarea></div>`; };
      return `
        <section class="card">
          <div class="section-title">${steps ? `<span class="step">${steps[0]}</span>` : ''}<h2>${self ? 'How do you rate yourself?' : `How do you rate ${esc(first)}?`}</h2><span class="weight-pill">Not scored</span></div>
          <p class="${steps ? 'section-intro' : 'muted'}">${self ? `Rate yourself from 1 to 5 on each statement, honestly, and say why. Your manager rates you on the same statements, separately. The two are compared to see where you agree and where you see things differently.`
            : `Rate ${esc(first)} from 1 to 5 on the same statements ${esc(first)} rates themselves on. These ratings do not change the appraisal score. They show where the two of you agree and where you see things differently.`}</p>
          <div class="scale-key">${Rules.RATING_SCALE.map(([n, l]) => `<span><b>${n}</b> ${esc(l)}</span>`).join('')}</div>
          <div class="rate-list">${Rules.RATED.map(item).join('')}</div>
          <div class="total-line"><span>Rated <b id="rated-count">–</b> of ${Rules.RATED.length}</span><span><b>Average</b> <b id="rated-avg">–</b></span></div>
        </section>
        <section class="card">
          <div class="section-title">${steps ? `<span class="step">${steps[1]}</span>` : ''}<h2>${self ? 'In your own words' : 'Written feedback'}</h2><span class="weight-pill">Not scored</span></div>
          <p class="${steps ? 'section-intro' : 'muted'}">${self ? 'Your manager answers the same questions about you.' : `${esc(first)} answers the same questions. The achievements and goals go into the appraisal letter.`}</p>
          <div class="form-grid">${Rules.OPEN.map((q) => `<label class="field full">${esc((self ? q.self : q.mgr).replace('{name}', first))}<textarea rows="3" data-path="${kind}.open.${q.id}" ${dis(can)}>${esc((f.open || {})[q.id])}</textarea></label>`).join('')}</div>
        </section>`;
    }

    // The manager's measured scorecard, read-only, for the reviewer.
    function metricsBlock() {
      const T = M.template, f = M.mgr;
      const r = Calc.score(T, f, M.fee), rb = v.blind ? Calc.score(T, v.blind) : null;
      const was = (now, before) => (before !== null && before !== undefined && now !== null && Math.abs(now - before) > 0.05 ? ` <span class="was">Given blind: ${Math.round(before * 10) / 10}%</span>` : '');
      const n = (x) => (x === '' || x == null ? '–' : esc(x));
      const cond = f.conditions || {};
      return `<div class="metric-sum"><div class="main"><span>Appraisal score</span><b>${pctTxt(r.score)}</b><span>${esc(r.outcome || '')}${was(r.score, rb ? rb.score : null)}</span></div>
          <div><span>Output · 50%</span><b>${pctTxt(r.output)}</b>${was(r.output, rb ? rb.output : null)}</div><div><span>Quality · 30%</span><b>${pctTxt(r.quality)}</b>${was(r.quality, rb ? rb.quality : null)}</div><div><span>Timeliness · 20%</span><b>${pctTxt(r.timeliness)}</b>${was(r.timeliness, rb ? rb.timeliness : null)}</div></div>
        <table class="cmp"><thead><tr><th>KPI and target</th><th>Weight</th><th>Met</th><th>%</th><th>Source</th></tr></thead><tbody>
          ${T.kpis.map((k, i) => { if (!k.name) return ''; const a = (f.kpis || {})[k.id] || {}; return `<tr><td>${esc(k.name)}</td><td>${esc(k.weight || 0)}%</td><td>${n(a.met)} of ${n(a.outOf)}</td><td><b>${r.kpiPct[i] === null ? '–' : Math.round(r.kpiPct[i]) + '%'}</b>${was(r.kpiPct[i], rb ? rb.kpiPct[i] : null)}</td><td class="muted small">${esc(a.evidence)}</td></tr>`; }).join('')}
          <tr><td>QA checks passed</td><td></td><td>${n(f.quality.passed)} of ${n(f.quality.assigned)}</td><td><b>${r.quality === null ? '–' : Math.round(r.quality) + '%'}</b></td><td class="muted small">${esc(f.quality.notes)}</td></tr>
          ${T.timeliness.map((t, i) => { if (!t.name) return ''; const a = (f.timeliness || {})[t.id] || {}; return `<tr><td>${esc(t.name)}</td><td></td><td>${n(a.onTime)} of ${n(a.total)}</td><td><b>${r.tPcts[i] === null ? '–' : Math.round(r.tPcts[i]) + '%'}</b></td><td class="muted small">${esc(a.source)}</td></tr>`; }).join('')}
        </tbody></table>
        <p class="muted small cmp-note">No-shows: ${n(cond.noShows || 0)} · Conduct breach: ${cond.conductBreach ? 'Yes' : 'No'}${cond.notes ? ' · ' + esc(cond.notes) : ''}${r.failedConditions.length ? ` · <b>Not successful because of: ${esc(r.failedConditions.join(', '))}</b>` : ''}</p>`;
    }

    // The employee's ratings next to the manager's. Shown to the reviewer, to the manager after release, and to the employee once final.
    function compareInner() {
      const S = v.self, G = M.mgr, B = v.blind;
      const lab = (n) => (Rules.RATING_SCALE.find((x) => x[0] === n) || [0, ''])[1];
      const cell = (form, q) => { if (!form) return '<span class="muted">Not submitted</span>'; const n = Rules.ratingOf(form, q.id); const cm = ((form.ratings || {})[q.id] || {}).comment;
        return `${n === null ? '<span class="muted">–</span>' : `<b>${n}</b> <span class="muted small">${esc(lab(n))}</span>`}${cm ? `<div class="evd">${esc(cm)}</div>` : ''}`; };
      const gap = (a, b) => { if (a === null || b === null) return ''; const g = Math.round((a - b) * 10) / 10;
        if (Math.abs(g) >= Rules.FLAG_GAP) return `<span class="chip chip-over">${c.employee ? 'You' : 'Self'} ${g > 0 ? 'higher +' : 'lower '}${g}</span>`;
        return g === 0 ? '<span class="muted small">Same</span>' : `<span class="muted small">${g > 0 ? '+' : ''}${g}</span>`; };
      const was = (q) => { if (!B || !G) return ''; const now = Rules.ratingOf(G, q.id), before = Rules.ratingOf(B, q.id); return before !== null && now !== before ? `<div class="was">Given blind: ${before}</div>` : ''; };
      const sa = S ? Rules.ratingAvg(S) : null, ga = G ? Rules.ratingAvg(G) : null;
      const flagged = S && G ? Rules.RATED.filter((q) => { const a = Rules.ratingOf(S, q.id), b = Rules.ratingOf(G, q.id); return a !== null && b !== null && Math.abs(a - b) >= Rules.FLAG_GAP; }).length : 0;
      const ans = (form, q) => (form ? para((form.open || {})[q.id]) : '<span class="muted">Not submitted</span>');
      return `<table class="cmp"><thead><tr><th>Rated 1 to 5</th><th>${esc(selfLabel)}</th><th>${esc(mgrLabel)}</th><th>Gap</th></tr></thead><tbody>
        ${Rules.RATED.map((q) => `<tr><td><b>${esc(q.title)}</b><div class="muted small">${esc(q.text)}</div></td><td>${cell(S, q)}</td><td>${cell(G, q)}${was(q)}</td><td>${S && G ? gap(Rules.ratingOf(S, q.id), Rules.ratingOf(G, q.id)) : ''}</td></tr>`).join('')}
        <tr class="total"><td>Average</td><td>${sa === null ? '–' : sa.toFixed(1)}</td><td>${ga === null ? '–' : ga.toFixed(1)}</td><td>${sa !== null && ga !== null ? gap(sa, ga) : ''}</td></tr>
        </tbody></table>
        <p class="muted small cmp-note">${S && G ? `${flagged ? `${flagged} of ${Rules.RATED.length} statements are ${Rules.FLAG_GAP} or more points apart. Those are the ones to talk through.` : `No statement is ${Rules.FLAG_GAP} or more points apart.`} ` : ''}These ratings are not scored. The appraisal score comes from the measured scorecard.${B ? ' "Given blind" shows the manager\'s rating before seeing the self-assessment, where it has changed since.' : ''}</p>
        ${Rules.OPEN.map((q) => `<div class="cmp-text"><h3>${esc(q.short)}</h3><div class="two"><div><div class="eyebrow">${esc(selfLabel)}</div><p>${ans(S, q)}</p></div><div><div class="eyebrow">${esc(mgrLabel)}</div><p>${ans(G, q)}</p></div></div></div>`).join('')}`;
    }

    function statusCards() {
      const selfTxt = v.self_status === 'submitted' ? `Submitted ${esc(fts(v.self_submitted_at))}${late(v.self_submitted_at, v.self_due)}` : !v.has_login ? 'No sign-in account linked' : v.self_open && todayIso() < v.self_open ? `Opens ${esc(fdate(v.self_open))}` : `Due ${esc(fdate(v.self_due)) || '–'}`;
      const mgrTxt = v.manager_status === 'submitted' ? `Submitted ${esc(fts(v.manager_submitted_at))}${late(v.manager_submitted_at, v.manager_due)}` : `Due ${esc(fdate(v.manager_due)) || '–'}`;
      const card = (title, ok, body, extra) => `<div class="card st"><div class="st-top"><span class="dot ${ok ? 'on' : ''}">${ok ? '✓' : ''}</span><b>${title}</b></div><div class="muted small">${body}</div>${extra || ''}</div>`;
      return `<div class="status-grid">
        ${card('Self-assessment', v.self_status === 'submitted', selfTxt, c.sendBackSelf ? '<button class="btn btn-ghost btn-sm" data-back="self">Send back</button>' : '')}
        ${card(`Manager's evaluation`, v.manager_status === 'submitted', `${esc(v.manager_name || 'No manager')} · ${mgrTxt}`, c.sendBackMgr ? '<button class="btn btn-ghost btn-sm" data-back="mgr">Send back</button>' : '')}
        ${v.peers ? card('Peer feedback', v.peers.length > 0 && v.peers.every((p) => p.status === 'submitted'), v.peers.length ? `${v.peers.filter((p) => p.status === 'submitted').length} of ${v.peers.length} in · due ${esc(fdate(v.peer_due)) || '–'}` : 'No peers asked') : ''}
        ${card('Review and release', v.status !== 'open', v.status !== 'open' ? `Released ${esc(fts(v.released_at))}` : `${esc(v.reviewer_name || 'Reviewer')} · by ${esc(fdate(v.review_due)) || '–'}`)}
        ${card('Appraisal talk', final, final ? 'Done. Appraisal is final.' : esc(fdate(v.talk_date)) || 'Date not set')}
      </div>`;
    }

    function setupCard() {
      const ed = c.editDates, ep = c.editPeople;
      const opt = (list, sel) => list.map((u) => `<option value="${u.id}" ${u.id === sel ? 'selected' : ''}>${esc(u.name)}</option>`).join('');
      return `<section class="card"><h2>People and dates</h2>
        <div class="form-grid three mt-s">
          <label class="field">Manager<select id="p-manager" ${dis(ep)}>${opt(users.filter((u) => u.id !== v.employee_user_id), v.manager_id)}</select></label>
          <label class="field">Reviewer<select id="p-reviewer" ${dis(ep)}>${opt(users.filter((u) => u.access !== 'member'), v.reviewer_id)}</select></label>
          <div class="field"><span>Peers</span><div class="chips">${(v.peers || []).map((p) => `<span class="chip chip-muted">${esc(p.name)}${p.status === 'submitted' ? ' ✓' : ''}</span>`).join('') || '<span class="muted small">None</span>'}${ep && v.status === 'open' ? ' <button class="btn btn-ghost btn-sm" id="edit-peers">Edit</button>' : ''}</div></div>
          <label class="field">Period start<input type="date" data-path="dates.period_start" value="${esc(M.dates.period_start)}" ${dis(ed)}></label>
          <label class="field">Period end<input type="date" data-path="dates.period_end" value="${esc(M.dates.period_end)}" ${dis(ed)}></label>
          <label class="field">Appraisal talk<input type="date" data-path="dates.talk_date" value="${esc(M.dates.talk_date)}" ${dis(ed)}></label>
          ${DATE_LABELS.map(([k, l]) => `<label class="field">${l}<input type="date" data-path="dates.${k}" value="${esc(M.dates[k])}" ${dis(ed)}></label>`).join('')}
        </div>
        ${!v.has_login ? '<div class="note-box mt-s">This person has no sign-in account linked, so there will be no self-assessment. Link one on the Team page.</div>' : ''}</section>`;
    }

    function feeCard() {
      const admin = c.admin;
      return `<section class="card"><h2>Fee review</h2>
        <p class="muted small">Fee increase = final appraisal score × 10%, rounded to one decimal place, only when the appraisal is successful. At ATSR's discretion under clause 10.5.${admin ? '' : ' Only an owner or admin can fill this in.'}</p>
        <div class="form-grid">
          <label class="field">Current Full-Time Monthly Fee (BDT)<input type="number" min="0" step="1" data-path="fee.current" value="${esc(M.fee.current)}" ${dis(c.editFee)}></label>
          <label class="field">Effective date<input type="date" data-path="fee.effective" value="${esc(M.fee.effective)}" ${dis(c.editFee)}></label>
          <div class="field"><span>Fee increase</span><div class="big-calc" id="inc">–</div></div>
          <div class="field"><span>New Full-Time Monthly Fee</span><div class="big-calc" id="newfee">–</div></div>
          ${admin ? `<label class="field full">CEO notes <span class="hint">Only owners and admins see this</span><textarea rows="2" data-path="fee.ceoNotes" ${dis(c.editFee)}>${esc(M.fee.ceoNotes)}</textarea></label>` : ''}
        </div>${M.mgr ? '' : '<p class="muted small mt-s">The increase is worked out once the manager\'s evaluation is submitted.</p>'}</section>`;
    }

    const peerForm = () => { const p = v.myPeer; const locked = p.status === 'submitted' || final; return `<section class="card"><h2>Your peer feedback on ${esc(v.staff_name)}</h2>
        <p class="muted">Written feedback only. It is not scored. Only the reviewer reads it. ${esc(first)} and their manager do not see it.${v.peer_due && !locked ? ` Due ${esc(fdate(v.peer_due))}.` : ''}</p>
        ${locked ? `<div class="banner"><span>${p.status === 'submitted' ? `Submitted ${esc(fts(p.submitted_at))}. Thank you.` : 'This appraisal is final.'}</span></div>` : ''}
        <div class="form-grid">${Rules.PEER_QUESTIONS.map((q) => `<label class="field full">${esc(q.label.replace('{name}', first))}${q.hint ? ` <span class="hint">${esc(q.hint)}</span>` : ''}<textarea rows="3" data-path="peer.${q.id}" ${dis(!locked)}>${esc(M.peer[q.id])}</textarea></label>`).join('')}</div>
        ${locked ? '' : '<div class="btn-row mt-s"><button class="btn btn-primary btn-sm" id="submit-peer">Submit feedback</button><span class="save-state" id="save-state-peer"></span></div>'}</section>`; };

    const peersCard = () => `<section class="card"><h2>Peer feedback</h2><p class="muted small">Only reviewers see this. Not scored.</p>
      ${v.peers.length ? v.peers.map((p) => `<div class="peer"><div class="st-top"><span class="dot ${p.status === 'submitted' ? 'on' : ''}">${p.status === 'submitted' ? '✓' : ''}</span><b>${esc(p.name)}</b><span class="muted small">${p.status === 'submitted' ? `Submitted ${esc(fts(p.submitted_at))}${late(p.submitted_at, v.peer_due)}` : 'Not submitted yet'}</span></div>
        ${p.answers ? Rules.PEER_QUESTIONS.filter((q) => p.answers[q.id]).map((q) => `<div class="qa"><div class="eyebrow">${esc(q.label.replace('{name}', first))}</div><p>${para(p.answers[q.id])}</p></div>`).join('') : ''}</div>`).join('') : '<p class="muted">No peers were asked for this appraisal.</p>'}</section>`;

    const reviewCard = () => `<section class="card"><h2>Reviewer notes</h2><p class="muted small">Private to reviewers. Use it to prepare the conversation with ${esc(v.manager_name || 'the manager')}.</p>
      <textarea rows="4" data-path="review.notes" placeholder="Points to raise with the manager before the talk" ${dis(c.editReview)}>${esc(M.review.notes)}</textarea>
      ${c.release ? `<div class="release"><div><b>Spoken with ${esc(v.manager_name || 'the manager')}?</b><div class="muted small">Releasing lets ${esc(v.manager_name || 'the manager')} see ${esc(first)}'s self-assessment for the first time, and make final changes before the talk. The evaluation as given blind is kept on record.</div></div><button class="btn btn-primary" id="release">Release to ${esc((v.manager_name || 'manager').split(' ')[0])}</button></div>`
        : v.status === 'open' && c.review ? `<div class="note-box mt-s">You can release once ${esc(v.manager_name || 'the manager')} has submitted the evaluation.</div>` : ''}</section>`;

    // ----- page
    const banner = [];
    if (selfMode && !final) {
      if (v.self_status === 'submitted') banner.push('Your self-assessment is submitted and locked. Your manager will see it only after the reviewer releases it, shortly before your appraisal talk.');
      else if (!c.editSelf) banner.push(`Your self-assessment opens on ${esc(fdate(v.self_open))}.`);
      else banner.push(`This is how you see your own year. Your manager rates you on the same statements separately, and cannot see your answers until the reviewer releases them before your appraisal talk.${v.self_due ? ` Due ${esc(fdate(v.self_due))}.` : ''}`);
    }
    if (c.manager && !final) {
      if (v.status === 'released') banner.push(v.self ? `${esc(first)}'s self-assessment has been released to you. Read it next to your ratings, make any final changes, hold the appraisal talk, then finalise.` : `Released to you. ${esc(first)} did not submit a self-assessment. Make any final changes, hold the appraisal talk, then finalise.`);
      else if (v.manager_status === 'submitted') banner.push(`Your evaluation is submitted and locked. ${esc(v.reviewer_name || 'The reviewer')} will speak with you, then release ${esc(first)}'s self-assessment to you before the talk.`);
      else banner.push(`Fill in ${esc(first)}'s numbers from the records, then rate ${esc(first)} on the same statements ${esc(first)} rates themselves on. You will not see ${esc(first)}'s answers until ${esc(v.reviewer_name || 'the reviewer')} has spoken with you and released them.${v.manager_due ? ` Due ${esc(fdate(v.manager_due))}.` : ''}`);
    }
    if (final && !peerOnly) banner.push(c.employee ? 'Your appraisal is final. Your score comes from the measured scorecard. Your ratings are shown next to your manager\'s.' : `This appraisal is final and read-only.${c.reopen ? ' Reopen it to make changes.' : ''}`);

    const actions = [];
    if (mode || selfMode || v.mgr) actions.push(`<button class="btn btn-outline btn-sm" id="print">${ICON.print} Print or save PDF</button>`);
    if (c.submitSelf) actions.push('<button class="btn btn-primary btn-sm" id="submit-self">Submit self-assessment</button>');
    if (c.submitMgr) actions.push('<button class="btn btn-primary btn-sm" id="submit-mgr">Submit evaluation</button>');
    if (c.finalise) actions.push('<button class="btn btn-primary btn-sm" id="finalise">Finalise after the talk</button>');
    if (c.reopen) actions.push('<button class="btn btn-dark btn-sm" id="reopen">Reopen</button>');
    if (c.remove) actions.push('<button class="btn btn-ghost btn-sm" id="delete">Delete</button>');

    const stageBar = peerOnly ? '' : `<ol class="stagebar">${Rules.STAGES.map(([k, l], i) => { const at = Rules.STAGES.findIndex((x) => x[0] === v.stage); return `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"><span>${i < at ? '✓' : i + 1}</span>${l}</li>`; }).join('')}</ol>`;
    const showCompare = !peerOnly && (c.review || (c.manager && v.status !== 'open') || (c.employee && final && !!v.mgr));

    const main = [];
    if (!peerOnly) {
      main.push(statusCards());
      if (showCompare) main.push(`<section class="card"><h2>${c.review ? 'Self-assessment next to the manager\'s ratings' : c.employee ? 'Your ratings next to your manager\'s' : `${esc(first)}'s self-assessment next to your ratings`}</h2><div id="compare">${v.self || M.mgr ? compareInner() : '<p class="muted mt-s">Nothing has been submitted yet. Each form appears here once it is submitted.</p>'}</div></section>`);
      if (c.review && M.mgr) main.push(`<section class="card"><h2>Measured scorecard</h2><p class="muted small">Filled in by ${esc(mgrLabel)} from the records. This is the appraisal score.</p>${metricsBlock()}</section>`);
      if (c.review) main.push(peersCard(), reviewCard());
      if (selfMode) main.push(ratingsForm('self'));
      if (mode) main.push(scorecard());
      if (mode && c.manager) main.push(ratingsForm('mgr', [5, 6]));
      if (!mode && c.admin && (c.editTemplate || !M.mgr)) main.push(`<section class="card"><h2>KPI list</h2>
          <p class="muted small">${esc(mgrLabel)} fills in the numbers for these from the records. ${esc(first)} does not see or fill in this list. ${c.editTemplate ? 'It can be edited until the evaluation is submitted.' : 'It is locked because the evaluation has been submitted.'}</p>
          <div class="rows mt-s"><div class="row-head tpl"><span>KPI and target</span><span>Weight %</span><span></span></div><div class="rows" id="kpis">${kpiRows()}</div></div>
          ${c.editTemplate ? '<div class="btn-row add-row"><button class="btn btn-outline btn-sm" id="add-kpi">+ Add KPI</button><button class="btn btn-ghost btn-sm" id="save-set">Save these KPIs as a set</button></div>' : ''}
          <div class="total-line"><span>Weights total: <b id="w-total">–</b> <span class="chip" id="w-chip"></span></span></div>
          <h3 class="mt">Timeliness measures</h3><div class="rows mt-s" id="tms">${tRows()}</div>
          ${c.editTemplate ? '<div class="btn-row add-row"><button class="btn btn-outline btn-sm" id="add-t">+ Add measure</button></div>' : ''}</section>`);
      if (c.seeFee && !c.employee) main.push(feeCard());
      if (c.admin) main.push(setupCard());
    }
    if (v.myPeer) main.push(peerForm());
    if (v.log) main.push(`<section class="card"><h3>History</h3><ul class="log">${v.log.map((l) => `<li>${esc(l.action)} · ${esc(l.name || 'Unknown')} · ${esc(l.at)} UTC</li>`).join('')}</ul></section>`);

    shell('home', `
      <div class="editor-head"><div>
          <a href="#/" class="btn btn-ghost btn-sm">← All appraisals</a>
          <h1>${c.employee ? 'Your appraisal' : esc(v.staff_name)}</h1>
          <div class="meta"><span class="muted">${esc(v.role_title || (c.employee ? v.staff_name : 'Role not set'))}</span>${peerOnly ? '<span class="chip chip-muted">Peer feedback</span>' : stageChip(v.stage)}${v.roles.filter((r) => r !== 'You').map((r) => `<span class="chip chip-muted">You: ${esc(r)}</span>`).join('')}<span class="save-state" id="save-state"></span></div>
        </div>
        <div class="btn-row">${actions.join('')}</div></div>
      ${stageBar}
      ${banner.map((b) => `<div class="banner"><span>${b}</span></div>`).join('')}
      <div class="${mode ? 'editor' : 'stack'}"><div id="editor-main">${main.join('')}</div>
      ${mode ? '<aside class="result" id="result" aria-live="polite"></aside>' : ''}</div>`);

    const root = app.querySelector('#editor-main');
    const q = (sel) => app.querySelector(sel);
    const setTxt = (sel, t) => { const el = q(sel); if (el) el.textContent = t; };

    function update() {
      const r = Calc.score(M.template || { kpis: [], timeliness: [] }, M.mgr || {}, M.fee);
      const rf0 = selfMode ? M.self : c.manager ? M.mgr : null; // the ratings form on this page, if any
      if (rf0) {
        setTxt('#rated-count', String(Rules.RATED.length - Rules.unrated(rf0)));
        const av = Rules.ratingAvg(rf0); setTxt('#rated-avg', av === null ? '–' : av.toFixed(1));
        Rules.RATED.forEach((qq) => { const n = Rules.ratingOf(rf0, qq.id); setTxt(`#rl-${qq.id}`, n === null ? 'Not rated yet' : `${n} · ${(Rules.RATING_SCALE.find((x) => x[0] === n) || [0, ''])[1]}`); });
      }
      r.kpiPct.forEach((p, i) => setTxt(`#kp-${i}`, p === null ? '–' : `${Math.round(p)}%`));
      r.tPcts.forEach((p, i) => setTxt(`#tp-${i}`, p === null ? '–' : `${Math.round(p)}%`));
      setTxt('#w-total', `${r.weightTotal}%`);
      const chip = q('#w-chip');
      if (chip) { chip.textContent = r.weightsOk ? 'OK' : 'Must total 100%'; chip.className = `chip ${r.weightsOk ? 'chip-ok' : 'chip-warn'}`; }
      setTxt('#output', pctTxt(r.output)); setTxt('#quality', pctTxt(r.quality)); setTxt('#timeliness', pctTxt(r.timeliness));
      const rf = M.mgr ? Calc.score(M.template, M.mgr, M.fee) : null;
      setTxt('#inc', !rf || rf.increase === null ? '–' : `${rf.increase.toFixed(1)}%`);
      setTxt('#newfee', rf ? bdt(rf.newFee) : '–');
      if (showCompare && q('#compare') && (v.self || M.mgr) && c.manager) q('#compare').innerHTML = compareInner();
      const res = q('#result');
      if (res) {
        const re = Calc.reevalDate(M.dates.talk_date);
        const parts = [['Output', 'output', r.output], ['Quality', 'quality', r.quality], ['Timeliness', 'timeliness', r.timeliness]];
        res.innerHTML = `
          <div class="eyebrow">${final ? 'Final appraisal score' : 'Appraisal score'}</div>
          <div class="score">${r.score === null ? '–' : r.score.toFixed(1)}<small>%</small></div>
          ${r.score === null ? '<p class="note">Enter at least one Output KPI with a "met" and "out of" to see the score.</p>'
            : `<div class="band">${esc(r.outcome)}</div>
               <div class="fee">${r.successful ? `Fee increase <b>${r.increase.toFixed(1)}%</b>${r.newFee !== null ? ` · new fee <b>${bdt(r.newFee)}</b>` : ''}` : `No fee change.${re ? ` Re-evaluate on <b>${esc(fdate(re))}</b>.` : ''}`}</div>`}
          <hr>
          ${parts.map(([n, k, val]) => `<div class="comp"><div class="comp-top"><span>${n} <span class="muted">· ${val === null ? 'no data' : (r.effectiveWeights[k] || Calc.SETTINGS.weights[k]) + '%'}</span></span><b>${pctTxt(val)}</b></div><div class="bar"><i data-w="${val === null ? 0 : val}"></i></div></div>`).join('')}
          <div class="scale"><div class="${r.score !== null && r.score < r.passMark ? 'on' : ''}"><span>Below ${r.passMark}%</span><span>Re-evaluate in 3 months</span></div>
            <div class="${r.successful ? 'on' : ''}"><span>${r.passMark}% and above</span><span>Increase = score × 10%</span></div></div>
          <hr>
          <p class="note">${r.failedConditions.length ? `Not successful because of: ${esc(r.failedConditions.join(', '))}.` : `Pass mark ${r.passMark}%. No more than ${r.maxNoShows} no-shows and no conduct breach.`}${r.partsMissing.length && r.score !== null ? ` No data for ${esc(r.partsMissing.join(' and '))}: weights spread over the other parts.` : ''} The 1 to 5 ratings are not part of this score.</p>`;
        res.querySelectorAll('.bar i').forEach((i) => { i.style.width = i.dataset.w + '%'; });
      }
      return r;
    }

    // ----- saving
    const dirty = new Set();
    let saveTimer = null;
    const saveState = q('#save-state');
    async function save() {
      clearTimeout(saveTimer);
      if (!dirty.size) return true;
      const body = {}; let peer = false;
      for (const k of dirty) { if (k === 'peer') peer = true; else body[k] = M[k]; }
      dirty.clear();
      saveState.textContent = 'Saving…';
      try {
        if (Object.keys(body).length) await api('PUT', url, body);
        if (peer) await api('PUT', `${url}/peer`, { answers: M.peer });
        saveState.textContent = 'Saved'; return true;
      } catch (x) { saveState.textContent = 'Not saved'; toast(x.message); return false; }
    }
    flushPending = save;
    const queue = (part) => { dirty.add(part); saveState.textContent = 'Unsaved'; clearTimeout(saveTimer); saveTimer = setTimeout(save, 900); };

    function onField(e) {
      const p = e.target.dataset.path; if (!p) return;
      const val = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'radio' ? Number(e.target.value) : e.target.value;
      const cur = p.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), M);
      if (cur === val || (cur === undefined && val === '')) return; // "change" after "input": nothing new to save
      setPath(M, p, val);
      update(); queue(p.split('.')[0]);
    }
    root.addEventListener('input', onField);
    root.addEventListener('change', onField);

    const autosize = (t) => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
    const autosizeAll = () => root.querySelectorAll('textarea').forEach(autosize);
    root.addEventListener('input', (e) => { if (e.target.tagName === 'TEXTAREA') autosize(e.target); });
    window.onresize = autosizeAll;
    function rerender() { if (q('#kpis')) q('#kpis').innerHTML = kpiRows(); if (q('#tms')) q('#tms').innerHTML = tRows(); update(); autosizeAll(); }
    const act = async (fn) => { try { await fn(); } catch (x) { toast(x.message); } };

    root.addEventListener('click', async (e) => {
      const rm = e.target.closest('[data-remove]');
      if (rm) { const [list, i] = rm.dataset.remove.split('.'); M.template[list].splice(Number(i), 1); rerender(); queue('template'); }
      if (e.target.id === 'add-kpi') { M.template.kpis.push({ id: Calc.uid(), name: '', weight: '' }); rerender(); queue('template'); q(`[data-path="template.kpis.${M.template.kpis.length - 1}.name"]`).focus(); }
      if (e.target.id === 'add-t') { M.template.timeliness.push({ id: Calc.uid(), name: '' }); rerender(); queue('template'); q(`[data-path="template.timeliness.${M.template.timeliness.length - 1}.name"]`).focus(); }
      if (e.target.id === 'save-set') {
        const dd = dialog(`<form class="d-body" id="ss"><h2>Save KPI set</h2><p class="muted">Saves the KPI names and weights so you can start future appraisals from them.</p>
          <label class="field">Set name<input name="name" required placeholder="e.g. Intake admin"></label>
          <div class="btn-row"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary">Save set</button></div></form>`);
        dd.querySelector('#ss').addEventListener('submit', (ev) => act(async () => { ev.preventDefault(); await api('POST', '/api/kpi-sets', { name: ev.target.name.value, kpis: M.template.kpis }); dd.close(); toast('KPI set saved'); }));
      }
      const back = e.target.closest('[data-back]');
      if (back) act(async () => {
        const which = back.dataset.back;
        const reason = await confirmBox(`Send the ${which === 'self' ? 'self-assessment' : "manager's evaluation"} back?`, `It is unlocked so ${which === 'self' ? first : v.manager_name} can change and resubmit it. The reason is saved in the history.`, 'Send back', true);
        if (!reason) return;
        await api('POST', `${url}/send-back`, { which, reason }); toast('Sent back'); reload();
      });
      if (e.target.id === 'release') act(async () => {
        if (!(await save())) return;
        if (!(await confirmBox(`Release to ${v.manager_name}?`, `Do this after you have spoken with ${v.manager_name}. From then on ${v.manager_name} can see ${first}'s self-assessment${v.self ? '' : ' (none has been submitted yet)'} and make final changes to the evaluation before the talk. This cannot be undone.`, 'Release'))) return;
        await api('POST', `${url}/release`, {}); toast('Released'); reload();
      });
      if (e.target.id === 'edit-peers') {
        const dd = dialog(`<form class="d-body" id="pf"><h2>Peers</h2><p class="muted">Peers give written feedback only. Only reviewers read it.</p>
          <div class="checks">${users.filter((u) => u.id !== v.manager_id && u.id !== v.employee_user_id).map((u) => `<label class="switch"><input type="checkbox" value="${u.id}" ${v.peers.some((p) => p.user_id === u.id) ? 'checked' : ''}> ${esc(u.name)}</label>`).join('')}</div>
          <div class="btn-row"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary">Save</button></div></form>`);
        dd.querySelector('#pf').addEventListener('submit', (ev) => act(async () => { ev.preventDefault(); await save(); await api('PUT', url, { peer_ids: [...dd.querySelectorAll('input:checked')].map((i) => Number(i.value)) }); dd.close(); reload(); }));
      }
      if (e.target.id === 'submit-peer') act(async () => {
        if (!(await save())) return;
        if (!(await confirmBox('Submit your feedback?', 'You cannot change it after submitting. Only the reviewer will read it.', 'Submit'))) return;
        await api('POST', `${url}/peer/submit`, {}); toast('Feedback submitted'); reload();
      });
    });
    ['#p-manager', '#p-reviewer'].forEach((sel) => { const el = q(sel); if (el) el.addEventListener('change', () => act(async () => {
      await save();
      try { await api('PUT', url, { people: { manager_id: Number(q('#p-manager').value), reviewer_id: Number(q('#p-reviewer').value) } }); toast('Saved'); } finally { reload(); }
    })); });

    const on = (sel, fn) => { const el = q(sel); if (el) el.addEventListener('click', () => act(fn)); };
    on('#print', () => { buildPrint(v, M, first); window.print(); });
    on('#submit-self', async () => {
      if (!(await save())) return;
      const left = Rules.unrated(M.self);
      if (left) return toast(`Rate all ${Rules.RATED.length} statements first (${left} left)`);
      if (!(await confirmBox('Submit your self-assessment?', 'You cannot change it after submitting. Your manager will not see it until the reviewer releases it before your appraisal talk.', 'Submit'))) return;
      await api('POST', `${url}/submit-self`, {}); toast('Self-assessment submitted'); reload();
    });
    on('#submit-mgr', async () => {
      if (!(await save())) return;
      const r = Calc.score(M.template, M.mgr, M.fee);
      if (r.score === null) return toast('Enter at least one Output KPI first');
      if (!r.weightsOk) return toast(`KPI weights total ${r.weightTotal}%. They must total 100%.`);
      if (Rules.unrated(M.mgr)) return toast(`Rate all ${Rules.RATED.length} statements first (${Rules.unrated(M.mgr)} left)`);
      if (!(await confirmBox('Submit your evaluation?', `${v.staff_name}: ${r.score.toFixed(1)}%, ${r.outcome}. It locks until ${v.reviewer_name || 'the reviewer'} has spoken with you and released ${first}'s self-assessment. You can then make final changes before the talk.`, 'Submit'))) return;
      await api('POST', `${url}/submit-manager`, {}); toast('Evaluation submitted'); reload();
    });
    on('#finalise', async () => {
      if (!(await save())) return;
      const fv = M.mgr ? M : await api('GET', url);
      const r = Calc.score(fv.template, fv.mgr, fv.fee);
      if (r.score === null) return toast('Enter at least one Output KPI first');
      if (!(await confirmBox('Finalise appraisal?', `${v.staff_name}: ${r.score.toFixed(1)}%, ${r.outcome}${r.successful ? `, fee increase ${r.increase.toFixed(1)}%` : ''}. Do this after the appraisal talk. It locks the scorecard and lets ${first} see the final result.`, 'Finalise'))) return;
      await api('POST', `${url}/finalise`, {}); toast('Appraisal finalised'); reload();
    });
    on('#reopen', async () => {
      const reason = await confirmBox('Reopen appraisal?', 'It goes back to "Ready for talk" so the manager can change the evaluation. The reason is saved in the history.', 'Reopen', true);
      if (!reason) return;
      await api('POST', `${url}/reopen`, { reason }); reload();
    });
    on('#delete', async () => {
      if (!(await confirmBox('Delete appraisal?', 'This removes the appraisal, every form in it and its history permanently. Use it only for test or wrong entries.', 'Delete'))) return;
      await api('DELETE', url, {}); location.hash = '#/';
    });
    update();
    autosizeAll();
    if (document.fonts) document.fonts.ready.then(autosizeAll);
  }

  // The printed report. With the manager's evaluation in view it is the appraisal report; otherwise the self-assessment.
  function buildPrint(v, M, first) {
    const full = !!M.mgr;
    const n = (x) => (x === '' || x == null ? '–' : esc(x));
    const head = (kind, line) => `<div class="pr-head"><img src="/assets/logo-dark-text.png" alt="ATSR"><span class="conf">Confidential · ${kind}</span></div>
      <h1 class="pr-title">${esc(v.staff_name)}</h1><div>${line}</div>`;
    const lab = (x) => (x === null ? '–' : String(x));
    const ratingRows = Rules.RATED.map((q) => `<tr><td><b>${esc(q.title)}</b>. ${esc(q.text)}</td>${M.self ? `<td>${lab(Rules.ratingOf(M.self, q.id))}</td>` : ''}${full ? `<td>${lab(Rules.ratingOf(M.mgr, q.id))}</td>` : ''}<td>${esc((((full ? M.mgr : M.self).ratings || {})[q.id] || {}).comment)}</td></tr>`).join('');
    const ratingTable = `<table class="pr-t"><tr><th>Rated 1 to 5 (1 needs a lot of improvement, 3 meets expectations, 5 outstanding)</th>${M.self ? '<th>Self</th>' : ''}${full ? '<th>Manager</th>' : ''}<th>${full ? "Manager's comment" : 'Comment'}</th></tr>${ratingRows}</table>`;
    const written = (form, who) => Rules.OPEN.map((q) => `<p><b>${esc((who === 'self' ? q.self : q.mgr).replace('{name}', first))}</b><br>${esc((form.open || {})[q.id]) || '–'}</p>`).join('');
    const foot = (extra) => `<div class="pr-foot">Australian Training and Skills Recognition · Printed ${(() => { const t = new Date(); return `${t.getDate()} ${MONTHS[t.getMonth()]} ${t.getFullYear()}`; })()}${extra}</div>`;
    const base = `${esc(v.role_title || '')} · ${esc(period(v))}${v.talk_date ? ' · Appraisal talk ' + esc(fdate(v.talk_date)) : ''}`;
    if (!full) {
      document.getElementById('print-report').innerHTML = `${head('Self-assessment', `${base} · Self-assessment`)}
        <div class="pr-h">1. Self-rating</div>${ratingTable}<div class="pr-h">2. In my own words</div>${written(M.self, 'self')}${foot(' · The self-rating is not scored.')}`;
      return;
    }
    const d = Calc.assemble(M.template, M.mgr, M.fee);
    const r = Calc.compute(d);
    const re = Calc.reevalDate(v.talk_date);
    document.getElementById('print-report').innerHTML = `${head('Annual appraisal', `${base} · ${v.status === 'final' ? 'Final' : 'Not final'}${v.manager_name ? ' · Evaluated by ' + esc(v.manager_name) : ''}`)}
      <div class="pr-sum"><div class="main">Appraisal score<b>${r.score === null ? '–' : r.score.toFixed(1) + '%'}</b>${esc(r.outcome || '') + (r.successful ? ' · increase ' + r.increase.toFixed(1) + '%' : '')}</div>
        <div>Output<b>${pctTxt(r.output)}</b>weight ${r.effectiveWeights.output || 0}%</div><div>Quality<b>${pctTxt(r.quality)}</b>weight ${r.effectiveWeights.quality || 0}%</div><div>Timeliness<b>${pctTxt(r.timeliness)}</b>weight ${r.effectiveWeights.timeliness || 0}%</div></div>
      ${r.failedConditions.length ? `<p><b>Not successful because of: ${esc(r.failedConditions.join(', '))}.</b></p>` : ''}
      <div class="pr-h">1. Output</div>
      <table class="pr-t"><tr><th>KPI and target</th><th>Weight</th><th>Met</th><th>Out of</th><th>%</th><th>Source</th></tr>
        ${d.kpis.map((k, i) => (k.name ? `<tr><td>${esc(k.name)}</td><td>${k.weight !== '' ? esc(k.weight) + '%' : '–'}</td><td>${n(k.met)}</td><td>${n(k.outOf)}</td><td>${r.kpiPct[i] === null ? '–' : Math.round(r.kpiPct[i]) + '%'}</td><td>${esc(k.evidence)}</td></tr>` : '')).join('')}</table>
      <div class="pr-h">2. Quality</div>
      <p>${n(d.quality.passed)} of ${n(d.quality.assigned)} QA checks passed across ${n(d.quality.audits)} audits: <b>${pctTxt(r.quality)}</b>. ${esc(d.quality.notes)}</p>
      <div class="pr-h">3. Timeliness</div>
      <table class="pr-t"><tr><th>Measure</th><th>On time</th><th>Total</th><th>%</th><th>Source</th></tr>
        ${d.timeliness.map((t, i) => (t.name ? `<tr><td>${esc(t.name)}</td><td>${n(t.onTime)}</td><td>${n(t.total)}</td><td>${r.tPcts[i] === null ? '–' : Math.round(r.tPcts[i]) + '%'}</td><td>${esc(t.source)}</td></tr>` : '')).join('')}</table>
      <div class="pr-h">4. Pass or fail conditions</div>
      <p>No-shows: ${n(d.conditions.noShows || 0)} (more than ${r.maxNoShows} fails) · Conduct breach: ${d.conditions.conductBreach ? 'Yes' : 'No'}. ${esc(d.conditions.notes)}</p>
      <div class="pr-h">5. Ratings (not scored)</div>${ratingTable}
      <div class="pr-h">6. Manager's written feedback</div>${written(M.mgr, 'mgr')}
      <div class="pr-h">7. Fee review</div>
      <p>${r.successful ? `Fee increase <b>${r.increase.toFixed(1)}%</b> (score × 10%). Current fee ${bdt(r.currentFee)} · new fee <b>${bdt(r.newFee)}</b>${d.fee.effective ? ' from ' + esc(fdate(d.fee.effective)) : ''}.` : `No fee change. Re-evaluation in 3 months${re ? ', on ' + esc(fdate(re)) : ''}.`} ${esc(d.fee.ceoNotes)}</p>
      ${foot(` · Score = Output 50%, Quality 30%, Timeliness 20% (parts without data are left out and the rest reweighted). Pass mark ${r.passMark}%. The 1 to 5 ratings are not scored. Fee increase = score × 10%, at ATSR's discretion under clause 10.5.`)}`;
  }

  // ---------- team
  async function viewTeam() {
    if (!isAdmin()) { location.hash = '#/'; return; }
    const [staff, users] = await Promise.all([api('GET', '/api/staff'), api('GET', '/api/users')]);
    const uname = (id) => (users.find((u) => u.id === id) || {}).name || '';
    shell('team', `<div class="page-head"><div><div class="eyebrow">People</div><h1>Team</h1><p class="muted">The people who get appraised. Link each one to their sign-in account so they can do a self-assessment, and set their manager.</p></div><button class="btn btn-primary" id="add">+ Add team member</button></div>
      <div class="card">${staff.length ? `<table class="list"><thead><tr><th>Name</th><th class="hide-m">Role</th><th>Sign-in account</th><th class="hide-m">Manager</th><th>Status</th><th></th></tr></thead><tbody>
      ${staff.map((s) => `<tr><td><div class="person"><span class="avatar">${esc(initials(s.name))}</span><b>${esc(s.name)}</b></div></td><td class="hide-m">${esc(s.role_title)}</td>
        <td>${s.user_id ? esc(uname(s.user_id)) : '<span class="chip chip-warn">Not linked</span>'}</td><td class="hide-m">${esc(uname(s.manager_user_id)) || '<span class="muted small">Not set</span>'}</td>
        <td><span class="chip ${s.active ? 'chip-ok' : 'chip-muted'}">${s.active ? 'Active' : 'Inactive'}</span></td><td><button class="btn btn-ghost btn-sm" data-edit="${s.id}">Edit</button></td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">No team members yet.</p>'}</div>`);
    const form = (s) => {
      const opts = (sel, skip) => '<option value="">None</option>' + users.filter((u) => u.active && u.id !== skip).map((u) => `<option value="${u.id}" ${u.id === sel ? 'selected' : ''}>${esc(u.name)} · ${esc(u.email)}</option>`).join('');
      const dd = dialog(`<form class="d-body" id="sf"><h2>${s ? 'Edit team member' : 'Add team member'}</h2>
        <label class="field">Full name<input name="name" required value="${esc(s ? s.name : '')}"></label>
        <label class="field">Role title<input name="role_title" value="${esc(s ? s.role_title : '')}"></label>
        <label class="field">Full-time contract start date<input type="date" name="start_date" value="${esc(s ? s.start_date : '')}"></label>
        <label class="field">Sign-in account <span class="hint">Their own login, for the self-assessment. Create it on the Users page first.</span><select name="user_id">${opts(s ? s.user_id : null)}</select></label>
        <label class="field">Manager <span class="hint">Who evaluates them by default</span><select name="manager_user_id">${opts(s ? s.manager_user_id : null, s ? s.user_id : null)}</select></label>
        ${s ? `<label class="switch"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Active</label>` : ''}
        <div class="error hidden" id="sf-err"></div>
        <div class="btn-row">${s ? '<button type="button" class="btn btn-ghost btn-danger" id="sf-del">Delete</button><span class="grow"></span>' : ''}<button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary">Save</button></div></form>`);
      const del = dd.querySelector('#sf-del');
      if (del) del.addEventListener('click', async () => {
        if (!(await confirmBox(`Delete ${s.name}?`, 'This removes them from the Team list. Their sign-in account is not touched (turn that off on the Users page). Someone with appraisals cannot be deleted: untick Active instead, so their history is kept.', 'Delete'))) return;
        try { await api('DELETE', `/api/staff/${s.id}`, {}); dd.close(); toast(`${s.name} deleted`); viewTeam(); }
        catch (x) { const er = dd.querySelector('#sf-err'); er.textContent = x.message; er.classList.remove('hidden'); }
      });
      dd.querySelector('#sf').addEventListener('submit', async (e) => {
        e.preventDefault(); const f = e.target;
        const body = { name: f.name.value, role_title: f.role_title.value, start_date: f.start_date.value, user_id: f.user_id.value || null, manager_user_id: f.manager_user_id.value || null };
        try {
          if (s) { body.active = f.active.checked; await api('PATCH', `/api/staff/${s.id}`, body); } else await api('POST', '/api/staff', body);
          dd.close(); viewTeam();
        } catch (x) { const er = dd.querySelector('#sf-err'); er.textContent = x.message; er.classList.remove('hidden'); }
      });
    };
    app.querySelector('#add').addEventListener('click', () => form(null));
    app.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => form(staff.find((s) => String(s.id) === b.dataset.edit))));
  }

  // ---------- users
  async function viewUsers() {
    if (!isAdmin()) { location.hash = '#/'; return; }
    const users = await api('GET', '/api/users');
    shell('users', `<div class="page-head"><div><div class="eyebrow">Access</div><h1>Users</h1><p class="muted">Who can sign in. Owner and Admin set up appraisals, review and release, and fill in the fee. Team member: does their own self-assessment, evaluates their direct reports and gives peer feedback, and sees nothing else.</p></div><div class="btn-row">${state.me.access === 'owner' ? '<button class="btn btn-outline" id="backup">Download backup</button>' : ''}<button class="btn btn-primary" id="add">+ Add user</button></div></div>
      <div class="card"><table class="list"><thead><tr><th>Name</th><th class="hide-m">Email</th><th>Access</th><th>Status</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr><td><b>${esc(u.name)}</b></td><td class="hide-m">${esc(u.email)}</td>
        <td>${u.access === 'owner' ? '<span class="chip chip-final">Owner</span>' : `<select data-access="${u.id}" aria-label="Access level"><option value="admin" ${u.access === 'admin' ? 'selected' : ''}>Admin</option><option value="member" ${u.access === 'member' ? 'selected' : ''}>Team member</option></select>`}</td>
        <td><span class="chip ${u.active ? 'chip-ok' : 'chip-muted'}">${u.active ? 'Active' : 'Off'}</span></td>
        <td><div class="btn-row">${u.access === 'owner' && state.me.access !== 'owner' ? '' : `<button class="btn btn-ghost btn-sm" data-reset="${u.id}" data-name="${esc(u.name)}">Reset password</button>`}
          ${u.access === 'owner' ? '' : `<button class="btn btn-ghost btn-sm" data-toggle="${u.id}" data-on="${u.active}">${u.active ? 'Turn off' : 'Turn on'}</button>`}</div></td></tr>`).join('')}
      </tbody></table></div>`);
    const bk = app.querySelector('#backup');
    if (bk) bk.addEventListener('click', async () => {
      try {
        const data = await api('GET', '/api/export');
        const n = Object.values(data.tables).reduce((t, rows) => t + rows.length, 0);
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
        link.download = `atsr-appraisal-backup-${todayIso()}.json`;
        document.body.appendChild(link); link.click(); link.remove();
        toast(`Backup downloaded (${n} records). Keep it private: it holds every appraisal.`);
      } catch (x) { toast(x.message); }
    });
    app.querySelector('#add').addEventListener('click', () => {
      const dd = dialog(`<form class="d-body" id="uf"><h2>Add user</h2>
        <label class="field">Full name<input name="name" required></label><label class="field">Email<input type="email" name="email" required></label>
        <label class="field">Access<select name="access"><option value="member">Team member</option><option value="admin">Admin</option></select></label>
        <div class="error hidden" id="uf-err"></div>
        <div class="btn-row"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary">Create user</button></div></form>`);
      dd.querySelector('#uf').addEventListener('submit', async (e) => {
        e.preventDefault(); const f = e.target;
        try { const r = await api('POST', '/api/users', { name: f.name.value, email: f.email.value, access: f.access.value }); dd.close(); viewUsers(); showSecret('User created', f.name.value, r.tempPassword); }
        catch (x) { const er = dd.querySelector('#uf-err'); er.textContent = x.message; er.classList.remove('hidden'); }
      });
    });
    app.querySelectorAll('[data-access]').forEach((s) => s.addEventListener('change', async () => { await api('PATCH', `/api/users/${s.dataset.access}`, { access: s.value }); toast('Access updated'); }));
    app.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmBox('Reset password?', `${b.dataset.name} will be signed out and must use the new temporary password.`, 'Reset'))) return;
      const r = await api('POST', `/api/users/${b.dataset.reset}/reset`, {}); showSecret('Password reset', b.dataset.name, r.tempPassword);
    }));
    app.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', async () => { await api('PATCH', `/api/users/${b.dataset.toggle}`, { active: b.dataset.on !== '1' }); viewUsers(); }));
  }

  // ---------- how it works
  function viewHow() {
    const S = Calc.SETTINGS, O = Rules.DEFAULT_OFFSETS;
    const step = (n, t, p) => `<li><span class="step">${n}</span><div><b>${t}</b><p class="muted">${p}</p></div></li>`;
    shell('how', `<div class="page-head"><div><div class="eyebrow">Guide</div><h1>How appraisals work</h1><p class="muted">Each person fills in their own part without seeing anyone else's. The parts are only put side by side at review.</p></div></div>
      <div class="card prose"><h2>The steps</h2>
        <ol class="steps">
          ${step(1, `Self-assessment · opens ${-O.self_open} days before the talk`, `You rate yourself from 1 to 5 on ${Rules.RATED.length} statements, say why, and answer ${Rules.OPEN.length} short questions in your own words. You do not enter any KPI numbers. Only you can see it. Once you submit, it is locked.`)}
          ${step(2, "Manager's evaluation · same period", 'Your manager fills in your KPI numbers from the records, which gives the appraisal score, and rates you on the same statements. They cannot see your self-assessment while they do this, so their ratings are their own.')}
          ${step(3, 'Peer feedback · when asked', 'A few written questions. Not scored. Only the reviewer reads it.')}
          ${step(4, `Review · forms due ${-O.manager_due} days before the talk`, 'The reviewer (the CEO) sees each form once it is submitted, puts your ratings next to your manager\'s to see where they agree and where they differ, and speaks with the manager.')}
          ${step(5, `Release · by ${-O.review_due} days before the talk`, 'After that conversation the reviewer releases the self-assessment to the manager. This is the first time the manager sees it. The manager can make final changes; the evaluation as first given is kept on record.')}
          ${step(6, 'Appraisal talk and final', 'After the talk the appraisal is finalised. The measured scorecard is the final score. You can then see it, and your manager\'s ratings next to yours.')}
        </ol>
        <p class="muted small">The dates are set per appraisal and can be changed by an owner or admin. "Waiting on you" on the Appraisals page shows what is due from you and when.</p></div>
      <div class="how">
        <div class="card"><span class="step">1</span><h3>Output · ${S.weights.output}%</h3><p class="muted">Role KPIs, each counted as met out of a total, for example 18 of 20 receipts updated on time. Weighted by importance.</p></div>
        <div class="card"><span class="step">2</span><h3>Quality · ${S.weights.quality}%</h3><p class="muted">QA audit checks passed out of the checks assigned to them, across every audited file they handled.</p></div>
        <div class="card"><span class="step">3</span><h3>Timeliness · ${S.weights.timeliness}%</h3><p class="muted">Tasks with a deadline done on time, from GHL: follow-ups on cadence, tasks closed by their due date, files moved within stage limits.</p></div>
      </div>
      <div class="card prose"><h2>What the final number means</h2>
        <table class="bands"><tr><th>Final appraisal score</th><th>Outcome</th><th>Fee</th></tr>
          <tr><td>${S.passMark}% and above</td><td>Successful</td><td>Increase = score × 10%, rounded to one decimal (87.6% gives 8.8%)</td></tr>
          <tr><td>Below ${S.passMark}%</td><td>Re-evaluate in 3 months</td><td>No change until the re-evaluation</td></tr></table>
        <h2 class="mt">Rules</h2>
        <ul><li>The final score comes from the measured scorecard only. The 1 to 5 ratings (yours and your manager's) and peer feedback are not scored; they inform the review and the talk.</li>
          <li>Output is required. If Quality or Timeliness has no data for the year, it is left out and the other weights are spread over what remains.</li>
          <li>Pass or fail conditions, not scored: a conduct breach, or more than ${S.maxNoShows} no-shows (away in core hours with no notice and no approved leave), means the appraisal is not successful.</li>
          <li>Leave taken within entitlement never counts against anyone.</li>
          <li>The fee increase is at ATSR's discretion under clause 10.5.</li>
          <li>Finalised appraisals are locked. A reviewer can reopen one with a reason, which is kept in the history.</li></ul></div>`);
  }

  // ---------- router
  async function route() {
    const h = location.hash || '#/';
    if (flushPending) { const f = flushPending; flushPending = null; try { await f(); } catch (e) {} }
    if (!state.me) {
      try { state.me = await api('GET', '/api/me'); } catch (e) { state.me = null; }
    }
    if (!state.me) { if (h !== '#/login') history.replaceState(null, '', '#/login'); return viewLogin(); }
    if (h === '#/login') { history.replaceState(null, '', '#/'); }
    try {
      const m = h.match(/^#\/a\/(\d+)$/);
      if (m) await viewAppraisal(m[1]);
      else if (h === '#/team') await viewTeam();
      else if (h === '#/users') await viewUsers();
      else if (h === '#/how') viewHow();
      else await viewHome();
      window.scrollTo(0, 0);
    } catch (x) { toast(x.message); if (/^#\/a\//.test(h)) { history.replaceState(null, '', '#/'); try { await viewHome(); } catch (e) {} } }
    if (state.me && state.me.mustChange && !document.querySelector('#pw-form')) changePassword(true);
  }
  window.addEventListener('hashchange', route);
  // Lets the page be told the signed-in user changed (used by the demo's "view as" bar)
  window.addEventListener('atsr:session', () => { state.me = null; flushPending = null; route(); });
  window.addEventListener('atsr:flush', (e) => { if (flushPending && e.detail && e.detail.wait) e.detail.wait.push(flushPending()); });
  route();
})();
