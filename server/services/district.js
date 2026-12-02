'use strict';
/**
 * District officer analytics. AGGREGATE ONLY.
 *
 * Nothing returned from here contains a name, phone, health ID, patient id or any per-person row. Every figure is a count or a rate over a
 * village or the district. To stop a small number from pointing at one person:
 *   - a count of 1 to (K-1) people is hidden (K = 5, or DISTRICT_MIN_CELL). Zero is shown, it identifies no one.
 *   - if exactly one cell of a column is hidden, the smallest remaining cell is hidden too, so the district total cannot be subtracted to
 *     recover it (complementary suppression).
 *   - a rate is hidden when its numerator or denominator is hidden.
 *   - a medicine that fewer than K people take is not named.
 * Hidden cells come back as null. This lowers the chance of identifying someone; it is not a mathematical guarantee (someone who already
 * knows most of a village could still guess), so the officer role and every call to these routes are audit-logged.
 * Only real people are counted by default. The built-in demo people are marked sample and appear only when asked for.
 */
const { VILLAGES, haversineKm, nearestHospitals } = require('./geo');
const fu = require('./followup');
const mch = require('./mch');
const outbreak = require('./outbreak');
const { parse } = require('../db');

const DAY = 864e5;
const K = () => { const n = Number(process.env.DISTRICT_MIN_CELL); return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 5; };
const hide = (n, k = K()) => (typeof n === 'number' && n > 0 && n < k ? null : n);
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const HI = ['high', 'urgent'];

/** Hide small cells in rows[*][key] for each key in counts; fix up the rates (rate -> [numerator key, denominator key]). Mutates and returns rows. */
function protect(rows, counts, rates = {}, k = K()) {
  const hid = rows.map(() => new Set());
  for (const key of counts) {
    const idx = rows.map((_, i) => i).filter((i) => rows[i][key] > 0 && rows[i][key] < k);
    if (idx.length === 1) {
      const next = rows.map((_, i) => i).filter((i) => i !== idx[0] && rows[i][key] > 0).sort((a, b) => rows[a][key] - rows[b][key])[0];
      if (next !== undefined) idx.push(next);
    }
    idx.forEach((i) => hid[i].add(key));
  }
  rows.forEach((r, i) => {
    for (const [rk, [num, den]] of Object.entries(rates)) if (hid[i].has(num) || hid[i].has(den)) r[rk] = null;
    for (const key of hid[i]) r[key] = null;
  });
  return rows;
}
/** District totals, exact, then hidden if small. `rows` must be the exact (unprotected) rows. */
function totals(rows, counts, rates = {}, k = K()) {
  const t = {};
  for (const key of counts) t[key] = rows.reduce((s, r) => s + (r[key] || 0), 0);
  const out = { ...t };
  for (const [rk, [num, den]] of Object.entries(rates)) out[rk] = pct(t[num], t[den]);
  for (const [rk, [num, den]] of Object.entries(rates)) if (hide(t[num], k) === null || hide(t[den], k) === null) out[rk] = null;
  for (const key of counts) out[key] = hide(t[key], k);
  return out;
}

/* ---------------- who is counted ---------------- */

function context(db, { sample = false, now = Date.now() } = {}) {
  const patients = db.prepare(`SELECT * FROM patients${sample ? '' : ' WHERE sample=0'}`).all();
  const ids = new Set(patients.map((p) => p.id));
  const latest = new Map();
  for (const s of db.prepare('SELECT s.patient_id, s.level, s.at, s.input, s.result FROM screenings s WHERE s.at=(SELECT MAX(at) FROM screenings WHERE patient_id=s.patient_id)').all()) {
    if (ids.has(s.patient_id)) latest.set(s.patient_id, { level: s.level, at: s.at, input: parse(s.input, {}), result: parse(s.result, {}) });
  }
  const follow = new Map(fu.compute(db, patients, now).map((x) => [x.patient_id, { status: x.status, level: x.level, never: x.never }]));
  const villages = [...new Set([...Object.keys(VILLAGES), ...patients.map((p) => p.village)])].sort();
  const byVillage = new Map(villages.map((v) => [v, patients.filter((p) => p.village === v)]));
  return { db, now, sample, patients, ids, latest, follow, villages, byVillage };
}

/* ---------------- village health conditions ---------------- */

