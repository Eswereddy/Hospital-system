'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check, istToMs } = require('../util');
const { addRecord } = require('../db');
const { notifyUser } = require('../events');
const B = require('../services/blood');

const STAFF = ['doctor', 'admin', 'volunteer'];
const group = z.enum(B.GROUPS);
const phone = z.string().regex(/^[6-9]\d{9}$/, 'enter a 10 digit mobile number');
const lat = z.coerce.number().min(-90).max(90), lng = z.coerce.number().min(-180).max(180);

const donorBody = z.object({
  blood_group: group,
  available: z.boolean().optional(),
  last_donated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD').nullable().optional(),
  phone: phone.optional(), lat: lat.optional(), lng: lng.optional()
});
const requestBody = z.object({
  blood_group: group,
  units: z.coerce.number().int().min(1).max(10).default(1),
  urgency: z.enum(['emergency', 'urgent', 'planned']).default('urgent'),
  hospital_id: z.coerce.number().int().positive().optional(),
  patient_name: z.string().trim().max(80).optional(),
  village: z.string().trim().max(40).optional(),
  lat: lat.optional(), lng: lng.optional(),
  radius_km: z.coerce.number().min(1).max(200).optional(),
  contact_phone: phone.optional(),
  note: z.string().trim().max(200).optional(),
  for_patient_id: z.coerce.number().int().positive().optional()
});

const FAIL = {
  not_found: [404, 'Request not found'], no_hospital: [400, 'hospital_id: no such hospital'],
  closed: [409, 'This request is no longer open'], not_matched: [403, 'This request was not sent to this donor'],
  not_eligible: [409, 'This donor cannot donate right now. See the donor profile for the reason.'], unavailable: [409, 'Turn availability on first'],
  already_donated: [409, 'The donation for this request is already recorded']
};
const fail = (code) => { const [s, m] = FAIL[code] || [400, code]; return new HttpError(s, m); };
const digits = (v) => (v ? String(v).replace(/\D/g, '').slice(-10) : '');

