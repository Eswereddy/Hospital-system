'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { wrap, check } = require('../util');
const D = require('../services/district');
const R = require('../services/districtReport');
const V = require('../services/districtView');
const H = require('../services/hospitals');

const sampleQ = z.object({ sample: z.enum(['0', '1']).optional(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month: use YYYY-MM').optional() });
const stockBody = z.object({ items: z.record(z.string(), z.object({ quantity: z.number().int().min(0).max(9999999), daily_use: z.number().min(0).max(9999999).optional() })).refine((o) => Object.keys(o).length > 0 && Object.keys(o).every((k) => D.MED[k]), 'items: use the medicine keys from /api/district/medicines, at least one') });

module.exports = function districtRoutes(db) {
  const r = express.Router();
  const ctxOf = (req) => { const q = check(sampleQ, req.query); return D.context(db, { sample: q.sample === '1' }); };
  const wrapMeta = (ctx, body) => ({ meta: { min_cell: D.K(), includes_sample: ctx.sample, generated_at: ctx.now, people_counted: ctx.patients.length }, ...body });
  const admin = requireRole('admin');

  r.get('/district/meta', admin, wrap((_req, res) => res.json({
    min_cell: D.K(), weights: D.WEIGHTS, essential_medicines: D.ESSENTIAL,
    privacy: ['Only counts and rates are returned: no names, phone numbers, health IDs or per-person rows.', `A count of 1 to ${D.K() - 1} people is hidden (null), and a neighbouring cell may be hidden with it.`, 'Real people only by default; demo people are included only when you ask.', 'Every call is recorded in the audit log.']
  })));
  r.get('/district/overview', admin, wrap((req, res) => { const c = ctxOf(req); res.json(wrapMeta(c, V.overview(c))); }));
  r.get('/district/map', admin, wrap((req, res) => { const c = ctxOf(req); res.json(wrapMeta(c, V.map(c))); }));
  r.get('/district/village/:name', admin, wrap((req, res) => {
    const c = ctxOf(req), v = V.village(c, String(req.params.name).slice(0, 80));
    if (!v) throw new HttpError(404, 'Village not found in this district');
    res.json(wrapMeta(c, v));
  }));
  r.get('/district/health', admin, wrap((req, res) => { const c = ctxOf(req); res.json(wrapMeta(c, D.villageHealth(c))); }));
  r.get('/district/outbreaks', admin, wrap((req, res) => { const c = ctxOf(req); res.json(wrapMeta(c, D.outbreakTrends(db, c.now))); }));
  r.get('/district/mch', admin, wrap((req, res) => { const c = ctxOf(req); res.json(wrapMeta(c, D.maternalChild(c))); }));
  r.get('/district/high-risk', admin, wrap((req, res) => { const c = ctxOf(req); res.json(wrapMeta(c, D.highRisk(c))); }));
  r.get('/district/medicines', admin, wrap((req, res) => { const c = ctxOf(req); res.json(wrapMeta(c, D.medicines(c))); }));
  r.get('/district/allocation', admin, wrap((req, res) => { const c = ctxOf(req); res.json(wrapMeta(c, D.allocation(c))); }));

  /* A hospital pharmacist (own hospital) or the officer updates what is in stock. */
  r.put('/district/medicines/:hospitalId', requireRole('doctor', 'admin'), wrap((req, res) => {
    const h = H.hospitalById(db, req.params.hospitalId); if (!h) throw new HttpError(404, 'Hospital not found');
    if (req.user.role === 'doctor' && req.user.location !== h.name) throw new HttpError(403, 'Doctors can update stock only for their own hospital');
    const d = check(stockBody, req.body);
    res.json({ hospital: h.name, stored: D.setStock(db, h.id, d.items, req.user.id, 'staff') });
  }));

  const monthOf = (req) => { const q = check(sampleQ, req.query); return { month: q.month, sample: q.sample === '1' }; };
  r.get('/district/report', admin, wrap((req, res) => { const { month, sample } = monthOf(req); res.json(R.monthly(db, month, { sample })); }));
  r.get('/district/report.csv', admin, wrap((req, res) => {
    const { month, sample } = monthOf(req), rep = R.monthly(db, month, { sample });
    res.type('text/csv').set('content-disposition', `attachment; filename="district-health-${rep.month}.csv"`).send(R.rowsCsv(rep));
  }));
  r.get('/district/report.pdf', admin, wrap(async (req, res) => {
    const { month, sample } = monthOf(req), rep = R.monthly(db, month, { sample });
    res.type('application/pdf').set('content-disposition', `attachment; filename="district-health-${rep.month}.pdf"`).send(await R.buildPdf(rep, { by: req.user.name }));
  }));
  return r;
};

/* A hospital's own system posts its medicine counts with its key (the same key as the bed feed). */
module.exports.ingestRoute = function districtIngest(db) {
  const r = express.Router();
  r.post('/ingest/medicines', wrap((req, res) => {
    const h = H.hospitalForKey(db, req.headers['x-hospital-key']);
    if (!h) throw new HttpError(401, 'Invalid hospital key');
    const d = check(stockBody, req.body);
    res.status(201).json({ hospital: h.name, stored: D.setStock(db, h.id, d.items, null, 'feed') });
  }));
  return r;
};