const HEALTH_COUNTS = ['registered', 'screened', 'never_screened', 'risk_normal', 'risk_moderate', 'risk_high', 'risk_urgent', 'high_or_urgent', 'bp_measured', 'bp_high', 'glu_measured', 'glu_high', 'bmi_measured', 'obese', 'tobacco', 'overdue', 'overdue_high'];
const HEALTH_RATES = { coverage_pct: ['screened', 'registered'], high_pct: ['high_or_urgent', 'screened'], bp_high_pct: ['bp_high', 'bp_measured'], glu_high_pct: ['glu_high', 'glu_measured'], obese_pct: ['obese', 'bmi_measured'], overdue_high_pct: ['overdue_high', 'registered'] };

function rawHealth(ctx) {
  return ctx.villages.map((v) => {
    const r = Object.fromEntries(HEALTH_COUNTS.map((k) => [k, 0])); r.village = v;
    for (const p of ctx.byVillage.get(v)) {
      r.registered++;
      const s = ctx.latest.get(p.id), f = ctx.follow.get(p.id);
      if (!s) r.never_screened++;
      else {
        r.screened++; r[`risk_${s.level}`]++;
        if (HI.includes(s.level)) r.high_or_urgent++;
        if (s.input.sys > 0) { r.bp_measured++; if (HI.includes(s.result.bpLv)) r.bp_high++; }
        if (s.input.glu > 0) { r.glu_measured++; if (HI.includes(s.result.gLv)) r.glu_high++; }
        if (s.result.bmi) { r.bmi_measured++; if (s.result.bmi >= 25) r.obese++; }
        if (s.result.tob) r.tobacco++;
      }
      if (f && f.status === 'overdue') { r.overdue++; if (HI.includes(f.level)) r.overdue_high++; }
    }
    for (const [rk, [n, d]] of Object.entries(HEALTH_RATES)) r[rk] = pct(r[n], r[d]);
    return r;
  });
}
function villageHealth(ctx) {
  const raw = rawHealth(ctx), district = totals(raw, HEALTH_COUNTS, HEALTH_RATES);
  return { villages: protect(raw.map((r) => ({ ...r })), HEALTH_COUNTS, HEALTH_RATES), district };
}

/* ---------------- disease outbreak trends ---------------- */

const WEEKS = 12;
function outbreakTrends(db, now = Date.now()) {
  const st = outbreak.stats(db, now), cases = db.prepare('SELECT at,village,symptoms,days FROM fever_cases WHERE at>=?').all(now - WEEKS * 7 * DAY);
  const labels = Array.from({ length: WEEKS }, (_, i) => new Date(now - (WEEKS - 1 - i) * 7 * DAY).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));   // the day each 7-day block ends
  const wk = (t) => { const i = WEEKS - 1 - Math.floor((now - t) / (7 * DAY)); return i >= 0 && i < WEEKS ? i : -1; };
  const keys = Array.from({ length: WEEKS }, (_, i) => `w${i}`);
  const rows = st.map((s) => {
    const r = { village: s.village }; keys.forEach((k) => { r[k] = 0; });
    for (const c of cases) if (c.village === s.village) { const i = wk(c.at); if (i >= 0) r[`w${i}`]++; }
    r.total12 = keys.reduce((a, k) => a + r[k], 0);
    const last = r[`w${WEEKS - 1}`], prior = r[`w${WEEKS - 2}`];
    r.trend = last >= 3 && last >= prior * 1.5 ? 'rising' : prior >= 3 && last <= prior * 0.5 ? 'falling' : 'steady';
    r.status = s.level; r.times_normal = s.level === 'normal' ? null : s.ratio;
    return r;
  });
  const district = totals(rows, [...keys, 'total12']);
  const exactTrend = (() => { const last = rows.reduce((a, r) => a + r[`w${WEEKS - 1}`], 0), prior = rows.reduce((a, r) => a + r[`w${WEEKS - 2}`], 0); return last >= 5 && last >= prior * 1.5 ? 'rising' : prior >= 5 && last <= prior * 0.5 ? 'falling' : 'steady'; })();
  protect(rows, [...keys, 'total12']);
  const sym = {}; let long = 0, recent = 0;
  for (const c of cases) if (c.at >= now - 14 * DAY) { recent++; if (c.days >= 5) long++; const s = parse(c.symptoms, {}); for (const k of Object.keys(outbreak.SYMPTOMS)) if (s[k]) sym[k] = (sym[k] || 0) + 1; }
  const symptoms = Object.entries(sym).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ symptom: k, label: outbreak.SYMPTOMS[k], n: hide(n) }));
  return { weeks: labels, villages: rows, district, district_trend: exactTrend, symptoms_14d: symptoms, cases_14d: hide(recent), fever_5_days_or_more_14d: hide(long),
    alert_villages: st.filter((s) => s.level === 'alert').map((s) => s.village), watch_villages: st.filter((s) => s.level === 'watch').map((s) => s.village),
    rule: outbreak.thresholds(), note: 'Counts come from fever cases reported by health workers, so quiet weeks can also mean fewer reports. This is an early-warning signal, not a diagnosis.' };
}

