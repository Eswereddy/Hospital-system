'use strict';
const crypto = require('node:crypto');
const config = require('../config');
const { json, addRecord } = require('../db');
const { VILLAGES, nearestHospitals, etaMinutes } = require('./geo');
const { notifyUser, notifyRole, emitRole } = require('../events');
const notify = require('./notify');

const COUNTDOWN_MS = Number(process.env.AUTO_SOS_SECONDS || 60) * 1000;
const COOLDOWN_MS = 60 * 60e3;       // after "I'm OK", the same kind of alert cannot start another countdown for an hour
const OPEN_SOS_WINDOW = 30 * 60e3;   // an SOS in the last 30 minutes already covers this
const FRESH_MS = 5 * 60e3;           // readings older than this are history, never a reason for an SOS

/** Create the SOS: nearest hospital, ASHA and officer alerts, family message. Used by the SOS button and by the auto-SOS countdown. */
async function raiseSos(db, p, { lat, lng, auto = false, reason = '', baseUrl } = {}) {
  const fallback = VILLAGES[p.village] || VILLAGES.Nandyal;
  const located = lat != null && lng != null;
  const la = located ? lat : fallback[0], lo = located ? lng : fallback[1];
  const hs = nearestHospitals(db, la, lo), h = hs[0];
  const eta = etaMinutes(h.km);
  const trackToken = crypto.randomBytes(12).toString('hex');
  const info = db.prepare('INSERT INTO sos_events(patient_id,at,lat,lng,source,hospital,eta_min,status,track_token,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(p.id, Date.now(), la, lo, located ? 'gps' : 'village', h.name, eta, 'open', trackToken, Date.now());
  const id = Number(info.lastInsertRowid);
  addRecord(db, p.id, 'sos', auto ? 'Automatic SOS from wearable' : 'SOS raised', `${reason ? `${reason}. ` : ''}Nearest: ${h.name} (${h.km} km)`);
  const note = { kind: 'sos', title: `${auto ? 'AUTO SOS' : 'SOS'}: ${p.name}, ${p.village}`, body: `${reason ? `${reason}. ` : ''}${h.name}, about ${h.km} km, ETA ${eta} min`, dedupe: `sos:${id}` };
  notifyRole(db, 'admin', note);
  notifyRole(db, 'volunteer', note, p.village);
  emitRole(db, 'admin', 'sos', { id });
  const contacts = db.prepare('SELECT name,phone FROM contacts WHERE patient_id=?').all(p.id);
  const base = process.env.PUBLIC_URL || baseUrl || `http://localhost:${config.port}`;
  const trackUrl = `${base}/track/${trackToken}`;
  const sent = await notify.alertContacts({ contacts, event: { name: p.name, village: p.village, hospital: h.name, eta, lat: la, lng: lo, trackUrl }, payload: { id, patient: p.name, village: p.village, lat: la, lng: lo, hospital: h.name, eta_min: eta, trackUrl, auto, reason } });
  db.prepare('UPDATE sos_events SET notified=? WHERE id=?').run(json(sent), id);
  return { id, hospital: h.name, km: h.km, eta_min: eta, location_source: located ? 'gps' : 'village', hospitals: hs.slice(0, 3), contacts, trackUrl, notified: sent };
}

/** A severe wearable alert starts a countdown, only if the person turned auto-SOS on. Returns the pending row or null. */
function startCountdown(db, patient, alert, readingAt, now = Date.now()) {   // `now` is real time; readingAt is when the device measured
  if (!patient || !patient.auto_sos) return null;
  if (now - readingAt > FRESH_MS) return null;
  if (db.prepare("SELECT 1 FROM auto_sos WHERE patient_id=? AND status IN('pending','firing')").get(patient.id)) return null;
  if (db.prepare("SELECT 1 FROM auto_sos WHERE patient_id=? AND status='cancelled' AND kind=? AND at>?").get(patient.id, alert.kind, now - COOLDOWN_MS)) return null;
  if (db.prepare("SELECT 1 FROM sos_events WHERE patient_id=? AND status!='closed' AND at>?").get(patient.id, now - OPEN_SOS_WINDOW)) return null;
  const info = db.prepare("INSERT INTO auto_sos(patient_id,at,kind,reason,status,fire_at) VALUES(?,?,?,?,'pending',?)").run(patient.id, now, alert.kind, alert.text, now + COUNTDOWN_MS);
  const id = Number(info.lastInsertRowid);
  addRecord(db, patient.id, 'sos', 'Automatic SOS countdown started', `${alert.text}. Will send in ${Math.round(COUNTDOWN_MS / 1000)} seconds unless cancelled.`, now);
  if (patient.user_id) notifyUser(db, patient.user_id, { kind: 'sos', title: `Automatic SOS in ${Math.round(COUNTDOWN_MS / 1000)} seconds`, body: `${alert.text}. Open the app and tap "I am OK" to cancel.`, dedupe: `autosos:${id}` });
  return { id, fire_at: now + COUNTDOWN_MS };
}

/** Patient says they are fine. */
function cancelCountdown(db, patient, by, now = Date.now()) {
  const row = db.prepare("SELECT * FROM auto_sos WHERE patient_id=? AND status='pending'").get(patient.id);
  if (!row) return null;
  db.prepare("UPDATE auto_sos SET status='cancelled', ended_at=?, by_user=? WHERE id=? AND status='pending'").run(now, by, row.id);
  addRecord(db, patient.id, 'sos', 'Automatic SOS cancelled', 'The person said they are fine', now);
  return row;
}

/** Send every countdown that has run out. Safe to run often and from several timers: each row is claimed once. */
async function autoSosTick(db, now = Date.now()) {
  let fired = 0;
  const due = db.prepare("SELECT a.*, p.* , a.id AS aid FROM auto_sos a JOIN patients p ON p.id=a.patient_id WHERE a.status='pending' AND a.fire_at<=?").all(now);
  for (const row of due) {
    const claim = db.prepare("UPDATE auto_sos SET status='firing' WHERE id=? AND status='pending'").run(row.aid);
    if (!claim.changes) continue;
    try {
      const p = db.prepare('SELECT * FROM patients WHERE id=?').get(row.patient_id);
      const loc = p.last_lat != null && p.last_loc_at && now - p.last_loc_at < 30 * 60e3 ? { lat: p.last_lat, lng: p.last_lng } : {};
      const out = await raiseSos(db, p, { ...loc, auto: true, reason: row.reason });
      db.prepare("UPDATE auto_sos SET status='sent', ended_at=?, sos_id=? WHERE id=?").run(Date.now(), out.id, row.aid);
      if (p.user_id) notifyUser(db, p.user_id, { kind: 'sos', title: 'Automatic SOS sent', body: `${out.hospital} and your contacts were alerted. Call 108 now.`, dedupe: `autosos-sent:${row.aid}` });
      fired++;
    } catch (e) {
      db.prepare("UPDATE auto_sos SET status='failed', ended_at=? WHERE id=?").run(Date.now(), row.aid);
      console.error('auto SOS failed', e.message);
    }
  }
  return fired;
}

module.exports = { raiseSos, startCountdown, cancelCountdown, autoSosTick, COUNTDOWN_MS };
