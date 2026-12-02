'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { parse, json, addRecord } = require('../db');
const { CLAIM_STEPS, GRIEVANCE_STEPS, CLAIM_SCHEMES, SCHEME_LABEL, schemes, claimWarning } = require('../services/cover');
const { VILLAGES, NEEDS, rankHospitals } = require('../services/geo');
const { notifyUser } = require('../events');
const { memberView } = require('../services/finder');
const { COVERAGE, DOC_KEYS, buildChecklist, APP_STEPS, APP_SCHEMES } = require('../services/coverage');

const claimOut = (c) => ({ ...c, history: parse(c.history, []), steps: CLAIM_STEPS, status: CLAIM_STEPS[c.step], scheme_label: c.scheme ? SCHEME_LABEL[c.scheme] || null : null });
const FRESH_MS = 7 * 24 * 36e5; // a phone position older than a week is not used
const appOut = (a) => ({ ...a, history: parse(a.history, []), steps: APP_STEPS, status: APP_STEPS[a.step], scheme_label: SCHEME_LABEL[a.scheme] || a.scheme });
const grvOut = (g) => ({ ...g, steps: GRIEVANCE_STEPS, status: GRIEVANCE_STEPS[g.step] });

module.exports = function coverRoutes(db) {
  const r = express.Router();
  // The family list can raise the oldest age and the family size, and one member on the PM-JAY list is enough for the family answer.
  const inputOf = (x, members = []) => {
    const ages = [x.eldest_age, ...members.map((m) => m.age)].filter((a) => a != null);
    const eldest = ages.length ? Math.max(...ages) : null;
    return { card: x.card, pmjay: x.pmjay === 'unknown' && members.some((m) => m.pmjay === 'yes') ? 'yes' : x.pmjay, has70: !!x.has70 || (eldest != null && eldest >= 70), size: Math.max(x.size, members.length), income: x.income ?? null, eldest_age: eldest, staff: x.staff || 'none' };
  };
  const userOf = (pid) => (db.prepare('SELECT user_id FROM patients WHERE id=?').get(pid) || {}).user_id;

  // everything the Cover tab shows, in one object
  const view = (p) => {
    const ins = db.prepare('SELECT * FROM insurance WHERE patient_id=?').get(p.id);
    const members = db.prepare('SELECT * FROM family_members WHERE patient_id=? ORDER BY id').all(p.id);
    const input = ins ? inputOf(ins, members) : null;
    const found = input ? schemes(input) : { schemes: [], best: null };
    const have = {};
    for (const d of db.prepare('SELECT doc, have FROM cover_docs WHERE patient_id=?').all(p.id)) have[d.doc] = !!d.have;
    return {
      insurance: ins || null,
      ...found,
      family: members.map((m) => memberView(m, found)),
      checklist: buildChecklist(found.schemes, input, have),
      coverage: COVERAGE,
      applications: db.prepare('SELECT * FROM scheme_apps WHERE patient_id=? ORDER BY id DESC').all(p.id).map(appOut),
      claims: db.prepare('SELECT * FROM claims WHERE patient_id=? ORDER BY id DESC').all(p.id).map(claimOut),
      grievances: db.prepare('SELECT * FROM grievances WHERE patient_id=? ORDER BY id DESC').all(p.id).map(grvOut)
    };
  };

  r.get('/patients/:id/cover', wrap((req, res) => { res.json(view(patientFor(db, req.user, req.params.id))); }));

  r.put('/patients/:id/cover', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({
      card: z.enum(['white', 'pink', 'none']), size: z.coerce.number().int().min(1).max(20), pmjay: z.enum(['yes', 'no', 'unknown']),
      has70: z.boolean().optional(),
      eldest_age: z.coerce.number().int().min(0).max(120).nullish(),
      income: z.coerce.number().int().min(0).max(1e9).nullish(),
      staff: z.enum(['none', 'cghs', 'esic', 'echs_capf']).default('none')
    }), req.body);
    const age = d.eldest_age ?? null, income = d.income ?? null;
    const has70 = age != null ? age >= 70 : !!d.has70;
    db.prepare(`INSERT INTO insurance(patient_id,card,size,has70,pmjay,checked_at,income,eldest_age,staff) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(patient_id) DO UPDATE SET card=excluded.card,size=excluded.size,has70=excluded.has70,pmjay=excluded.pmjay,checked_at=excluded.checked_at,income=excluded.income,eldest_age=excluded.eldest_age,staff=excluded.staff`)
      .run(p.id, d.card, d.size, has70 ? 1 : 0, d.pmjay, Date.now(), income, age, d.staff);
    res.json(view(p));
  }));

  // family members: who is in the family decides the oldest age, and each member gets their own notes
  r.post('/patients/:id/cover/family', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ name: z.string().trim().min(2).max(60), relation: z.enum(['spouse', 'son', 'daughter', 'father', 'mother', 'other']), age: z.coerce.number().int().min(0).max(120), pmjay: z.enum(['yes', 'no', 'unknown']).default('unknown') }), req.body);
    if (db.prepare('SELECT COUNT(*) c FROM family_members WHERE patient_id=?').get(p.id).c >= 19) throw new HttpError(409, 'A family can have at most 20 people');
    db.prepare('INSERT INTO family_members(patient_id,name,relation,age,pmjay,created_at) VALUES(?,?,?,?,?,?)').run(p.id, d.name, d.relation, d.age, d.pmjay, Date.now());
    res.status(201).json(view(p));
  }));
  r.delete('/patients/:id/cover/family/:mid', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const x = db.prepare('DELETE FROM family_members WHERE id=? AND patient_id=?').run(Number(req.params.mid), p.id);
    if (!x.changes) throw new HttpError(404, 'Family member not found');
    res.json(view(p));
  }));

  // document checklist ticks
  r.put('/patients/:id/cover/docs', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ doc: z.enum(DOC_KEYS), have: z.boolean() }), req.body);
    db.prepare('INSERT INTO cover_docs(patient_id,doc,have) VALUES(?,?,?) ON CONFLICT(patient_id,doc) DO UPDATE SET have=excluded.have').run(p.id, d.doc, d.have ? 1 : 0);
    res.json(view(p));
  }));

  // scheme applications: the person (or the ASHA) records how far the application has got. Self-reported, nobody verifies it here.
  r.post('/patients/:id/cover/applications', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ scheme: z.enum(APP_SCHEMES), member: z.string().trim().max(60).optional() }), req.body);
    const member = d.member || null;
    if (db.prepare('SELECT 1 FROM scheme_apps WHERE patient_id=? AND scheme=? AND COALESCE(member,\'\')=? AND step<?').get(p.id, d.scheme, member || '', APP_STEPS.length - 1)) throw new HttpError(409, 'You already have an open application for this');
    const now = Date.now();
    db.prepare('INSERT INTO scheme_apps(patient_id,scheme,member,step,history,created_at) VALUES(?,?,?,0,?,?)').run(p.id, d.scheme, member, json([{ step: 0, at: now }]), now);
    addRecord(db, p.id, 'scheme', 'Scheme application started', `${SCHEME_LABEL[d.scheme]}${member ? ` for ${member}` : ''}`);
    res.status(201).json(view(p));
  }));
  r.post('/patients/:id/cover/applications/:aid/advance', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const a = db.prepare('SELECT * FROM scheme_apps WHERE id=? AND patient_id=?').get(Number(req.params.aid), p.id);
    if (!a) throw new HttpError(404, 'Application not found');
    if (a.step >= APP_STEPS.length - 1) throw new HttpError(409, 'Card is already issued');
    const hist = parse(a.history, []), step = a.step + 1;
    hist.push({ step, at: Date.now() });
    db.prepare('UPDATE scheme_apps SET step=?, history=? WHERE id=?').run(step, json(hist), a.id);
    if (step === APP_STEPS.length - 1) addRecord(db, p.id, 'scheme', 'Scheme card issued', `${SCHEME_LABEL[a.scheme]}${a.member ? ` for ${a.member}` : ''}`);
    res.json(view(p));
  }));

  // Hospitals that take a scheme, nearest first. Position: phone location if sent, else the last known one, else the village centre.
  r.get('/patients/:id/cover/hospitals', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const q = check(z.object({
      lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional(),
      scheme: z.enum(['any', 'ntr', 'pmjay', 'vay_vandana']).default('any'), need: z.enum(['any', ...NEEDS]).default('any')
    }), req.query);
    let origin, lat, lng;
    if (q.lat != null && q.lng != null) { origin = 'gps'; lat = q.lat; lng = q.lng; }
    else if (p.last_lat != null && p.last_lng != null && Date.now() - (p.last_loc_at || 0) < FRESH_MS) { origin = 'last_known'; lat = p.last_lat; lng = p.last_lng; }
    else { origin = 'village'; [lat, lng] = VILLAGES[p.village] || VILLAGES.Nandyal; }
    const hospitals = rankHospitals(db.prepare('SELECT * FROM hospitals').all(), lat, lng, q);
    res.json({ origin, village: p.village, scheme: q.scheme, need: q.need, hospitals, sample: true });
  }));

  r.post('/patients/:id/claims', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ hospital: z.string().trim().min(2).max(80), proc: z.string().trim().min(2).max(80), estimate: z.coerce.number().int().min(100).max(5000000), scheme: z.enum(CLAIM_SCHEMES).optional() }), req.body);
    const now = Date.now();
    const info = db.prepare('INSERT INTO claims(patient_id,hospital,proc,estimate,step,history,created_at,scheme) VALUES(?,?,?,?,0,?,?,?)').run(p.id, d.hospital, d.proc, d.estimate, json([{ step: 0, at: now }]), now, d.scheme || null);
    addRecord(db, p.id, 'claim', 'Cashless claim started', `${d.proc} at ${d.hospital}${d.scheme ? ` (${SCHEME_LABEL[d.scheme]})` : ''}`);
    const warning = claimWarning(db.prepare('SELECT * FROM hospitals').all(), d.hospital, d.scheme);
    res.status(201).json({ ...claimOut(db.prepare('SELECT * FROM claims WHERE id=?').get(info.lastInsertRowid)), warning });
  }));

  r.get('/claims', requireRole('admin'), wrap((req, res) => {
    res.json(db.prepare('SELECT c.*, p.name AS patient_name, p.village FROM claims c JOIN patients p ON p.id=c.patient_id ORDER BY c.step=4, c.created_at DESC LIMIT 200').all().map(claimOut));
  }));
  r.post('/claims/:id/advance', requireRole('admin'), wrap((req, res) => {
    const c = db.prepare('SELECT * FROM claims WHERE id=?').get(req.params.id);
    if (!c) throw new HttpError(404, 'Claim not found');
    if (c.step >= CLAIM_STEPS.length - 1) throw new HttpError(409, 'Claim is already settled');
    const hist = parse(c.history, []), now = Date.now(), step = c.step + 1;
    hist.push({ step, at: now });
    const preauth = step === 1 ? Math.round(((now - c.created_at) / 36e5) * 10) / 10 : c.preauth_hours;
    db.prepare('UPDATE claims SET step=?, history=?, preauth_hours=? WHERE id=?').run(step, json(hist), preauth, c.id);
    const uid = userOf(c.patient_id);
    if (uid) notifyUser(db, uid, { kind: 'claim', title: `Claim update: ${CLAIM_STEPS[step]}`, body: `${c.proc} at ${c.hospital}` });
    res.json(claimOut(db.prepare('SELECT * FROM claims WHERE id=?').get(c.id)));
  }));

  r.post('/patients/:id/grievances', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ category: z.enum(['Refused cashless', 'Wrong charges', 'Delay', 'Other']), text: z.string().trim().min(5).max(500) }), req.body);
    const n = db.prepare('SELECT COUNT(*) c FROM grievances').get().c + 1;
    const ticket = `JK-${new Date().getFullYear()}-${String(n).padStart(5, '0')}`;
    const info = db.prepare('INSERT INTO grievances(patient_id,ticket,category,text,step,created_at) VALUES(?,?,?,?,0,?)').run(p.id, ticket, d.category, d.text, Date.now());
    res.status(201).json(grvOut(db.prepare('SELECT * FROM grievances WHERE id=?').get(info.lastInsertRowid)));
  }));
  r.get('/grievances', requireRole('admin'), wrap((req, res) => {
    res.json(db.prepare('SELECT g.*, p.name AS patient_name, p.village FROM grievances g JOIN patients p ON p.id=g.patient_id ORDER BY g.step=2, g.created_at DESC LIMIT 200').all().map(grvOut));
  }));
  r.post('/grievances/:id/advance', requireRole('admin'), wrap((req, res) => {
    const g = db.prepare('SELECT * FROM grievances WHERE id=?').get(req.params.id);
    if (!g) throw new HttpError(404, 'Ticket not found');
    if (g.step >= GRIEVANCE_STEPS.length - 1) throw new HttpError(409, 'Already resolved');
    db.prepare('UPDATE grievances SET step=step+1 WHERE id=?').run(g.id);
    const uid = userOf(g.patient_id);
    if (uid) notifyUser(db, uid, { kind: 'grievance', title: `Ticket ${g.ticket}: ${GRIEVANCE_STEPS[g.step + 1]}`, body: g.category });
    res.json(grvOut(db.prepare('SELECT * FROM grievances WHERE id=?').get(g.id)));
  }));

  return r;
};
