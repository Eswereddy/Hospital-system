'use strict';
/** Outbreak early warning (fever case reports) and the audit log. */
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { json, parse } = require('../db');
const { VILLAGES } = require('../services/geo');
const outbreak = require('../services/outbreak');
const audit = require('../services/audit');
const { buildOutbreakPdf } = require('../services/outbreakReport');

const DAY = 864e5;
const symptoms = z.object(Object.fromEntries(Object.keys(outbreak.SYMPTOMS).map((k) => [k, z.boolean().optional()]))).strict().default({});
const caseSchema = z.object({
  patient_id: z.coerce.number().int().positive().optional(),
  village: z.enum(Object.keys(VILLAGES)).optional(),
  days: z.coerce.number().int().min(1).max(30).default(1),
  temp_f: z.coerce.number().min(95).max(109).optional(),
  symptoms,
  note: z.string().trim().max(200).optional(),
  client_id: z.string().trim().min(8).max(64).optional()
});

module.exports = function oversightRoutes(db) {
  const r = express.Router();

  /* ---- fever case report: ASHA, doctor or the person themselves ---- */
  r.post('/fever-cases', requireRole('citizen', 'volunteer', 'doctor'), wrap((req, res) => {
    const d = check(caseSchema, req.body);
    if (d.client_id) { // a retry from a phone that lost signal must not count twice
      const dup = db.prepare('SELECT * FROM fever_cases WHERE client_id=?').get(d.client_id);
      if (dup) return res.status(200).json({ id: dup.id, village: dup.village, status: outbreak.stats(db).find((x) => x.village === dup.village), duplicate: true });
    }
    let pid = d.patient_id || null, village = d.village;
    if (req.user.role === 'citizen') {
      const own = db.prepare('SELECT id FROM patients WHERE user_id=?').get(req.user.id);
      if (!own || (pid && pid !== own.id)) throw new HttpError(403, 'No access to this person');
      pid = own.id;
    }
    if (pid) { const p = patientFor(db, req.user, pid, req.user.role === 'doctor' ? 'basic' : 'records'); village = p.village; }
    if (!village) village = req.user.role === 'volunteer' ? req.user.village : undefined;
    if (!village || !VILLAGES[village]) throw new HttpError(400, 'village: choose the village of this case');
    if (req.user.role === 'volunteer' && !pid && village !== req.user.village) throw new HttpError(403, 'You can report cases for your own village or for people you can access');
    if (pid && db.prepare('SELECT 1 FROM fever_cases WHERE patient_id=? AND at>?').get(pid, Date.now() - DAY)) throw new HttpError(409, 'A fever case for this person was already reported in the last 24 hours');
    const info = db.prepare('INSERT INTO fever_cases(at,village,patient_id,by_user,days,temp_f,symptoms,note,client_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(Date.now(), village, pid, req.user.id, d.days, d.temp_f ?? null, json(d.symptoms), d.note || null, d.client_id || null);
    const status = outbreak.check(db, village) || outbreak.stats(db).find((x) => x.village === village);
    res.status(201).json({ id: Number(info.lastInsertRowid), village, status });
  }));

  r.get('/outbreak', requireRole('admin', 'doctor'), wrap((req, res) => {
    const villages = outbreak.stats(db);
    const recentCases = db.prepare('SELECT id,at,village,days,temp_f,symptoms FROM fever_cases ORDER BY at DESC LIMIT 30').all().map((c) => ({ ...c, symptoms: parse(c.symptoms, {}) })); // no names or ids of people
    res.json({ thresholds: outbreak.thresholds(), villages, recentCases, symptomLabels: outbreak.SYMPTOMS, generatedAt: Date.now() });
  }));

  r.get('/outbreak/report.pdf', requireRole('admin'), wrap(async (req, res) => {
    const pdf = await buildOutbreakPdf({ villages: outbreak.stats(db), thresholds: outbreak.thresholds(), by: req.user.name });
    res.set({ 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="fever-report-${new Date().toISOString().slice(0, 10)}.pdf"`, 'cache-control': 'private, no-store' });
    res.send(pdf);
  }));

  /* ---- audit log: district officer only ---- */
  r.get('/audit', requireRole('admin'), wrap((req, res) => {
    const q = req.query;
    res.json(audit.query(db, { limit: q.limit, before: q.before, role: q.role, q: q.q, patientId: q.patient_id, userId: q.user_id, from: q.from, to: q.to }));
  }));
  r.get('/audit/verify', requireRole('admin'), wrap((req, res) => res.json(audit.verify(db))));
  r.get('/audit/export.csv', requireRole('admin'), wrap((req, res) => {
    const rows = db.prepare('SELECT id,at,user_id,user_name,role,action,target,patient_id,status,detail,hash FROM audit_log ORDER BY id').all();
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    res.type('text/csv').set('content-disposition', 'attachment; filename="audit-log.csv"')
      .send(['id,time_utc,user_id,user,role,action,target,patient_id,status,detail,hash', ...rows.map((x) => [x.id, new Date(x.at).toISOString(), x.user_id, x.user_name, x.role, x.action, x.target, x.patient_id, x.status, x.detail, x.hash].map(esc).join(','))].join('\n'));
  }));
  return r;
};
