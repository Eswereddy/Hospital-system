'use strict';
const express = require('express');
const { z } = require('zod');
const { HttpError, requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap, check } = require('../util');
const { parse, json, addRecord } = require('../db');
const { notifyUser } = require('../events');
const { AIUnavailable } = require('../ai/provider');
const ai = require('../ai/reports');
const labs = require('../services/labs');

const MAX_BYTES = 2.5 * 1024 * 1024;
const MAGIC = { 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 'image/png': (b) => b.slice(0, 4).toString('hex') === '89504e47', 'image/webp': (b) => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' };

function decodeImage(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl || '');
  if (!m) throw new HttpError(400, 'Upload a JPEG, PNG or WebP photo');
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > MAX_BYTES) throw new HttpError(413, 'Photo is too large. Try a smaller picture.');
  if (!MAGIC[m[1]](buf)) throw new HttpError(400, 'That file is not a valid image');
  return { mime: m[1], buf, b64: buf.toString('base64') };
}

const out = (r, withImage = false) => {
  const ex = parse(r.extracted, null);
  return { id: r.id, patient_id: r.patient_id, at: r.at, kind: r.kind, status: r.status, hasImage: !!r.mime, ...(withImage ? {} : {}), data: ex, explain: parse(r.explain, null) };
};

