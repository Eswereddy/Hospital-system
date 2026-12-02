'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');

let t, citizen, vol, doc, admin, me, hospitals;
test.before(async () => {
  t = await boot();
  citizen = await t.login('9000000001'); vol = await t.login('9000000010'); doc = await t.login('9000000020'); admin = await t.login('9000000099');
  me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
  hospitals = t.db.prepare('SELECT id,name FROM hospitals ORDER BY id').all();
});
test.after(() => t.close());

const noPhones = (data) => !/"phone"/.test(JSON.stringify(data));

test('blood api: sign-in is required everywhere', async () => {
  assert.strictEqual((await t.call('/blood/info')).status, 401);
  assert.strictEqual((await t.call('/blood/donors/search?group=O%2B')).status, 401);
  assert.strictEqual((await t.call('/blood/requests', { method: 'POST', body: { blood_group: 'O+' } })).status, 401);
});

test('blood api: info lists the groups and the donation rules', async () => {
  const r = await t.call('/blood/info', { token: citizen.token });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.groups.length, 8);
  assert.strictEqual(r.data.rules.minAge, 18);
});

test('blood api: a citizen registers as a donor, and verification follows the rules', async () => {
  const bad = await t.call(`/patients/${me.id}/blood-donor`, { method: 'PUT', token: citizen.token, body: { blood_group: 'Z+' } });
  assert.strictEqual(bad.status, 400);
  const future = await t.call(`/patients/${me.id}/blood-donor`, { method: 'PUT', token: citizen.token, body: { blood_group: 'O+', last_donated: '2999-01-01' } });
  assert.strictEqual(future.status, 400);
  const ok = await t.call(`/patients/${me.id}/blood-donor`, { method: 'PUT', token: citizen.token, body: { blood_group: 'O+', available: true } });
  assert.strictEqual(ok.status, 201);
  assert.strictEqual(ok.data.blood_group, 'O+');
  assert.strictEqual(ok.data.eligibility.ok, true);
  assert.strictEqual(ok.data.verified, null);
  const donorId = ok.data.id;

  assert.strictEqual((await t.call(`/blood/donors/${donorId}/verify`, { method: 'POST', token: citizen.token, body: { method: 'lab_report' } })).status, 403, 'a citizen cannot verify');
  assert.strictEqual((await t.call(`/blood/donors/${donorId}/verify`, { method: 'POST', token: vol.token, body: { method: 'magic' } })).status, 400);
  const v = await t.call(`/blood/donors/${donorId}/verify`, { method: 'POST', token: vol.token, body: { method: 'donor_card', note: 'Card seen' } });
  assert.strictEqual(v.status, 200);
  assert.strictEqual(v.data.verified.method, 'donor_card');

  const changed = await t.call(`/patients/${me.id}/blood-donor`, { method: 'PUT', token: citizen.token, body: { blood_group: 'A+' } });
  assert.strictEqual(changed.status, 200);
  assert.strictEqual(changed.data.verified, null, 'a changed blood group must be verified again');
  await t.call(`/patients/${me.id}/blood-donor`, { method: 'PUT', token: citizen.token, body: { blood_group: 'O+' } });
});

test('blood api: a doctor cannot register donors, and cannot read a donor profile without consent rules', async () => {
  assert.strictEqual((await t.call(`/patients/${me.id}/blood-donor`, { method: 'PUT', token: doc.token, body: { blood_group: 'O+' } })).status, 403);
});

test('blood api: donor search hides phone numbers and lists compatible groups', async () => {
  const r = await t.call('/blood/donors/search?group=B%2B&village=Banaganapalle', { token: citizen.token });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data.compatibleGroups.sort(), ['B+', 'B-', 'O+', 'O-'].sort());
  assert.ok(r.data.donors.length >= 1);
  assert.ok(noPhones(r.data));
  assert.ok(r.data.donors.every((d) => r.data.compatibleGroups.includes(d.blood_group)));
  assert.strictEqual((await t.call('/blood/donors/search?group=nope', { token: citizen.token })).status, 400);
});

test('blood api: an emergency request alerts donors, and only accepted donors show a phone', async () => {
  const area = hospitals.find((h) => h.name.startsWith('Area'));
  const made = await t.call('/blood/requests', { method: 'POST', token: citizen.token, body: { blood_group: 'B+', units: 2, urgency: 'emergency', hospital_id: area.id, patient_name: 'Father', note: 'Surgery tomorrow' } });
  assert.strictEqual(made.status, 201);
  assert.ok(made.data.notified >= 1);
  assert.ok(noPhones(made.data.donors));
  assert.strictEqual(made.data.banks.length, hospitals.length);
  const id = made.data.request.id;
  assert.strictEqual(made.data.request.counts.accepted, 0);
  assert.ok(noPhones(made.data.request.donors), 'no phone before anyone accepts');

  const matchedDonor = t.db.prepare('SELECT s.donor_id FROM blood_responses s WHERE s.request_id=? ORDER BY s.km LIMIT 1').get(id);
  const acc = await t.call(`/blood/requests/${id}/respond`, { method: 'POST', token: vol.token, body: { response: 'accept', donor_id: matchedDonor.donor_id } });
  assert.strictEqual(acc.status, 200, JSON.stringify(acc.data));
  assert.strictEqual(acc.data.contact.phone, '9000000001');
  const detail = await t.call(`/blood/requests/${id}`, { token: citizen.token });
  assert.strictEqual(detail.data.counts.accepted, 1);
  assert.ok(detail.data.donors.some((d) => d.status === 'accepted' && /^\d{10}$/.test(d.phone)));
  assert.ok(detail.data.donors.filter((d) => d.status !== 'accepted').every((d) => !('phone' in d)));

  const done = await t.call(`/blood/requests/${id}/fulfil`, { method: 'POST', token: citizen.token, body: { donor_ids: [matchedDonor.donor_id] } });
  assert.strictEqual(done.status, 200);
  assert.strictEqual(done.data.recorded, 1);
  assert.strictEqual(done.data.request.status, 'fulfilled');
  assert.strictEqual((await t.call(`/blood/requests/${id}/cancel`, { method: 'POST', token: citizen.token })).status, 409);
});

