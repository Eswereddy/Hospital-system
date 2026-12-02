'use strict';
/**
 * Wearable analytics. Real devices send readings through POST /api/ingest or the patient's own session.
 * Three rules run on every batch:
 *  A. Resting tachycardia: the last 8 resting readings (within 10 minutes) are all above 110 bpm.
 *  B. Personal baseline: mean of the last 5 resting readings is far above the patient's own 7-day resting median
 *     (more than 20 bpm and more than 4 robust standard deviations, needs 30+ baseline readings).
 *  C. Low oxygen: the last 3 SpO2 readings are all below 92 percent.
 * The same alert kind is not repeated within 10 minutes.
 * Severity: resting HR above 130 for all 8 readings, or SpO2 below 90 for all 3, marks the alert severe. A severe alert starts the
 * auto-SOS countdown, but only for people who turned auto-SOS on (see services/sos.js). Baseline alerts are never severe.
 */
const { addRecord } = require('../db');
const { notifyUser } = require('../events');
const sos = require('./sos');

const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function evaluate(db, patientId, now = Date.now()) {
  const found = [];
  const rest = db.prepare("SELECT at,hr FROM wearable_readings WHERE patient_id=? AND activity='rest' AND hr IS NOT NULL ORDER BY at DESC LIMIT 8").all(patientId);
  if (rest.length === 8 && rest[0].at - rest[7].at <= 10 * 60e3 && rest.every((r) => r.hr > 110)) {
    found.push({ kind: 'tachycardia', severe: rest.every((r) => r.hr > 130), text: `Resting heart rate above 110 bpm (latest ${Math.round(rest[0].hr)})` });
  }
  const base = db.prepare("SELECT hr FROM wearable_readings WHERE patient_id=? AND activity='rest' AND hr IS NOT NULL AND at BETWEEN ? AND ?").all(patientId, now - 7 * 864e5, now - 3600e3).map((r) => r.hr);
  if (base.length >= 30 && rest.length >= 5) {
    const med = median(base), mad = median(base.map((v) => Math.abs(v - med))), sigma = Math.max(1.4826 * mad, 2);
    const mean5 = rest.slice(0, 5).reduce((s, r) => s + r.hr, 0) / 5;
    if (mean5 - med > Math.max(20, 4 * sigma)) found.push({ kind: 'baseline', text: `Resting heart rate ${Math.round(mean5)} bpm is well above your usual ${Math.round(med)} bpm` });
  }
  const ox = db.prepare('SELECT spo2 FROM wearable_readings WHERE patient_id=? AND spo2 IS NOT NULL ORDER BY at DESC LIMIT 3').all(patientId);
  if (ox.length === 3 && ox.every((r) => r.spo2 < 92)) found.push({ kind: 'spo2', severe: ox.every((r) => r.spo2 < 90), text: `Oxygen level below 92 percent (latest ${Math.round(ox[0].spo2)})` });

  const created = [];
  const patient = db.prepare('SELECT * FROM patients WHERE id=?').get(patientId);
  for (const a of found) {
    const recent = db.prepare('SELECT 1 FROM wearable_alerts WHERE patient_id=? AND kind=? AND at>?').get(patientId, a.kind, now - 10 * 60e3);
    if (recent) continue;
    db.prepare('INSERT INTO wearable_alerts(patient_id,at,kind,text) VALUES(?,?,?,?)').run(patientId, now, a.kind, a.text);
    addRecord(db, patientId, 'wearable', 'Wearable alert', a.text, now);
    if (patient && patient.user_id) notifyUser(db, patient.user_id, { kind: 'wearable', title: 'Wearable alert', body: a.text });
    created.push(a);
    if (a.severe) { const c = sos.startCountdown(db, patient, a, now, Date.now()); if (c) a.autoSos = c; }
  }
  return created;
}

function ingest(db, patientId, readings) {
  const ins = db.prepare('INSERT INTO wearable_readings(patient_id,at,hr,spo2,steps,activity) VALUES(?,?,?,?,?,?)');
  const tx = db.transaction((rows) => { for (const r of rows) ins.run(patientId, r.at, r.hr ?? null, r.spo2 ?? null, r.steps ?? null, r.activity || 'rest'); });
  tx(readings);
  const last = Math.max(...readings.map((r) => r.at));
  return evaluate(db, patientId, last);
}

module.exports = { ingest, evaluate };
