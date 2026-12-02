'use strict';
const express = require('express');
const { z } = require('zod');
const config = require('../config');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { VILLAGES } = require('../services/geo');
const notify = require('../services/notify');
const T = require('../services/transport');

const lat = z.coerce.number().min(-90).max(90), lng = z.coerce.number().min(-180).max(180);
const phone = z.string().trim().regex(/^[0-9+\-\s]{6,16}$/, 'enter a phone number');
const bothOrNeither = (o) => (o.lat == null) === (o.lng == null);
const POINT = 'give both lat and lng, or neither';

const requestBody = z.object({
  urgency: z.enum(['emergency', 'urgent']).default('emergency'), need: z.enum(['any', 'als', 'neonatal']).default('any'),
  reason: z.string().trim().min(3).max(300), dest_hospital_id: z.coerce.number().int().positive().optional(),
  lat: lat.optional(), lng: lng.optional(), contact_phone: phone.optional(), sos_id: z.coerce.number().int().positive().optional(), refer: z.boolean().optional()
}).refine(bothOrNeither, POINT);

const updateBody = z.object({
  action: z.enum(T.ACTIONS), lat: lat.optional(), lng: lng.optional(), vehicle_no: z.string().trim().max(20).optional(), driver_name: z.string().trim().max(60).optional(),
  driver_phone: phone.optional(), eta_min: z.coerce.number().int().min(1).max(600).optional(), note: z.string().trim().max(200).optional()
}).refine(bothOrNeither, POINT);

const hook = z.string().trim().max(300).url().refine((u) => u.startsWith('https://') || (!config.prod && u.startsWith('http://')), 'use an https:// address');
const providerBody = z.object({
  name: z.string().trim().min(2).max(80), kind: z.enum(T.KINDS), phone: phone.nullable().optional(), lat, lng, area: z.string().trim().max(60).nullable().optional(),
  vehicle: z.enum(['basic', 'als', 'neonatal']).default('basic'), open_24x7: z.boolean().optional(), hospital_id: z.coerce.number().int().positive().nullable().optional(),
  webhook_url: hook.nullable().optional(), webhook_secret: z.string().trim().min(16).max(100).nullable().optional(), active: z.boolean().optional(), listing_confirmed: z.boolean().optional()
});

const FAIL = {
  duplicate: [409, 'There is already an open ambulance request for this person'], no_hospital: [404, 'Hospital not found'], no_sos: [404, 'SOS not found for this person'],
  taken: [409, 'Another provider has already accepted this request'], closed: [409, 'This request is closed'], bad_transition: [409, 'That change is not possible for this request right now'],
  forbidden: [403, 'Not allowed'], not_found: [404, 'Request not found']
};
const fail = (code) => { const [s, m] = FAIL[code] || [400, code]; return new HttpError(s, m); };