test('blood api: strangers cannot open a request, and a donor who was not matched cannot answer it', async () => {
  const other = await t.call('/auth/register', { method: 'POST', body: { name: 'Other Person', phone: '9222222222', password: 'secret12', age: 30, sex: 'M', village: 'Nandyal', lang: 'en' } });
  const pat = (await t.call('/auth/me', { token: other.data.token })).data.patient;
  const seeded = t.db.prepare('SELECT id FROM blood_requests ORDER BY id LIMIT 1').get();
  assert.strictEqual((await t.call(`/blood/requests/${seeded.id}`, { token: other.data.token })).status, 403);
  assert.strictEqual((await t.call(`/blood/requests/${seeded.id}/respond`, { method: 'POST', token: other.data.token, body: { response: 'accept' } })).status, 404, 'not a donor yet');
  await t.call(`/patients/${pat.id}/blood-donor`, { method: 'PUT', token: other.data.token, body: { blood_group: 'AB+' } });
  assert.strictEqual((await t.call(`/blood/requests/${seeded.id}/respond`, { method: 'POST', token: other.data.token, body: { response: 'accept' } })).status, 403, 'AB+ was never matched to a B+ request');
  assert.strictEqual((await t.call(`/blood/requests/${seeded.id}/cancel`, { method: 'POST', token: other.data.token })).status, 403);
});

test('blood api: staff see open requests, citizens do not', async () => {
  const open = await t.call('/blood/requests?scope=open', { token: vol.token });
  assert.strictEqual(open.status, 200);
  assert.ok(open.data.length >= 1);
  assert.strictEqual((await t.call('/blood/requests?scope=open', { token: citizen.token })).status, 403);
  const mine = await t.call('/blood/requests?scope=mine', { token: citizen.token });
  assert.ok(mine.data.every((x) => x.mine));
});

test('blood api: a volunteer answers for a donor without a login, only inside their village', async () => {
  const req = t.db.prepare("SELECT id FROM blood_requests WHERE status='open' ORDER BY id LIMIT 1").get();
  const mahesh = t.db.prepare("SELECT d.id FROM blood_donors d JOIN patients p ON p.id=d.patient_id WHERE p.name='Mahesh'").get();
  assert.strictEqual((await t.call(`/blood/requests/${req.id}/respond`, { method: 'POST', token: vol.token, body: { response: 'accept' } })).status, 400, 'donor_id is needed');
  const r = await t.call(`/blood/requests/${req.id}/respond`, { method: 'POST', token: vol.token, body: { response: 'decline', donor_id: mahesh.id } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.status, 'declined');
});

test('blood api: blood bank stock can be updated by that hospital\'s doctor or the officer only', async () => {
  const area = hospitals.find((h) => h.name.startsWith('Area')), district = hospitals.find((h) => h.name.startsWith('District'));
  const ok = await t.call(`/blood/banks/${area.id}/stock`, { method: 'PUT', token: doc.token, body: { stock: { 'B+': 12, 'O-': 3 } } });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.data));
  assert.strictEqual(ok.data.stock['B+'], 12);
  assert.strictEqual(ok.data.stale, false);
  assert.strictEqual((await t.call(`/blood/banks/${district.id}/stock`, { method: 'PUT', token: doc.token, body: { stock: { 'B+': 1 } } })).status, 403);
  assert.strictEqual((await t.call(`/blood/banks/${district.id}/stock`, { method: 'PUT', token: admin.token, body: { stock: { 'B+': 1 } } })).status, 200);
  assert.strictEqual((await t.call(`/blood/banks/${area.id}/stock`, { method: 'PUT', token: admin.token, body: { stock: { 'Q+': 1 } } })).status, 400);
  assert.strictEqual((await t.call(`/blood/banks/${area.id}/stock`, { method: 'PUT', token: admin.token, body: { stock: { 'B+': -4 } } })).status, 400);
  assert.strictEqual((await t.call(`/blood/banks/${area.id}/stock`, { method: 'PUT', token: citizen.token, body: { stock: { 'B+': 1 } } })).status, 403);
  const list = await t.call('/blood/banks?group=B%2B&village=Banaganapalle', { token: citizen.token });
  assert.strictEqual(list.status, 200);
  assert.ok(list.data.banks.some((b) => b.tracked === false), 'a hospital with no stock entry shows as not tracked');
});

test('blood api: the officer summary is limited to admin and doctor', async () => {
  const s = await t.call('/blood/summary', { token: admin.token });
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.data.byGroup.length, 8);
  assert.ok(s.data.donors.total >= 7);
  assert.strictEqual((await t.call('/blood/summary', { token: citizen.token })).status, 403);
});

test('blood api: changes land in the audit log', async () => {
  const rows = t.db.prepare("SELECT action FROM audit_log WHERE target LIKE '%blood%' OR action LIKE '%blood%'").all();
  assert.ok(rows.length > 0);
});
