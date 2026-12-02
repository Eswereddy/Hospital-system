'use strict';
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const H = require('../services/hospitals');
const { createDb } = require('../db');
const { seedHospitals } = require('../services/geo');

const MIN = 60e3, HOUR = 36e5;
const NOW = Date.UTC(2026, 11, 1, 6, 0, 0);

/* ---------- freshness: nothing is "live" unless a hospital system sent it just now ---------- */
test('beds: only a recent automatic feed is live; staff entries are reported, then stale; no data is unknown', () => {
  const row = (source, ageMin) => ({ source, updated_at: NOW - ageMin * MIN });
  assert.strictEqual(H.bedStatus(row('feed', 5), NOW), 'live');
  assert.strictEqual(H.bedStatus(row('feed', 29), NOW), 'live');
  assert.strictEqual(H.bedStatus(row('feed', 31), NOW), 'reported', 'a feed that went quiet drops out of live');
  assert.strictEqual(H.bedStatus(row('staff', 1), NOW), 'reported', 'typed-in figures are never called live');
  assert.strictEqual(H.bedStatus(row('staff', 359), NOW), 'reported');
  assert.strictEqual(H.bedStatus(row('staff', 361), NOW), 'stale');
  assert.strictEqual(H.bedStatus(row('feed', 7 * 60), NOW), 'stale');
  assert.strictEqual(H.bedStatus(null, NOW), 'unknown');
  assert.strictEqual(H.bedStatus(row('demo', 1), NOW), 'demo');
  assert.strictEqual(H.isFresh('demo'), false);
  assert.strictEqual(H.isFresh('stale'), false);
});

test('navigation: origin is sent only for a real GPS fix, distances are labelled estimates', () => {
  const h = { lat: 15.48, lng: 78.487 };
  assert.match(H.navigateUrl(h, { source: 'gps', point: [15.3, 78.2] }), /origin=15\.3,78\.2&destination=15\.48,78\.487&travelmode=driving/);
  assert.ok(!/origin=/.test(H.navigateUrl(h, { source: 'village', point: [15.3, 78.2] })));
  assert.ok(!/origin=/.test(H.navigateUrl(h, null)));
  assert.strictEqual(H.approxMin(40), 78, '40 km straight line is about 52 km by road at 40 km/h');
});

/* ---------- database level ---------- */
function fixture() {
  const db = createDb(':memory:');
  seedHospitals(db);
  const user = (role, name, phone, village, location = null) => Number(db.prepare('INSERT INTO users(role,name,phone,password_hash,village,lang,location,created_at) VALUES(?,?,?,?,?,?,?,?)').run(role, name, phone, 'x', village, 'en', location, NOW).lastInsertRowid);
  const person = (name, userId = null, village = 'Banaganapalle') => { const id = Number(db.prepare('INSERT INTO patients(user_id,name,age,sex,village,abha,created_at) VALUES(?,?,?,?,?,?,?)').run(userId, name, 40, 'M', village, `00-${name}`, NOW).lastInsertRowid); db.prepare('INSERT INTO consents(patient_id) VALUES(?)').run(id); return id; };
  const hid = (prefix) => db.prepare('SELECT id FROM hospitals WHERE name LIKE ?').get(`${prefix}%`).id;
  return { db, user, person, hid };
}
const notes = (db, uid) => db.prepare('SELECT * FROM notifications WHERE user_id=?').all(uid);

test('hospitals: the built-in list is marked as a sample government listing', () => {
  const { db } = fixture();
  const rows = db.prepare('SELECT ownership, listing FROM hospitals').all();
  assert.ok(rows.length >= 4);
  assert.ok(rows.every((r) => r.ownership === 'government' && r.listing === 'sample'));
});

test('hospitals: a hospital with no figures shows as unknown, never as available', () => {
  const { db } = fixture();
  const d = H.directory(db, { village: 'Nandyal' }, NOW);
  assert.ok(d.hospitals.every((h) => h.beds_status === 'unknown' && Object.keys(h.beds).length === 0));
  assert.strictEqual(d.origin.source, 'village');
  assert.ok(d.hospitals[0].km <= d.hospitals[1].km, 'nearest first');
  assert.ok(d.hospitals.every((h) => h.km != null && h.navigate_url.includes(`destination=${h.lat},${h.lng}`)));
});

