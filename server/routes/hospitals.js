'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const H = require('../services/hospitals');

const phone = z.string().trim().regex(/^[0-9+\-\s]{6,16}$/, 'enter a phone number');
const ward = z.enum(H.WARDS), facility = z.enum(H.FACILITIES);
const lat = z.coerce.number().min(-90).max(90), lng = z.coerce.number().min(-180).max(180);
const wardsBody = z.record(ward, z.object({ total: z.number().int().min(0).max(9999), available: z.number().int().min(0).max(9999) })
  .refine((w) => w.available <= w.total, 'available cannot be more than total')).refine((w) => Object.keys(w).length > 0, 'enter at least one ward');
const profileBody = z.object({
  phone: phone.nullable().optional(), emergency_phone: phone.nullable().optional(), address: z.string().trim().max(160).nullable().optional(),
  facilities: z.array(facility).max(H.FACILITIES.length).optional(), open_24x7: z.boolean().optional(),
  // officer only
  name: z.string().trim().min(2).max(80).optional(), kind: z.string().trim().min(2).max(40).optional(), ownership: z.enum(['government', 'private']).optional(), lat: lat.optional(), lng: lng.optional()
});
const ADMIN_ONLY = ['name', 'kind', 'ownership', 'lat', 'lng'];
const referralBody = z.object({
  patient_id: z.coerce.number().int().positive(), to_hospital_id: z.coerce.number().int().positive(),
  urgency: z.enum(['emergency', 'urgent', 'routine']).default('urgent'), ward: ward.optional(), reason: z.string().trim().min(3).max(300)
});

const FAIL = {
  no_patient: [404, 'Person not found'], no_hospital: [404, 'Hospital not found'],
  consent_required: [403, 'The patient has not allowed sharing with hospitals. Ask them to turn on hospital access in Health ID.'],
  duplicate: [409, 'There is already an open referral for this person to this hospital'], forbidden: [403, 'Not allowed to update this referral'],
  bad_transition: [409, 'That change is not possible for this referral right now'], reason_required: [400, 'reason: give a short reason so the sender can arrange another hospital']
};
const fail = (code) => { const [s, m] = FAIL[code] || [400, code]; return new HttpError(s, m); };