module.exports = function transportRoutes(db) {
  const r = express.Router();
  const base = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const getReq = (id) => { const row = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(Number(id)); if (!row) throw new HttpError(404, 'Request not found'); return row; };
  /** Patient side (citizen, ASHA of the village), the officer, and a doctor of the receiving hospital whose patient allows hospital access. */
  const access = (req, row) => {
    const u = req.user;
    if (u.role === 'admin') return;
    if (u.role === 'doctor') {
      const dest = row.dest_hospital_id ? db.prepare('SELECT name FROM hospitals WHERE id=?').get(row.dest_hospital_id) : null;
      const c = db.prepare('SELECT hospital FROM consents WHERE patient_id=?').get(row.patient_id);
      if (dest && u.location === dest.name && (!c || c.hospital)) return;
      throw new HttpError(403, 'No access to this request');
    }
    patientFor(db, u, row.patient_id);
  };
  const withPerson = (row) => { const p = db.prepare('SELECT name,age,village,sex FROM patients WHERE id=?').get(row.patient_id); return { ...T.requestView(db, row), person: p }; };

  r.get('/transport/meta', wrap((_req, res) => res.json({
    urgencies: ['emergency', 'urgent'], needs: ['any', 'als', 'neonatal'], batch: T.BATCH, rounds: T.MAX_ROUNDS, waitMinutes: { emergency: T.WAIT_MS.emergency / 60e3, urgent: T.WAIT_MS.urgent / 60e3 },
    messaging: notify.twilioConfigured(), demoLinks: !notify.twilioConfigured() && !config.prod,
    note: 'This app asks the ambulance providers listed here. It is not connected to the 108 emergency service or to any named operator. For a real emergency call 108 first.'
  })));

  /* ---------- nearby providers ---------- */
  r.get('/transport/providers', wrap((req, res) => {
    const q = check(z.object({ lat: lat.optional(), lng: lng.optional(), village: z.string().trim().max(40).optional(), need: z.enum(['any', 'als', 'neonatal']).default('any') }).refine(bothOrNeither, POINT), req.query);
    const v = VILLAGES[q.village || req.user.village];
    const from = q.lat != null ? { lat: q.lat, lng: q.lng, source: 'gps' } : v ? { lat: v[0], lng: v[1], source: 'village' } : { lat: VILLAGES.Nandyal[0], lng: VILLAGES.Nandyal[1], source: 'default' };
    res.json({ from, providers: T.rankProviders(T.providerRows(db), from.lat, from.lng, { need: q.need }),
      note: 'Straight-line distance and a rough time, not live traffic. "Sample" listings are not verified; phone before relying on one. Providers with no phone cannot be contacted by the app.' });
  }));

  /* ---------- a request for one person ---------- */
  r.post('/patients/:id/transport', requireRole('citizen', 'volunteer'), wrap(async (req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(requestBody, req.body);
    const out = await T.createRequest(db, p, req.user, d, { base: base(req) });
    if (out.error) { const e = fail(out.error); if (out.id) e.extra = { id: out.id }; throw e; }
    const view = T.requestView(db, out.request);
    res.status(201).json({ request: view, demoLinks: out.demoLinks, referral: out.referral && out.referral.id ? { id: out.referral.id, hospital: out.referral.hospital } : null,
      note: 'Call 108 as well if you can. The nearest providers have been asked. The first to accept gets it; you will be told here and your family gets a message if messaging is set up.' });
  }));
  r.get('/patients/:id/transport', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const rows = db.prepare('SELECT * FROM transport_requests WHERE patient_id=? ORDER BY id DESC LIMIT 10').all(p.id).map((x) => T.requestView(db, x));
    res.json({ current: rows.find((x) => x.open) || rows[0] || null, recent: rows, demoLinks: false });
  }));

  r.get('/transport', requireRole('admin', 'volunteer'), wrap((req, res) => {
    const base0 = 'SELECT t.* FROM transport_requests t JOIN patients p ON p.id=t.patient_id';
    const rows = req.user.role === 'admin' ? db.prepare(`${base0} ORDER BY (t.status IN ('requested','accepted','en_route','at_pickup','onboard')) DESC, t.id DESC LIMIT 60`).all()
      : db.prepare(`${base0} WHERE p.village=? ORDER BY (t.status IN ('requested','accepted','en_route','at_pickup','onboard')) DESC, t.id DESC LIMIT 60`).all(req.user.village);
    res.json(rows.map(withPerson));
  }));
  r.get('/transport/:id', wrap((req, res) => { const row = getReq(req.params.id); access(req, row); res.json(withPerson(row)); }));

  r.post('/transport/:id/cancel', requireRole('citizen', 'volunteer', 'admin'), wrap(async (req, res) => {
    const row = getReq(req.params.id); access(req, row);
    const { note } = check(z.object({ note: z.string().trim().max(200).optional() }), req.body || {});
    const out = await T.cancelRequest(db, row, req.user, { note, base: base(req) });
    if (out.error) throw fail(out.error);
    res.json(T.requestView(db, out.request));
  }));

  /* Staff phoned the provider (or the provider phoned back): record the answer. It is labelled "by phone", never "confirmed by the provider". */
  r.post('/transport/:id/phone-update', requireRole('volunteer', 'admin'), wrap(async (req, res) => {
    const row = getReq(req.params.id); access(req, row);
    const { provider_id, ...rest } = check(z.object({ provider_id: z.coerce.number().int().positive() }).passthrough(), req.body || {});
    const d = check(updateBody, rest);
    const prov = T.providerById(db, provider_id);
    if (!prov) throw new HttpError(404, 'Provider not found');
    const out = await T.applyUpdate(db, row, prov, d, { via: 'phone', actor: req.user, base: base(req) });
    if (out.error) throw fail(out.error);
    res.json(T.requestView(db, out.request));
  }));
  /* Nobody answered yet and staff do not want to wait for the timer. */
  r.post('/transport/:id/more-providers', requireRole('volunteer', 'admin'), wrap(async (req, res) => {
    const row = getReq(req.params.id); access(req, row);
    if (row.status !== 'requested') throw fail('bad_transition');
    const out = await T.escalate(db, row, { base: base(req) });
    res.json({ ...out, request: T.requestView(db, getReq(row.id)) });
  }));

  /* ---------- the officer manages the provider list ---------- */
  r.get('/transport/admin/providers', requireRole('admin'), wrap((_req, res) => res.json(db.prepare('SELECT * FROM ambulance_providers ORDER BY active DESC, name').all().map(T.providerView))));
  r.post('/transport/admin/providers', requireRole('admin'), wrap((req, res) => {
    const d = check(providerBody, req.body);
    if (db.prepare('SELECT 1 FROM ambulance_providers WHERE name=?').get(d.name)) throw new HttpError(409, 'A provider with this name is already listed');
    res.status(201).json(T.providerView(T.createProvider(db, d)));
  }));
  r.put('/transport/admin/providers/:id', requireRole('admin'), wrap((req, res) => {
    const p = T.providerById(db, req.params.id); if (!p) throw new HttpError(404, 'Provider not found');
    const d = check(providerBody.partial(), req.body);
    res.json(T.providerView(T.updateProvider(db, p.id, d)));
  }));
  r.post('/transport/admin/providers/:id/key', requireRole('admin'), wrap((req, res) => {
    const p = T.providerById(db, req.params.id); if (!p) throw new HttpError(404, 'Provider not found');
    res.status(201).json({ provider: p.name, key: T.rotateProviderKey(db, p.id), note: 'Shown once. Give it to the provider\'s dispatch team. They send it as the x-provider-key header to POST /api/ingest/ambulance. A new key replaces the old one.' });
  }));
  r.delete('/transport/admin/providers/:id/key', requireRole('admin'), wrap((req, res) => {
    const p = T.providerById(db, req.params.id); if (!p) throw new HttpError(404, 'Provider not found');
    db.prepare('UPDATE ambulance_providers SET key_hash=NULL WHERE id=?').run(p.id); res.json({ ok: true });
  }));
  return r;
};

