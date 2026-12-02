'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { parse, json, addRecord } = require('../db');
const { scoreRisk, reasons, ACTIONS, LABEL } = require('../services/risk');
const { notifyUser, notifyRole } = require('../events');
const ai = require('../ai/features');

const num = (a, b) => z.coerce.number().min(a).max(b);
const inputSchema = z.object({
  age: num(1, 110), sex: z.enum(['M', 'F']),
  ht: num(100, 220).optional(), wt: num(20, 250).optional(), waist: num(40, 200).optional(),
  sys: num(70, 260), dia: num(40, 160),
  glu: num(30, 600).optional(), gtype: z.enum(['fasting', 'random']).default('fasting'),
  act: z.enum(['active', 'some', 'none']).default('some'), fam: z.enum(['none', 'one', 'both']).default('none'),
  tob: z.boolean().default(false),
  clientId: z.string().regex(/^[\w-]{8,64}$/).optional(), capturedAt: z.coerce.number().int().optional(),
  sym: z.object({ chest: z.boolean(), breath: z.boolean(), stroke: z.boolean(), thirst: z.boolean(), vision: z.boolean() }).partial().default({})
}).refine((d) => d.sys > d.dia, { message: 'systolic must be higher than diastolic', path: ['sys'] });

const ser = (s) => ({ id: s.id, patient_id: s.patient_id, at: s.at, by_user: s.by_user, level: s.level, input: parse(s.input), result: parse(s.result), review: parse(s.review), explain: parse(s.explain) });