module.exports = function hospitalRoutes(db) {
  const r = express.Router();
  const rv = (req, row) => ({ ...H.referralView(db, row), mine: row.from_user === req.user.id });   // mine: this user sent it
  const getHospital = (id) => { const h = db.prepare('SELECT * FROM hospitals WHERE id=?').get(Number(id)); if (!h) throw new HttpError(404, 'Hospital not found'); return h; };
  const canEdit = (user, h) => user.role === 'admin' || (user.role === 'doctor' && user.location === h.name);
  const geo = z.object({ lat: lat.optional(), lng: lng.optional(), village: z.string().trim().max(40).optional() });

  r.get('/hospitals/meta', wrap((_req, res) => res.json({ wards: H.WARDS, facilities: H.FACILITIES, liveMinutes: H.LIVE_MS / 60000, freshHours: H.FRESH_MS / 3600e3, referralWindowMin: H.REF_WINDOW_MIN })));

  r.get('/hospitals', wrap((req, res) => {
    const q = check(geo.extend({ ownership: z.enum(['government', 'private']).optional(), facility: facility.optional(), ward: ward.optional(), q: z.string().trim().max(60).optional() }), req.query);
    const out = H.directory(db, { ...q, village: q.village || req.user.village || undefined });
    res.json({ ...out, note: 'Bed numbers are shown only as the hospital reported them, with their age. "Live" means the hospital\'s own system sent them in the last 30 minutes. Always phone to confirm before you travel.' });
  }));

  r.get('/hospitals/:id', wrap((req, res) => {
    const q = check(geo, req.query);
    const v = H.hospitalById(db, getHospital(req.params.id).id, { ...q, village: q.village || req.user.village || undefined });
    res.json(v);
  }));

  /* ---------- hospital data: staff of that hospital, or the officer ---------- */
  r.post('/hospitals', requireRole('admin'), wrap((req, res) => {
    const d = check(z.object({ name: z.string().trim().min(2).max(80), kind: z.string().trim().min(2).max(40), ownership: z.enum(['government', 'private']), lat, lng, phone: phone.optional(), emergency_phone: phone.optional(), address: z.string().trim().max(160).optional(), facilities: z.array(facility).optional(), open_24x7: z.boolean().optional() }), req.body);
    if (db.prepare('SELECT 1 FROM hospitals WHERE name=?').get(d.name)) throw new HttpError(409, 'A hospital with this name is already listed');
    res.status(201).json(H.hospitalById(db, H.createHospital(db, d)));
  }));

  r.put('/hospitals/:id/profile', requireRole('doctor', 'admin'), wrap((req, res) => {
    const h = getHospital(req.params.id);
    if (!canEdit(req.user, h)) throw new HttpError(403, 'Doctors can update only their own hospital');
    const d = check(profileBody, req.body);
    if (req.user.role !== 'admin' && ADMIN_ONLY.some((k) => d[k] !== undefined)) throw new HttpError(403, 'Name, type and location can be changed only by the district officer');
    H.setProfile(db, h.id, d);
    res.json(H.hospitalById(db, h.id));
  }));

  r.put('/hospitals/:id/beds', requireRole('doctor', 'admin'), wrap((req, res) => {
    const h = getHospital(req.params.id);
    if (!canEdit(req.user, h)) throw new HttpError(403, 'Doctors can update only their own hospital');
    const { wards } = check(z.object({ wards: wardsBody }), req.body);
    H.setBeds(db, h.id, wards, { userId: req.user.id, source: 'staff' });
    res.json(H.hospitalById(db, h.id));
  }));

  /* ---------- the real integration: a hospital system pushes counts with its own key ---------- */
  r.get('/hospitals/:id/feed', requireRole('admin'), wrap((req, res) => {
    const h = getHospital(req.params.id);
    const f = db.prepare('SELECT created_at,last_seen FROM hospital_feeds WHERE hospital_id=?').get(h.id);
    res.json({ hospital: h.name, connected: !!f, created_at: f ? f.created_at : null, last_seen: f ? f.last_seen : null });
  }));
  r.post('/hospitals/:id/feed-key', requireRole('admin'), wrap((req, res) => {
    const h = getHospital(req.params.id);
    res.status(201).json({ hospital: h.name, key: H.rotateFeedKey(db, h.id, req.user.id), note: 'Shown once. Give it to the hospital\'s IT team. Send it as the x-hospital-key header to POST /api/ingest/beds. Creating a new key replaces the old one.' });
  }));
  r.delete('/hospitals/:id/feed-key', requireRole('admin'), wrap((req, res) => {
    if (!H.revokeFeedKey(db, getHospital(req.params.id).id)) throw new HttpError(404, 'This hospital has no feed key');
    res.json({ ok: true });
  }));

  /* ---------- referrals ---------- */
  const mayOpen = (user, ref) => {
    if (user.role === 'admin' || ref.from_user === user.id) return true;
    const to = db.prepare('SELECT name FROM hospitals WHERE id=?').get(ref.to_hospital_id);
    const from = ref.from_hospital_id ? db.prepare('SELECT name FROM hospitals WHERE id=?').get(ref.from_hospital_id) : null;
    if (user.role === 'doctor') return user.location === to.name || (!!from && user.location === from.name);
    const p = db.prepare('SELECT user_id,village FROM patients WHERE id=?').get(ref.patient_id);
    if (user.role === 'citizen') return p.user_id === user.id;
    return user.role === 'volunteer' && p.village === user.village;
  };

  r.post('/referrals', requireRole('doctor', 'volunteer'), wrap((req, res) => {
    const d = check(referralBody, req.body);
    patientFor(db, req.user, d.patient_id, 'basic');
    const out = H.createReferral(db, req.user, d);
    if (out.error) throw fail(out.error);
    const row = db.prepare('SELECT * FROM referrals WHERE id=?').get(out.id);
    res.status(201).json({
      referral: rv(req, row), receivers: out.receivers,
      warning: out.receivers ? null : `No staff of ${out.hospital} use Jeevan Kavach yet, so they cannot answer here.${out.phone ? ` Phone ${out.phone}` : ' Phone the hospital'} and record their answer on this referral.`
    });
  }));

  r.get('/referrals/stats', requireRole('admin'), wrap((_req, res) => { H.expireReferrals(db); res.json(H.referralStats(db)); }));

  r.get('/referrals', wrap((req, res) => {
    const q = check(z.object({ scope: z.enum(['mine', 'incoming', 'open']).default('mine'), hospital_id: z.coerce.number().int().positive().optional(), closed: z.enum(['0', '1']).default('0') }), req.query);
    H.expireReferrals(db);
    const active = "status IN('sent','seen','accepted','expired')";
    const order = "ORDER BY CASE urgency WHEN 'emergency' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, id DESC LIMIT 60";
    let rows;
    if (q.scope === 'mine') rows = db.prepare(`SELECT * FROM referrals WHERE from_user=? ORDER BY id DESC LIMIT 60`).all(req.user.id);
    else if (q.scope === 'open') {
      if (req.user.role !== 'admin') throw new HttpError(403, 'Not allowed for your role');
      rows = db.prepare(`SELECT * FROM referrals WHERE ${active} ${order}`).all();
    } else {
      if (req.user.role !== 'doctor' && req.user.role !== 'admin') throw new HttpError(403, 'Not allowed for your role');
      const h = req.user.role === 'doctor' ? H.hospitalOfUser(db, req.user) : (q.hospital_id ? getHospital(q.hospital_id) : null);
      if (req.user.role === 'doctor' && !h) return res.json([]);
      const where = [q.closed === '1' ? '1=1' : active]; const a = [];
      if (h) { where.push('to_hospital_id=?'); a.push(h.id); }
      rows = db.prepare(`SELECT * FROM referrals WHERE ${where.join(' AND ')} ${order}`).all(...a);
    }
    res.json(rows.map((x) => rv(req, x)));
  }));

  r.get('/referrals/:id', wrap((req, res) => {
    H.expireReferrals(db);
    const ref = db.prepare('SELECT * FROM referrals WHERE id=?').get(Number(req.params.id));
    if (!ref) throw new HttpError(404, 'Referral not found');
    if (!mayOpen(req.user, ref)) throw new HttpError(403, 'No access to this referral');
    res.json(rv(req, ref));
  }));

  r.post('/referrals/:id/status', wrap((req, res) => {
    const d = check(z.object({ status: z.enum(['seen', 'accepted', 'declined', 'arrived', 'cancelled']), note: z.string().trim().max(200).optional() }), req.body);
    H.expireReferrals(db);
    const ref = db.prepare('SELECT * FROM referrals WHERE id=?').get(Number(req.params.id));
    if (!ref) throw new HttpError(404, 'Referral not found');
    if (!mayOpen(req.user, ref)) throw new HttpError(403, 'No access to this referral');
    const out = H.respondReferral(db, ref, req.user, d);
    if (out.error) throw fail(out.error);
    res.json(rv(req, db.prepare('SELECT * FROM referrals WHERE id=?').get(ref.id)));
  }));

  r.get('/patients/:id/referrals', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'basic');
    H.expireReferrals(db);
    res.json(db.prepare('SELECT * FROM referrals WHERE patient_id=? ORDER BY id DESC LIMIT 20').all(p.id).map((x) => rv(req, x)));
  }));

  return r;
};

/* Unauthenticated-by-session: a hospital's own system posts its counts with its key. */
module.exports.ingestRoute = function ingestRoute(db) {
  const r = express.Router();
  r.post('/ingest/beds', wrap((req, res) => {
    const h = H.hospitalForKey(db, req.headers['x-hospital-key']);
    if (!h) throw new HttpError(401, 'Invalid hospital key');
    const d = check(z.object({ wards: wardsBody, as_of: z.number().int().optional() }), req.body);
    const now = Date.now();
    if (d.as_of !== undefined && (d.as_of > now + 60e3 || d.as_of < now - 24 * 3600e3)) throw new HttpError(400, 'as_of: must be a time in the last 24 hours (milliseconds since 1970)');
    H.ingestBeds(db, h, d.wards, d.as_of, now);
    res.status(201).json({ hospital: h.name, stored: Object.keys(d.wards).length });
  }));
  return r;
};
