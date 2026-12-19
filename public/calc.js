/* ATSR appraisal scoring, v2 (agreed with the CEO, Nov 2026). Shared by the browser and the server.
   Since app v3 the same scorecard is filled in twice, by the employee (self-assessment) and by the manager.
   Both use one KPI list (the template), so the two can be compared like for like. See assemble() below.
   Three measured parts, each a % of target met:
     Output 50%      role KPIs: met / out of, weighted
     Quality 30%     QA audit checks passed / checks assigned to them
     Timeliness 20%  time-bound tasks done on time / total, averaged across measures
   A part with no data is left out and the other weights are spread over what remains (Output is required).
   Pass/fail conditions: a conduct breach, or more no-shows than allowed, means not successful.
   Successful = score at or above the pass mark. Fee increase = score x 10%, rounded to one decimal place. */
(function (root) {
  const SETTINGS = { passMark: 70, maxNoShows: 2, weights: { output: 50, quality: 30, timeliness: 20 }, reevalMonths: 3, maxIncrease: 10 };

  const TIMELINESS = [
    'RTO follow-ups sent on cadence (every 5 days for compliant RTOs, every 2 days for the rest)',
    'GHL tasks closed by their due date',
    'Files moved out of a stage within its time limit',
  ];

  function num(v) {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  const round1 = (x) => Math.round(x * 10 + 1e-9) / 10;
  // % met for one row: met / out of, capped at 100. Null when there is no "out of".
  function pct(met, outOf) {
    const m = num(met), t = num(outOf);
    if (t === null || t <= 0 || m === null) return null;
    return Math.max(0, Math.min(100, (m / t) * 100));
  }

  function addMonths(iso, n) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return '';
    const dt = new Date(Date.UTC(y, m - 1 + n, 1));
    const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    dt.setUTCDate(Math.min(d, last));
    return dt.toISOString().slice(0, 10);
  }

  function compute(d, settings) {
    d = d || {};
    const S = Object.assign({}, SETTINGS, settings || {});

    // Output: weighted average of KPI % (a KPI without "out of" is left out)
    let weightTotal = 0, wSum = 0, wPct = 0;
    const kpiPct = (d.kpis || []).map((k) => {
      const w = num(k.weight) || 0;
      const p = pct(k.met, k.outOf);
      weightTotal += w;
      if (p !== null && w > 0) { wSum += w; wPct += w * p; }
      return p;
    });
    const output = wSum ? wPct / wSum : null;

    // Quality: QA checks passed / assigned
    const q = d.quality || {};
    const quality = pct(q.passed, q.assigned);

    // Timeliness: plain average of measures with data
    const tPcts = (d.timeliness || []).map((t) => pct(t.onTime, t.total));
    const tv = tPcts.filter((x) => x !== null);
    const timeliness = tv.length ? tv.reduce((s, x) => s + x, 0) / tv.length : null;

    // Overall: weights spread over the parts that have data. Output is required.
    const parts = [['output', output], ['quality', quality], ['timeliness', timeliness]];
    let score = null, usedWeight = 0;
    const effectiveWeights = {};
    if (output !== null) {
      let acc = 0;
      for (const [k, v] of parts) if (v !== null) { acc += S.weights[k] * v; usedWeight += S.weights[k]; }
      score = round1(acc / usedWeight);
      for (const [k, v] of parts) effectiveWeights[k] = v !== null ? round1((S.weights[k] / usedWeight) * 100) : 0;
    }

    const noShows = num((d.conditions || {}).noShows) || 0;
    const conduct = !!(d.conditions || {}).conductBreach;
    const failedConditions = [];
    if (conduct) failedConditions.push('Conduct breach');
    if (noShows > S.maxNoShows) failedConditions.push(`${noShows} no-shows (more than ${S.maxNoShows})`);

    let outcome = null, successful = false, increase = null;
    if (score !== null) {
      successful = !failedConditions.length && score >= S.passMark;
      outcome = successful ? 'Successful' : 'Re-evaluate in 3 months';
      increase = successful ? Math.min(S.maxIncrease, round1(score / 10)) : 0;
    }
    const currentFee = num((d.fee || {}).current);
    const newFee = currentFee !== null && increase !== null ? Math.round(currentFee * (1 + increase / 100)) : null;

    return {
      kpiPct, tPcts, weightTotal: round1(weightTotal), weightsOk: Math.abs(weightTotal - 100) < 0.01,
      output, quality, timeliness, score, effectiveWeights, partsMissing: parts.filter(([, v]) => v === null).map(([k]) => k),
      failedConditions, successful, outcome, increase, currentFee, newFee, passMark: S.passMark, maxNoShows: S.maxNoShows,
    };
  }

  const reevalDate = (appraisalDate) => addMonths(appraisalDate, SETTINGS.reevalMonths);

  function blank() {
    return {
      v: 2,
      kpis: [0, 1, 2].map(() => ({ name: '', weight: '', target: '', met: '', outOf: '', evidence: '' })),
      quality: { audits: '', passed: '', assigned: '', notes: '' },
      timeliness: TIMELINESS.map((name) => ({ name, onTime: '', total: '', source: '' })),
      conditions: { noShows: '', conductBreach: false, notes: '' },
      summary: { wentWell: '', development: '', goals: '' },
      fee: { current: '', effective: '', ceoNotes: '' },
    };
  }

  // ---------- app v3: one template, two forms (self and manager)
  const uid = () => Math.random().toString(36).slice(2, 9);
  // The KPI list and timeliness measures both forms are filled in against.
  function blankTemplate(kpis) {
    const rows = (kpis || []).filter((k) => k && k.name).map((k) => ({ id: uid(), name: String(k.name), weight: k.weight ?? '' }));
    while (rows.length < 3) rows.push({ id: uid(), name: '', weight: '' });
    return { kpis: rows, timeliness: TIMELINESS.map((name) => ({ id: uid(), name })) };
  }
  // kind: 'self' (employee) or 'mgr' (manager). Numbers are stored by template row id.
  function blankForm(kind) {
    const f = { kpis: {}, quality: { audits: '', passed: '', assigned: '', notes: '' }, timeliness: {},
      summary: { wentWell: '', development: '', goals: '' } };
    if (kind === 'mgr') f.conditions = { noShows: '', conductBreach: false, notes: '' };
    else f.summary.other = '';
    return f;
  }
  // Template + one form (+ fee) -> the v2 scorecard shape compute() understands.
  function assemble(template, form, fee) {
    template = template || { kpis: [], timeliness: [] };
    form = form || {};
    return {
      v: 2,
      kpis: (template.kpis || []).map((k) => Object.assign({ name: k.name, weight: k.weight, met: '', outOf: '', evidence: '' }, (form.kpis || {})[k.id] || {})),
      quality: Object.assign({ audits: '', passed: '', assigned: '', notes: '' }, form.quality || {}),
      timeliness: (template.timeliness || []).map((t) => Object.assign({ name: t.name, onTime: '', total: '', source: '' }, (form.timeliness || {})[t.id] || {})),
      conditions: Object.assign({ noShows: '', conductBreach: false, notes: '' }, form.conditions || {}),
      summary: Object.assign({ wentWell: '', development: '', goals: '' }, form.summary || {}),
      fee: Object.assign({ current: '', effective: '', ceoNotes: '' }, fee || {}),
    };
  }
  const score = (template, form, fee, settings) => compute(assemble(template, form, fee), settings);

  const api = { SETTINGS, TIMELINESS, compute, blank, pct, reevalDate, addMonths, round1, uid, blankTemplate, blankForm, assemble, score };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Calc = api;
})(typeof window !== 'undefined' ? window : globalThis);
