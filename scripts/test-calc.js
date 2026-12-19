/* Scoring checks for the v2 model. Run: npm test */
const assert = require('assert');
const C = require('../public/calc.js');
const eq = (a, b, m) => assert.strictEqual(a, b, `${m}: ${a} !== ${b}`);
const close = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-9, `${m}: ${a} != ${b}`);

// Worked example from the proposal: Output 88, Quality 92, Timeliness 80 -> 87.6% -> 8.8%
let d = C.blank();
d.kpis = [{ name: 'A', weight: 100, met: 88, outOf: 100 }];
d.quality = { passed: 92, assigned: 100 };
d.timeliness = [{ name: 'T', onTime: 80, total: 100 }];
d.fee = { current: 30000 };
let r = C.compute(d);
close(r.output, 88, 'output'); eq(r.score, 87.6, 'score'); eq(r.increase, 8.8, 'increase'); eq(r.outcome, 'Successful', 'outcome');
eq(r.newFee, 32640, 'new fee');

// Weighted KPIs, capped at 100, unrated KPI ignored
d.kpis = [{ name: 'A', weight: 40, met: 18, outOf: 20 }, { name: 'B', weight: 30, met: 12, outOf: 12 }, { name: 'C', weight: 30, met: 9, outOf: 12 }, { name: 'D', weight: '', met: 5, outOf: 4 }];
r = C.compute(d);
close(r.output, (40 * 90 + 30 * 100 + 30 * 75) / 100, 'weighted output'); eq(r.kpiPct[3], 100, 'cap at 100');

// Missing parts are reweighted: only Output and Quality -> 50/80 and 30/80
d.timeliness = [{ name: 'T', onTime: '', total: '' }];
r = C.compute(d);
eq(r.effectiveWeights.output, 62.5, 'reweight output'); eq(r.effectiveWeights.timeliness, 0, 'no timeliness');
close(r.score, C.round1((50 * r.output + 30 * 92) / 80), 'reweighted score');

// No Output data -> no score
const e = C.blank(); e.quality = { passed: 9, assigned: 10 };
eq(C.compute(e).score, null, 'output required');

// Below pass mark -> re-evaluate, 0%
d.kpis = [{ name: 'A', weight: 100, met: 60, outOf: 100 }]; d.quality = { passed: 70, assigned: 100 }; d.timeliness = [{ onTime: 70, total: 100 }];
r = C.compute(d); eq(r.score, 65, 'low score'); eq(r.outcome, 'Re-evaluate in 3 months', 'below pass'); eq(r.increase, 0, 'no increase'); eq(r.newFee, 30000, 'fee unchanged');

// Exactly 70 passes
d.kpis[0].met = 70; r = C.compute(d); eq(r.score, 70, 'pass score'); eq(r.successful, true, 'pass at 70'); eq(r.increase, 7, '7%');

// Conditions
d.kpis[0].met = 95; d.quality.passed = 95; d.timeliness[0].onTime = 95;
d.conditions = { noShows: 2 }; eq(C.compute(d).successful, true, '2 no-shows allowed');
d.conditions = { noShows: 3 }; r = C.compute(d); eq(r.successful, false, '3 no-shows fail'); eq(r.increase, 0, 'fail -> 0%');
d.conditions = { noShows: 0, conductBreach: true }; eq(C.compute(d).successful, false, 'conduct fails');

// 100% gives 10%
d.conditions = {}; d.kpis[0].met = 100; d.quality.passed = 100; d.timeliness[0].onTime = 100;
eq(C.compute(d).increase, 10, 'max 10%');

// Re-evaluation date
eq(C.reevalDate('2026-11-30'), '2027-02-28', 'end of month'); eq(C.reevalDate('2026-11-05'), '2027-02-05', '3 months');
console.log('All scoring checks passed');
