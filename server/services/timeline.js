'use strict';
/** Builds the doctor's one-page view of a person: vitals over time, lab trends, medicines and adherence, and plain rule-based flags. */
const { parse } = require('../db');
const { dayKey } = require('./reminders');
const { compute } = require('./followup');

const DAY = 864e5;
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const r1 = (x) => Math.round(x * 10) / 10;

function vitalsOf(db, pid) {
  return db.prepare('SELECT * FROM screenings WHERE patient_id=? ORDER BY at DESC LIMIT 24').all(pid).reverse().map((s) => {
    const i = parse(s.input, {}), res = parse(s.result, {});
    return { id: s.id, at: s.at, sys: i.sys, dia: i.dia, glu: i.glu ?? null, gtype: i.gtype || 'fasting', wt: i.wt ?? null, bmi: res.bmi ?? null, level: s.level, reviewed: !!s.review };
  });
}

function labsOf(db, pid) {
  const out = {};
  for (const r of db.prepare("SELECT id, at, extracted FROM reports WHERE patient_id=? AND kind='lab' AND status='done' ORDER BY at").all(pid)) {
    for (const v of (parse(r.extracted, {}).values || [])) {
      if (!v.key || v.value == null) continue;
      (out[v.key] ||= { label: v.label, unit: v.unit, points: [] }).points.push({ at: r.at, value: v.value, status: v.status, reportId: r.id });
    }
  }
  return out;
}

function medsOf(db, pid, now) {
  return db.prepare('SELECT * FROM medicines WHERE patient_id=? AND active=1 ORDER BY id').all(pid).map((m) => {
    const times = parse(m.times, []);
    const start = Math.max(m.created_at, now - 14 * DAY);
    const days = Math.floor((now - start) / DAY);
    let adherence = null;
    if (days >= 2) {
      const expected = days * times.length;
      const taken = db.prepare('SELECT COUNT(*) c FROM medicine_logs WHERE medicine_id=? AND taken_at>=?').get(m.id, start).c;
      adherence = Math.min(100, Math.round((taken / expected) * 100));
    }
    return { name: m.name, dose: m.dose, times, stock: m.stock, adherence };
  });
}

function wearableOf(db, pid, now) {
  const rows = db.prepare("SELECT at, hr FROM wearable_readings WHERE patient_id=? AND hr IS NOT NULL AND at>? AND activity='rest'").all(pid, now - 7 * DAY);
  const by = {};
  for (const r of rows) (by[dayKey(new Date(r.at))] ||= []).push(r.hr);
  return Object.entries(by).sort().map(([day, hr]) => ({ day, avgRestHr: Math.round(mean(hr)), maxHr: Math.round(Math.max(...hr)) }));
}

