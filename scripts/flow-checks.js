/* The blind appraisal flow, checked step by step: who can see and do what at each stage.
   Used by test-flow.js (Hetzner server) and test-cloudflare.js (Cloudflare Worker).
   U holds the user ids: owner, ceo (admin), mgr, emp, peer, other (members). Each is already signed in. */
const assert = require('assert');
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const Rules = require('../public/rules.js');
const rate = (n, skip) => Object.fromEntries(Rules.RATED.filter((q) => q.id !== skip).map((q) => [q.id, { score: n, comment: '' }]));

module.exports = async function checks({ ok, refused, U }) {
    // Team members: one per sign-in account; only someone with no appraisals can be deleted, and only by owner/admin
    const tmp = await ok('owner', 'POST', '/api/staff', { name: 'Temp Person', user_id: U.other });
    await refused(400, 'owner', 'POST', '/api/staff', { name: 'Temp Person again', user_id: U.other });
    await refused(403, 'mgr', 'DELETE', `/api/staff/${tmp.id}`, {});
    await ok('owner', 'DELETE', `/api/staff/${tmp.id}`, {});
    await refused(404, 'owner', 'DELETE', `/api/staff/${tmp.id}`, {});

    // Setup is owner/admin only
    await refused(403, 'mgr', 'GET', '/api/staff');
    await refused(403, 'emp', 'POST', '/api/appraisals', {});
    const staff = await ok('owner', 'POST', '/api/staff', { name: 'Eve Employee', role_title: 'Admin', user_id: U.emp, manager_user_id: U.mgr });
    await refused(400, 'owner', 'POST', '/api/appraisals', { staff_id: staff.id, manager_id: U.emp, reviewer_id: U.ceo }); // cannot manage herself
    await refused(400, 'owner', 'POST', '/api/appraisals', { staff_id: staff.id, manager_id: U.mgr, reviewer_id: U.mgr }); // reviewer must be owner/admin
    const { id } = await ok('owner', 'POST', '/api/appraisals', { staff_id: staff.id, manager_id: U.mgr, reviewer_id: U.ceo, talk_date: '2099-03-31',
      kpis: [{ name: 'Files processed on time', weight: 60 }, { name: 'Invoices checked', weight: 40 }], peer_ids: [U.peer, U.emp, U.mgr] });
    const A = `/api/appraisals/${id}`;

    // Dates default from the talk date
    let v = await ok('owner', 'GET', A);
    assert.strictEqual(v.self_open, '2099-03-01'); assert.strictEqual(v.self_due, '2099-03-17'); assert.strictEqual(v.review_due, '2099-03-28');
    assert.deepStrictEqual(v.peers.map((p) => p.name), ['Pat Peer'], 'employee and manager cannot be peers');
    const [k1, k2] = v.template.kpis.map((k) => k.id);

    // Someone with no part in it sees nothing
    await refused(404, 'other', 'GET', A);
    assert.strictEqual((await ok('other', 'GET', '/api/appraisals')).length, 0);

    // Self-assessment is closed until it opens
    v = await ok('emp', 'GET', A);
    assert.strictEqual(v.can.editSelf, false);
    await refused(403, 'emp', 'PUT', A, { self: {} });
    await ok('owner', 'PUT', A, { dates: { self_open: '2020-01-01' } });

    // Employee: sees only her own self-assessment
    v = await ok('emp', 'GET', A);
    assert.ok(v.can.editSelf && has(v, 'self'));
    for (const k of ['template', 'mgr', 'blind', 'peers', 'review', 'fee', 'log']) assert.ok(!has(v, k), `employee must not get ${k}`);
    // The self-assessment is ratings and written answers only. KPI numbers sent by the employee are dropped.
    const self = { ratings: rate(4), open: { achievements: 'Self went well', goals: 'Self goals' }, kpis: { [k1]: { met: 19, outOf: 20 } }, quality: { passed: 48, assigned: 50 } };
    await ok('emp', 'PUT', A, { self: { ...self, ratings: { ...rate(4, 'learning'), quality: { score: 9, comment: 'x' } } } });
    await refused(400, 'emp', 'POST', `${A}/submit-self`, {}); // two statements still unrated (one missing, one out of range)
    await ok('emp', 'PUT', A, { self });
    v = await ok('emp', 'GET', A);
    assert.ok(!has(v.self, 'kpis') && !has(v.self, 'quality') && v.self.ratings.quality.score === 4, 'employee form holds no KPI numbers');
    await refused(403, 'emp', 'PUT', A, { mgr: {} });
    await refused(403, 'emp', 'PUT', A, { template: { kpis: [] } });
    await refused(403, 'emp', 'PUT', A, { fee: { current: 1 } });
    await refused(403, 'emp', 'POST', `${A}/submit-manager`, {});
    await refused(403, 'emp', 'POST', `${A}/release`, {});

    // Manager: sees only the evaluation he is giving
    v = await ok('mgr', 'GET', A);
    assert.ok(v.can.editMgr && has(v, 'mgr'));
    for (const k of ['self', 'peers', 'review', 'log']) assert.ok(!has(v, k), `manager must not get ${k} before release`);
    assert.ok(!has(v.fee, 'ceoNotes'), 'manager must not get CEO notes');
    const mgr = { kpis: { [k1]: { met: 16, outOf: 20 }, [k2]: { met: 9, outOf: 10 } }, quality: { passed: 45, assigned: 50 }, conditions: { noShows: 0 }, ratings: rate(3), open: { achievements: 'Mgr went well' } };
    await ok('mgr', 'PUT', A, { mgr: { ...mgr, ratings: rate(3, 'teamwork') } });
    await refused(400, 'mgr', 'POST', `${A}/submit-manager`, {}); // one statement unrated
    await ok('mgr', 'PUT', A, { mgr });
    await refused(403, 'mgr', 'PUT', A, { self: {} });
    await refused(403, 'mgr', 'PUT', A, { fee: { current: 1 } });
    await refused(403, 'mgr', 'PUT', A, { dates: { talk_date: '2099-01-01' } });

    // Reviewer: sees a form only once it is submitted
    v = await ok('ceo', 'GET', A);
    assert.ok(!has(v, 'self') && !has(v, 'mgr'), 'reviewer must not see drafts');
    await refused(403, 'ceo', 'POST', `${A}/release`, {});

    // Peer: sees only their own form
    v = await ok('peer', 'GET', A);
    assert.deepStrictEqual(Object.keys(v).sort(), ['can', 'id', 'myPeer', 'peer_due', 'role_title', 'roles', 'staff_name', 'status'].sort());
    await ok('peer', 'PUT', `${A}/peer`, { answers: { strengths: 'Reliable', hack: 'x' } });
    await ok('peer', 'POST', `${A}/peer/submit`, {});
    await refused(403, 'peer', 'PUT', `${A}/peer`, { answers: {} });
    await refused(404, 'emp', 'PUT', `${A}/peer`, { answers: {} });

    // Submit both
    await ok('emp', 'POST', `${A}/submit-self`, {});
    await refused(403, 'emp', 'PUT', A, { self });
    v = await ok('mgr', 'GET', A);
    assert.ok(!has(v, 'self'), 'manager still blind after the self-assessment is submitted');
    await ok('mgr', 'PUT', A, { template: (await ok('mgr', 'GET', A)).template }); // the KPI list is the manager's until they submit
    await ok('mgr', 'POST', `${A}/submit-manager`, {});
    await refused(403, 'mgr', 'PUT', A, { mgr }); // locked until release
    await refused(403, 'mgr', 'PUT', A, { template: { kpis: [] } });
    v = await ok('mgr', 'GET', A);
    assert.ok(!has(v, 'self'), 'manager still blind after submitting');

    // Reviewer compares, sends one back, then releases
    v = await ok('ceo', 'GET', A);
    assert.ok(has(v, 'self') && has(v, 'mgr') && v.peers[0].answers.strengths === 'Reliable' && !has(v.peers[0].answers, 'hack'));
    assert.strictEqual(v.stage, 'review');
    await refused(400, 'ceo', 'POST', `${A}/send-back`, { which: 'mgr' });
    await ok('ceo', 'POST', `${A}/send-back`, { which: 'mgr', reason: 'Quality count is wrong' });
    assert.ok(!has(await ok('ceo', 'GET', A), 'mgr'), 'sent-back evaluation is a draft again');
    await ok('mgr', 'PUT', A, { mgr: { ...mgr, quality: { passed: 46, assigned: 50 } } });
    await ok('mgr', 'POST', `${A}/submit-manager`, {});
    await ok('ceo', 'PUT', A, { review: { notes: 'Talk about the Output gap' }, fee: { current: 30000, ceoNotes: 'private' } });
    await refused(403, 'mgr', 'POST', `${A}/finalise`, {}); // not before release
    await ok('ceo', 'POST', `${A}/release`, {});

    // After release: manager sees the self-assessment, can adjust; the blind version is kept
    v = await ok('mgr', 'GET', A);
    assert.ok(has(v, 'self') && v.self.open.achievements === 'Self went well' && has(v, 'blind') && v.can.editMgr);
    for (const k of ['peers', 'review']) assert.ok(!has(v, k), `manager must never get ${k}`);
    await ok('mgr', 'PUT', A, { mgr: { ...mgr, kpis: { [k1]: { met: 18, outOf: 20 }, [k2]: { met: 9, outOf: 10 } }, quality: { passed: 46, assigned: 50 } } });
    v = await ok('ceo', 'GET', A);
    assert.strictEqual(v.blind.kpis[k1].met, '16'); assert.strictEqual(v.mgr.kpis[k1].met, '18');
    v = await ok('emp', 'GET', A);
    assert.ok(!has(v, 'mgr') && !has(v, 'blind'), 'employee sees nothing of the evaluation before the talk');

    // Final: employee sees the final scorecard, never peers, notes or the blind version
    await ok('mgr', 'POST', `${A}/finalise`, {});
    v = await ok('emp', 'GET', A);
    assert.ok(has(v, 'mgr') && has(v, 'self') && has(v, 'template') && v.fee.current === '30000');
    for (const k of ['blind', 'peers', 'review', 'log']) assert.ok(!has(v, k), `employee must never get ${k}`);
    assert.ok(!has(v.fee, 'ceoNotes'));
    await refused(403, 'mgr', 'PUT', A, { mgr });
    const row = (await ok('emp', 'GET', '/api/appraisals'))[0];
    assert.ok(row.score > 0 && row.outcome);
    // Output (60*90 + 40*90)/100 = 90, Quality 92; Timeliness has no data -> (50*90 + 30*92)/80 = 90.8
    assert.strictEqual(row.score, 90.8);
    await refused(403, 'mgr', 'POST', `${A}/reopen`, { reason: 'x' });
    await ok('ceo', 'POST', `${A}/reopen`, { reason: 'Typo in goals' });
    await refused(409, 'owner', 'DELETE', `/api/staff/${staff.id}`, {}); // has an appraisal: turn off instead

    // The CEO appraising his own direct report: blind until he has submitted his own evaluation
    const s2 = await ok('owner', 'POST', '/api/staff', { name: 'Max Manager', user_id: U.mgr });
    const b = await ok('owner', 'POST', '/api/appraisals', { staff_id: s2.id, manager_id: U.ceo, reviewer_id: U.ceo, talk_date: '2020-06-30', kpis: [{ name: 'Team output', weight: 100 }] });
    const B = `/api/appraisals/${b.id}`;
    const kb = (await ok('owner', 'GET', B)).template.kpis[0].id;
    await ok('mgr', 'PUT', B, { self: { ratings: rate(5) } });
    await ok('mgr', 'POST', `${B}/submit-self`, {});
    v = await ok('ceo', 'GET', B);
    assert.ok(!has(v, 'self') && !v.can.review, 'manager-reviewer is blind before submitting');
    await refused(403, 'ceo', 'PUT', B, { people: { reviewer_id: U.owner } }); // the manager cannot reassign people
    await ok('ceo', 'PUT', B, { mgr: { kpis: { [kb]: { met: 4, outOf: 5 } }, ratings: rate(4) } });
    await ok('ceo', 'POST', `${B}/submit-manager`, {});
    v = await ok('ceo', 'GET', B);
    assert.ok(has(v, 'self') && v.can.release, 'after submitting, the manager-reviewer can review and release');
    // An owner who is the manager but not the reviewer never gets review power
    const s3 = await ok('ceo', 'POST', '/api/staff', { name: 'Pat Peer', user_id: U.peer });
    const c3 = await ok('ceo', 'POST', '/api/appraisals', { staff_id: s3.id, manager_id: U.owner, reviewer_id: U.ceo, talk_date: '2020-06-30', kpis: [{ name: 'X', weight: 100 }] });
    const C = `/api/appraisals/${c3.id}`;
    const kc = (await ok('ceo', 'GET', C)).template.kpis[0].id;
    await ok('peer', 'PUT', C, { self: { ratings: rate(3) } });
    await ok('peer', 'POST', `${C}/submit-self`, {});
    await ok('owner', 'PUT', C, { mgr: { kpis: { [kc]: { met: 1, outOf: 2 } }, ratings: rate(2) } });
    await ok('owner', 'POST', `${C}/submit-manager`, {});
    v = await ok('owner', 'GET', C);
    assert.ok(!has(v, 'self') && !v.can.release && !v.can.review, 'owner acting as manager stays blind until the reviewer releases');
    await refused(403, 'owner', 'POST', `${C}/release`, {});

};