/* ---------------- maternal and child health ---------------- */

const MCH_COUNTS = ['active', 'high_risk', 'anaemic', 'missed_anc', 'no_visit', 'anc_ever', 'early_anc', 'delivered_12m', 'children_u5', 'imm_eligible', 'imm_full', 'vacc_overdue'];
const MCH_RATES = { anaemia_pct: ['anaemic', 'active'], early_anc_pct: ['early_anc', 'anc_ever'], imm_pct: ['imm_full', 'imm_eligible'], high_risk_pct: ['high_risk', 'active'] };
const FULL = ['BCG', 'OPV3', 'PENTA3', 'MR1'];
const SHOW_VAX = ['BCG', 'PENTA3', 'MR1', 'MR2'];

function computeMch(ctx) {
  const { db, now } = ctx, byId = new Map(ctx.patients.map((p) => [p.id, p]));
  const rows = new Map(ctx.villages.map((v) => [v, Object.assign({ village: v }, ...MCH_COUNTS.map((k) => ({ [k]: 0 })))]));
  const hrPreg = new Set(), vax = Object.fromEntries(SHOW_VAX.map((k) => [k, { eligible: 0, given: 0 }]));
  const visits = new Map();
  for (const v of db.prepare('SELECT * FROM anc_visits ORDER BY at').all()) { if (!visits.has(v.pregnancy_id)) visits.set(v.pregnancy_id, []); visits.get(v.pregnancy_id).push(v); }
  for (const g of db.prepare('SELECT * FROM pregnancies').all()) {
    const p = byId.get(g.patient_id); if (!p) continue;
    const row = rows.get(p.village), vs = visits.get(g.id) || [];
    if (g.created_at >= now - 365 * DAY && vs.length) { row.anc_ever++; if (vs[0].week <= 12) row.early_anc++; }
    if (g.status === 'delivered' && g.ended_at >= now - 365 * DAY) row.delivered_12m++;
    if (g.status !== 'active') continue;
    row.active++;
    const last = vs[vs.length - 1];
    const risk = mch.pregnancyRisk({ age: p.age, visit: last ? { danger: parse(last.danger, []), bpSys: last.bp_sys, bpDia: last.bp_dia, hb: last.hb } : null });
    if (HI.includes(risk.level)) { row.high_risk++; hrPreg.add(p.id); }
    if (last && last.hb != null && last.hb < 11) row.anaemic++;
    if (mch.ancStatus(g, vs.map((v) => ({ id: v.id, week: v.week })), now).some((w) => w.status === 'missed')) row.missed_anc++;
    if (!vs.length && mch.gestWeeks(g.lmp, now) > 12) row.no_visit++;
  }
  const given = new Map();
  for (const cv of db.prepare('SELECT child_id, vaccine, given_at FROM child_vaccines').all()) { if (!given.has(cv.child_id)) given.set(cv.child_id, []); given.get(cv.child_id).push(cv); }
  const overdueGuardians = new Set();
  for (const c of db.prepare('SELECT * FROM children').all()) {
    const p = byId.get(c.guardian_id); if (!p) continue;
    const row = rows.get(p.village), gv = given.get(c.id) || [], sched = mch.vaccineSchedule(c.dob, gv, now), have = new Set(gv.map((x) => x.vaccine));
    if (now - c.dob < 5 * 365 * DAY) row.children_u5++;
    if (now - c.dob >= 365 * DAY) { row.imm_eligible++; if (FULL.every((k) => have.has(k))) row.imm_full++; }
    if (sched.some((s) => s.status === 'overdue')) { row.vacc_overdue++; overdueGuardians.add(p.id); }
    for (const s of sched) if (vax[s.vaccine] && (s.status === 'given' || s.status === 'overdue')) { vax[s.vaccine].eligible++; if (s.status === 'given') vax[s.vaccine].given++; }
  }
  const list = [...rows.values()];
  for (const r of list) for (const [rk, [n, d]] of Object.entries(MCH_RATES)) r[rk] = pct(r[n], r[d]);
  return { rows: list, hrPreg, overdueGuardians, vax };
}
function maternalChild(ctx) {
  const m = computeMch(ctx), district = totals(m.rows, MCH_COUNTS, MCH_RATES);
  const vaccines = SHOW_VAX.map((k) => { const v = m.vax[k], lab = mch.VACCINES.find((x) => x.k === k); const e = hide(v.eligible), g = hide(v.given); return { vaccine: k, label: lab.label, when: lab.when, eligible: e, given: g, pct: e === null || g === null ? null : pct(v.given, v.eligible) }; });
  return { villages: protect(m.rows.map((r) => ({ ...r })), MCH_COUNTS, MCH_RATES), district, vaccines,
    notes: ['Fully immunised = BCG, OPV 3, Pentavalent 3 and Measles-Rubella 1 given, among children aged 12 months or more.', 'Early antenatal registration = first visit by week 12, among pregnancies registered in the last 12 months that have a visit.', 'Counts come from visits recorded by ASHA workers. A visit that was not recorded counts as missed.'] };
}

