'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, role TEXT NOT NULL CHECK(role IN('citizen','volunteer','doctor','admin')),
  name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  village TEXT, lang TEXT NOT NULL DEFAULT 'en', specialty TEXT, location TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS patients(
  id INTEGER PRIMARY KEY, user_id INTEGER UNIQUE REFERENCES users(id), name TEXT NOT NULL, age INTEGER NOT NULL,
  sex TEXT NOT NULL CHECK(sex IN('M','F')), village TEXT NOT NULL, phone TEXT, abha TEXT NOT NULL UNIQUE,
  created_by INTEGER REFERENCES users(id), sample INTEGER NOT NULL DEFAULT 0, last_input TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS consents(
  patient_id INTEGER PRIMARY KEY REFERENCES patients(id), doctor INTEGER NOT NULL DEFAULT 1, hospital INTEGER NOT NULL DEFAULT 1,
  insurer INTEGER NOT NULL DEFAULT 0, research INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS consent_log(id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS consent_requests(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, from_user INTEGER NOT NULL, purpose TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS contacts(id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS screenings(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), by_user INTEGER, at INTEGER NOT NULL,
  input TEXT NOT NULL, result TEXT NOT NULL, level TEXT NOT NULL, review TEXT, explain TEXT);
CREATE INDEX IF NOT EXISTS ix_scr ON screenings(patient_id, at DESC);
CREATE TABLE IF NOT EXISTS appointments(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), doctor_id INTEGER NOT NULL REFERENCES users(id),
  at INTEGER NOT NULL, reason TEXT, status TEXT NOT NULL DEFAULT 'booked', notes TEXT, rating INTEGER, created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS ux_slot ON appointments(doctor_id, at) WHERE status IN('booked','in_progress','awaiting_notes');
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY, appointment_id INTEGER NOT NULL REFERENCES appointments(id), sender_id INTEGER NOT NULL,
  sender_role TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS assistant_messages(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL, source TEXT, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS insurance(
  patient_id INTEGER PRIMARY KEY, card TEXT NOT NULL, size INTEGER NOT NULL, has70 INTEGER NOT NULL, pmjay TEXT NOT NULL, checked_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS claims(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, hospital TEXT NOT NULL, proc TEXT NOT NULL, estimate INTEGER NOT NULL,
  step INTEGER NOT NULL DEFAULT 0, history TEXT NOT NULL, preauth_hours REAL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS grievances(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, ticket TEXT NOT NULL UNIQUE, category TEXT NOT NULL, text TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS family_members(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), name TEXT NOT NULL, relation TEXT NOT NULL, age INTEGER NOT NULL,
  pmjay TEXT NOT NULL DEFAULT 'unknown', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_fam ON family_members(patient_id);
CREATE TABLE IF NOT EXISTS cover_docs(patient_id INTEGER NOT NULL, doc TEXT NOT NULL, have INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(patient_id, doc));
CREATE TABLE IF NOT EXISTS scheme_apps(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), scheme TEXT NOT NULL, member TEXT, step INTEGER NOT NULL DEFAULT 0,
  history TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hospitals(id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL);
CREATE TABLE IF NOT EXISTS sos_events(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, at INTEGER NOT NULL, lat REAL, lng REAL, source TEXT NOT NULL,
  hospital TEXT, eta_min INTEGER, status TEXT NOT NULL DEFAULT 'open', ack_by INTEGER, ack_at INTEGER);
CREATE TABLE IF NOT EXISTS rehab(patient_id INTEGER PRIMARY KEY, plan TEXT NOT NULL, times TEXT NOT NULL, started_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rehab_logs(patient_id INTEGER NOT NULL, day TEXT NOT NULL, done TEXT NOT NULL, pain INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(patient_id, day));
CREATE TABLE IF NOT EXISTS wearable_readings(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, at INTEGER NOT NULL, hr REAL, spo2 REAL, steps INTEGER, activity TEXT NOT NULL DEFAULT 'rest');
CREATE INDEX IF NOT EXISTS ix_wr ON wearable_readings(patient_id, at DESC);
CREATE TABLE IF NOT EXISTS wearable_alerts(id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS device_tokens(patient_id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT,
  read INTEGER NOT NULL DEFAULT 0, dedupe TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL, at INTEGER NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, detail TEXT);
CREATE INDEX IF NOT EXISTS ix_rec ON records(patient_id, at DESC);
CREATE TABLE IF NOT EXISTS medicines(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), name TEXT NOT NULL, dose TEXT, times TEXT NOT NULL,
  per_dose INTEGER NOT NULL DEFAULT 1, stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS medicine_logs(
  medicine_id INTEGER NOT NULL REFERENCES medicines(id), day TEXT NOT NULL, time TEXT NOT NULL, taken_at INTEGER NOT NULL, PRIMARY KEY(medicine_id, day, time));
CREATE TABLE IF NOT EXISTS reports(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), at INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN('lab','prescription')),
  status TEXT NOT NULL, mime TEXT, image BLOB, extracted TEXT, explain TEXT, by_user INTEGER);
CREATE INDEX IF NOT EXISTS ix_rep ON reports(patient_id, at DESC);
CREATE TABLE IF NOT EXISTS visits(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), by_user INTEGER NOT NULL, at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN('screened','visited','not_home','refused','referred')), note TEXT, next_due INTEGER, client_id TEXT UNIQUE);
CREATE INDEX IF NOT EXISTS ix_vis ON visits(patient_id, at DESC);
CREATE TABLE IF NOT EXISTS pregnancies(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), lmp INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','delivered','ended')),
  outcome TEXT, ended_at INTEGER, by_user INTEGER, created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS ux_preg_active ON pregnancies(patient_id) WHERE status='active';
CREATE TABLE IF NOT EXISTS anc_visits(
  id INTEGER PRIMARY KEY, pregnancy_id INTEGER NOT NULL REFERENCES pregnancies(id), patient_id INTEGER NOT NULL, by_user INTEGER NOT NULL, at INTEGER NOT NULL, week INTEGER NOT NULL,
  bp_sys INTEGER, bp_dia INTEGER, weight REAL, hb REAL, danger TEXT NOT NULL DEFAULT '[]', td INTEGER NOT NULL DEFAULT 0, ifa INTEGER NOT NULL DEFAULT 0, level TEXT NOT NULL DEFAULT 'normal', note TEXT);
CREATE INDEX IF NOT EXISTS ix_anc ON anc_visits(pregnancy_id, at);
CREATE TABLE IF NOT EXISTS children(
  id INTEGER PRIMARY KEY, guardian_id INTEGER NOT NULL REFERENCES patients(id), name TEXT NOT NULL, dob INTEGER NOT NULL, sex TEXT NOT NULL CHECK(sex IN('M','F')), created_by INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS child_vaccines(
  child_id INTEGER NOT NULL REFERENCES children(id), vaccine TEXT NOT NULL, given_at INTEGER NOT NULL, by_user INTEGER, PRIMARY KEY(child_id, vaccine));
CREATE TABLE IF NOT EXISTS auto_sos(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), at INTEGER NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN('pending','firing','sent','cancelled','failed')), fire_at INTEGER NOT NULL, ended_at INTEGER, by_user INTEGER, sos_id INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS ux_auto_sos_open ON auto_sos(patient_id) WHERE status IN('pending','firing');
CREATE TABLE IF NOT EXISTS otp_codes(
  id INTEGER PRIMARY KEY, phone TEXT NOT NULL, code_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_otp ON otp_codes(phone, created_at DESC);
CREATE TABLE IF NOT EXISTS fever_cases(
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, village TEXT NOT NULL, patient_id INTEGER REFERENCES patients(id), by_user INTEGER,
  days INTEGER NOT NULL DEFAULT 1, temp_f REAL, symptoms TEXT NOT NULL DEFAULT '{}', note TEXT, client_id TEXT UNIQUE);
CREATE INDEX IF NOT EXISTS ix_fever ON fever_cases(village, at DESC);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user_id INTEGER, user_name TEXT, role TEXT NOT NULL, action TEXT NOT NULL, target TEXT,
  patient_id INTEGER, status INTEGER, detail TEXT, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_audit_user ON audit_log(user_id, id DESC);
CREATE INDEX IF NOT EXISTS ix_audit_pat ON audit_log(patient_id, id DESC);
CREATE TABLE IF NOT EXISTS ai_log(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, provider TEXT, ok INTEGER NOT NULL, ms INTEGER, error TEXT);
CREATE TABLE IF NOT EXISTS blood_donors(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL UNIQUE REFERENCES patients(id),
  blood_group TEXT NOT NULL CHECK(blood_group IN('O-','O+','A-','A+','B-','B+','AB-','AB+')),
  available INTEGER NOT NULL DEFAULT 1, last_donated INTEGER, donations INTEGER NOT NULL DEFAULT 0, phone TEXT NOT NULL, lat REAL, lng REAL,
  verified_at INTEGER, verified_by INTEGER REFERENCES users(id), verify_method TEXT, verify_note TEXT, created_by INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_bd_group ON blood_donors(blood_group, available);
CREATE TABLE IF NOT EXISTS blood_requests(
  id INTEGER PRIMARY KEY, requester_id INTEGER NOT NULL REFERENCES users(id), requester_name TEXT NOT NULL, contact_phone TEXT NOT NULL, patient_name TEXT,
  for_patient_id INTEGER REFERENCES patients(id), blood_group TEXT NOT NULL CHECK(blood_group IN('O-','O+','A-','A+','B-','B+','AB-','AB+')), units INTEGER NOT NULL DEFAULT 1,
  urgency TEXT NOT NULL CHECK(urgency IN('emergency','urgent','planned')), hospital_id INTEGER REFERENCES hospitals(id), village TEXT, lat REAL, lng REAL, note TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','fulfilled','cancelled','expired')), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, closed_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_br_status ON blood_requests(status, created_at DESC);
CREATE TABLE IF NOT EXISTS blood_responses(
  request_id INTEGER NOT NULL REFERENCES blood_requests(id) ON DELETE CASCADE, donor_id INTEGER NOT NULL REFERENCES blood_donors(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'notified' CHECK(status IN('notified','accepted','declined','donated')), km REAL, notified_at INTEGER NOT NULL, responded_at INTEGER,
  PRIMARY KEY(request_id, donor_id));
CREATE INDEX IF NOT EXISTS ix_brs_donor ON blood_responses(donor_id, status);
CREATE TABLE IF NOT EXISTS blood_stock(
  hospital_id INTEGER NOT NULL REFERENCES hospitals(id), blood_group TEXT NOT NULL, units INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, updated_by INTEGER,
  PRIMARY KEY(hospital_id, blood_group));
CREATE TABLE IF NOT EXISTS hospital_beds(
  hospital_id INTEGER NOT NULL REFERENCES hospitals(id), ward TEXT NOT NULL, total INTEGER NOT NULL, available INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by INTEGER,
  source TEXT NOT NULL CHECK(source IN('staff','feed','demo')), PRIMARY KEY(hospital_id, ward));
CREATE TABLE IF NOT EXISTS hospital_feeds(
  hospital_id INTEGER PRIMARY KEY REFERENCES hospitals(id), key_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, created_by INTEGER, last_seen INTEGER);
CREATE TABLE IF NOT EXISTS referrals(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), from_user INTEGER NOT NULL REFERENCES users(id), from_name TEXT NOT NULL, from_hospital_id INTEGER REFERENCES hospitals(id),
  to_hospital_id INTEGER NOT NULL REFERENCES hospitals(id), urgency TEXT NOT NULL CHECK(urgency IN('emergency','urgent','routine')), ward TEXT, reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent' CHECK(status IN('sent','seen','accepted','declined','arrived','cancelled','expired')), history TEXT NOT NULL, note TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, first_response_at INTEGER, via TEXT);
CREATE INDEX IF NOT EXISTS ix_ref_to ON referrals(to_hospital_id, status);
CREATE INDEX IF NOT EXISTS ix_ref_pat ON referrals(patient_id, created_at DESC);
CREATE TABLE IF NOT EXISTS ambulance_providers(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN('government','private','ngo','hospital','community')),
  phone TEXT, lat REAL NOT NULL, lng REAL NOT NULL, area TEXT, vehicle TEXT NOT NULL DEFAULT 'basic' CHECK(vehicle IN('basic','als','neonatal')),
  open_24x7 INTEGER NOT NULL DEFAULT 0, hospital_id INTEGER REFERENCES hospitals(id), webhook_url TEXT, webhook_secret TEXT, key_hash TEXT UNIQUE,
  available INTEGER, available_at INTEGER, listing TEXT NOT NULL DEFAULT 'sample' CHECK(listing IN('sample','listed')), active INTEGER NOT NULL DEFAULT 1,
  last_seen INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS transport_requests(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), sos_id INTEGER REFERENCES sos_events(id), by_user INTEGER NOT NULL REFERENCES users(id), by_name TEXT NOT NULL,
  contact_phone TEXT, lat REAL NOT NULL, lng REAL NOT NULL, source TEXT NOT NULL, village TEXT, urgency TEXT NOT NULL CHECK(urgency IN('emergency','urgent')),
  need TEXT NOT NULL DEFAULT 'any' CHECK(need IN('any','als','neonatal')), reason TEXT NOT NULL, dest_hospital_id INTEGER REFERENCES hospitals(id), referral_id INTEGER,
  status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN('requested','accepted','en_route','at_pickup','onboard','delivered','cancelled','no_provider','expired')),
  provider_id INTEGER REFERENCES ambulance_providers(id), vehicle_no TEXT, driver_name TEXT, driver_phone TEXT, eta_min INTEGER,
  amb_lat REAL, amb_lng REAL, amb_at INTEGER, via TEXT, history TEXT NOT NULL, track_token TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 0, last_offer_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS ux_tr_open ON transport_requests(patient_id) WHERE status IN('requested','accepted','en_route','at_pickup','onboard');
CREATE INDEX IF NOT EXISTS ix_tr_status ON transport_requests(status, created_at DESC);
CREATE TABLE IF NOT EXISTS transport_offers(
  request_id INTEGER NOT NULL REFERENCES transport_requests(id) ON DELETE CASCADE, provider_id INTEGER NOT NULL REFERENCES ambulance_providers(id),
  token_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'sent' CHECK(status IN('sent','accepted','declined','taken','no_answer')),
  km REAL, round INTEGER NOT NULL DEFAULT 1, channels TEXT, sent_at INTEGER NOT NULL, responded_at INTEGER, PRIMARY KEY(request_id, provider_id));
CREATE TABLE IF NOT EXISTS medicine_stock(
  hospital_id INTEGER NOT NULL REFERENCES hospitals(id), med TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>=0), daily_use REAL CHECK(daily_use IS NULL OR daily_use>=0),
  updated_at INTEGER NOT NULL, updated_by INTEGER, source TEXT NOT NULL CHECK(source IN('staff','feed','demo')), PRIMARY KEY(hospital_id, med));
CREATE TABLE IF NOT EXISTS member_checks(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), member_id INTEGER NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
  by_user INTEGER, at INTEGER NOT NULL, input TEXT NOT NULL, result TEXT NOT NULL, level TEXT NOT NULL, review TEXT, explain TEXT);
CREATE INDEX IF NOT EXISTS ix_mchk ON member_checks(member_id, at DESC);
CREATE INDEX IF NOT EXISTS ix_mchk_pat ON member_checks(patient_id, at DESC);
`;

function addColumn(db, table, col, def) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
// Additive migrations so databases created by an earlier version keep working.
function migrate(db) {
  addColumn(db, 'screenings', 'client_id', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_scr_client ON screenings(client_id) WHERE client_id IS NOT NULL');
  addColumn(db, 'patients', 'auto_sos', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'patients', 'last_lat', 'REAL');
  addColumn(db, 'patients', 'last_lng', 'REAL');
  addColumn(db, 'patients', 'last_loc_at', 'INTEGER');
  addColumn(db, 'insurance', 'income', 'INTEGER');
  addColumn(db, 'insurance', 'eldest_age', 'INTEGER');
  addColumn(db, 'insurance', 'staff', "TEXT NOT NULL DEFAULT 'none'");
  addColumn(db, 'claims', 'scheme', 'TEXT');
  addColumn(db, 'hospitals', 'schemes', 'TEXT');
  addColumn(db, 'hospitals', 'specialties', 'TEXT');
  for (const [c, d] of [['ownership', 'TEXT'], ['phone', 'TEXT'], ['emergency_phone', 'TEXT'], ['address', 'TEXT'], ['facilities', 'TEXT'], ['open_24x7', 'INTEGER'], ['listing', 'TEXT']]) addColumn(db, 'hospitals', c, d);
  addColumn(db, 'family_members', 'sex', 'TEXT');
  addColumn(db, 'family_members', 'last_input', 'TEXT');
  addColumn(db, 'sos_events', 'track_token', 'TEXT');
  addColumn(db, 'sos_events', 'notified', 'TEXT');
  addColumn(db, 'sos_events', 'updated_at', 'INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_sos_track ON sos_events(track_token) WHERE track_token IS NOT NULL');
}

function createDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

const json = (v) => JSON.stringify(v);
const parse = (s, d = null) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };

function addRecord(db, patientId, type, title, detail = '', at = Date.now()) {
  db.prepare('INSERT INTO records(patient_id,at,type,title,detail) VALUES(?,?,?,?,?)').run(patientId, at, type, title, detail);
}
function logConsent(db, patientId, text) {
  db.prepare('INSERT INTO consent_log(patient_id,at,text) VALUES(?,?,?)').run(patientId, Date.now(), text);
}
function genAbha(db) {
  const g = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
  for (;;) {
    const id = `${g(2)}-${g(4)}-${g(4)}-${g(4)}`;
    if (!db.prepare('SELECT 1 FROM patients WHERE abha=?').get(id)) return id;
  }
}

module.exports = { createDb, json, parse, addRecord, logConsent, genAbha };