test('hospitals: ward ranking puts fresh free beds first and ignores stale, demo and missing figures', () => {
  const { db, hid } = fixture();
  const [dist, area, chc, teach] = ['District', 'Area', 'CHC', 'Teaching'].map(hid);
  H.setBeds(db, dist, { icu: { total: 10, available: 0 } }, { source: 'staff', at: NOW - 10 * MIN });          // fresh, full
  H.setBeds(db, area, { icu: { total: 4, available: 3 } }, { source: 'staff', at: NOW - 10 * HOUR });          // stale: must not count as free
  H.setBeds(db, chc, { icu: { total: 2, available: 2 } }, { source: 'demo', at: NOW });                        // demo: must not count
  H.setBeds(db, teach, { icu: { total: 20, available: 5 } }, { source: 'feed', at: NOW - 2 * MIN });            // live, free
  const names = H.directory(db, { village: 'Nandyal', ward: 'icu' }, NOW).hospitals.map((h) => h.name);
  assert.match(names[0], /Teaching/, 'the only hospital with fresh free ICU beds comes first even though it is farthest');
  assert.match(names[names.length - 1], /District/, 'fresh but full goes last');
  const t = H.directory(db, { village: 'Nandyal', ward: 'icu' }, NOW).hospitals.find((h) => /Teaching/.test(h.name));
  assert.strictEqual(t.beds.icu.status, 'live');
  assert.strictEqual(t.has_feed, false, 'feed flag follows a real key, not the source of one row');
  const a = H.directory(db, {}, NOW).hospitals.find((h) => /Area/.test(h.name));
  assert.strictEqual(a.beds.icu.status, 'stale');
  assert.strictEqual(a.beds.icu.available, 3, 'the old number is still shown, labelled stale, so the person can see it is old');
  assert.strictEqual(H.directory(db, {}, NOW).hospitals.find((h) => /CHC/.test(h.name)).beds_status, 'demo');
});

test('hospitals: filters by ownership and facility, and says how many unlisted hospitals the facility filter hid', () => {
  const { db, hid } = fixture();
  const id = H.createHospital(db, { name: 'Sample Private Clinic', kind: 'Private hospital', ownership: 'private', lat: 15.48, lng: 78.49, phone: '08514 222222', facilities: ['icu', 'lab'], open_24x7: true });
  assert.deepStrictEqual(H.directory(db, { ownership: 'private' }, NOW).hospitals.map((h) => h.id), [id]);
  assert.ok(H.directory(db, { ownership: 'government' }, NOW).hospitals.every((h) => h.ownership === 'government'));
  const f = H.directory(db, { facility: 'icu' }, NOW);
  assert.deepStrictEqual(f.hospitals.map((h) => h.id), [id]);
  assert.ok(f.hiddenUnlisted >= 4, 'the four sample hospitals have not listed facilities, so they are counted as hidden, not as lacking an ICU');
  H.setProfile(db, hid('District'), { facilities: ['icu', 'icu', 'dialysis'], phone: null, emergency_phone: '9000000000' });
  assert.deepStrictEqual(H.hospitalById(db, hid('District')).facilities, ['icu', 'dialysis'], 'duplicates are removed');
  assert.strictEqual(H.hospitalById(db, id).call, '08514222222');
  assert.strictEqual(H.hospitalById(db, id).listing, 'entered');
});