module.exports = function clinicalRoutes(db) {
  const r = express.Router();

  r.post('/patients/:id/screenings', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    let input = check(inputSchema, { age: p.age, sex: p.sex, ...req.body });
    const { clientId, capturedAt, ...clean } = input;
    // Offline sync: the same clientId is stored once, so a retry after a dropped connection never duplicates a screening.
    if (clientId) {
      const dup = db.prepare('SELECT * FROM screenings WHERE client_id=?').get(clientId);
      if (dup) return res.status(200).json({ ...ser(dup), reasons: reasons(parse(dup.input), parse(dup.result)), actions: ACTIONS[dup.level], duplicate: true });
    }
    const now = Date.now();
    const at = capturedAt && capturedAt <= now && capturedAt > now - 30 * 864e5 ? capturedAt : now;
    const result = scoreRisk(clean);
    const info = db.prepare('INSERT INTO screenings(patient_id,by_user,at,input,result,level,client_id) VALUES(?,?,?,?,?,?,?)').run(p.id, req.user.id, at, json(clean), json(result), result.level, clientId || null);
    input = clean;
    db.prepare('UPDATE patients SET last_input=? WHERE id=?').run(json(input), p.id);
    addRecord(db, p.id, 'screening', `Risk check: ${LABEL[result.level]}`, `BP ${input.sys}/${input.dia}${input.glu ? `, sugar ${input.glu}` : ''}`);
    if (result.level === 'high' || result.level === 'urgent') {
      notifyRole(db, 'doctor', { kind: 'review', title: `${result.level === 'urgent' ? 'Urgent' : 'High'} risk screening to review`, body: `${p.name}, ${p.village}`, dedupe: `review:${info.lastInsertRowid}` });
    }
    if (result.level === 'urgent' && p.user_id) notifyUser(db, p.user_id, { kind: 'urgent', title: 'Your result needs urgent attention', body: 'Call 108 or go to the nearest hospital.' });
    res.status(201).json({ ...ser(db.prepare('SELECT * FROM screenings WHERE id=?').get(info.lastInsertRowid)), reasons: reasons(input, result), actions: ACTIONS[result.level] });
  }));

  r.get('/patients/:id/screenings', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    res.json(db.prepare('SELECT * FROM screenings WHERE patient_id=? ORDER BY at DESC LIMIT 50').all(p.id).map(ser));
  }));

  r.post('/screenings/:id/explain', wrap(async (req, res) => {
    const s = db.prepare('SELECT * FROM screenings WHERE id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'Screening not found');
    const p = patientFor(db, req.user, s.patient_id, 'records');
    const { lang } = check(z.object({ lang: z.enum(['en', 'te']).default('en') }), req.body);
    const out = await ai.explainScreening({ patient: p, screening: ser(s), lang });
    db.prepare('UPDATE screenings SET explain=? WHERE id=?').run(json({ ...out, lang }), s.id);
    res.json(out);
  }));

  /* doctor review queue: high and urgent results nobody has reviewed yet */
  r.get('/review-queue', requireRole('doctor'), wrap((req, res) => {
    const rows = db.prepare(`SELECT s.*, p.name, p.age, p.sex, p.village, p.abha, c.doctor AS consent FROM screenings s
      JOIN patients p ON p.id=s.patient_id JOIN consents c ON c.patient_id=p.id
      WHERE s.level IN('high','urgent') AND s.review IS NULL ORDER BY (s.level='urgent') DESC, s.at DESC LIMIT 100`).all();
    res.json(rows.map((x) => ({ id: x.id, patient_id: x.patient_id, name: x.name, age: x.age, sex: x.sex, village: x.village, at: x.at, level: x.level, locked: !x.consent, input: x.consent ? parse(x.input) : null, result: x.consent ? parse(x.result) : null })));
  }));
  r.post('/screenings/:id/review', requireRole('doctor'), wrap((req, res) => {
    const s = db.prepare('SELECT * FROM screenings WHERE id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'Screening not found');
    const p = patientFor(db, req.user, s.patient_id, 'records');
    const d = check(z.object({ decision: z.enum(['confirm', 'lower', 'refer']), note: z.string().trim().max(400).default('') }), req.body);
    if (s.review) throw new HttpError(409, 'Already reviewed');
    db.prepare('UPDATE screenings SET review=? WHERE id=?').run(json({ by: req.user.name, decision: d.decision, note: d.note, at: Date.now() }), s.id);
    addRecord(db, p.id, 'review', `Doctor review: ${d.decision}`, `${req.user.name}${d.note ? ': ' + d.note : ''}`);
    if (p.user_id) notifyUser(db, p.user_id, { kind: 'review', title: 'A doctor reviewed your result', body: d.decision === 'refer' ? 'You are advised to book a teleconsult.' : 'Open Risk check to read the note.' });
    res.json({ ok: true });
  }));

  /* AI assistant */
  r.get('/patients/:id/assistant', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    res.json(db.prepare('SELECT role,body,source,at FROM assistant_messages WHERE patient_id=? ORDER BY id DESC LIMIT 40').all(p.id).reverse());
  }));
  r.post('/patients/:id/assistant', requireRole('citizen', 'volunteer'), wrap(async (req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ message: z.string().trim().min(1).max(500), lang: z.enum(['en', 'te']).default('en') }), req.body);
    const history = db.prepare('SELECT role,body FROM assistant_messages WHERE patient_id=? ORDER BY id DESC LIMIT 8').all(p.id).reverse();
    const latestRow = db.prepare('SELECT * FROM screenings WHERE patient_id=? ORDER BY at DESC LIMIT 1').get(p.id);
    const out = await ai.assistantReply({ patient: p, latest: latestRow && ser(latestRow), history, message: d.message, lang: d.lang });
    const ins = db.prepare('INSERT INTO assistant_messages(patient_id,role,body,source,at) VALUES(?,?,?,?,?)');
    ins.run(p.id, 'user', d.message, null, Date.now());
    ins.run(p.id, 'assistant', out.reply, out.source, Date.now() + 1);
    if (out.red_flag) addRecord(db, p.id, 'safety', 'Assistant flagged an emergency symptom', 'User was told to call 108');
    res.json(out);
  }));

  return r;
};
module.exports.ser = ser;
