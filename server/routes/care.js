'use strict';
const express = require('express');
const crypto = require('node:crypto');
const { z } = require('zod');
const config = require('../config');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check, istToMs } = require('../util');
const { parse, json, addRecord } = require('../db');
const { notifyUser, notifyRole, emit } = require('../events');
const ai = require('../ai/features');
const { ser } = require('./clinical');
const { buildPrescriptionPdf, FACILITY, URGENCY } = require('../services/prescription');
const { timesFor } = require('../services/labs');

const SLOT_TIMES = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30'];
const room = (id) => `jeevan-kavach-${id}-${crypto.createHmac('sha256', config.jwtSecret).update(String(id)).digest('hex').slice(0, 10)}`;

module.exports = function careRoutes(db) {
  const r = express.Router();

  function apptFor(user, id, level = 'basic') {
    const a = db.prepare(`SELECT a.*, p.name AS patient_name, p.age, p.sex, p.village, p.user_id AS patient_user, u.name AS doctor_name, u.specialty
      FROM appointments a JOIN patients p ON p.id=a.patient_id JOIN users u ON u.id=a.doctor_id WHERE a.id=?`).get(Number(id));
    if (!a) throw new HttpError(404, 'Appointment not found');
    if (user.role === 'doctor') { if (a.doctor_id !== user.id) throw new HttpError(403, 'Not your appointment'); }
    else patientFor(db, user, a.patient_id, 'basic');
    if (level === 'records') patientFor(db, user, a.patient_id, 'records');
    return a;
  }
  const outAppt = (a) => ({ id: a.id, patient_id: a.patient_id, patient_name: a.patient_name, doctor_id: a.doctor_id, doctor_name: a.doctor_name, specialty: a.specialty, at: a.at, reason: a.reason, status: a.status, notes: parse(a.notes), rating: a.rating, room: ['in_progress', 'booked'].includes(a.status) ? room(a.id) : null });

  r.get('/doctors', wrap((req, res) => {
    res.json(db.prepare(`SELECT u.id,u.name,u.specialty,u.location,u.lang,
      (SELECT ROUND(AVG(rating),1) FROM appointments WHERE doctor_id=u.id AND rating IS NOT NULL) AS rating,
      (SELECT COUNT(*) FROM appointments WHERE doctor_id=u.id AND status='completed') AS consults FROM users u WHERE role='doctor' ORDER BY u.name`).all());
  }));

  r.get('/doctors/:id/slots', wrap((req, res) => {
    const { date } = check(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query);
    const taken = new Set(db.prepare("SELECT at FROM appointments WHERE doctor_id=? AND status IN('booked','in_progress','awaiting_notes')").all(req.params.id).map((x) => x.at));
    const now = Date.now();
    res.json(SLOT_TIMES.map((t) => { const at = istToMs(date, t); return { time: t, at, free: at > now + 10 * 60e3 && !taken.has(at) }; }));
  }));

  r.post('/patients/:id/appointments', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ doctorId: z.coerce.number().int(), at: z.coerce.number().int(), reason: z.string().trim().max(200).default('') }), req.body);
    const doc = db.prepare("SELECT id,name FROM users WHERE id=? AND role='doctor'").get(d.doctorId);
    if (!doc) throw new HttpError(404, 'Doctor not found');
    if (d.at < Date.now()) throw new HttpError(400, 'Choose a time in the future');
    try {
      const info = db.prepare('INSERT INTO appointments(patient_id,doctor_id,at,reason,status,created_at) VALUES(?,?,?,?,?,?)').run(p.id, doc.id, d.at, d.reason, 'booked', Date.now());
      addRecord(db, p.id, 'consult', `Teleconsult booked with ${doc.name}`, d.reason, d.at);
      notifyUser(db, doc.id, { kind: 'appointment', title: 'New teleconsult booked', body: `${p.name}, ${new Date(d.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}` });
      res.status(201).json(outAppt(apptFor(req.user, info.lastInsertRowid)));
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'That slot was just taken. Pick another time.');
      throw e;
    }
  }));

  r.get('/appointments', wrap((req, res) => {
    let rows;
    const base = `SELECT a.*, p.name AS patient_name, p.age, p.sex, p.village, p.user_id AS patient_user, u.name AS doctor_name, u.specialty FROM appointments a JOIN patients p ON p.id=a.patient_id JOIN users u ON u.id=a.doctor_id`;
    if (req.user.role === 'doctor') rows = db.prepare(`${base} WHERE a.doctor_id=? ORDER BY a.at DESC LIMIT 100`).all(req.user.id);
    else if (req.user.role === 'citizen') rows = db.prepare(`${base} WHERE p.user_id=? ORDER BY a.at DESC LIMIT 100`).all(req.user.id);
    else if (req.user.role === 'volunteer') rows = db.prepare(`${base} WHERE p.village=? OR p.created_by=? ORDER BY a.at DESC LIMIT 100`).all(req.user.village, req.user.id);
    else throw new HttpError(403, 'Not allowed for your role');
    res.json(rows.map(outAppt));
  }));
  r.get('/appointments/:id', wrap((req, res) => res.json(outAppt(apptFor(req.user, req.params.id)))));

  r.post('/appointments/:id/start', requireRole('doctor'), wrap((req, res) => {
    const a = apptFor(req.user, req.params.id, 'records');
    if (!['booked', 'in_progress'].includes(a.status)) throw new HttpError(409, `Consult is ${a.status}`);
    db.prepare("UPDATE appointments SET status='in_progress' WHERE id=?").run(a.id);
    if (a.patient_user) notifyUser(db, a.patient_user, { kind: 'appointment', title: 'Your doctor has joined', body: 'Open Teleconsult to chat or join the video room.', dedupe: `start:${a.id}` });
    res.json(outAppt(apptFor(req.user, a.id)));
  }));
  r.post('/appointments/:id/cancel', wrap((req, res) => {
    const a = apptFor(req.user, req.params.id);
    if (a.status !== 'booked') throw new HttpError(409, 'Only booked consults can be cancelled');
    db.prepare("UPDATE appointments SET status='cancelled' WHERE id=?").run(a.id);
    res.json({ ok: true });
  }));

  /* chat between patient side and doctor */
  const sendMsg = (a, user, body) => {
    const at = Date.now();
    const info = db.prepare('INSERT INTO messages(appointment_id,sender_id,sender_role,body,at) VALUES(?,?,?,?,?)').run(a.id, user.id, user.role, body, at);
    const msg = { id: Number(info.lastInsertRowid), appointment_id: a.id, sender_role: user.role, sender_name: user.name, body, at };
    const other = user.role === 'doctor' ? a.patient_user : a.doctor_id;
    if (other) emit(other, 'message', msg);
    emit(user.id, 'message', msg);
    return msg;
  };
  r.get('/appointments/:id/messages', wrap((req, res) => {
    const a = apptFor(req.user, req.params.id);
    const after = Number(req.query.after || 0);
    res.json(db.prepare(`SELECT m.id,m.appointment_id,m.sender_role,u.name AS sender_name,m.body,m.at FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.appointment_id=? AND m.id>? ORDER BY m.id`).all(a.id, after));
  }));
  r.post('/appointments/:id/messages', wrap((req, res) => {
    const a = apptFor(req.user, req.params.id);
    if (['cancelled', 'completed'].includes(a.status)) throw new HttpError(409, 'This consult is closed');
    const { body } = check(z.object({ body: z.string().trim().min(1).max(1000) }), req.body);
    res.status(201).json(sendMsg(a, req.user, body));
  }));

  r.post('/appointments/:id/ai-draft', requireRole('doctor'), wrap(async (req, res) => {
    const a = apptFor(req.user, req.params.id, 'records');
    const p = patientFor(db, req.user, a.patient_id, 'records');
    const s = db.prepare('SELECT * FROM screenings WHERE patient_id=? ORDER BY at DESC LIMIT 1').get(p.id);
    const msgs = db.prepare('SELECT sender_role,body FROM messages WHERE appointment_id=? ORDER BY id').all(a.id);
    res.json(await ai.draftNote({ patient: p, screening: s && ser(s), messages: msgs }));
  }));

  const MEDLINE = z.object({
    name: z.string().trim().min(2).max(60),
    dose: z.string().trim().max(40).default(''),
    frequency: z.string().trim().max(40).default(''), // "1-0-1", "twice daily", "BD"
    days: z.coerce.number().int().min(1).max(365).optional(),
    instructions: z.string().trim().max(100).default('')
  });
  const REFERRAL = z.object({
    to: z.enum(['phc', 'chc', 'district', 'specialist']),
    facility: z.string().trim().max(80).default(''),
    specialty: z.string().trim().max(60).default(''),
    urgency: z.enum(['routine', 'soon', 'urgent']).default('routine'),
    reason: z.string().trim().min(3).max(300)
  });
  const NOTE = z.object({
    impression: z.string().trim().min(3).max(300), advice: z.string().trim().min(3).max(400),
    followUpDays: z.coerce.number().int().min(0).max(365).default(0),
    medicines: z.array(MEDLINE).max(12).default([]), referral: REFERRAL.optional()
  });

  r.post('/appointments/:id/notes', requireRole('doctor'), wrap((req, res) => {
    const a = apptFor(req.user, req.params.id, 'records');
    if (!['booked', 'in_progress', 'awaiting_notes'].includes(a.status)) throw new HttpError(409, `Consult is ${a.status}`);
    const d = check(NOTE, req.body);
    const at = Date.now();
    db.prepare("UPDATE appointments SET notes=?, status='completed' WHERE id=?").run(json({ ...d, by: req.user.name, at }), a.id);
    const medText = d.medicines.length ? ` Medicines: ${d.medicines.map((m) => [m.name, m.dose].filter(Boolean).join(' ')).join(', ')}.` : '';
    addRecord(db, a.patient_id, 'consult', `Consult note by ${req.user.name}`, `${d.impression} Advice: ${d.advice}${medText}${d.followUpDays ? ` Follow up in ${d.followUpDays} days.` : ''}`);
    const hasRx = d.medicines.length > 0;
    if (a.patient_user) notifyUser(db, a.patient_user, { kind: 'notes', title: hasRx ? 'Your prescription is ready' : 'Your consult note is ready', body: hasRx ? 'Open Teleconsult to download the PDF and set medicine reminders.' : d.advice });
    if (d.referral) {
      const r2 = d.referral;
      const dest = `${FACILITY[r2.to]}${r2.facility ? `, ${r2.facility}` : ''}`;
      addRecord(db, a.patient_id, 'referral', `Referred to ${dest}`, `${URGENCY[r2.urgency]}. ${r2.reason}`);
      if (a.patient_user) notifyUser(db, a.patient_user, { kind: 'referral', title: r2.urgency === 'urgent' ? 'Doctor referred you urgently' : 'Doctor referred you', body: `${dest}. Download your referral from Teleconsult.`, dedupe: `referral:${a.id}` });
      // the ASHA of the village is told so she can help the family reach the facility
      notifyRole(db, 'volunteer', { kind: 'referral', title: `${a.patient_name} was referred (${r2.urgency})`, body: `${dest}. ${r2.reason}`, dedupe: `referral:${a.id}` }, a.village);
    }
    res.json(outAppt(apptFor(req.user, a.id)));
  }));

  /* Prescription and referral as a printable PDF. Doctor of the consult, or the patient side. */
  r.get('/appointments/:id/prescription.pdf', wrap(async (req, res) => {
    const a = apptFor(req.user, req.params.id);
    if (req.user.role !== 'doctor') patientFor(db, req.user, a.patient_id, 'records'); // clinical content: admin (basic access only) is refused
    const notes = parse(a.notes);
    if (!notes) throw new HttpError(409, 'The doctor has not saved a note for this consult yet');
    const patient = db.prepare('SELECT * FROM patients WHERE id=?').get(a.patient_id);
    const doctor = db.prepare('SELECT id,name,specialty,location FROM users WHERE id=?').get(a.doctor_id);
    const pdf = await buildPrescriptionPdf({ appt: a, patient, doctor, notes });
    res.set({ 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="prescription-JK-${String(a.id).padStart(6, '0')}.pdf"`, 'cache-control': 'private, no-store' });
    res.send(pdf);
  }));

  /* The patient confirms: turn the prescribed medicines into reminders. Duplicates by name are skipped. */
  r.post('/appointments/:id/prescription/reminders', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const a = apptFor(req.user, req.params.id);
    const notes = parse(a.notes);
    if (!notes || !(notes.medicines || []).length) throw new HttpError(409, 'No medicines were prescribed in this consult');
    const added = [];
    for (const m of notes.medicines) {
      if (db.prepare('SELECT 1 FROM medicines WHERE patient_id=? AND active=1 AND lower(name)=lower(?)').get(a.patient_id, m.name)) continue;
      const times = [...new Set(timesFor(m.frequency))].sort();
      const stock = m.days ? Math.min(1000, m.days * times.length) : 0;
      db.prepare('INSERT INTO medicines(patient_id,name,dose,times,per_dose,stock,created_at) VALUES(?,?,?,?,?,?,?)').run(a.patient_id, m.name, m.dose, json(times), 1, stock, Date.now());
      added.push(m.name);
    }
    if (added.length) addRecord(db, a.patient_id, 'medicine', `Reminders set from prescription: ${added.join(', ')}`);
    res.json({ added });
  }));

  r.post('/appointments/:id/rating', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const a = apptFor(req.user, req.params.id);
    const d = check(z.object({ rating: z.coerce.number().int().min(1).max(5) }), req.body);
    if (a.status !== 'completed') throw new HttpError(409, 'You can rate after the consult is complete');
    if (a.rating) throw new HttpError(409, 'Already rated');
    db.prepare('UPDATE appointments SET rating=? WHERE id=?').run(d.rating, a.id);
    res.json({ ok: true });
  }));

  return r;
};
