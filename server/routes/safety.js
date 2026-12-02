'use strict';
const express = require('express');
const crypto = require('node:crypto');
const { z } = require('zod');
const config = require('../config');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { parse, json, addRecord } = require('../db');
const { VILLAGES, nearestHospitals, etaMinutes } = require('../services/geo');
const { notifyUser, notifyRole, emitRole } = require('../events');
const { PLAN_SIZES, dayKey } = require('../services/reminders');
const wearable = require('../services/wearable');
const notify = require('../services/notify');
const sos = require('../services/sos');
const transport = require('../services/transport');
const T_OPEN = transport.OPEN;
/* public view of the ambulance for family: no driver phone, no reason */
const ambView = (a) => ({ status: a.status, status_text: a.status_text, provider: a.provider, destination: a.destination, eta_min: a.eta_min, vehicle_no: a.vehicle_no, lat: a.lat, lng: a.lng, at: a.at, updated: a.updated });

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const READING = z.object({ at: z.coerce.number().int().optional(), hr: z.coerce.number().min(25).max(240).optional(), spo2: z.coerce.number().min(50).max(100).optional(), steps: z.coerce.number().int().min(0).max(100000).optional(), activity: z.enum(['rest', 'walk', 'exercise']).default('rest') })
  .refine((r) => r.hr !== undefined || r.spo2 !== undefined, { message: 'need hr or spo2' });

const LOC = { lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional() };

