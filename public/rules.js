/* ATSR appraisal: who can see and do what, at each stage. Shared by the browser and the server.
   The server is the one that enforces these rules; the browser only uses them to draw the right screen.

   People on one appraisal
     Employee   the person being appraised. Sees only their own self-assessment, until the appraisal is final.
     Manager    their direct manager. Sees only the evaluation they are giving, until the reviewer releases
                the self-assessment to them.
     Reviewer   an owner or admin (the CEO). Sees each form once it is submitted, compares them, speaks with
                the manager, then releases the self-assessment to the manager before the appraisal talk.
     Peer       optional. Answers a few written questions. Only the reviewer reads them. Not scored.

   Status
     open       forms are being filled in and reviewed (shown as "Collecting", then "In review")
     released   the reviewer has released the self-assessment to the manager ("Ready for talk")
     final      the appraisal talk is done and the manager's evaluation is locked as the final score */
(function (root) {
  const PEER_QUESTIONS = [
    { id: 'strengths', label: 'What does {name} do well that helps you or the team?', hint: 'One or two specific examples' },
    { id: 'improve', label: 'What is one thing {name} could do differently that would help the team?', hint: '' },
    { id: 'together', label: 'How does {name} communicate and follow through on shared work?', hint: 'Give an example if you can' },
    { id: 'other', label: 'Anything else the reviewer should know?', hint: 'Optional' },
  ];
  // Days before the appraisal talk. All dates can be changed per appraisal.
  const DEFAULT_OFFSETS = { self_open: -30, self_due: -14, peer_due: -14, manager_due: -14, review_due: -3 };
  const DATE_FIELDS = ['talk_date', 'self_open', 'self_due', 'peer_due', 'manager_due', 'review_due'];

  function addDays(iso, n) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return '';
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }
  function defaultDates(talk) {
    const out = {};
    for (const k of Object.keys(DEFAULT_OFFSETS)) out[k] = addDays(talk, DEFAULT_OFFSETS[k]);
    return out;
  }

  const isAdminAccess = (u) => !!u && (u.access === 'owner' || u.access === 'admin');

  // The roles one signed-in user holds on one appraisal.
  function roles(user, rec, peers) {
    const employee = !!rec.employee_user_id && rec.employee_user_id === user.id;
    const manager = !employee && rec.manager_id === user.id;
    const admin = isAdminAccess(user) && !employee; // can set dates and the fee
    const mgrDone = rec.manager_status === 'submitted' || rec.status !== 'open';
    // Review power: an owner or admin who is not the manager on this appraisal. If the named reviewer is also
    // the manager (the CEO appraising a direct report), they get it only after submitting their own evaluation.
    const review = admin && (!manager || (rec.reviewer_id === user.id && mgrDone));
    const peer = !employee && !manager && (peers || []).some((p) => p.user_id === user.id);
    return { employee, manager, admin, review, peer };
  }

  function stage(rec) {
    if (rec.status === 'final') return 'final';
    if (rec.status === 'released') return 'released';
    return rec.manager_status === 'submitted' ? 'review' : 'collecting';
  }
  const STAGES = [['collecting', 'Collecting'], ['review', 'In review'], ['released', 'Ready for talk'], ['final', 'Final']];
  const stageLabel = (s) => (STAGES.find((x) => x[0] === s) || ['', s])[1];

  function can(user, rec, peers, today) {
    const r = roles(user, rec, peers);
    const open = rec.status === 'open', released = rec.status === 'released', final = rec.status === 'final';
    const selfIn = rec.self_status === 'submitted', mgrIn = rec.manager_status === 'submitted';
    const involved = r.employee || r.manager || r.admin || r.peer;
    const editSelf = r.employee && !final && !selfIn && (!rec.self_open || !today || today >= rec.self_open);
    return Object.assign({}, r, {
      involved,
      seeTemplate: r.employee || r.manager || r.admin,
      seeSelf: r.employee || (selfIn && (r.review || (r.manager && !open))),
      seeMgr: r.manager || (r.review && mgrIn) || (r.employee && final),
      seeBlind: !!rec.blind && (r.review || r.manager),
      seePeerAnswers: r.review,
      seePeerNames: r.admin,
      seeReview: r.review,
      seeFee: r.admin || r.manager || (r.employee && final),
      seeLog: r.admin,
      editTemplate: (r.admin || r.manager) && open && !selfIn && !mgrIn,
      editSelf,
      editMgr: r.manager && ((open && !mgrIn) || released),
      editFee: r.admin && !final,
      editDates: r.admin && !final,
      editPeople: r.admin && !r.manager && !final,
      editReview: r.review && !final,
      submitSelf: editSelf,
      submitMgr: r.manager && open && !mgrIn,
      sendBackSelf: r.review && open && selfIn,
      sendBackMgr: r.review && open && mgrIn,
      release: r.review && open && mgrIn,
      finalise: (r.manager || r.review) && released,
      reopen: r.review && final,
      remove: r.admin && !r.manager,
    });
  }

  // What is waiting on this user, for the home page.
  function tasks(user, rec, peers, today) {
    const c = can(user, rec, peers, today);
    const out = [];
    const t = (kind, label, due) => out.push({ kind, label, due: due || '', overdue: !!(due && today && today > due) });
    if (c.employee && rec.status !== 'final' && rec.self_status !== 'submitted') {
      if (c.editSelf) t('self', 'Complete your self-assessment', rec.self_due);
      else out.push({ kind: 'self-wait', label: 'Your self-assessment opens', due: rec.self_open, overdue: false });
    }
    if (c.submitMgr) t('mgr', `Evaluate ${rec.staff_name}`, rec.manager_due);
    if (c.manager && rec.status === 'released') t('talk', `Hold the appraisal talk with ${rec.staff_name}, then finalise`, rec.talk_date);
    if (c.release) t('review', `Review ${rec.staff_name}, speak with ${rec.manager_name || 'the manager'}, then release`, rec.review_due);
    const mine = (peers || []).find((p) => p.user_id === user.id);
    if (c.peer && mine && mine.status !== 'submitted' && rec.status !== 'final') t('peer', `Peer feedback for ${rec.staff_name}`, rec.peer_due);
    return out;
  }

  const myRoleNames = (c) => [c.employee && 'You', c.manager && 'Manager', c.review && 'Reviewer', !c.review && c.admin && !c.manager && 'Admin', c.peer && 'Peer'].filter(Boolean);

  // One row of the appraisals list, or null if the user has no part in it.
  function listRow(user, rec, peers, today) {
    const c = can(user, rec, peers, today);
    if (!c.involved) return null;
    const peerOnly = c.peer && !c.admin;
    const row = {
      id: rec.id, staff_id: rec.staff_id, staff_name: rec.staff_name, role_title: rec.role_title,
      period_start: rec.period_start, period_end: rec.period_end, talk_date: rec.talk_date,
      roles: myRoleNames(c), tasks: tasks(user, rec, peers, today), peerOnly,
    };
    if (peerOnly) { row.peer_due = rec.peer_due; return row; }
    Object.assign(row, {
      status: rec.status, stage: stage(rec), self_status: rec.self_status, manager_status: rec.manager_status,
      self_due: rec.self_due, manager_due: rec.manager_due, review_due: rec.review_due, manager_name: rec.manager_name,
    });
    if (c.seePeerNames) { row.peers_total = (peers || []).length; row.peers_done = (peers || []).filter((p) => p.status === 'submitted').length; }
    if (c.seeMgr) { row.score = rec.score; row.outcome = rec.outcome; }
    return row;
  }

  // Everything one user is allowed to receive about one appraisal. Anything not listed here never leaves the server.
  function view(user, rec, peers, log, today) {
    const c = can(user, rec, peers, today);
    if (!c.involved) return null;
    const mine = (peers || []).find((p) => p.user_id === user.id);
    const base = { id: rec.id, staff_name: rec.staff_name, role_title: rec.role_title, peer_due: rec.peer_due, status: rec.status, can: c, roles: myRoleNames(c) };
    if (mine) base.myPeer = { status: mine.status, submitted_at: mine.submitted_at, answers: mine.answers || {} };
    if (c.peer && !c.admin) return base; // a peer sees their own form and nothing else
    const v = Object.assign(base, {
      staff_id: rec.staff_id, start_date: rec.start_date, period_start: rec.period_start, period_end: rec.period_end,
      talk_date: rec.talk_date, self_open: rec.self_open, self_due: rec.self_due, manager_due: rec.manager_due, review_due: rec.review_due,
      stage: stage(rec), self_status: rec.self_status, self_submitted_at: rec.self_submitted_at,
      manager_status: rec.manager_status, manager_submitted_at: rec.manager_submitted_at, released_at: rec.released_at,
      manager_id: rec.manager_id, manager_name: rec.manager_name, reviewer_id: rec.reviewer_id, reviewer_name: rec.reviewer_name,
      has_login: !!rec.employee_user_id, tasks: tasks(user, rec, peers, today),
    });
    if (c.seeTemplate) v.template = rec.template;
    if (c.seeSelf) v.self = rec.self;
    if (c.seeMgr) v.mgr = rec.mgr;
    if (c.seeBlind) v.blind = rec.blind;
    if (c.seeReview) v.review = rec.review || { notes: '' };
    // CEO notes on the fee are for owners and admins only
    if (c.seeFee) v.fee = c.admin ? rec.fee : { current: (rec.fee || {}).current, effective: (rec.fee || {}).effective };
    if (c.seePeerNames) {
      v.employee_user_id = rec.employee_user_id || null;
      v.peers = (peers || []).map((p) => {
        const o = { user_id: p.user_id, name: p.name, status: p.status, submitted_at: p.submitted_at };
        if (c.seePeerAnswers && p.status === 'submitted') o.answers = p.answers || {};
        return o;
      });
    }
    if (c.seeLog) v.log = log || [];
    return v;
  }

  const api = { PEER_QUESTIONS, DEFAULT_OFFSETS, DATE_FIELDS, STAGES, addDays, defaultDates, isAdminAccess, roles, stage, stageLabel, can, tasks, listRow, view };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Rules = api;
})(typeof window !== 'undefined' ? window : globalThis);