test('feeds: a hospital key stores counts as live, rotating replaces the old key, revoking stops it', () => {
  const { db, user, hid } = fixture();
  const admin = user('admin', 'Officer', '9000000099', null), id = hid('Teaching');
  const k1 = H.rotateFeedKey(db, id, admin, NOW);
  assert.match(k1, /^hbk_[0-9a-f]{48}$/);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM hospital_feeds').all()).includes(k1), 'only a hash is stored');
  const h = H.hospitalForKey(db, k1);
  assert.strictEqual(h.id, id);
  assert.strictEqual(H.hospitalForKey(db, 'hbk_wrong'), null);
  assert.strictEqual(H.hospitalForKey(db, undefined), null);
  H.ingestBeds(db, h, { icu: { total: 24, available: 6 } }, null, NOW);
  assert.strictEqual(H.hospitalById(db, id, {}, NOW + 5 * MIN).beds.icu.status, 'live');
  assert.strictEqual(H.hospitalById(db, id, {}, NOW + 40 * MIN).beds.icu.status, 'reported', 'a silent feed stops being live');
  assert.strictEqual(H.hospitalById(db, id, {}, NOW).has_feed, true);
  assert.strictEqual(db.prepare('SELECT last_seen FROM hospital_feeds WHERE hospital_id=?').get(id).last_seen, NOW);
  H.ingestBeds(db, h, { icu: { total: 24, available: 5 } }, NOW - 50 * MIN, NOW);
  assert.strictEqual(H.hospitalById(db, id, {}, NOW).beds.icu.status, 'reported', 'a delayed as_of time is honoured');
  const k2 = H.rotateFeedKey(db, id, admin, NOW);
  assert.strictEqual(H.hospitalForKey(db, k1), null);
  assert.strictEqual(H.hospitalForKey(db, k2).id, id);
  assert.strictEqual(H.revokeFeedKey(db, id), true);
  assert.strictEqual(H.hospitalForKey(db, k2), null);
});

test('beds: updating one ward keeps the others', () => {
  const { db, hid } = fixture();
  const id = hid('Area');
  H.setBeds(db, id, { icu: { total: 4, available: 1 }, general: { total: 60, available: 20 } }, { source: 'staff', at: NOW });
  H.setBeds(db, id, { icu: { total: 4, available: 0 } }, { source: 'staff', at: NOW + MIN });
  const v = H.hospitalById(db, id, {}, NOW + MIN);
  assert.strictEqual(v.beds.icu.available, 0);
  assert.strictEqual(v.beds.general.available, 20);
});

test('demo beds are labelled demo and cannot change a ranking', () => {
  const { db } = fixture();
  H.seedDemoBeds(db, NOW);
  const d = H.directory(db, { village: 'Nandyal', ward: 'icu' }, NOW);
  assert.ok(d.hospitals.filter((h) => Object.keys(h.beds).length).every((h) => h.beds_status === 'demo' && Object.values(h.beds).every((b) => b.status === 'demo')));
  const plain = H.directory(db, { village: 'Nandyal' }, NOW).hospitals.map((h) => h.id);
  assert.deepStrictEqual(d.hospitals.map((h) => h.id), plain, 'same order with or without a ward filter, because demo data is ignored');
});

/* ---------- referrals ---------- */
function referralFixture() {
  const f = fixture();
  const { db, user, person, hid } = f;
  const to = db.prepare('SELECT * FROM hospitals WHERE id=?').get(hid('District'));
  const doc = user('doctor', 'Dr Receiver', '9000000601', null, to.name);
  const otherDoc = user('doctor', 'Dr Elsewhere', '9000000602', null, 'CHC, Koilkuntla');
  const asha = user('volunteer', 'Lakshmi', '9000000603', 'Banaganapalle');
  const admin = user('admin', 'Officer', '9000000604', null);
  const patUser = user('citizen', 'Seeker', '9000000605', 'Banaganapalle');
  const pid = person('Seeker', patUser);
  const U = (id, role, name, location = null, village = null) => ({ id, role, name, location, village });
  return { ...f, to, doc, otherDoc, asha, admin, patUser, pid, ashaU: U(asha, 'volunteer', 'Lakshmi', null, 'Banaganapalle'), docU: U(doc, 'doctor', 'Dr Receiver', to.name), otherU: U(otherDoc, 'doctor', 'Dr Elsewhere', 'CHC, Koilkuntla'), adminU: U(admin, 'admin', 'Officer') };
}
const refRow = (db, id) => db.prepare('SELECT * FROM referrals WHERE id=?').get(id);