/* ---------------- high-risk population ---------------- */

const RISK_COUNTS = ['registered', 'high_or_urgent', 'overdue_high', 'high_risk_pregnancy', 'children_overdue', 'older_unscreened', 'priority_people'];
const BANDS = [['under 30', 0, 29], ['30 to 44', 30, 44], ['45 to 59', 45, 59], ['60 and over', 60, 200]];
function highRisk(ctx) {
  const m = computeMch(ctx), mrow = new Map(m.rows.map((r) => [r.village, r]));
  const rows = ctx.villages.map((v) => {
    const r = Object.fromEntries(RISK_COUNTS.map((k) => [k, 0])); r.village = v;
    const prio = new Set();
    for (const p of ctx.byVillage.get(v)) {
      r.registered++;
      const s = ctx.latest.get(p.id), f = ctx.follow.get(p.id);
      if (s && HI.includes(s.level)) { r.high_or_urgent++; prio.add(p.id); if (f && f.status === 'overdue') r.overdue_high++; }
      if (!s && p.age >= 60) { r.older_unscreened++; prio.add(p.id); }
      if (m.hrPreg.has(p.id)) prio.add(p.id);
    }
    r.high_risk_pregnancy = mrow.get(v).high_risk; r.children_overdue = mrow.get(v).vacc_overdue; r.priority_people = prio.size;
    r.priority_per_100 = pct(r.priority_people, r.registered);
    return r;
  });
  const rates = { priority_per_100: ['priority_people', 'registered'] };
  const district = totals(rows, RISK_COUNTS, rates);
  const age = BANDS.map(([label, a, b]) => { const o = { band: label, M: 0, F: 0 }; for (const p of ctx.patients) { const s = ctx.latest.get(p.id); if (s && HI.includes(s.level) && p.age >= a && p.age <= b) o[p.sex]++; } return o; });
  const ageTotal = { M: age.reduce((s, x) => s + x.M, 0), F: age.reduce((s, x) => s + x.F, 0) };
  protect(age, ['M', 'F']);
  return { villages: protect(rows.map((r) => ({ ...r })), RISK_COUNTS, rates), district, age_sex_high_or_urgent: age, age_sex_total: { M: hide(ageTotal.M), F: hide(ageTotal.F) },
    note: 'These are counts of people, never lists. The named, village-scoped worklist is in each ASHA worker\'s own app.' };
}

/* ---------------- medicine availability ---------------- */