module.exports = function bloodRoutes(db) {
  const r = express.Router();
  const donorOf = (patientId) => db.prepare(`${B.DONOR_SQL} WHERE d.patient_id=?`).get(patientId);
  const ownPatient = (user) => db.prepare('SELECT id FROM patients WHERE user_id=?').get(user.id);

  /** What this signed-in person may see of a request. */
  const accessFor = (user, req) => {
    const p = ownPatient(user), d = p ? db.prepare('SELECT id FROM blood_donors WHERE patient_id=?').get(p.id) : null;
    return { requester: req.requester_id === user.id, staff: STAFF.includes(user.role), donorId: d ? d.id : null };
  };
  const canManage = (user, req) => req.requester_id === user.id || user.role === 'admin' || user.role === 'doctor' || (user.role === 'volunteer' && req.village && req.village === user.village);

  r.get('/blood/info', wrap((_req, res) => res.json({ groups: B.GROUPS, gives: B.GIVES, rules: B.RULES, notifyMax: B.MAX_NOTIFY, radiusKm: B.DEFAULT_RADIUS_KM })));

  /* ---------- donor profile (belongs to a person; a volunteer can register people who have no phone login) ---------- */
  r.get('/patients/:id/blood-donor', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    res.json(B.donorView(db, p.id) || { registered: false });
  }));

  r.put('/patients/:id/blood-donor', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'write');
    const d = check(donorBody, req.body);
    if (p.age < B.RULES.minAge) throw new HttpError(400, 'Blood donors must be 18 or older');
    const now = Date.now();
    const cur = db.prepare('SELECT * FROM blood_donors WHERE patient_id=?').get(p.id);
    const ph = [d.phone, cur && cur.phone, digits(p.phone), req.user.role === 'citizen' ? digits(req.user.phone) : ''].find((x) => /^[6-9]\d{9}$/.test(x || ''));
    if (!ph) throw new HttpError(400, 'phone: enter a 10 digit mobile number so the donor can be reached');
    let last = cur ? cur.last_donated : null;
    if (d.last_donated !== undefined) {
      last = d.last_donated === null ? null : istToMs(d.last_donated, '00:00');
      if (last !== null && !(last <= now)) throw new HttpError(400, 'last_donated: enter a real date that is not in the future');
    }
    const loc = d.lat !== undefined && d.lng !== undefined ? [d.lat, d.lng] : [cur ? cur.lat : null, cur ? cur.lng : null];
    if (!cur) {
      db.prepare('INSERT INTO blood_donors(patient_id,blood_group,available,last_donated,phone,lat,lng,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(p.id, d.blood_group, d.available === false ? 0 : 1, last, ph, loc[0], loc[1], req.user.id, now, now);
      addRecord(db, p.id, 'blood', `Registered as a blood donor (${d.blood_group})`, `By ${req.user.name}`);
    } else {
      const changed = cur.blood_group !== d.blood_group;   // a changed group must be checked again
      db.prepare(`UPDATE blood_donors SET blood_group=?, available=?, last_donated=?, phone=?, lat=?, lng=?, updated_at=?${changed ? ', verified_at=NULL, verified_by=NULL, verify_method=NULL, verify_note=NULL' : ''} WHERE id=?`)
        .run(d.blood_group, d.available === undefined ? cur.available : (d.available ? 1 : 0), last, ph, loc[0], loc[1], now, cur.id);
      if (changed) addRecord(db, p.id, 'blood', `Blood group changed to ${d.blood_group}`, 'Verification cleared until checked again');
    }
    res.status(cur ? 200 : 201).json(B.donorView(db, p.id));
  }));

  r.post('/patients/:id/blood-donor/donated', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'write');
    const cur = db.prepare('SELECT * FROM blood_donors WHERE patient_id=?').get(p.id);
    if (!cur) throw new HttpError(404, 'Register as a blood donor first');
    const now = Date.now();
    db.prepare('UPDATE blood_donors SET last_donated=?, donations=donations+1, updated_at=? WHERE id=?').run(now, now, cur.id);
    addRecord(db, p.id, 'blood', `Blood donated (${cur.blood_group})`, `Recorded by ${req.user.name}`);
    res.json(B.donorView(db, p.id));
  }));

  r.delete('/patients/:id/blood-donor', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'write');
    if (!db.prepare('DELETE FROM blood_donors WHERE patient_id=?').run(p.id).changes) throw new HttpError(404, 'Not registered as a blood donor');
    addRecord(db, p.id, 'blood', 'Left the blood donor network', `By ${req.user.name}`);
    res.json({ ok: true });
  }));

  /* ---------- verification (a doctor, the village volunteer or the officer; never the donor themself) ---------- */
  r.get('/blood/donors/pending', requireRole(...STAFF), wrap((req, res) => {
    const v = req.user.role === 'volunteer';
    const rows = db.prepare(`${B.DONOR_SQL} WHERE d.verified_at IS NULL${v ? ' AND p.village=?' : ''} ORDER BY d.created_at LIMIT 50`).all(...(v ? [req.user.village] : []));
    res.json(rows.map((d) => ({ id: d.id, name: d.name, age: d.age, sex: d.sex, village: d.village, blood_group: d.blood_group, phone: d.phone, registered_at: d.created_at })));
  }));

  r.post('/blood/donors/:id/verify', requireRole(...STAFF), wrap((req, res) => {
    const body = check(z.object({ method: z.enum(['lab_report', 'donor_card', 'blood_bank', 'in_person']), note: z.string().trim().max(200).optional() }), req.body);
    const d = db.prepare(`${B.DONOR_SQL} WHERE d.id=?`).get(Number(req.params.id));
    if (!d) throw new HttpError(404, 'Donor not found');
    if (d.user_id && d.user_id === req.user.id) throw new HttpError(403, 'You cannot verify your own donor profile');
    if (req.user.role === 'volunteer' && d.village !== req.user.village && d.created_by !== req.user.id) throw new HttpError(403, 'This donor is not in your village');
    const now = Date.now();
    db.prepare('UPDATE blood_donors SET verified_at=?, verified_by=?, verify_method=?, verify_note=?, updated_at=? WHERE id=?').run(now, req.user.id, body.method, body.note || null, now, d.id);
    addRecord(db, d.patient_id, 'blood', `Blood group ${d.blood_group} verified`, `By ${req.user.name} (${body.method.replace('_', ' ')})`);
    if (d.user_id) notifyUser(db, d.user_id, { kind: 'blood', title: 'Your blood donor profile is verified', body: `${req.user.name} confirmed your blood group (${d.blood_group}).`, dedupe: `blood-verified:${d.id}:${now}` });
    res.json(B.donorView(db, d.patient_id));
  }));

  /* ---------- finding donors and blood banks ---------- */
  r.get('/blood/donors/search', wrap((req, res) => {
    const q = check(z.object({ group, village: z.string().trim().max(40).optional(), lat: lat.optional(), lng: lng.optional(), radius: z.coerce.number().min(1).max(200).default(B.DEFAULT_RADIUS_KM) }), req.query);
    const village = q.village || req.user.village || undefined;
    const ranked = B.matchDonors(db.prepare(B.DONOR_SQL).all(), { blood_group: q.group, lat: q.lat, lng: q.lng, village }, { radiusKm: q.radius });
    res.json({ group: q.group, compatibleGroups: B.donorGroupsFor(q.group), radiusKm: q.radius, village: village || null, total: ranked.length, donors: ranked.slice(0, 25).map(B.publicDonor), note: 'Phone numbers are shared only after a donor accepts a request.' });
  }));

  r.get('/blood/banks', wrap((req, res) => {
    const q = check(z.object({ group: group.optional(), village: z.string().trim().max(40).optional(), lat: lat.optional(), lng: lng.optional() }), req.query);
    res.json({ group: q.group || null, banks: B.banksFor(db, q.group, { lat: q.lat, lng: q.lng, village: q.village || req.user.village }), note: 'Stock is what hospital staff last entered. Phone the blood bank before you travel.' });
  }));

  r.put('/blood/banks/:id/stock', requireRole('doctor', 'admin'), wrap((req, res) => {
    const h = db.prepare('SELECT * FROM hospitals WHERE id=?').get(Number(req.params.id));
    if (!h) throw new HttpError(404, 'Hospital not found');
    if (req.user.role === 'doctor' && req.user.location !== h.name) throw new HttpError(403, 'Doctors can update stock only for their own hospital');
    const { stock } = check(z.object({ stock: z.record(group, z.number().int().min(0).max(999)).refine((s) => Object.keys(s).length > 0, 'enter at least one blood group') }), req.body);
    B.setStock(db, h.id, stock, req.user.id);
    res.json(B.banksFor(db, null, null).find((b) => b.id === h.id));
  }));

  r.get('/blood/summary', requireRole('admin', 'doctor'), wrap((_req, res) => res.json(B.summary(db))));

  /* ---------- requests ---------- */
  r.post('/blood/requests', requireRole('citizen', 'volunteer', 'doctor', 'admin'), wrap((req, res) => {
    const d = check(requestBody, req.body);
    if (d.for_patient_id) patientFor(db, req.user, d.for_patient_id, 'basic');
    const out = B.createRequest(db, req.user, d);
    if (out.error) throw fail(out.error);
    const row = db.prepare('SELECT * FROM blood_requests WHERE id=?').get(out.id);
    res.status(201).json({ request: B.requestView(db, row, { requester: true }), matched: out.matched, notified: out.notified, donors: out.donors, banks: out.banks });
  }));

  r.get('/blood/requests', wrap((req, res) => {
    const q = check(z.object({ scope: z.enum(['mine', 'open', 'incoming']).default('mine'), patient_id: z.coerce.number().int().positive().optional() }), req.query);
    B.expireOld(db);
    if (q.scope === 'mine') {
      return res.json(db.prepare('SELECT * FROM blood_requests WHERE requester_id=? ORDER BY id DESC LIMIT 30').all(req.user.id).map((x) => B.requestView(db, x, { requester: true })));
    }
    if (q.scope === 'open') {
      if (!STAFF.includes(req.user.role)) throw new HttpError(403, 'Not allowed for your role');
      return res.json(db.prepare("SELECT * FROM blood_requests WHERE status='open' ORDER BY (urgency='emergency') DESC, id DESC LIMIT 50").all().map((x) => B.requestView(db, x, { staff: true, requester: x.requester_id === req.user.id })));
    }
    const pid = q.patient_id || (req.user.role === 'citizen' ? (ownPatient(req.user) || {}).id : null);
    if (!pid) throw new HttpError(400, 'patient_id: required');
    patientFor(db, req.user, pid, 'records');
    const donor = db.prepare('SELECT id FROM blood_donors WHERE patient_id=?').get(pid);
    if (!donor) return res.json([]);
    const rows = db.prepare('SELECT r.* FROM blood_responses s JOIN blood_requests r ON r.id=s.request_id WHERE s.donor_id=? ORDER BY r.id DESC LIMIT 30').all(donor.id);
    res.json(rows.map((x) => B.requestView(db, x, { donorId: donor.id })));
  }));

  r.get('/blood/requests/:id', wrap((req, res) => {
    B.expireOld(db);
    const row = db.prepare('SELECT * FROM blood_requests WHERE id=?').get(Number(req.params.id));
    if (!row) throw fail('not_found');
    const access = accessFor(req.user, row);
    const matched = access.donorId && db.prepare('SELECT 1 FROM blood_responses WHERE request_id=? AND donor_id=?').get(row.id, access.donorId);
    if (!access.requester && !access.staff && !matched) throw new HttpError(403, 'No access to this request');
    res.json(B.requestView(db, row, access));
  }));

  r.post('/blood/requests/:id/respond', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const d = check(z.object({ response: z.enum(['accept', 'decline']), donor_id: z.number().int().positive().optional() }), req.body);
    let donor;
    if (req.user.role === 'citizen') { const p = ownPatient(req.user); donor = p ? donorOf(p.id) : null; }
    else {
      if (!d.donor_id) throw new HttpError(400, 'donor_id: required when answering for someone');
      donor = db.prepare(`${B.DONOR_SQL} WHERE d.id=?`).get(d.donor_id);
      if (donor) patientFor(db, req.user, donor.patient_id, 'write');   // a volunteer may answer only for people in their village
    }
    if (!donor) throw new HttpError(404, 'Register as a blood donor first');
    const out = B.respond(db, Number(req.params.id), donor, d.response);
    if (out.error) throw fail(out.error);
    res.json(out);
  }));

  r.post('/blood/requests/:id/fulfil', requireRole('citizen', 'volunteer', 'doctor', 'admin'), wrap((req, res) => {
    const d = check(z.object({ donor_ids: z.array(z.number().int().positive()).max(25).default([]) }), req.body || {});
    B.expireOld(db);
    const row = db.prepare('SELECT * FROM blood_requests WHERE id=?').get(Number(req.params.id));
    if (!row) throw fail('not_found');
    if (!canManage(req.user, row)) throw new HttpError(403, 'Only the requester or staff can close this request');
    const out = B.fulfil(db, row, d.donor_ids);
    if (out.error) throw fail(out.error);
    res.json({ ok: true, recorded: out.recorded, request: B.requestView(db, db.prepare('SELECT * FROM blood_requests WHERE id=?').get(row.id), accessFor(req.user, row)) });
  }));

  r.post('/blood/requests/:id/cancel', requireRole('citizen', 'volunteer', 'doctor', 'admin'), wrap((req, res) => {
    B.expireOld(db);
    const row = db.prepare('SELECT * FROM blood_requests WHERE id=?').get(Number(req.params.id));
    if (!row) throw fail('not_found');
    if (!canManage(req.user, row)) throw new HttpError(403, 'Only the requester or staff can cancel this request');
    const out = B.cancel(db, row);
    if (out.error) throw fail(out.error);
    res.json({ ok: true });
  }));

  return r;
};
