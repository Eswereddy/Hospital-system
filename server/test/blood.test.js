'use strict';
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const B = require('../services/blood');
const { createDb } = require('../db');
const { seedHospitals } = require('../services/geo');

const DAY = 864e5;
const NOW = Date.UTC(2026, 11, 1, 6, 0, 0);

/* ---------- pure rules ---------- */
test('blood: compatibility follows the standard red cell chart', () => {
  assert.deepStrictEqual(B.donorGroupsFor('O-'), ['O-']);
  assert.deepStrictEqual(B.donorGroupsFor('AB+').sort(), [...B.GROUPS].sort());
  assert.deepStrictEqual(B.donorGroupsFor('A+').sort(), ['A+', 'A-', 'O+', 'O-'].sort());
  assert.deepStrictEqual(B.donorGroupsFor('B-').sort(), ['B-', 'O-'].sort());
  for (const g of B.GROUPS) assert.ok(B.GIVES[g].includes(g), `${g} can give to its own group`);
  assert.strictEqual(B.GIVES['O-'].length, 8, 'O- is the universal donor');
  assert.deepStrictEqual(B.GIVES['AB+'], ['AB+']);
});

test('blood: eligibility checks age, pregnancy and the waiting period (longer for women)', () => {
  const ok = { age: 30, sex: 'M', last_donated: null, pregnant: 0 };
  assert.strictEqual(B.eligibility(ok, NOW).ok, true);
  assert.strictEqual(B.eligibility({ ...ok, age: 17 }, NOW).reasons[0].code, 'too_young');
  assert.strictEqual(B.eligibility({ ...ok, age: 66 }, NOW).reasons[0].code, 'too_old');
  assert.strictEqual(B.eligibility({ ...ok, age: 65 }, NOW).ok, true);
  assert.strictEqual(B.eligibility({ ...ok, sex: 'F', pregnant: 1 }, NOW).reasons[0].code, 'pregnant');
  assert.strictEqual(B.eligibility({ ...ok, last_donated: NOW - 89 * DAY }, NOW).ok, false);
  assert.strictEqual(B.eligibility({ ...ok, last_donated: NOW - 91 * DAY }, NOW).ok, true);
  const f = B.eligibility({ ...ok, sex: 'F', last_donated: NOW - 100 * DAY }, NOW);
  assert.strictEqual(f.ok, false);
  assert.strictEqual(f.next_eligible, NOW - 100 * DAY + 120 * DAY);
  assert.ok(f.reasons[0].te.length > 5, 'every reason has a Telugu text');
});

const donor = (o) => ({ id: 1, patient_id: 1, name: 'Ravi Kumar', age: 30, sex: 'M', village: 'Nandyal', blood_group: 'O+', available: 1, last_donated: null, pregnant: 0, verified_at: null, donations: 0, lat: null, lng: null, phone: '9111111111', ...o });

test('blood: matching keeps only available, eligible, compatible donors in range, nearest first', () => {
  const req = { blood_group: 'A+', village: 'Banaganapalle' };
  const rows = [
    donor({ id: 1, blood_group: 'A+', village: 'Banaganapalle' }),                 // same place, exact
    donor({ id: 2, blood_group: 'O-', village: 'Koilkuntla' }),                    // compatible, about 13 km
    donor({ id: 3, blood_group: 'O+', village: 'Nandyal' }),                       // compatible, about 30 km
    donor({ id: 4, blood_group: 'B+', village: 'Banaganapalle' }),                 // incompatible group
    donor({ id: 5, blood_group: 'A+', village: 'Banaganapalle', available: 0 }),   // switched off
    donor({ id: 6, blood_group: 'A+', village: 'Banaganapalle', last_donated: NOW - 10 * DAY }), // waiting period
    donor({ id: 7, blood_group: 'A+', village: 'Banaganapalle', age: 70 })         // too old
  ];
  const m = B.matchDonors(rows, req, { now: NOW });
  assert.deepStrictEqual(m.map((x) => x.row.id), [1, 2, 3]);
  assert.strictEqual(m[0].km, 0);
  assert.ok(m[1].km > 8 && m[1].km < 18);
  assert.strictEqual(m[0].exact, true);
  assert.strictEqual(m[1].exact, false);
  assert.deepStrictEqual(B.matchDonors(rows, req, { now: NOW, radiusKm: 20 }).map((x) => x.row.id), [1, 2], 'radius drops the 30 km donor');
});