test('referral: sending alerts the receiving hospital\'s doctors and the patient, and refuses duplicates and missing consent', () => {
  const x = referralFixture(), { db } = x;
  const r = H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: x.to.id, urgency: 'emergency', ward: 'icu', reason: 'Chest pain, BP 190/120' }, NOW);
  assert.ok(r.id && r.receivers === 1);
  assert.match(notes(db, x.doc)[0].title, /EMERGENCY referral: Seeker/);
  assert.ok(notes(db, x.patUser).some((n) => /referred to/.test(n.title)));
  assert.strictEqual(notes(db, x.otherDoc).length, 0, 'doctors of other hospitals are not told');
  assert.strictEqual(H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: x.to.id, urgency: 'urgent', reason: 'again' }, NOW).error, 'duplicate');
  db.prepare('UPDATE consents SET hospital=0 WHERE patient_id=?').run(x.pid);
  const chc = db.prepare("SELECT id FROM hospitals WHERE name LIKE 'CHC%'").get().id;
  assert.strictEqual(H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: chc, urgency: 'urgent', reason: 'x y z' }, NOW).error, 'consent_required');
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM referrals').get().c, 1, 'nothing was stored without consent');
  db.prepare('UPDATE consents SET hospital=1 WHERE patient_id=?').run(x.pid);
  assert.strictEqual(H.createReferral(db, x.ashaU, { patient_id: 9999, to_hospital_id: x.to.id, urgency: 'urgent', reason: 'abc' }, NOW).error, 'no_patient');
  assert.strictEqual(H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: 9999, urgency: 'urgent', reason: 'abc' }, NOW).error, 'no_hospital');
});

test('referral: a hospital with nobody on the platform is reported as such, so the sender knows to phone', () => {
  const x = referralFixture(), { db } = x;
  const nobody = db.prepare("SELECT id FROM hospitals WHERE name LIKE 'Area%'").get().id;
  const r = H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: nobody, urgency: 'urgent', reason: 'Fracture, needs X-ray' }, NOW);
  assert.strictEqual(r.receivers, 0);
});

test('referral: accept, then arrived, with who confirmed it and how long the hospital took', () => {
  const x = referralFixture(), { db } = x;
  const { id } = H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: x.to.id, urgency: 'urgent', reason: 'High BP, needs ECG' }, NOW);
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.otherU, { status: 'accepted' }, NOW).error, 'forbidden', 'another hospital cannot answer');
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'arrived' }, NOW + MIN).error, 'bad_transition', 'cannot arrive before accepting');
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'seen' }, NOW + 2 * MIN).ok, true);
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'accepted', note: 'Bring old reports' }, NOW + 12 * MIN).ok, true);
  let v = H.referralView(db, refRow(db, id), NOW + 13 * MIN);
  assert.strictEqual(v.status, 'accepted');
  assert.strictEqual(v.response_min, 12);
  assert.strictEqual(v.confirmed_by_hospital, true);
  assert.deepStrictEqual(v.history.map((h) => h.status), ['sent', 'seen', 'accepted']);
  assert.ok(notes(db, x.asha).some((n) => /accepted/.test(n.title)), 'the sender is told');
  assert.ok(notes(db, x.patUser).some((n) => /accepted your referral/.test(n.title)));
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'arrived' }, NOW + 40 * MIN).ok, true);
  assert.strictEqual(H.referralView(db, refRow(db, id)).status, 'arrived');
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'declined', note: 'changed my mind' }, NOW + 41 * MIN).error, 'bad_transition', 'a finished referral is closed');
});

test('referral: declining needs a reason; a hospital cannot cancel, the sender can', () => {
  const x = referralFixture(), { db } = x;
  const { id } = H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: x.to.id, urgency: 'urgent', reason: 'Needs ICU bed' }, NOW);
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'declined' }, NOW + MIN).error, 'reason_required');
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'declined', note: ' ' }, NOW + MIN).error, 'reason_required');
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'cancelled' }, NOW + MIN).error, 'forbidden');
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.docU, { status: 'declined', note: 'ICU full tonight' }, NOW + 5 * MIN).ok, true);
  assert.ok(notes(db, x.asha).some((n) => /ICU full tonight/.test(n.body) && /another hospital/.test(n.body)));
  const again = H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: x.to.id, urgency: 'urgent', reason: 'Trying again' }, NOW + 10 * MIN);
  assert.ok(again.id, 'after a decline a new referral to the same hospital is allowed');
  assert.strictEqual(H.respondReferral(db, refRow(db, again.id), x.ashaU, { status: 'cancelled' }, NOW + 11 * MIN).ok, true);
});