const ESSENTIAL = [
  { key: 'paracetamol', label: 'Paracetamol 500 mg', unit: 'tablets' }, { key: 'ors', label: 'ORS', unit: 'sachets' }, { key: 'zinc', label: 'Zinc 20 mg', unit: 'tablets' },
  { key: 'metformin', label: 'Metformin 500 mg', unit: 'tablets' }, { key: 'amlodipine', label: 'Amlodipine 5 mg', unit: 'tablets' }, { key: 'atorvastatin', label: 'Atorvastatin 10 mg', unit: 'tablets' },
  { key: 'insulin', label: 'Human insulin', unit: 'vials' }, { key: 'ifa', label: 'Iron and folic acid', unit: 'tablets' }, { key: 'amoxicillin', label: 'Amoxicillin 500 mg', unit: 'capsules' },
  { key: 'salbutamol', label: 'Salbutamol inhaler', unit: 'inhalers' }, { key: 'oxytocin', label: 'Oxytocin injection', unit: 'ampoules' }, { key: 'mgso4', label: 'Magnesium sulphate injection', unit: 'ampoules' }
];
const MED = Object.fromEntries(ESSENTIAL.map((m) => [m.key, m]));
const STOCK_FRESH_MS = 7 * DAY, LOW_DAYS = 7;
/** out: none left. low: under 7 days at the reported daily use. unknown: nobody updated it for 7 days, so do not trust it. */
function medStatus(quantity, dailyUse, updatedAt, now = Date.now()) {
  if (now - updatedAt > STOCK_FRESH_MS) return { status: 'unknown', days_left: null };
  if (quantity <= 0) return { status: 'out', days_left: 0 };
  const days = dailyUse > 0 ? Math.floor(quantity / dailyUse) : null;
  return { status: days !== null && days < LOW_DAYS ? 'low' : 'ok', days_left: days };
}
function facilityStock(db, now = Date.now()) {
  const stock = db.prepare('SELECT * FROM medicine_stock').all();
  const hospitals = db.prepare('SELECT id,name,kind FROM hospitals ORDER BY name').all().map((h) => {
    const mine = new Map(stock.filter((s) => s.hospital_id === h.id).map((s) => [s.med, s]));
    const items = ESSENTIAL.map((m) => { const s = mine.get(m.key); return s ? { key: m.key, label: m.label, unit: m.unit, quantity: s.quantity, daily_use: s.daily_use, updated_at: s.updated_at, source: s.source, ...medStatus(s.quantity, s.daily_use, s.updated_at, now) } : { key: m.key, label: m.label, unit: m.unit, quantity: null, daily_use: null, updated_at: null, source: null, status: 'not_reported', days_left: null }; });
    const count = (st) => items.filter((i) => i.status === st).length;
    return { id: h.id, name: h.name, kind: h.kind, items, summary: { out: count('out'), low: count('low'), ok: count('ok'), unknown: count('unknown'), not_reported: count('not_reported') }, last_update: Math.max(0, ...items.map((i) => i.updated_at || 0)) || null };
  });
  return { hospitals, essential: ESSENTIAL, low_days: LOW_DAYS, fresh_days: STOCK_FRESH_MS / DAY,
    note: 'Facility stock is what each hospital last reported (staff or its own system). Entries older than 7 days are shown as unknown. The essential list is indicative, not the state formulary.' };
}
function setStock(db, hospitalId, items, userId, source, now = Date.now()) {
  const up = db.prepare('INSERT INTO medicine_stock(hospital_id,med,quantity,daily_use,updated_at,updated_by,source) VALUES(?,?,?,?,?,?,?) ON CONFLICT(hospital_id,med) DO UPDATE SET quantity=excluded.quantity, daily_use=COALESCE(excluded.daily_use, medicine_stock.daily_use), updated_at=excluded.updated_at, updated_by=excluded.updated_by, source=excluded.source');
  db.transaction(() => { for (const [k, v] of Object.entries(items)) up.run(hospitalId, k, v.quantity, v.daily_use ?? null, now, userId || null, source); })();
  return Object.keys(items).length;
}

