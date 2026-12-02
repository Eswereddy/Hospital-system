'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { HttpError, sign, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { parse, json, addRecord, logConsent, genAbha } = require('../db');
const { notifyUser } = require('../events');
const otp = require('../services/otp');
const audit = require('../services/audit');

const phone = z.string().regex(/^[6-9]\d{9}$/, 'enter a 10 digit mobile number');
const VILLAGES = ['Banaganapalle', 'Koilkuntla', 'Nandyal'];
const personSchema = z.object({ name: z.string().trim().min(2).max(60), age: z.coerce.number().int().min(1).max(110), sex: z.enum(['M', 'F']), village: z.string().trim().min(2).max(40) });

function latestLevel(db, pid) {
  const s = db.prepare('SELECT level,at FROM screenings WHERE patient_id=? ORDER BY at DESC LIMIT 1').get(pid);
  return s ? { level: s.level, at: s.at } : null;
}
const basic = (db, p) => ({ id: p.id, name: p.name, age: p.age, sex: p.sex, village: p.village, abha: p.abha, sample: !!p.sample, latest: latestLevel(db, p.id) });

function createPatient(db, data, extra = {}) {
  const info = db.prepare('INSERT INTO patients(user_id,name,age,sex,village,phone,abha,created_by,sample,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(extra.userId || null, data.name, data.age, data.sex, data.village, data.phone || null, genAbha(db), extra.createdBy || null, extra.sample ? 1 : 0, Date.now());
  const id = Number(info.lastInsertRowid);
  db.prepare('INSERT INTO consents(patient_id) VALUES(?)').run(id);
  logConsent(db, id, 'Health ID created. Doctor and hospital access on by default, insurer and research off.');
  addRecord(db, id, 'profile', 'Health ID created');
  return id;
}

module.exports = function peopleRoutes(db) {
  const r = express.Router();

  /* ---- auth ---- */
  r.post('/auth/register', wrap((req, res) => {
    const d = check(personSchema.extend({ phone, password: z.string().min(6).max(72), lang: z.enum(['en', 'te']).default('en') }), req.body);
    if (db.prepare('SELECT 1 FROM users WHERE phone=?').get(d.phone)) throw new HttpError(409, 'This mobile number is already registered. Sign in instead.');
    const tx = db.transaction(() => {
      const u = db.prepare('INSERT INTO users(role,name,phone,password_hash,village,lang,created_at) VALUES(?,?,?,?,?,?,?)').run('citizen', d.name, d.phone, bcrypt.hashSync(d.password, 10), d.village, d.lang, Date.now());
      createPatient(db, d, { userId: Number(u.lastInsertRowid) });
      return Number(u.lastInsertRowid);
    });
    const id = tx();
    const user = db.prepare('SELECT id,role,name,phone,village,lang FROM users WHERE id=?').get(id);
    res.status(201).json({ token: sign(user), user });
  }));

  r.post('/auth/login', wrap((req, res) => {
    const d = check(z.object({ phone: z.string(), password: z.string() }), req.body);
    const u = db.prepare('SELECT * FROM users WHERE phone=?').get(d.phone);
    if (!u || !bcrypt.compareSync(d.password, u.password_hash)) {
      audit.log(db, { user: u ? { id: u.id, name: u.name, role: u.role } : null, action: 'login_failed', target: `phone ending ${d.phone.slice(-4)}`, status: 401 });
      throw new HttpError(401, 'Wrong mobile number or password');
    }
    audit.log(db, { user: u, action: 'login', status: 200 });
    const { password_hash, created_at, ...user } = u;
    res.json({ token: sign(u), user });
  }));

  /* ---- phone OTP login (no password; code arrives by SMS) ---- */
  r.post('/auth/otp/request', wrap(async (req, res) => {
    const d = check(z.object({ phone }), req.body);
    res.json(await otp.request(db, d.phone));
  }));
  r.post('/auth/otp/verify', wrap((req, res) => {
    const d = check(z.object({ phone, code: z.string().regex(/^\d{6}$/, 'enter the 6 digit code') }), req.body);
    const u = db.prepare('SELECT * FROM users WHERE phone=?').get(d.phone);
    try { otp.verify(db, d.phone, d.code); if (!u) throw new HttpError(401, 'Wrong or expired code'); }
    catch (e) { audit.log(db, { user: u ? { id: u.id, name: u.name, role: u.role } : null, action: 'otp_login_failed', target: `phone ending ${d.phone.slice(-4)}`, status: 401 }); throw e; }
    audit.log(db, { user: u, action: 'otp_login', status: 200 });
    const { password_hash, created_at, ...user } = u;
    res.json({ token: sign(u), user });
  }));

  /* everything below needs a session (applied in app.js) */
  r.get('/auth/me', wrap((req, res) => {
    const patient = req.user.role === 'citizen' ? db.prepare('SELECT * FROM patients WHERE user_id=?').get(req.user.id) : null;
    res.json({ user: req.user, patient: patient && basic(db, patient) });
  }));
  r.patch('/auth/me', wrap((req, res) => {
    const d = check(z.object({ lang: z.enum(['en', 'te']) }), req.body);
    db.prepare('UPDATE users SET lang=? WHERE id=?').run(d.lang, req.user.id);
    res.json({ ok: true });
  }));

  /* ---- patients ---- */
  r.get('/patients', wrap((req, res) => {
    const q = `%${String(req.query.q || '').trim()}%`;
    let rows;
    if (req.user.role === 'citizen') rows = db.prepare('SELECT * FROM patients WHERE user_id=?').all(req.user.id);
    else if (req.user.role === 'volunteer') rows = db.prepare('SELECT * FROM patients WHERE (village=? OR created_by=?) AND (name LIKE ? OR abha LIKE ?) ORDER BY name').all(req.user.village, req.user.id, q, q);
    else rows = db.prepare('SELECT * FROM patients WHERE name LIKE ? OR abha LIKE ? ORDER BY name LIMIT 200').all(q, q);
    res.json(rows.map((p) => basic(db, p)));
  }));

  r.post('/patients', requireRole('volunteer'), wrap((req, res) => {
    const d = check(personSchema.extend({ phone: phone.optional() }), { ...req.body, village: req.body.village || req.user.village });
    const id = createPatient(db, d, { createdBy: req.user.id });
    res.status(201).json(basic(db, db.prepare('SELECT * FROM patients WHERE id=?').get(id)));
  }));

  r.get('/patients/:id', wrap((req, res) => {
    let p, locked = false;
    try { p = patientFor(db, req.user, req.params.id, 'records'); }
    catch (e) { if (e.extra && e.extra.code === 'consent_required') { p = patientFor(db, req.user, req.params.id, 'basic'); locked = true; } else throw e; }
    const out = { ...basic(db, p), locked };
    if (!locked) {
      out.consents = p.consents;
      out.last_input = parse(p.last_input);
      out.phone = p.phone;
    }
    res.json(out);
  }));

  r.get('/patients/:id/records', wrap((req, res) => {
    patientFor(db, req.user, req.params.id, 'records');
    res.json(db.prepare('SELECT id,at,type,title,detail FROM records WHERE patient_id=? ORDER BY at DESC LIMIT 100').all(req.params.id));
  }));

  /* ---- consent ---- */
  r.put('/patients/:id/consents', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ doctor: z.boolean().optional(), hospital: z.boolean().optional(), insurer: z.boolean().optional(), research: z.boolean().optional() }), req.body);
    for (const [k, v] of Object.entries(d)) {
      if (v === undefined) continue;
      db.prepare(`UPDATE consents SET ${k}=? WHERE patient_id=?`).run(v ? 1 : 0, p.id);
      logConsent(db, p.id, `${k} access ${v ? 'allowed' : 'withdrawn'} by ${req.user.name}`);
    }
    res.json(db.prepare('SELECT * FROM consents WHERE patient_id=?').get(p.id));
  }));
  r.get('/patients/:id/consent-log', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    res.json(db.prepare('SELECT at,text FROM consent_log WHERE patient_id=? ORDER BY at DESC LIMIT 50').all(p.id));
  }));

  r.post('/patients/:id/consent-requests', requireRole('doctor'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'basic');
    const d = check(z.object({ purpose: z.string().trim().min(3).max(200) }), req.body);
    if (p.consents.doctor) throw new HttpError(409, 'Doctor access is already allowed for this person');
    if (db.prepare("SELECT 1 FROM consent_requests WHERE patient_id=? AND from_user=? AND status='pending'").get(p.id, req.user.id)) throw new HttpError(409, 'A request is already waiting');
    db.prepare('INSERT INTO consent_requests(patient_id,from_user,purpose,status,at) VALUES(?,?,?,?,?)').run(p.id, req.user.id, d.purpose, 'pending', Date.now());
    if (p.user_id) notifyUser(db, p.user_id, { kind: 'consent', title: `Dr. ${req.user.name} asks to see your health records`, body: d.purpose });
    res.status(201).json({ ok: true });
  }));
  r.get('/patients/:id/consent-requests', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    res.json(db.prepare("SELECT c.id,c.purpose,c.status,c.at,u.name AS doctor FROM consent_requests c JOIN users u ON u.id=c.from_user WHERE c.patient_id=? ORDER BY c.at DESC").all(p.id));
  }));
  r.post('/consent-requests/:id/respond', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const d = check(z.object({ approve: z.boolean() }), req.body);
    const cr = db.prepare('SELECT * FROM consent_requests WHERE id=?').get(req.params.id);
    if (!cr) throw new HttpError(404, 'Request not found');
    patientFor(db, req.user, cr.patient_id);
    if (cr.status !== 'pending') throw new HttpError(409, 'Already answered');
    db.prepare('UPDATE consent_requests SET status=? WHERE id=?').run(d.approve ? 'approved' : 'declined', cr.id);
    if (d.approve) { db.prepare('UPDATE consents SET doctor=1 WHERE patient_id=?').run(cr.patient_id); }
    logConsent(db, cr.patient_id, `Doctor request ${d.approve ? 'approved' : 'declined'}: ${cr.purpose}`);
    notifyUser(db, cr.from_user, { kind: 'consent', title: `Records request ${d.approve ? 'approved' : 'declined'}`, body: cr.purpose });
    res.json({ ok: true });
  }));

  /* ---- emergency contacts ---- */
  r.get('/patients/:id/contacts', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    res.json(db.prepare('SELECT id,name,phone FROM contacts WHERE patient_id=?').all(p.id));
  }));
  r.post('/patients/:id/contacts', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ name: z.string().trim().min(2).max(40), phone }), req.body);
    if (db.prepare('SELECT COUNT(*) c FROM contacts WHERE patient_id=?').get(p.id).c >= 5) throw new HttpError(400, 'Up to 5 contacts');
    db.prepare('INSERT INTO contacts(patient_id,name,phone) VALUES(?,?,?)').run(p.id, d.name, d.phone);
    res.status(201).json(db.prepare('SELECT id,name,phone FROM contacts WHERE patient_id=?').all(p.id));
  }));
  r.delete('/patients/:id/contacts/:cid', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    db.prepare('DELETE FROM contacts WHERE id=? AND patient_id=?').run(req.params.cid, p.id);
    res.json(db.prepare('SELECT id,name,phone FROM contacts WHERE patient_id=?').all(p.id));
  }));

  return r;
};
module.exports.createPatient = createPatient;
module.exports.basic = basic;
module.exports.VILLAGES = VILLAGES;