module.exports = function safetyRoutes(db) {
  const r = express.Router();
  const saveLocation = (patientId, b) => { if (b.lat != null && b.lng != null) db.prepare('UPDATE patients SET last_lat=?, last_lng=?, last_loc_at=? WHERE id=?').run(b.lat, b.lng, Date.now(), patientId); };

  /* ---- SOS ---- */
  r.post('/patients/:id/sos', requireRole('citizen', 'volunteer'), wrap(async (req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional(), auto: z.boolean().optional() }), req.body);
    const base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    const out = await sos.raiseSos(db, p, { lat: d.lat, lng: d.lng, auto: d.auto, baseUrl: base });
    res.status(201).json({ ...out, note: 'Call 108 now. Your family gets a message if messaging is set up on the server. The SOS itself does not send an ambulance: open the Ambulance tab to ask the nearby providers.' });
  }));

  /* the patient's phone keeps posting its position so family and officers can follow */
  r.post('/sos/:id/location', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const s = db.prepare('SELECT * FROM sos_events WHERE id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'SOS not found');
    patientFor(db, req.user, s.patient_id);
    if (s.status === 'closed') throw new HttpError(409, 'SOS is closed');
    const d = check(z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }), req.body);
    db.prepare("UPDATE sos_events SET lat=?, lng=?, source='gps', updated_at=? WHERE id=?").run(d.lat, d.lng, Date.now(), s.id);
    res.json({ ok: true });
  }));
  r.post('/sos/:id/close', requireRole('citizen', 'volunteer', 'admin'), wrap((req, res) => {
    const s = db.prepare('SELECT * FROM sos_events WHERE id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'SOS not found');
    if (req.user.role !== 'admin') patientFor(db, req.user, s.patient_id);
    db.prepare("UPDATE sos_events SET status='closed' WHERE id=?").run(s.id);
    res.json({ ok: true });
  }));

  r.get('/sos', requireRole('admin', 'volunteer'), wrap((req, res) => {
    const base = 'SELECT s.*, p.name, p.village, p.age FROM sos_events s JOIN patients p ON p.id=s.patient_id';
    const rows = req.user.role === 'admin' ? db.prepare(`${base} ORDER BY s.status='open' DESC, s.at DESC LIMIT 50`).all() : db.prepare(`${base} WHERE p.village=? ORDER BY s.status='open' DESC, s.at DESC LIMIT 50`).all(req.user.village);
    res.json(rows);
  }));
  r.post('/sos/:id/ack', requireRole('admin', 'volunteer'), wrap((req, res) => {
    const s = db.prepare('SELECT s.*, p.user_id, p.village FROM sos_events s JOIN patients p ON p.id=s.patient_id WHERE s.id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'SOS not found');
    if (req.user.role === 'volunteer' && s.village !== req.user.village) throw new HttpError(403, 'Not your village');
    if (s.status !== 'open') throw new HttpError(409, 'Already acknowledged');
    db.prepare("UPDATE sos_events SET status='acknowledged', ack_by=?, ack_at=? WHERE id=?").run(req.user.id, Date.now(), s.id);
    if (s.user_id) notifyUser(db, s.user_id, { kind: 'sos', title: 'Help is on the way', body: `${req.user.name} acknowledged your SOS` });
    res.json({ ok: true });
  }));

  /* ---- rehab ---- */
  r.get('/patients/:id/rehab', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const plan = db.prepare('SELECT * FROM rehab WHERE patient_id=?').get(p.id);
    const logs = db.prepare('SELECT day,done,pain FROM rehab_logs WHERE patient_id=? ORDER BY day DESC LIMIT 14').all(p.id).map((l) => ({ day: l.day, done: parse(l.done, []), pain: l.pain }));
    const size = plan ? PLAN_SIZES[plan.plan] || 5 : 0;
    const adherence = size && logs.length ? Math.round((logs.reduce((s, l) => s + Math.min(l.done.length, size), 0) / (size * logs.length)) * 100) : null;
    res.json({ plan: plan ? { plan: plan.plan, times: parse(plan.times, []), size } : null, today: logs.find((l) => l.day === dayKey(new Date())) || { done: [], pain: 0 }, logs, adherence });
  }));
  r.put('/patients/:id/rehab', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ plan: z.enum(['stroke', 'knee', 'heart', 'diab']), times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(4) }), req.body);
    db.prepare('INSERT INTO rehab(patient_id,plan,times,started_at) VALUES(?,?,?,?) ON CONFLICT(patient_id) DO UPDATE SET plan=excluded.plan,times=excluded.times').run(p.id, d.plan, json(d.times), Date.now());
    res.json({ ok: true });
  }));
  r.post('/patients/:id/rehab/log', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const plan = db.prepare('SELECT plan FROM rehab WHERE patient_id=?').get(p.id);
    if (!plan) throw new HttpError(409, 'Choose a rehab plan first');
    const size = PLAN_SIZES[plan.plan] || 5;
    const d = check(z.object({ done: z.array(z.coerce.number().int().min(0).max(size - 1)).max(size), pain: z.coerce.number().int().min(0).max(10).default(0) }), req.body);
    const day = dayKey(new Date());
    db.prepare('INSERT INTO rehab_logs(patient_id,day,done,pain) VALUES(?,?,?,?) ON CONFLICT(patient_id,day) DO UPDATE SET done=excluded.done,pain=excluded.pain').run(p.id, day, json([...new Set(d.done)]), d.pain);
    if (d.pain >= 8) notifyRole(db, 'volunteer', { kind: 'pain', title: `High pain reported: ${p.name}`, body: `Pain ${d.pain}/10 during rehab. Please follow up.`, dedupe: `pain:${p.id}:${day}` }, p.village);
    res.json({ day, done: [...new Set(d.done)], pain: d.pain });
  }));

  /* ---- wearable ---- */
  r.get('/patients/:id/wearable', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const since = Date.now() - 24 * 36e5;
    res.json({
      readings: db.prepare('SELECT at,hr,spo2,steps,activity FROM wearable_readings WHERE patient_id=? AND at>? ORDER BY at DESC LIMIT 300').all(p.id, since).reverse(),
      alerts: db.prepare('SELECT at,kind,text FROM wearable_alerts WHERE patient_id=? ORDER BY at DESC LIMIT 20').all(p.id),
      device: !!db.prepare('SELECT 1 FROM device_tokens WHERE patient_id=?').get(p.id)
    });
  }));
  r.post('/patients/:id/wearable/readings', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const body = check(z.object({ readings: z.array(READING).min(1).max(500), ...LOC }), req.body);
    const list = body.readings.map((x) => ({ ...x, at: x.at || Date.now() }));
    saveLocation(p.id, body);
    const alerts = wearable.ingest(db, p.id, list);
    res.status(201).json({ stored: list.length, alerts });
  }));
  /* ---- automatic SOS from the wearable: off by default, a countdown the person can cancel, then the normal SOS ---- */
  const autoView = (p) => {
    const pend = db.prepare("SELECT id,at,kind,reason,fire_at FROM auto_sos WHERE patient_id=? AND status='pending'").get(p.id);
    return { enabled: !!p.auto_sos, countdownSec: Math.round(sos.COUNTDOWN_MS / 1000), pending: pend || null, serverTime: Date.now(),
      recent: db.prepare('SELECT id,at,kind,reason,status,sos_id FROM auto_sos WHERE patient_id=? ORDER BY id DESC LIMIT 10').all(p.id),
      contacts: db.prepare('SELECT COUNT(*) c FROM contacts WHERE patient_id=?').get(p.id).c };
  };
  r.get('/patients/:id/auto-sos', wrap((req, res) => res.json(autoView(patientFor(db, req.user, req.params.id)))));
  r.put('/patients/:id/auto-sos', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const { enabled } = check(z.object({ enabled: z.boolean() }), req.body);
    db.prepare('UPDATE patients SET auto_sos=? WHERE id=?').run(enabled ? 1 : 0, p.id);
    if (!enabled) sos.cancelCountdown(db, p, req.user.id);   // turning it off also stops a countdown in progress
    addRecord(db, p.id, 'sos', enabled ? 'Automatic SOS turned on' : 'Automatic SOS turned off', `Changed by ${req.user.name}`);
    res.json(autoView({ ...p, auto_sos: enabled ? 1 : 0 }));
  }));
  r.post('/patients/:id/auto-sos/cancel', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    if (!sos.cancelCountdown(db, p, req.user.id)) throw new HttpError(409, 'There is no countdown to cancel');
    res.json(autoView(p));
  }));

  r.post('/patients/:id/device-token', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const token = `jkd_${crypto.randomBytes(24).toString('hex')}`;
    db.prepare('INSERT INTO device_tokens(patient_id,token_hash,created_at) VALUES(?,?,?) ON CONFLICT(patient_id) DO UPDATE SET token_hash=excluded.token_hash,created_at=excluded.created_at').run(p.id, sha(token), Date.now());
    res.status(201).json({ token, patientId: p.id, note: 'Shown once. Use it as the x-device-token header on POST /api/ingest.' });
  }));

  /* ---- medicines ---- */
  const MED = z.object({ name: z.string().trim().min(2).max(60), dose: z.string().trim().max(40).default(''), times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(6), perDose: z.coerce.number().int().min(1).max(4).default(1), stock: z.coerce.number().int().min(0).max(1000).default(0) });
  const medOut = (m, day) => {
    const times = parse(m.times, []);
    const taken = db.prepare('SELECT time FROM medicine_logs WHERE medicine_id=? AND day=?').all(m.id, day).map((x) => x.time);
    return { id: m.id, name: m.name, dose: m.dose, times, perDose: m.per_dose, stock: m.stock, daysLeft: Math.floor(m.stock / Math.max(1, times.length * m.per_dose)), takenToday: taken };
  };
  r.get('/patients/:id/medicines', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const day = dayKey(new Date());
    res.json(db.prepare('SELECT * FROM medicines WHERE patient_id=? AND active=1 ORDER BY id').all(p.id).map((m) => medOut(m, day)));
  }));
  r.post('/patients/:id/medicines', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(MED, req.body);
    const info = db.prepare('INSERT INTO medicines(patient_id,name,dose,times,per_dose,stock,created_at) VALUES(?,?,?,?,?,?,?)').run(p.id, d.name, d.dose, json([...new Set(d.times)].sort()), d.perDose, d.stock, Date.now());
    addRecord(db, p.id, 'medicine', `Medicine added: ${d.name}`, d.dose);
    res.status(201).json(medOut(db.prepare('SELECT * FROM medicines WHERE id=?').get(info.lastInsertRowid), dayKey(new Date())));
  }));
  const medFor = (req) => {
    const m = db.prepare('SELECT * FROM medicines WHERE id=? AND active=1').get(req.params.id);
    if (!m) throw new HttpError(404, 'Medicine not found');
    patientFor(db, req.user, m.patient_id);
    return m;
  };
  r.post('/medicines/:id/take', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const m = medFor(req);
    const { time } = check(z.object({ time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }), req.body);
    if (!parse(m.times, []).includes(time)) throw new HttpError(400, 'Not a scheduled time for this medicine');
    const day = dayKey(new Date());
    const ins = db.prepare('INSERT OR IGNORE INTO medicine_logs(medicine_id,day,time,taken_at) VALUES(?,?,?,?)').run(m.id, day, time, Date.now());
    if (ins.changes) db.prepare('UPDATE medicines SET stock=MAX(0, stock-?) WHERE id=?').run(m.per_dose, m.id);
    res.json(medOut(db.prepare('SELECT * FROM medicines WHERE id=?').get(m.id), day));
  }));
  r.post('/medicines/:id/refill', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const m = medFor(req);
    const { qty } = check(z.object({ qty: z.coerce.number().int().min(1).max(1000) }), req.body);
    db.prepare('UPDATE medicines SET stock=stock+? WHERE id=?').run(qty, m.id);
    res.json(medOut(db.prepare('SELECT * FROM medicines WHERE id=?').get(m.id), dayKey(new Date())));
  }));
  r.delete('/medicines/:id', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const m = medFor(req);
    db.prepare('UPDATE medicines SET active=0 WHERE id=?').run(m.id);
    res.json({ ok: true });
  }));

  return r;
};