/** What people have at home, from the medicine lists people keep in the app. Not pharmacy stock. */
function householdSupply(ctx) {
  const rows = ctx.db.prepare('SELECT m.patient_id, m.name, m.times, m.per_dose, m.stock FROM medicines m WHERE m.active=1').all().filter((m) => ctx.ids.has(m.patient_id));
  const village = new Map(ctx.patients.map((p) => [p.id, p.village]));
  const per = new Map(ctx.villages.map((v) => [v, { village: v, on_medicines: new Set(), low_supply: new Set() }]));
  const byName = new Map();
  for (const m of rows) {
    const v = per.get(village.get(m.patient_id)); v.on_medicines.add(m.patient_id);
    const perDay = parse(m.times, []).length * m.per_dose, days = perDay > 0 ? Math.floor(m.stock / perDay) : null;
    if (days !== null && days <= 7) v.low_supply.add(m.patient_id);
    const name = String(m.name).toLowerCase().replace(/\s+/g, ' ').trim();
    if (!byName.has(name)) byName.set(name, new Set()); byName.get(name).add(m.patient_id);
  }
  const list = [...per.values()].map((v) => ({ village: v.village, on_medicines: v.on_medicines.size, low_supply: v.low_supply.size }));
  const counts = ['on_medicines', 'low_supply'], rates = { low_supply_pct: ['low_supply', 'on_medicines'] };
  list.forEach((r) => { r.low_supply_pct = pct(r.low_supply, r.on_medicines); });
  const district = totals(list, counts, rates);
  const top = [...byName.entries()].map(([name, set]) => ({ name, people: set.size })).filter((x) => x.people >= K()).sort((a, b) => b.people - a.people).slice(0, 12);
  return { villages: protect(list, counts, rates), district, most_used: top, medicines_with_too_few_people_hidden: byName.size - top.length,
    note: `Days of tablets at home is what people typed into the app, not what any pharmacy holds. "Low" means 7 days or fewer. A medicine taken by fewer than ${K()} people is not named.` };
}
function medicines(ctx) { const h = householdSupply(ctx); return { facilities: facilityStock(ctx.db, ctx.now), household: h }; }

/* ---------------- resource allocation ---------------- */

const WEIGHTS = { burden: 20, coverage: 15, overdue: 15, outbreak: 20, mch: 15, access: 10, medicines: 5 };
const f = (n) => (n === null || n === undefined ? 'a few' : n);

/**
 * Ranks villages by need and says why. A transparent weighted score (weights above, total 100) over the same aggregates the officer sees.
 * It ranks where attention is needed first and names the action. It does not size budgets or staff, because the app has no data on staff
 * capacity, vehicles or money. Decision support: the officer decides.
 */