module.exports = function reportRoutes(db) {
  const r = express.Router();
  const load = (req, level = 'records') => {
    const row = db.prepare('SELECT * FROM reports WHERE id=?').get(req.params.id);
    if (!row) throw new HttpError(404, 'Report not found');
    return { row, p: patientFor(db, req.user, row.patient_id, level) };
  };

  /** Turn extracted rows into stored, classified data and an explanation. */
  async function finish(row, p, extracted, lang) {
    const rows = (extracted.values || []).map((v) => labs.classify(v, p.sex));
    const overall = labs.worst(rows);
    const data = { type: row.kind, date: extracted.date || null, values: rows, medicines: extracted.medicines || [], overall, source: extracted.source };
    const exp = rows.length ? await ai.explain(rows, lang) : null;
    db.prepare('UPDATE reports SET status=?, extracted=?, explain=? WHERE id=?').run('done', json(data), exp ? json(exp) : null, row.id);
    if (rows.length) {
      const bad = rows.filter((x) => ['critical', 'high', 'low'].includes(x.status));
      addRecord(db, p.id, 'report', row.kind === 'lab' ? `Lab report added${bad.length ? `: ${bad.length} value(s) outside range` : ''}` : 'Prescription added', bad.map((x) => `${x.label} ${x.value} ${x.unit} (${x.status})`).join('; '));
      if (overall === 'critical' && p.user_id) notifyUser(db, p.user_id, { kind: 'urgent', title: 'A value in your report is at a dangerous level', body: 'See a doctor today or call 108.', dedupe: `report:${row.id}` });
    } else if (row.kind === 'prescription') addRecord(db, p.id, 'report', 'Prescription added', (extracted.medicines || []).map((m) => m.name).join(', '));
    return db.prepare('SELECT * FROM reports WHERE id=?').get(row.id);
  }

  r.post('/patients/:id/reports', requireRole('citizen', 'volunteer'), wrap(async (req, res) => {
    const p = patientFor(db, req.user, req.params.id);
    const d = check(z.object({ kind: z.enum(['lab', 'prescription']), image: z.string().max(4_200_000), lang: z.enum(['en', 'te']).default('en') }), req.body);
    const img = decodeImage(d.image);
    const info = db.prepare('INSERT INTO reports(patient_id,at,kind,status,mime,image,by_user) VALUES(?,?,?,?,?,?,?)').run(p.id, Date.now(), d.kind, 'reading', img.mime, img.buf, req.user.id);
    const row = db.prepare('SELECT * FROM reports WHERE id=?').get(info.lastInsertRowid);
    let extracted;
    try { extracted = { ...(await ai.extract({ kind: d.kind, image: img })), source: 'ai' }; }
    catch (e) {
      if (!(e instanceof AIUnavailable)) throw e;
      // no vision model available: keep the photo and let the person type the values from it
      db.prepare("UPDATE reports SET status='needs_entry' WHERE id=?").run(row.id);
      return res.status(201).json(out(db.prepare('SELECT * FROM reports WHERE id=?').get(row.id)));
    }
    if (extracted.type === 'other' || (!extracted.values.length && !extracted.medicines.length)) {
      db.prepare("UPDATE reports SET status='needs_entry' WHERE id=?").run(row.id);
      return res.status(201).json({ ...out(db.prepare('SELECT * FROM reports WHERE id=?').get(row.id)), note: 'I could not read any results from this photo. Take a clearer, well-lit photo, or type the values.' });
    }
    res.status(201).json(out(await finish(row, p, extracted, d.lang)));
  }));

  r.get('/patients/:id/reports', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    res.json(db.prepare('SELECT * FROM reports WHERE patient_id=? ORDER BY at DESC LIMIT 50').all(p.id).map((x) => out(x)));
  }));
  r.get('/reports/:id', wrap((req, res) => res.json(out(load(req).row))));
  r.get('/reports/:id/image', wrap((req, res) => {
    const { row } = load(req);
    if (!row.image) throw new HttpError(404, 'No image');
    res.set({ 'content-type': row.mime, 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' }).send(row.image);
  }));

  /* Manual entry (when the photo could not be read) */
  r.post('/reports/:id/values', requireRole('citizen', 'volunteer'), wrap(async (req, res) => {
    const { row, p } = load(req);
    const d = check(z.object({
      lang: z.enum(['en', 'te']).default('en'),
      values: z.array(z.object({ name: z.string().trim().min(2).max(60), value: z.coerce.number(), unit: z.string().trim().max(20).default('') })).max(30).default([]),
      medicines: z.array(z.object({ name: z.string().trim().min(2).max(60), dose: z.string().trim().max(40).default(''), frequency: z.string().trim().max(40).default(''), duration: z.string().trim().max(40).default('') })).max(20).default([])
    }).refine((x) => x.values.length || x.medicines.length, { message: 'Add at least one value or medicine' }), req.body);
    res.json(out(await finish(row, p, { values: d.values, medicines: d.medicines, source: 'manual' }, d.lang)));
  }));

  r.post('/reports/:id/explain', wrap(async (req, res) => {
    const { row, p } = load(req);
    const { lang } = check(z.object({ lang: z.enum(['en', 'te']).default('en') }), req.body);
    const data = parse(row.extracted, null);
    if (!data || !data.values.length) throw new HttpError(409, 'No values to explain');
    const exp = await ai.explain(data.values, lang);
    db.prepare('UPDATE reports SET explain=? WHERE id=?').run(json(exp), row.id);
    res.json(exp);
  }));

  /* Turn prescription medicines into reminders, only the ones the person confirms. */
  r.post('/reports/:id/add-medicines', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const { row, p } = load(req);
    const data = parse(row.extracted, null);
    if (!data || !data.medicines.length) throw new HttpError(409, 'No medicines on this report');
    const d = check(z.object({ items: z.array(z.object({ index: z.coerce.number().int().min(0), times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(6).optional(), stock: z.coerce.number().int().min(0).max(1000).optional() })).min(1).max(20) }), req.body);
    const added = [];
    for (const it of d.items) {
      const m = data.medicines[it.index];
      if (!m) throw new HttpError(400, 'Unknown medicine');
      const times = it.times || labs.timesFor(m.frequency);
      const days = labs.num(m.duration);
      const stock = it.stock ?? (days ? Math.min(1000, days * times.length) : 0);
      if (db.prepare('SELECT 1 FROM medicines WHERE patient_id=? AND active=1 AND lower(name)=lower(?)').get(p.id, m.name)) continue;
      db.prepare('INSERT INTO medicines(patient_id,name,dose,times,per_dose,stock,created_at) VALUES(?,?,?,?,?,?,?)').run(p.id, m.name, m.dose, json([...new Set(times)].sort()), 1, stock, Date.now());
      added.push(m.name);
    }
    if (added.length) addRecord(db, p.id, 'medicine', `Reminders set from prescription: ${added.join(', ')}`);
    res.json({ added });
  }));

  r.delete('/reports/:id', requireRole('citizen', 'volunteer'), wrap((req, res) => {
    const { row } = load(req);
    db.prepare('DELETE FROM reports WHERE id=?').run(row.id);
    res.json({ ok: true });
  }));
  return r;
};