test('referral: an answer recorded by the sender after a phone call is marked as not confirmed by the hospital', () => {
  const x = referralFixture(), { db } = x;
  const { id } = H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: x.to.id, urgency: 'urgent', reason: 'Needs scan' }, NOW);
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.ashaU, { status: 'seen' }, NOW).error, 'forbidden', 'only the hospital can say it has seen it');
  assert.strictEqual(H.respondReferral(db, refRow(db, id), x.ashaU, { status: 'accepted', note: 'Spoke to casualty' }, NOW + 8 * MIN).ok, true);
  const v = H.referralView(db, refRow(db, id));
  assert.strictEqual(v.status, 'accepted');
  assert.strictEqual(v.confirmed_by_hospital, false);
  assert.strictEqual(v.history[v.history.length - 1].via, 'phone');
});

test('referral: unanswered referrals expire into "no reply" and the sender is told; a late answer still works', () => {
  const x = referralFixture(), { db } = x;
  const em = H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: x.to.id, urgency: 'emergency', reason: 'Collapsed at home' }, NOW).id;
  assert.strictEqual(H.expireReferrals(db, NOW + 29 * MIN), 0);
  assert.strictEqual(H.expireReferrals(db, NOW + 31 * MIN), 1, 'emergency window is 30 minutes');
  assert.strictEqual(refRow(db, em).status, 'expired');
  assert.ok(notes(db, x.asha).some((n) => /No reply from/.test(n.title)));
  assert.strictEqual(H.expireReferrals(db, NOW + 32 * MIN), 0, 'only once');
  assert.strictEqual(H.respondReferral(db, refRow(db, em), x.docU, { status: 'accepted' }, NOW + 45 * MIN).ok, true);
  const routine = H.createReferral(db, x.ashaU, { patient_id: x.pid, to_hospital_id: db.prepare("SELECT id FROM hospitals WHERE name LIKE 'Teaching%'").get().id, urgency: 'routine', reason: 'Eye check' }, NOW).id;
  assert.strictEqual(H.expireReferrals(db, NOW + 23 * HOUR), 0);
  assert.strictEqual(H.expireReferrals(db, NOW + 25 * HOUR), 1);
  assert.strictEqual(refRow(db, routine).status, 'expired');
  assert.strictEqual(H.referralView(db, refRow(db, em), NOW + 46 * MIN).overdue, false);
});

test('referral: stats count outcomes and the median response time per hospital', () => {
  const x = referralFixture(), { db } = x;
  const mk = (name, ago) => { const p = x.person(name); return H.createReferral(db, x.ashaU, { patient_id: p, to_hospital_id: x.to.id, urgency: 'urgent', reason: 'abc' }, NOW + ago * MIN).id; };
  const a = mk('P1', 0), b = mk('P2', 1), c = mk('P3', 2), d = mk('P4', 3);
  H.respondReferral(db, refRow(db, a), x.docU, { status: 'accepted' }, NOW + 10 * MIN);         // 10 min
  H.respondReferral(db, refRow(db, b), x.docU, { status: 'declined', note: 'Full' }, NOW + 31 * MIN);   // 30 min
  H.respondReferral(db, refRow(db, c), x.docU, { status: 'accepted' }, NOW + 22 * MIN);          // 20 min
  H.respondReferral(db, refRow(db, c), x.docU, { status: 'arrived' }, NOW + 50 * MIN);
  H.expireReferrals(db, NOW + 3 * HOUR);                                                          // d, never answered, urgent window is 2 h
  assert.strictEqual(refRow(db, d).status, 'expired');
  const s = H.referralStats(db).hospitals.find((h) => h.hospital_id === x.to.id);
  assert.strictEqual(s.sent, 4);
  assert.strictEqual(s.accepted, 2, 'accepted includes those who then arrived');
  assert.strictEqual(s.declined, 1);
  assert.strictEqual(s.no_reply, 1);
  assert.strictEqual(s.accept_rate, 67);
  assert.strictEqual(s.median_response_min, 20);
  assert.strictEqual(H.referralStats(db).totals.noReply, 1);
});
