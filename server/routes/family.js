'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { parse, json, addRecord } = require('../db');
const { scoreRisk, reasons, ACTIONS, LABEL } = require('../services/risk');
const { buildFamily } = require('../services/family');
const { notifyUser, notifyRole } = require('../events');
const ai = require('../ai/features');

const num = (a, b) => z.coerce.number().min(a).max(b);
const inputSchema = z.object({
  sex: z.enum(['M', 'F']).optional(),
  ht: num(100, 220).optional(), wt: num(20, 250).optional(), waist: num(40, 200).optional(),
  sys: num(70, 260), dia: num(40, 160),
  glu: num(30, 600).optional(), gtype: z.enum(['fasting', 'random']).default('fasting'),
  act: z.enum(['active', 'some', 'none']).default('some'), fam: z.enum(['none', 'one', 'both']).default('none'),
  tob: z.boolean().default(false),
  sym: z.object({ chest: z.boolean(), breath: z.boolean(), stroke: z.boolean(), thirst: z.boolean(), vision: z.boolean() }).partial().default({})
}).refine((d) => d.sys > d.dia, { message: 'systolic must be higher than diastolic', path: ['sys'] });

module.exports = function familyRoutes(db) {
  const r = express.Router();

  /* Family-level health view: every member's history, flags, missed checkups, suggestions and a summary. */
  r.get('/patients/:id/family/health', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    res.json(buildFamily(db, p));
  }));

  /* Record a BP / sugar check for a family member. Scored by the same rules as the Risk check. */
  r.post('/patients/:id/family/:mid/checks', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const m = db.prepare('SELECT * FROM family_members WHERE id=? AND patient_id=?').get(Number(req.params.mid), p.id);
    if (!m) throw new HttpError(404, 'Family member not found');
    if (m.age < 18) throw new HttpError(400, 'BP and sugar screening here is for adults 18 and above');
    const d = check(inputSchema, req.body);
    const sex = m.sex || d.sex;
    if (!sex) throw new HttpError(400, 'Please choose male or female for this person');
    if (!m.sex) db.prepare('UPDATE family_members SET sex=? WHERE id=?').run(sex, m.id);
    const { sex: _s, ...clean } = d;
    const result = scoreRisk({ age: m.age, sex, ...clean });
    const now = Date.now();
    const info = db.prepare('INSERT INTO member_checks(patient_id,member_id,by_user,at,input,result,level) VALUES(?,?,?,?,?,?,?)').run(p.id, m.id, req.user.id, now, json(clean), json(result), result.level);
    db.prepare('UPDATE family_members SET last_input=? WHERE id=?').run(json(clean), m.id);
    addRecord(db, p.id, 'family-check', `Family check for ${m.name}: ${LABEL[result.level]}`, `BP ${clean.sys}/${clean.dia}${clean.glu ? `, sugar ${clean.glu}` : ''}`);
    if (result.level === 'high' || result.level === 'urgent') {
      notifyRole(db, 'doctor', { kind: 'review', title: `${result.level === 'urgent' ? 'Urgent' : 'High'} family-member screening to review`, body: `${m.name} (${m.relation} of ${p.name}), ${p.village}`, dedupe: `mreview:${info.lastInsertRowid}` });
    }
    if (result.level === 'urgent' && p.user_id) notifyUser(db, p.user_id, { kind: 'urgent', title: `${m.name}'s result needs urgent attention`, body: 'Call 108 or go to the nearest hospital.' });
    res.status(201).json({ id: Number(info.lastInsertRowid), level: result.level, result, reasons: reasons({ age: m.age, sex, ...clean }, result), actions: ACTIONS[result.level], validated: false, note: 'Screening flag only. A doctor will review high and urgent results.' });
  }));

  /* Plain-words explanation of the family summary (AI with a rule-based fallback). Never a diagnosis. */
  r.post('/patients/:id/family/explain', wrap(async (req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    const { lang } = check(z.object({ lang: z.enum(['en', 'te']).default('en') }), req.body);
    res.json(await ai.explainFamily({ family: buildFamily(db, p), lang }));
  }));

  /* Doctor validation of family-member checks */
  r.get('/member-review-queue', requireRole('doctor'), wrap((_req, res) => {
    const rows = db.prepare(`SELECT s.*, m.name AS mname, m.relation, m.age AS mage, m.sex AS msex, p.name AS pname, p.village, c.doctor AS consent FROM member_checks s
      JOIN family_members m ON m.id=s.member_id JOIN patients p ON p.id=s.patient_id JOIN consents c ON c.patient_id=p.id
      WHERE s.level IN('high','urgent') AND s.review IS NULL ORDER BY (s.level='urgent') DESC, s.at DESC LIMIT 100`).all();
    res.json(rows.map((x) => ({ id: x.id, patient_id: x.patient_id, name: x.mname, relation: x.relation, age: x.mage, sex: x.msex, head: x.pname, village: x.village, at: x.at, level: x.level, locked: !x.consent, input: x.consent ? parse(x.input) : null, result: x.consent ? parse(x.result) : null })));
  }));
  r.post('/member-checks/:id/review', requireRole('doctor'), wrap((req, res) => {
    const s = db.prepare('SELECT * FROM member_checks WHERE id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'Check not found');
    const p = patientFor(db, req.user, s.patient_id, 'records');
    const d = check(z.object({ decision: z.enum(['confirm', 'lower', 'refer']), note: z.string().trim().max(400).default('') }), req.body);
    if (s.review) throw new HttpError(409, 'Already reviewed');
    db.prepare('UPDATE member_checks SET review=? WHERE id=?').run(json({ by: req.user.name, decision: d.decision, note: d.note, at: Date.now() }), s.id);
    const m = db.prepare('SELECT name FROM family_members WHERE id=?').get(s.member_id);
    addRecord(db, p.id, 'review', `Doctor review for ${m ? m.name : 'family member'}: ${d.decision}`, `${req.user.name}${d.note ? ': ' + d.note : ''}`);
    if (p.user_id) notifyUser(db, p.user_id, { kind: 'review', title: `A doctor reviewed ${m ? m.name : 'a family member'}'s result`, body: d.decision === 'refer' ? 'A teleconsult is advised.' : 'Open Family health to read the note.' });
    res.json({ ok: true });
  }));

  return r;
};