/* Unauthenticated-by-session route: a device or phone bridge posts readings with its token. */
module.exports.ingestRoute = function ingestRoute(db) {
  const r = express.Router();
  r.post('/ingest', wrap((req, res) => {
    const token = req.headers['x-device-token'];
    const d = check(z.object({ patientId: z.coerce.number().int(), readings: z.array(READING).min(1).max(500), ...LOC }), req.body);
    const row = db.prepare('SELECT token_hash FROM device_tokens WHERE patient_id=?').get(d.patientId);
    if (!token || !row || row.token_hash !== sha(String(token))) throw new HttpError(401, 'Invalid device token');
    const list = d.readings.map((x) => ({ ...x, at: x.at || Date.now() }));
    if (d.lat != null && d.lng != null) db.prepare('UPDATE patients SET last_lat=?, last_lng=?, last_loc_at=? WHERE id=?').run(d.lat, d.lng, Date.now(), d.patientId);
    res.status(201).json({ stored: list.length, alerts: wearable.ingest(db, d.patientId, list) });
  }));
  /* Public live-location page for family. The long random token is the credential; it shows first name and position only. */
  r.get('/track/:token', wrap((req, res) => {
    const s = db.prepare('SELECT s.*, p.name FROM sos_events s JOIN patients p ON p.id=s.patient_id WHERE s.track_token=?').get(req.params.token);
    const amb = transport.publicFor(db, req.params.token);   // the ambulance request that shares this link, if any
    if (s && Date.now() - s.at <= 12 * 36e5) {
      return res.json({ name: s.name.split(' ')[0], lat: s.lat, lng: s.lng, source: s.source, status: s.status, hospital: s.hospital, eta_min: s.eta_min, started: s.at, updated: s.updated_at || s.at, ambulance: amb ? ambView(amb) : null });
    }
    // an ambulance request with no SOS behind it has its own link
    if (amb && Date.now() - amb.request.created_at <= 12 * 36e5) {
      const q = amb.request, pt = db.prepare('SELECT name FROM patients WHERE id=?').get(q.patient_id);
      return res.json({ name: pt.name.split(' ')[0], lat: q.lat, lng: q.lng, source: q.source === 'gps' ? 'gps' : 'village', status: T_OPEN.includes(q.status) ? 'open' : 'closed', hospital: amb.destination, eta_min: null, started: q.created_at, updated: q.updated_at, ambulance: ambView(amb), ambulanceOnly: true });
    }
    throw new HttpError(404, 'This link has expired');
  }));
  return r;
};