test('blood: a public donor never carries a phone number or a surname', () => {
  const [m] = B.matchDonors([donor({ blood_group: 'O+' })], { blood_group: 'O+', village: 'Nandyal' }, { now: NOW });
  const p = B.publicDonor(m);
  assert.strictEqual(p.first_name, 'Ravi');
  assert.ok(!JSON.stringify(p).includes('9111111111'));
  assert.ok(!JSON.stringify(p).includes('Kumar'));
});

test('blood: equal distance prefers the same group, then a verified donor', () => {
  const rows = [donor({ id: 1, blood_group: 'O-' }), donor({ id: 2, blood_group: 'O+', verified_at: 5 }), donor({ id: 3, blood_group: 'O+' })];
  assert.deepStrictEqual(B.matchDonors(rows, { blood_group: 'O+', village: 'Nandyal' }, { now: NOW }).map((x) => x.row.id), [2, 3, 1]);
});

/* ---------- database level ---------- */
function fixture() {
  const db = createDb(':memory:');
  seedHospitals(db);
  const user = (role, name, phone, village, extra = {}) => Number(db.prepare('INSERT INTO users(role,name,phone,password_hash,village,lang,location,created_at) VALUES(?,?,?,?,?,?,?,?)').run(role, name, phone, 'x', village, extra.lang || 'en', extra.location || null, NOW).lastInsertRowid);
  const person = (name, age, sex, village, userId = null) => Number(db.prepare('INSERT INTO patients(user_id,name,age,sex,village,phone,abha,created_at) VALUES(?,?,?,?,?,?,?,?)').run(userId, name, age, sex, village, null, `00-${name}`, NOW).lastInsertRowid);
  const addDonor = (pid, group, extra = {}) => Number(db.prepare('INSERT INTO blood_donors(patient_id,blood_group,available,last_donated,phone,verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(pid, group, extra.available ?? 1, extra.last ?? null, extra.phone || '9222222222', extra.verified ?? null, NOW, NOW).lastInsertRowid);
  return { db, user, person, addDonor };
}
const notes = (db, uid) => db.prepare('SELECT * FROM notifications WHERE user_id=?').all(uid);

test('blood db: a request alerts matching donors, asha for donors without a login, and staff for an emergency', () => {
  const { db, user, person, addDonor } = fixture();
  const requester = user('citizen', 'Seeker', '9000000501', 'Nandyal');
  const donorUser = user('citizen', 'Mahesh Reddy', '9000000502', 'Nandyal', { lang: 'te' });
  const asha = user('volunteer', 'Lakshmi', '9000000503', 'Koilkuntla');
  const admin = user('admin', 'Officer', '9000000504', null);
  const d1 = addDonor(person('Mahesh Reddy', 33, 'M', 'Nandyal', donorUser), 'O+');
  const d2 = addDonor(person('Padma Devi', 39, 'F', 'Koilkuntla'), 'A+', { phone: '9333333333' });
  addDonor(person('Wrong Group', 40, 'M', 'Nandyal'), 'B-');
  const out = B.createRequest(db, { id: requester, name: 'Seeker', phone: '9444444444', village: 'Nandyal' }, { blood_group: 'A+', units: 2, urgency: 'emergency', hospital_id: 1 }, NOW);
  assert.strictEqual(out.matched, 2);
  assert.strictEqual(out.notified, 2);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM blood_responses WHERE request_id=?').get(out.id).c, 2);
  const n = notes(db, donorUser);
  assert.strictEqual(n.length, 1);
  assert.match(n[0].title, /రక్తం కావాలి: A\+/, 'a donor who prefers Telugu gets a Telugu alert');
  const ashaNotes = notes(db, asha);
  assert.ok(ashaNotes.some((x) => /Padma/.test(x.title) && /9333333333/.test(x.body)), 'volunteer is asked to phone the donor without a login');
  assert.ok(notes(db, admin).some((x) => /Emergency blood request: A\+ \(2 units\)/.test(x.title)));
  assert.ok(!JSON.stringify(out.donors).includes('9333333333'), 'search results hide donor phones');
  assert.deepStrictEqual(out.donors.map((x) => x.donor_id).sort(), [d1, d2].sort());
  const r = db.prepare('SELECT * FROM blood_requests WHERE id=?').get(out.id);
  assert.strictEqual(r.expires_at - r.created_at, 24 * 3600e3);
});

test('blood db: a requester never matches their own donor profile', () => {
  const { db, user, person, addDonor } = fixture();
  const me = user('citizen', 'Me Myself', '9000000511', 'Nandyal');
  addDonor(person('Me Myself', 30, 'M', 'Nandyal', me), 'O+');
  assert.strictEqual(B.createRequest(db, { id: me, name: 'Me Myself', phone: '9000000511', village: 'Nandyal' }, { blood_group: 'O+', units: 1, urgency: 'urgent' }, NOW).matched, 0);
});

test('blood db: contact numbers are revealed only after a donor accepts', () => {
  const { db, user, person, addDonor } = fixture();
  const requester = user('citizen', 'Seeker', '9000000521', 'Nandyal');
  const dUser = user('citizen', 'Giri Babu', '9000000522', 'Nandyal');
  const donorId = addDonor(person('Giri Babu', 35, 'M', 'Nandyal', dUser), 'O+', { phone: '9555555555' });
  const out = B.createRequest(db, { id: requester, name: 'Seeker', phone: '9444444444', village: 'Nandyal' }, { blood_group: 'B+', units: 1, urgency: 'urgent' }, NOW);
  const row = () => db.prepare('SELECT * FROM blood_requests WHERE id=?').get(out.id);
  let rv = B.requestView(db, row(), { requester: true });
  assert.ok(!JSON.stringify(rv).includes('9555555555'), 'phone hidden while only notified');
  let dv = B.requestView(db, row(), { donorId });
  assert.ok(!JSON.stringify(dv).includes('9444444444'), 'requester phone hidden from a donor who has not accepted');
  const donorRow = db.prepare(`${B.DONOR_SQL} WHERE d.id=?`).get(donorId);
  const a = B.respond(db, out.id, donorRow, 'accept', NOW + 1000);
  assert.strictEqual(a.status, 'accepted');
  assert.strictEqual(a.contact.phone, '9444444444');
  rv = B.requestView(db, row(), { requester: true });
  assert.strictEqual(rv.donors[0].phone, '9555555555');
  assert.strictEqual(rv.counts.accepted, 1);
  assert.ok(notes(db, requester).some((x) => /can donate O\+ blood/.test(x.title)));
  dv = B.requestView(db, row(), { donorId });
  assert.strictEqual(dv.contact.phone, '9444444444');
  assert.strictEqual(dv.my.status, 'accepted');
});

test('blood db: only matched, eligible donors can accept; closed requests refuse answers', () => {
  const { db, user, person, addDonor } = fixture();
  const requester = user('citizen', 'Seeker', '9000000531', 'Nandyal');
  const matched = addDonor(person('Matched One', 30, 'M', 'Nandyal'), 'O-');
  const stranger = addDonor(person('Stranger Two', 30, 'M', 'Nandyal'), 'B-');   // group cannot give to A+
  const out = B.createRequest(db, { id: requester, name: 'Seeker', phone: '9444444444', village: 'Nandyal' }, { blood_group: 'A+', units: 1, urgency: 'urgent' }, NOW);
  const get = (id) => db.prepare(`${B.DONOR_SQL} WHERE d.id=?`).get(id);
  assert.strictEqual(B.respond(db, out.id, get(stranger), 'accept', NOW).error, 'not_matched');
  assert.strictEqual(B.respond(db, 9999, get(matched), 'accept', NOW).error, 'not_found');
  db.prepare('UPDATE blood_donors SET last_donated=? WHERE id=?').run(NOW - 5 * DAY, matched);   // donated elsewhere since the alert
  assert.strictEqual(B.respond(db, out.id, get(matched), 'accept', NOW).error, 'not_eligible');
  db.prepare('UPDATE blood_donors SET last_donated=NULL, available=0 WHERE id=?').run(matched);
  assert.strictEqual(B.respond(db, out.id, get(matched), 'accept', NOW).error, 'unavailable');
  assert.strictEqual(B.respond(db, out.id, get(matched), 'decline', NOW).status, 'declined', 'declining is always allowed');
  const late = NOW + 73 * 3600e3;   // urgent requests last 72 hours
  db.prepare('UPDATE blood_donors SET available=1 WHERE id=?').run(matched);
  assert.strictEqual(B.respond(db, out.id, get(matched), 'accept', late).error, 'closed');
  assert.strictEqual(db.prepare('SELECT status FROM blood_requests WHERE id=?').get(out.id).status, 'expired');
});

test('blood db: fulfilling records the donation and starts the waiting period', () => {
  const { db, user, person, addDonor } = fixture();
  const requester = user('citizen', 'Seeker', '9000000541', 'Nandyal');
  const pid = person('Kiran Kumar', 28, 'M', 'Nandyal');
  const did = addDonor(pid, 'O+');
  const out = B.createRequest(db, { id: requester, name: 'Seeker', phone: '9444444444', village: 'Nandyal' }, { blood_group: 'O+', units: 1, urgency: 'planned' }, NOW);
  B.respond(db, out.id, db.prepare(`${B.DONOR_SQL} WHERE d.id=?`).get(did), 'accept', NOW);
  const row = () => db.prepare('SELECT * FROM blood_requests WHERE id=?').get(out.id);
  const f = B.fulfil(db, row(), [did, 12345], NOW + 5000);
  assert.strictEqual(f.recorded, 1);
  assert.strictEqual(row().status, 'fulfilled');
  const d = db.prepare('SELECT * FROM blood_donors WHERE id=?').get(did);
  assert.strictEqual(d.donations, 1);
  assert.strictEqual(d.last_donated, NOW + 5000);
  assert.ok(db.prepare("SELECT 1 FROM records WHERE patient_id=? AND type='blood'").get(pid));
  assert.strictEqual(B.eligibility({ ...d, age: 28, sex: 'M', pregnant: 0 }, NOW + 6000).ok, false, 'now in the waiting period');
  assert.strictEqual(B.fulfil(db, row(), [did], NOW).error, 'closed', 'cannot be fulfilled twice');
  const again = B.createRequest(db, { id: requester, name: 'Seeker', phone: '9444444444', village: 'Nandyal' }, { blood_group: 'O+', units: 1, urgency: 'urgent' }, NOW + 10000);
  assert.strictEqual(again.matched, 0, 'a donor who just donated is not alerted again');
});

test('blood db: cancelling tells the donors who had accepted', () => {
  const { db, user, person, addDonor } = fixture();
  const requester = user('citizen', 'Seeker', '9000000551', 'Nandyal');
  const dUser = user('citizen', 'Ramesh', '9000000552', 'Nandyal');
  const did = addDonor(person('Ramesh Naidu', 40, 'M', 'Nandyal', dUser), 'A+');
  const out = B.createRequest(db, { id: requester, name: 'Seeker', phone: '9444444444', village: 'Nandyal' }, { blood_group: 'A+', units: 1, urgency: 'urgent' }, NOW);
  B.respond(db, out.id, db.prepare(`${B.DONOR_SQL} WHERE d.id=?`).get(did), 'accept', NOW);
  assert.strictEqual(B.cancel(db, db.prepare('SELECT * FROM blood_requests WHERE id=?').get(out.id), NOW).ok, true);
  assert.ok(notes(db, dUser).some((x) => /was cancelled/.test(x.title)));
  assert.strictEqual(B.cancel(db, db.prepare('SELECT * FROM blood_requests WHERE id=?').get(out.id), NOW).error, 'closed');
});

test('blood db: pregnancy defers a donor automatically', () => {
  const { db, user, person, addDonor } = fixture();
  const requester = user('citizen', 'Seeker', '9000000561', 'Nandyal');
  const pid = person('Expecting Mother', 30, 'F', 'Nandyal');
  addDonor(pid, 'O+');
  db.prepare("INSERT INTO pregnancies(patient_id,lmp,status,created_at) VALUES(?,?, 'active', ?)").run(pid, NOW - 100 * DAY, NOW);
  assert.strictEqual(B.createRequest(db, { id: requester, name: 'Seeker', phone: '9444444444', village: 'Nandyal' }, { blood_group: 'O+', units: 1, urgency: 'urgent' }, NOW).matched, 0);
  assert.strictEqual(B.donorView(db, pid, NOW).eligibility.reasons[0].code, 'pregnant');
});

test('blood db: blood bank stock, compatible totals, stale and untracked hospitals', () => {
  const { db } = fixture();
  const [h1, h2, h3] = db.prepare('SELECT id FROM hospitals ORDER BY id').all().map((x) => x.id);
  B.setStock(db, h1, { 'O-': 1, 'O+': 4, 'A+': 2 }, null, NOW - 100 * 3600e3);   // old entry
  B.setStock(db, h2, { 'A+': 0, 'A-': 3 }, null, NOW - 3600e3);
  const banks = B.banksFor(db, 'A+', { village: 'Banaganapalle' }, NOW);
  const by = Object.fromEntries(banks.map((b) => [b.id, b]));
  assert.strictEqual(by[h1].exact, 2);
  assert.strictEqual(by[h1].compatible, 7, 'A+ can use A+ 2, O- 1, O+ 4');
  assert.strictEqual(by[h1].stale, true);
  assert.strictEqual(by[h2].compatible, 3);
  assert.strictEqual(by[h2].stale, false);
  assert.strictEqual(by[h3].tracked, false);
  assert.strictEqual(by[h3].compatible, 0);
  assert.ok(banks.findIndex((b) => b.id === h3) > banks.findIndex((b) => b.id === h2), 'banks with usable blood come first');
  B.setStock(db, h1, { 'O+': 9 }, null, NOW);
  assert.strictEqual(B.banksFor(db, 'O+', null, NOW).find((b) => b.id === h1).exact, 9, 'updating one group keeps the others');
  assert.strictEqual(B.banksFor(db, 'O-', null, NOW).find((b) => b.id === h1).exact, 1);
});

test('blood db: demo seed loads and the summary adds up', () => {
  const { db, user, person } = fixture();
  const vol = user('volunteer', 'Lakshmi', '9000000010', 'Banaganapalle'), admin = user('admin', 'Officer', '9000000099', null);
  const docs = [user('doctor', 'Dr A', '9000000020', null), user('doctor', 'Dr B', '9000000021', null)];
  const ids = ['Mahesh', 'Padmavathi', 'Chandrudu', 'Anjaneyulu', 'Lalitha', 'Obulesu', 'Saraswathi'].map((name, i) => ({ id: person(name, 30 + i, i % 2 ? 'F' : 'M', ['Nandyal', 'Koilkuntla', 'Banaganapalle'][i % 3]), name }));
  B.seedBlood(db, { ids, vol, docs, admin });
  const s = B.summary(db, Date.now());
  assert.strictEqual(s.donors.total, 7);
  assert.strictEqual(s.donors.verified, 5);
  assert.strictEqual(s.donors.awaitingVerification, 2);
  assert.strictEqual(s.requests.open, 1);
  assert.strictEqual(s.byGroup.reduce((n, g) => n + g.donors, 0), 7);
  assert.ok(s.lowStock.some((x) => x.group === 'B-'), 'seeded B- stock is low');
  const req = db.prepare('SELECT * FROM blood_requests').get();
  const v = B.requestView(db, req, { requester: true });
  assert.strictEqual(v.counts.accepted, 1);
  assert.strictEqual(v.donors.find((d) => d.status === 'accepted').phone.length, 10);
});
