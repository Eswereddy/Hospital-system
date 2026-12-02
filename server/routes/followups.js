'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { addRecord } = require('../db');
const { notifyRole } = require('../events');
const fu = require('../services/followup');

module.exports = function followupRoutes(db) {
  const r = express.Router();

  /* prioritised visit list */
  r.get('/followups', requireRole('volunteer', 'admin'), wrap((req, res) => {
    const village = req.query.village ? String(req.query.village) : null;
    let people = fu.scopeFor(db, req.user);
    if (village) people = people.filter((p) => p.village === village);
    const rows = fu.compute(db, people).sort((a, b) => b.priority - a.priority);
    const summary = { total: rows.length, overdue: rows.filter((x) => x.status === 'overdue').length, dueSoon: rows.filter((x) => x.status === 'due_soon').length, never: rows.filter((x) => x.never).length, urgentOverdue: rows.filter((x) => x.level === 'urgent' && x.status === 'overdue').length, highOverdue: rows.filter((x) => x.level === 'high' && x.status === 'overdue').length };
    const list = rows.filter((x) => x.status !== 'ok').slice(0, 200);
    if (req.user.role === 'admin') list.forEach((x) => { x.phone = null; });
    res.json({ summary, items: list });
  }));

  /* one person's next due date (shown to the person themselves too) */
  r.get('/patients/:id/followup', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'basic');
    const mine = req.user.role === 'citizen' || req.user.role === 'volunteer';
    if (!mine) throw new HttpError(403, 'Not allowed for your role');
    const [x] = fu.compute(db, [p]);
    res.json({ dueAt: x.dueAt, status: x.status, overdueDays: x.overdueDays, reason: x.reason, never: x.never });
  }));

  /* log an ASHA visit */
  r.post('/patients/:id/visits', requireRole('volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ outcome: z.enum(['screened', 'visited', 'not_home', 'refused', 'referred']), note: z.string().trim().max(300).default(''), nextDueDays: z.coerce.number().int().min(0).max(365).optional(), clientId: z.string().regex(/^[\w-]{8,64}$/).optional(), capturedAt: z.coerce.number().int().optional() }), req.body);
    if (d.clientId) { const dup = db.prepare('SELECT id FROM visits WHERE client_id=?').get(d.clientId); if (dup) return res.status(200).json({ id: dup.id, duplicate: true }); }
    const now = Date.now();
    const at = d.capturedAt && d.capturedAt <= now && d.capturedAt > now - 30 * fu.DAY ? d.capturedAt : now;
    const nextDue = d.nextDueDays != null ? at + d.nextDueDays * fu.DAY : null;
    const info = db.prepare('INSERT INTO visits(patient_id,by_user,at,outcome,note,next_due,client_id) VALUES(?,?,?,?,?,?,?)').run(p.id, req.user.id, at, d.outcome, d.note, nextDue, d.clientId || null);
    const label = { screened: 'Home visit: screened', visited: 'Home visit done', not_home: 'Home visit: person not at home', refused: 'Home visit: person declined', referred: 'Referred to doctor or PHC' }[d.outcome];
    addRecord(db, p.id, 'visit', label, `${req.user.name}${d.note ? ': ' + d.note : ''}`, at);
    // repeated failed visits to someone high risk are escalated to the district officer
    const [x] = fu.compute(db, [p], now);
    if (x.misses >= 3 && (x.level === 'high' || x.level === 'urgent')) {
      notifyRole(db, 'admin', { kind: 'escalation', title: `Cannot reach ${p.name}, ${p.village}`, body: `${x.misses} visits without contact. Latest result: ${x.level}.`, dedupe: `miss:${p.id}:${x.misses}` });
    }
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  }));
  r.get('/patients/:id/visits', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    res.json(db.prepare('SELECT v.id,v.at,v.outcome,v.note,u.name AS by FROM visits v JOIN users u ON u.id=v.by_user WHERE v.patient_id=? ORDER BY v.id DESC LIMIT 30').all(p.id));
  }));

  /* monthly work report: volunteer sees own, admin sees every volunteer */
  r.get('/work-report', requireRole('volunteer', 'admin'), wrap((req, res) => {
    const { month, from, to } = fu.monthRange(req.query.month);
    if (req.user.role === 'volunteer') return res.json({ month, ...fu.workReport(db, req.user.id, from, to) });
    const vols = db.prepare("SELECT id,name,village FROM users WHERE role='volunteer' ORDER BY name").all();
    res.json({ month, volunteers: vols.map((v) => ({ id: v.id, name: v.name, village: v.village, ...fu.workReport(db, v.id, from, to) })) });
  }));

  return r;
};