function flagsOf({ vitals, labs, meds, followup, now }) {
  const f = [];
  const last5 = vitals.slice(-5);
  if (last5.length >= 2) {
    const hi = last5.filter((v) => v.sys >= 140 || v.dia >= 90).length;
    if (hi >= Math.ceil(last5.length / 2)) f.push({ level: 'high', text: `Blood pressure was 140/90 or higher in ${hi} of the last ${last5.length} checks.` });
    if (last5.length >= 3) {
      const d = last5[last5.length - 1].sys - last5[0].sys;
      if (d >= 10) f.push({ level: 'high', text: `Systolic pressure is rising: ${last5[0].sys} to ${last5[last5.length - 1].sys} over ${last5.length} checks.` });
      else if (d <= -10) f.push({ level: 'good', text: `Systolic pressure is improving: ${last5[0].sys} to ${last5[last5.length - 1].sys}.` });
    }
  }
  const sugar = vitals.filter((v) => v.glu != null);
  if (sugar.length) {
    const l = sugar[sugar.length - 1];
    if ((l.gtype === 'fasting' && l.glu >= 126) || (l.gtype === 'random' && l.glu >= 200)) f.push({ level: 'high', text: `Latest ${l.gtype} sugar ${l.glu} mg/dL is in the diabetes range.` });
    const same = sugar.filter((v) => v.gtype === l.gtype).slice(-4);
    if (same.length >= 3 && l.glu - same[0].glu >= 25) f.push({ level: 'high', text: `${l.gtype === 'fasting' ? 'Fasting' : 'Random'} sugar has risen from ${same[0].glu} to ${l.glu} mg/dL over the last ${same.length} readings.` });
  }
  const wts = vitals.filter((v) => v.wt != null && v.at > now - 120 * DAY);
  if (wts.length >= 2) { const d = r1(wts[wts.length - 1].wt - wts[0].wt); if (Math.abs(d) >= 3) f.push({ level: d > 0 ? 'high' : 'info', text: `Weight ${d > 0 ? 'up' : 'down'} ${Math.abs(d)} kg since ${new Date(wts[0].at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })}.` }); }
  if (vitals.length && now - vitals[vitals.length - 1].at > 90 * DAY) f.push({ level: 'info', text: 'No blood pressure check in over 3 months.' });
  const un = vitals.filter((v) => (v.level === 'high' || v.level === 'urgent') && !v.reviewed);
  if (un.length) f.push({ level: 'high', text: `${un.length} high or urgent screening(s) not yet reviewed by a doctor.` });
  for (const l of Object.values(labs)) {
    const p = l.points; const last = p[p.length - 1];
    if (['high', 'critical', 'low'].includes(last.status)) f.push({ level: last.status === 'critical' ? 'high' : 'info', text: `${l.label} ${last.value} ${l.unit} is ${last.status === 'critical' ? 'at a dangerous level' : last.status} on the latest report.` });
    if (p.length >= 2 && ['hba1c', 'ldl', 'chol', 'creat'].includes(Object.keys(labs).find((k) => labs[k] === l))) {
      const d = last.value - p[p.length - 2].value;
      if (Math.abs(d) >= (l.unit === '%' ? 0.3 : 10)) f.push({ level: d > 0 ? 'high' : 'good', text: `${l.label} ${d > 0 ? 'rose' : 'fell'} from ${p[p.length - 2].value} to ${last.value} ${l.unit}.` });
    }
  }
  for (const m of meds) if (m.adherence != null && m.adherence < 70) f.push({ level: 'high', text: `Takes only about ${m.adherence}% of ${m.name} doses recorded in the app over 14 days.` });
  for (const m of meds) if (m.stock <= 0) f.push({ level: 'high', text: `${m.name} stock is finished.` });
  if (followup && followup.status === 'overdue') f.push({ level: 'high', text: `Recheck overdue by ${followup.overdueDays} day(s).` });
  return f;
}

function build(db, p, now = Date.now()) {
  const vitals = vitalsOf(db, p.id), labs = labsOf(db, p.id), meds = medsOf(db, p.id, now);
  const [fu] = compute(db, [p], now);
  const rehab = db.prepare('SELECT plan FROM rehab WHERE patient_id=?').get(p.id);
  return {
    patient: { id: p.id, name: p.name, age: p.age, sex: p.sex, village: p.village, abha: p.abha },
    vitals, labs, meds, wearable: wearableOf(db, p.id, now),
    flags: flagsOf({ vitals, labs, meds, followup: fu, now }),
    followup: { status: fu.status, dueAt: fu.dueAt, overdueDays: fu.overdueDays, reason: fu.reason },
    reports: db.prepare('SELECT id, at, kind, extracted, mime FROM reports WHERE patient_id=? AND status=? ORDER BY at DESC LIMIT 20').all(p.id, 'done').map((r) => { const e = parse(r.extracted, {}); return { id: r.id, at: r.at, kind: r.kind, overall: e.overall || null, hasImage: !!r.mime, summary: r.kind === 'lab' ? (e.values || []).filter((v) => v.status !== 'normal' && v.status !== 'unknown').map((v) => `${v.label} ${v.value} ${v.unit}`).join(', ') || 'All values in range' : (e.medicines || []).map((m) => m.name).join(', ') }; }),
    events: db.prepare('SELECT at, type, title, detail FROM records WHERE patient_id=? ORDER BY at DESC LIMIT 40').all(p.id),
    rehab: rehab ? { plan: rehab.plan } : null
  };
}

module.exports = { build };
