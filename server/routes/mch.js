'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { parse, json, addRecord } = require('../db');
const { notifyUser, notifyRole } = require('../events');
const fu = require('../services/followup');
const mch = require('../services/mch');

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const istMs = (d) => new Date(`${d}T00:00:00+05:30`).getTime();

module.exports = function mchRoutes(db) {
  const r = express.Router();

  const visitOut = (v) => ({ id: v.id, at: v.at, week: v.week, bpSys: v.bp_sys, bpDia: v.bp_dia, weight: v.weight, hb: v.hb, danger: parse(v.danger, []), td: !!v.td, ifa: !!v.ifa, level: v.level, note: v.note });
  function pregView(p, preg, now = Date.now()) {
    const visits = db.prepare('SELECT * FROM anc_visits WHERE pregnancy_id=? ORDER BY at').all(preg.id).map(visitOut);
    const last = visits.length ? visits[visits.length - 1] : null;
    // profile risk = age plus the latest visit only, so an old danger sign does not stay on a mother forever
    const risk = mch.pregnancyRisk({ age: p.age, visit: last });
    return { id: preg.id, patient_id: p.id, status: preg.status, outcome: preg.outcome, lmp: preg.lmp, edd: mch.lmpToEdd(preg.lmp), week: mch.gestWeeks(preg.lmp, preg.ended_at || now), windows: mch.ancStatus(preg, visits, now), visits, tdDoses: visits.filter((v) => v.td).length, level: risk.level, reasons: risk.reasons };
  }

  /* ---- pregnancy ---- */
  r.post('/patients/:id/pregnancy', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    if (p.sex !== 'F' || p.age < 12 || p.age > 55) throw new HttpError(400, 'Pregnancy can be registered for women aged 12 to 55');
    const d = check(z.object({ lmp: ymd }), req.body);
    const lmp = istMs(d.lmp), now = Date.now();
    if (!(lmp <= now) || lmp < now - 300 * mch.DAY) throw new HttpError(400, 'lmp: last period date must be within the last 300 days');
    if (db.prepare("SELECT 1 FROM pregnancies WHERE patient_id=? AND status='active'").get(p.id)) throw new HttpError(409, 'A pregnancy is already registered');
    const info = db.prepare('INSERT INTO pregnancies(patient_id,lmp,by_user,created_at) VALUES(?,?,?,?)').run(p.id, lmp, req.user.id, now);
    addRecord(db, p.id, 'pregnancy', 'Pregnancy registered', `Expected delivery ${new Date(mch.lmpToEdd(lmp)).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })}`);
    if (p.user_id && p.user_id !== req.user.id) notifyUser(db, p.user_id, { kind: 'maternal', title: 'Your pregnancy care plan is ready', body: 'Open Mother & child to see your visit schedule.' });
    res.status(201).json(pregView(p, db.prepare('SELECT * FROM pregnancies WHERE id=?').get(info.lastInsertRowid)));
  }));

  r.get('/patients/:id/pregnancy', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    const rows = db.prepare('SELECT * FROM pregnancies WHERE patient_id=? ORDER BY created_at DESC').all(p.id);
    const active = rows.find((x) => x.status === 'active');
    res.json({ active: active ? pregView(p, active) : null, past: rows.filter((x) => x.status !== 'active').map((x) => ({ id: x.id, status: x.status, outcome: x.outcome, lmp: x.lmp, endedAt: x.ended_at })) });
  }));

  const pregFor = (user, id, level = 'records') => {
    const preg = db.prepare('SELECT * FROM pregnancies WHERE id=?').get(Number(id));
    if (!preg) throw new HttpError(404, 'Pregnancy not found');
    return { preg, p: patientFor(db, user, preg.patient_id, level) };
  };

  const VISIT = z.object({
    at: ymd.optional(), bpSys: z.coerce.number().int().min(60).max(260).optional(), bpDia: z.coerce.number().int().min(30).max(160).optional(),
    weight: z.coerce.number().min(25).max(200).optional(), hb: z.coerce.number().min(2).max(20).optional(),
    danger: z.array(z.enum(Object.keys(mch.DANGER))).max(9).default([]), td: z.boolean().default(false), ifa: z.boolean().default(false), note: z.string().trim().max(300).default('')
  }).refine((v) => (v.bpSys == null) === (v.bpDia == null), { message: 'Give both BP numbers or none', path: ['bpSys'] })
    .refine((v) => v.bpSys == null || v.bpSys > v.bpDia, { message: 'systolic must be higher than diastolic', path: ['bpSys'] });

  r.post('/pregnancies/:id/visits', requireRole('volunteer'), wrap((req, res) => {
    const { preg, p } = pregFor(req.user, req.params.id);
    if (preg.status !== 'active') throw new HttpError(409, 'This pregnancy is closed');
    const d = check(VISIT, req.body);
    const now = Date.now(); const at = d.at ? istMs(d.at) : now;
    if (at > now + DAYMS || at < preg.lmp) throw new HttpError(400, 'at: visit date must be between the last period date and today');
    const week = mch.gestWeeks(preg.lmp, at);
    const risk = mch.pregnancyRisk({ age: p.age, visit: d });
    const info = db.prepare('INSERT INTO anc_visits(pregnancy_id,patient_id,by_user,at,week,bp_sys,bp_dia,weight,hb,danger,td,ifa,level,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(preg.id, p.id, req.user.id, at, week, d.bpSys ?? null, d.bpDia ?? null, d.weight ?? null, d.hb ?? null, json(d.danger), d.td ? 1 : 0, d.ifa ? 1 : 0, risk.level, d.note);
    addRecord(db, p.id, 'pregnancy', `Antenatal visit, week ${week}`, `${d.bpSys ? `BP ${d.bpSys}/${d.bpDia}. ` : ''}${d.hb ? `Hb ${d.hb}. ` : ''}${risk.level !== 'normal' ? `Risk: ${risk.level}. ${risk.reasons.join('; ')}` : ''}`.trim(), at);
    if (risk.level === 'urgent') {
      if (p.user_id) notifyUser(db, p.user_id, { kind: 'urgent', title: 'Pregnancy danger sign: go to the hospital today', body: 'Call 108 or go to the nearest hospital now.', dedupe: `anc:${info.lastInsertRowid}` });
      notifyRole(db, 'doctor', { kind: 'review', title: `Pregnancy urgent: ${p.name}, ${p.village}`, body: risk.reasons.join('; '), dedupe: `anc:${info.lastInsertRowid}` });
    } else if (risk.level === 'high' && p.user_id) {
      notifyUser(db, p.user_id, { kind: 'maternal', title: 'Your pregnancy check needs a doctor review', body: 'Book a teleconsult or visit the PHC this week.', dedupe: `anc:${info.lastInsertRowid}` });
    }
    res.status(201).json({ visit: visitOut(db.prepare('SELECT * FROM anc_visits WHERE id=?').get(info.lastInsertRowid)), reasons: risk.reasons, pregnancy: pregView(p, preg) });
  }));

  r.post('/pregnancies/:id/close', requireRole('volunteer'), wrap((req, res) => {
    const { preg, p } = pregFor(req.user, req.params.id);
    if (preg.status !== 'active') throw new HttpError(409, 'This pregnancy is already closed');
    const d = check(z.object({ date: ymd.optional(), outcome: z.enum(['live_birth', 'stillbirth', 'miscarriage']), baby: z.object({ name: z.string().trim().min(2).max(60), sex: z.enum(['M', 'F']) }).optional() }), req.body);
    const now = Date.now(); const at = d.date ? istMs(d.date) : now;
    if (at > now + DAYMS || at < preg.lmp) throw new HttpError(400, 'date: must be between the last period date and today');
    db.prepare("UPDATE pregnancies SET status=?, outcome=?, ended_at=? WHERE id=?").run(d.outcome === 'live_birth' ? 'delivered' : 'ended', d.outcome, at, preg.id);
    let child = null;
    if (d.outcome === 'live_birth' && d.baby) {
      const info = db.prepare('INSERT INTO children(guardian_id,name,dob,sex,created_by,created_at) VALUES(?,?,?,?,?,?)').run(p.id, d.baby.name, at, d.baby.sex, req.user.id, now);
      child = Number(info.lastInsertRowid);
    }
    addRecord(db, p.id, 'pregnancy', d.outcome === 'live_birth' ? 'Delivery recorded' : `Pregnancy ended: ${d.outcome.replace('_', ' ')}`, child ? `Baby ${d.baby.name} registered for vaccinations` : '', at);
    res.json({ ok: true, childId: child });
  }));

  /* ---- children and vaccinations ---- */
  const childView = (c, now = Date.now()) => {
    const given = db.prepare('SELECT vaccine, given_at FROM child_vaccines WHERE child_id=?').all(c.id);
    const schedule = mch.vaccineSchedule(c.dob, given, now);
    return { id: c.id, guardian_id: c.guardian_id, name: c.name, sex: c.sex, dob: c.dob, ageDays: Math.floor((now - c.dob) / mch.DAY), schedule, summary: { given: schedule.filter((x) => x.status === 'given').length, total: schedule.length, due: schedule.filter((x) => x.status === 'due').length, overdue: schedule.filter((x) => x.status === 'overdue').length } };
  };
  r.post('/patients/:id/children', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ name: z.string().trim().min(2).max(60), dob: ymd, sex: z.enum(['M', 'F']) }), req.body);
    const dob = istMs(d.dob), now = Date.now();
    if (dob > now || dob < now - 6 * 365 * mch.DAY) throw new HttpError(400, 'dob: child must be born in the last 6 years');
    const info = db.prepare('INSERT INTO children(guardian_id,name,dob,sex,created_by,created_at) VALUES(?,?,?,?,?,?)').run(p.id, d.name, dob, d.sex, req.user.id, now);
    addRecord(db, p.id, 'child', `Child registered: ${d.name}`, 'Vaccination schedule started');
    res.status(201).json(childView(db.prepare('SELECT * FROM children WHERE id=?').get(info.lastInsertRowid)));
  }));
  r.get('/patients/:id/children', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    res.json(db.prepare('SELECT * FROM children WHERE guardian_id=? ORDER BY dob DESC').all(p.id).map((c) => childView(c)));
  }));
  const childFor = (user, id, level = 'records') => {
    const c = db.prepare('SELECT * FROM children WHERE id=?').get(Number(id));
    if (!c) throw new HttpError(404, 'Child not found');
    return { c, p: patientFor(db, user, c.guardian_id, level) };
  };
  r.post('/children/:id/vaccinations', requireRole('volunteer'), wrap((req, res) => {
    const { c, p } = childFor(req.user, req.params.id);
    const d = check(z.object({ vaccine: z.enum(mch.VACCINE_KEYS), date: ymd.optional() }), req.body);
    const now = Date.now(); const at = d.date ? istMs(d.date) : now;
    if (at > now + DAYMS || at < c.dob) throw new HttpError(400, 'date: must be between the birth date and today');
    if (db.prepare('SELECT 1 FROM child_vaccines WHERE child_id=? AND vaccine=?').get(c.id, d.vaccine)) throw new HttpError(409, 'Already recorded');
    db.prepare('INSERT INTO child_vaccines(child_id,vaccine,given_at,by_user) VALUES(?,?,?,?)').run(c.id, d.vaccine, at, req.user.id);
    const label = mch.VACCINES.find((v) => v.k === d.vaccine).label;
    addRecord(db, p.id, 'child', `${c.name}: ${label} given`, '', at);
    res.status(201).json(childView(c));
  }));
  r.delete('/children/:id/vaccinations/:vaccine', requireRole('volunteer'), wrap((req, res) => {
    const { c } = childFor(req.user, req.params.id);
    const info = db.prepare('DELETE FROM child_vaccines WHERE child_id=? AND vaccine=?').run(c.id, String(req.params.vaccine));
    if (!info.changes) throw new HttpError(404, 'That vaccine was not recorded');
    res.json(childView(c));
  }));

  /* ---- ASHA work list: antenatal visits and vaccines that are due or missed in her area ---- */
  r.get('/mch/due', requireRole('volunteer'), wrap((req, res) => {
    const people = fu.scopeFor(db, req.user); const ids = new Set(people.map((x) => x.id));
    const now = Date.now(); const items = [];
    for (const preg of db.prepare("SELECT * FROM pregnancies WHERE status='active'").all()) {
      if (!ids.has(preg.patient_id)) continue;
      const p = people.find((x) => x.id === preg.patient_id); const v = pregView(p, preg, now);
      const win = v.windows.find((w) => w.status === 'missed' || w.status === 'due');
      const missed = v.windows.filter((w) => w.status === 'missed');
      if (!win && v.level === 'normal') continue;
      items.push({ kind: 'anc', patient_id: p.id, name: p.name, village: p.village, phone: p.phone, week: v.week, edd: v.edd, level: v.level, reasons: v.reasons, text: missed.length ? `${missed.length} antenatal visit(s) missed, week ${v.week}` : win ? `${win.label}, week ${v.week}` : `Week ${v.week}`, priority: (v.level === 'urgent' ? 300 : v.level === 'high' ? 200 : 0) + missed.length * 30 + (win && win.status === 'due' ? 20 : 0) + v.week / 10 });
    }
    for (const c of db.prepare('SELECT * FROM children').all()) {
      if (!ids.has(c.guardian_id)) continue;
      const p = people.find((x) => x.id === c.guardian_id); const v = childView(c, now);
      if (!v.summary.due && !v.summary.overdue) continue;
      const od = v.schedule.filter((s) => s.status === 'overdue');
      items.push({ kind: 'vaccine', patient_id: p.id, child_id: c.id, name: c.name, guardian: p.name, village: p.village, phone: p.phone, level: 'none', text: od.length ? `${od.length} vaccine(s) overdue: ${od.slice(0, 3).map((s) => s.label).join(', ')}${od.length > 3 ? '...' : ''}` : `${v.summary.due} vaccine(s) due now`, priority: od.length ? 100 + Math.max(...od.map((s) => s.overdueDays)) / 10 : 50 });
    }
    items.sort((a, b) => b.priority - a.priority);
    res.json({ summary: { anc: items.filter((x) => x.kind === 'anc').length, vaccine: items.filter((x) => x.kind === 'vaccine').length, urgent: items.filter((x) => x.level === 'urgent').length }, items: items.slice(0, 200) });
  }));

  return r;
};
const DAYMS = 864e5;