function allocation(ctx) {
  const { db, now } = ctx;
  const health = new Map(rawHealth(ctx).map((r) => [r.village, r])), m = computeMch(ctx), mrow = new Map(m.rows.map((r) => [r.village, r]));
  const fever = new Map(outbreak.stats(db, now).map((s) => [s.village, s])), stock = facilityStock(db, now);
  const T = require('./transport'), providers = T.providerRows(db);
  const out = [];
  for (const v of ctx.villages) {
    const h = health.get(v), mm = mrow.get(v); if (!h.registered) continue;
    const ll = VILLAGES[v], near = ll ? nearestHospitals(db, ll[0], ll[1])[0] : null;
    const amb = ll ? T.rankProviders(providers, ll[0], ll[1]).filter((p) => p.auto && p.km <= 20).length : null;
    const hs = near ? stock.hospitals.find((x) => x.id === near.id) : null, outMeds = hs ? hs.items.filter((i) => i.status === 'out') : [];
    const fv = fever.get(v) || { level: 'normal', recent: 0, baseline: 0 }, comp = {
      burden: clamp((h.screened ? h.high_or_urgent / h.screened : 0) / 0.3), coverage: clamp(1 - (h.registered ? h.screened / h.registered : 1)), overdue: clamp((h.overdue_high / h.registered * 100) / 10),
      outbreak: { alert: 1, watch: 0.6, normal: 0 }[fv.level], mch: clamp(((mm.high_risk + mm.missed_anc + mm.vacc_overdue) / h.registered * 100) / 5),
      access: near ? Math.max(clamp((near.km - 5) / 20), amb === 0 ? 1 : 0) : 0, medicines: clamp(outMeds.length / 3)
    };
    const pts = Object.fromEntries(Object.entries(comp).map(([k, x]) => [k, Math.round(x * WEIGHTS[k] * 10) / 10]));
    const score = Math.round(Object.values(pts).reduce((a, b) => a + b, 0));
    const low = h.registered < K();
    const H = (n) => f(hide(n)), actions = [], why = [];
    const say = (k, driver, action) => { if (pts[k] > 0) why.push({ factor: k, points: pts[k], text: driver }); if (action && pts[k] > 0) actions.push({ factor: k, text: action }); };
    if (low) { actions.push({ factor: 'data', text: `Only a few people are registered in ${v}. Register more households before drawing conclusions.` }); }
    else {
      say('outbreak', `Fever reports are at ${fv.level}: ${H(fv.recent)} cases in 3 days against about ${fv.baseline} normally.`, fv.level === 'alert' ? `Send a field team to ${v} within 24 hours, check water and mosquito sources, and keep ORS and paracetamol ready.` : `Ask the ASHA in ${v} to check on fever households and report daily.`);
      say('burden', `${f(hide(h.high_or_urgent))} of ${H(h.screened)} screened people are high or urgent risk${h.high_pct === null ? '' : ` (${h.high_pct}%)`}.`, `Plan doctor review days and BP and sugar tablets for ${v}.`);
      say('coverage', `${h.registered ? Math.round((1 - h.screened / h.registered) * 100) : 0}% of registered people have never been screened.`, `Run a screening camp in ${v}.`);
      say('overdue', `${H(h.overdue_high)} high-risk people are overdue for a recheck.`, `Add ASHA visit days in ${v} to reach the overdue high-risk people.`);
      say('mch', `${H(mm.high_risk)} high-risk pregnancies, ${H(mm.missed_anc)} with a missed antenatal visit, ${H(mm.vacc_overdue)} children with an overdue vaccine.`, `Ask the ANM to hold an antenatal and immunisation session in ${v}.`);
      say('access', near ? `Nearest hospital is ${near.km} km away${amb === 0 ? ' and no contactable ambulance provider is within 20 km' : ''}.` : '', amb === 0 ? `Agree an ambulance pre-positioning point for ${v} and add a provider near it.` : `Make sure families in ${v} know the Ambulance tab and 108.`);
      say('medicines', near ? `${near.name} has run out of ${outMeds.map((i) => i.label).join(', ')}.` : '', near ? `Arrange resupply to ${near.name}: ${outMeds.map((i) => i.label).join(', ')}.` : '');
    }
    why.sort((a, b) => b.points - a.points);
    out.push({ village: v, score, band: score >= 70 ? 'high' : score >= 45 ? 'medium' : 'low', low_data: low, registered: hide(h.registered), components: pts, drivers: why.slice(0, 3), actions });
  }
  out.sort((a, b) => b.score - a.score || a.village.localeCompare(b.village));
  out.forEach((r, i) => { r.rank = i + 1; });
  const district_actions = [];
  for (const hh of stock.hospitals) if (hh.summary.out || hh.summary.low) district_actions.push({ text: `${hh.name}: ${hh.items.filter((i) => i.status === 'out').map((i) => `${i.label} out`).concat(hh.items.filter((i) => i.status === 'low').map((i) => `${i.label} low (${i.days_left} days)`)).join('; ')}. Arrange resupply.` });
  for (const hh of stock.hospitals) if (hh.summary.unknown) district_actions.push({ text: `${hh.name}: ${hh.summary.unknown} stock entries are older than 7 days. Ask the pharmacist to update them.` });
  return { villages: out, weights: WEIGHTS, district_actions,
    method: 'Score out of 100 = fever outbreak 20 + share of screened people at high or urgent risk 20 + share never screened 15 + overdue high-risk rechecks 15 + mother and child gaps 15 + distance to the nearest hospital or no ambulance provider within 20 km 10 + stock-outs at the nearest hospital 5. High 70 or more, medium 45 to 69.',
    caveat: 'This ranks where attention is needed first and names an action. It does not give staff or budget numbers: the app has no data on staff capacity, vehicles or money. Villages with very few people recorded are marked low data.' };
}

module.exports = { K, hide, pct, protect, totals, context, villageHealth, outbreakTrends, maternalChild, highRisk, medicines, facilityStock, setStock, householdSupply, medStatus, allocation, computeMch, rawHealth,
  ESSENTIAL, MED, WEIGHTS, STOCK_FRESH_MS, LOW_DAYS, DAY };
