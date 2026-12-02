'use strict';
const express = require('express');
const { requireRole } = require('../auth');
const { wrap } = require('../util');
const { subscribe } = require('../events');
const ai = require('../ai/provider');
const { CLAIM_STEPS } = require('../services/cover');

const q = (db, sql, ...a) => db.prepare(sql).get(...a);

function kpis(db) {
  const patients = q(db, 'SELECT COUNT(*) c FROM patients WHERE sample=0').c;
  const screened = q(db, 'SELECT COUNT(DISTINCT patient_id) c FROM screenings').c;
  const lv = Object.fromEntries(db.prepare('SELECT level, COUNT(*) c FROM (SELECT level FROM screenings s WHERE at=(SELECT MAX(at) FROM screenings WHERE patient_id=s.patient_id)) GROUP BY level').all().map((x) => [x.level, x.c]));
  const flagged = (lv.high || 0) + (lv.urgent || 0);
  const reviewed = q(db, "SELECT COUNT(*) c FROM screenings WHERE level IN('high','urgent') AND review IS NOT NULL").c;
  const needReview = q(db, "SELECT COUNT(*) c FROM screenings WHERE level IN('high','urgent')").c;
  const consulted = q(db, "SELECT COUNT(DISTINCT patient_id) c FROM appointments WHERE status='completed'").c;
  const claimsByStep = CLAIM_STEPS.map((name, i) => ({ name, count: q(db, 'SELECT COUNT(*) c FROM claims WHERE step=?', i).c }));
  const pre = q(db, 'SELECT AVG(preauth_hours) a FROM claims WHERE preauth_hours IS NOT NULL').a;
  const overdue = require('../services/followup').compute(db, db.prepare('SELECT * FROM patients').all()).filter((x) => x.status === 'overdue');
  const rehab = db.prepare('SELECT plan, COUNT(*) c FROM rehab GROUP BY plan').all();
  return {
    totals: { patients, screened, flagged, urgent: lv.urgent || 0, reviewedPct: needReview ? Math.round((reviewed / needReview) * 100) : null, consulted,
      avgRating: q(db, 'SELECT ROUND(AVG(rating),2) a FROM appointments WHERE rating IS NOT NULL').a, openSos: q(db, "SELECT COUNT(*) c FROM sos_events WHERE status='open'").c,
      openGrievances: q(db, 'SELECT COUNT(*) c FROM grievances WHERE step<2').c, wearableAlerts: q(db, 'SELECT COUNT(*) c FROM wearable_alerts').c, overdueFollowups: overdue.length, highOverdue: overdue.filter((x) => x.level === 'high' || x.level === 'urgent').length },
    funnel: [{ stage: 'Registered', n: patients }, { stage: 'Screened', n: screened }, { stage: 'High or urgent', n: flagged }, { stage: 'Consulted', n: consulted }],
    levels: ['normal', 'moderate', 'high', 'urgent'].map((l) => ({ level: l, n: lv[l] || 0 })),
    claimsByStep, avgPreauthHours: pre == null ? null : Math.round(pre * 10) / 10, rehab,
    byVillage: db.prepare(`SELECT p.village, COUNT(*) patients, SUM(CASE WHEN s.level IN('high','urgent') THEN 1 ELSE 0 END) flagged FROM patients p
      LEFT JOIN screenings s ON s.patient_id=p.id AND s.at=(SELECT MAX(at) FROM screenings WHERE patient_id=p.id) WHERE p.sample=0 GROUP BY p.village ORDER BY p.village`).all()
  };
}

const { VILLAGES } = require('../services/geo');
function heatmap(db) {
  const rows = db.prepare(`SELECT p.village, COUNT(*) people,
      SUM(CASE WHEN s.level IN('high','urgent') THEN 1 ELSE 0 END) flagged, SUM(CASE WHEN s.level='urgent' THEN 1 ELSE 0 END) urgent
    FROM patients p JOIN screenings s ON s.patient_id=p.id AND s.at=(SELECT MAX(at) FROM screenings WHERE patient_id=p.id) GROUP BY p.village`).all();
  return rows.filter((r) => VILLAGES[r.village]).map((r) => ({ village: r.village, lat: VILLAGES[r.village][0], lng: VILLAGES[r.village][1], screened: r.people, flagged: r.flagged, urgent: r.urgent, pct: Math.round((r.flagged / r.people) * 100) }));
}

module.exports = function opsRoutes(db) {
  const r = express.Router();
  r.get('/pilot/heatmap', requireRole('admin'), wrap((req, res) => res.json(heatmap(db))));
  r.get('/pilot/kpis', requireRole('admin'), wrap((req, res) => res.json(kpis(db))));
  r.get('/pilot/export.csv', requireRole('admin'), wrap((req, res) => {
    const rows = db.prepare(`SELECT p.abha, p.village, p.age, p.sex, s.level, s.at FROM patients p JOIN screenings s ON s.patient_id=p.id
      WHERE p.sample=0 AND s.at=(SELECT MAX(at) FROM screenings WHERE patient_id=p.id) ORDER BY p.village, p.abha`).all();
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    res.type('text/csv').set('content-disposition', 'attachment; filename="pilot-export.csv"')
      .send(['abha_demo_id,village,age,sex,latest_level,screened_at', ...rows.map((x) => [x.abha, x.village, x.age, x.sex, x.level, new Date(x.at).toISOString()].map(esc).join(','))].join('\n'));
  }));

  r.get('/events', (req, res) => {
    res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.flushHeaders();
    res.write('event: hello\ndata: {}\n\n');
    subscribe(req.user.id, res);
  });

  r.get('/notifications', wrap((req, res) => {
    res.json({
      unread: q(db, 'SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read=0', req.user.id).c,
      items: db.prepare('SELECT id,at,kind,title,body,read FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30').all(req.user.id)
    });
  }));
  r.post('/notifications/read', wrap((req, res) => { db.prepare('UPDATE notifications SET read=1 WHERE user_id=?').run(req.user.id); res.json({ ok: true }); }));

  r.get('/ai/status', wrap((req, res) => {
    const out = { ...ai.status(), fallback: 'rules' };
    if (req.user.role === 'admin') out.recent = db.prepare('SELECT at,kind,provider,ok,ms,error FROM ai_log ORDER BY id DESC LIMIT 20').all();
    res.json(out);
  }));
  return r;
};
module.exports.kpis = kpis;