/* No sign-in: the provider's link (long random token) and the provider's own system (its key). */
module.exports.ingestRoute = function transportIngest(db) {
  const r = express.Router();
  const base = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const byToken = (token) => {
    const offer = db.prepare('SELECT * FROM transport_offers WHERE token_hash=?').get(T.sha(String(token)));
    const row = offer ? db.prepare('SELECT * FROM transport_requests WHERE id=?').get(offer.request_id) : null;
    if (!offer || !row || Date.now() - row.created_at > T.EXPIRE_MS) throw new HttpError(404, 'This link has expired');
    return { offer, row, provider: T.providerById(db, offer.provider_id) };
  };
  r.get('/ambulance/respond/:token', wrap((req, res) => { const { offer, row, provider } = byToken(req.params.token); res.json(T.offerView(db, row, offer, provider)); }));
  r.post('/ambulance/respond/:token', wrap(async (req, res) => {
    const { row, provider } = byToken(req.params.token);
    const d = check(updateBody, req.body);
    const out = await T.applyUpdate(db, row, provider, d, { via: 'provider_link', base: base(req) });
    if (out.error) throw fail(out.error);
    const fresh = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(row.id);
    res.json(T.offerView(db, fresh, T.OFFER_FOR(db, row.id, provider.id), provider));
  }));

  const keyed = (req) => { const p = T.providerForKey(db, req.headers['x-provider-key']); if (!p) throw new HttpError(401, 'Invalid provider key'); return p; };
  /* Requests this provider was asked about and has not answered. A system that cannot receive webhooks can poll this. */
  r.get('/ingest/ambulance/requests', wrap((req, res) => {
    const p = keyed(req);
    const rows = db.prepare("SELECT o.*, t.id rid FROM transport_offers o JOIN transport_requests t ON t.id=o.request_id WHERE o.provider_id=? AND o.status='sent' AND t.status='requested' AND t.created_at>?").all(p.id, Date.now() - T.EXPIRE_MS);
    res.json(rows.map((o) => { const t = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(o.rid); return T.offerView(db, t, o, p); }));
  }));
  r.post('/ingest/ambulance', wrap(async (req, res) => {
    const p = keyed(req);
    const d = check(z.object({ request_id: z.coerce.number().int().positive().optional(), available: z.boolean().optional() }).passthrough(), req.body);
    if (d.available !== undefined && d.request_id === undefined) { T.setAvailability(db, p, d.available); return res.json({ ok: true, available: d.available }); }
    if (d.request_id === undefined) throw new HttpError(400, 'request_id: needed (or send only {"available": true|false})');
    const upd = check(updateBody, { ...req.body, request_id: undefined });
    const row = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(d.request_id);
    if (!row) throw fail('not_found');
    if (d.available !== undefined) T.setAvailability(db, p, d.available);
    const out = await T.applyUpdate(db, row, p, upd, { via: 'provider_feed', base: base(req) });
    if (out.error) throw fail(out.error);
    const fresh = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(row.id);
    res.json(T.offerView(db, fresh, T.OFFER_FOR(db, row.id, p.id), p));
  }));
  return r;
};
