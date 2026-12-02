'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');

let t, citizen, vol, docArea, docDistrict, admin, me, ids, mahesh;
test.before(async () => {
  delete process.env.SEED_DEMO_BEDS;
  t = await boot();
  citizen = await t.login('9000000001'); vol = await t.login('9000000010'); docArea = await t.login('9000000020'); docDistrict = await t.login('9000000021'); admin = await t.login('9000000099');
  me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
  ids = Object.fromEntries(t.db.prepare('SELECT id,name FROM hospitals').all().map((h) => [h.name.split(',')[0].split(' ')[0], h.id]));   // District, Area, CHC, Teaching
  mahesh = t.db.prepare("SELECT id FROM patients WHERE name='Mahesh'").get().id;
});
test.after(() => t.close());

const beds = (icu) => ({ wards: { icu } });

test('hospitals api: sign-in required, and with no data nothing is shown as available or live', async () => {
  assert.strictEqual((await t.call('/hospitals')).status, 401);
  const r = await t.call('/hospitals?village=Nandyal', { token: citizen.token });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.hospitals.length >= 4);
  assert.ok(r.data.hospitals.every((h) => h.beds_status === 'unknown' && Object.keys(h.beds).length === 0));
  assert.ok(r.data.hospitals.every((h) => h.listing === 'sample' && h.ownership === 'government'));
  assert.match(r.data.note, /Always phone/);
  assert.deepStrictEqual((await t.call('/hospitals?ownership=private', { token: citizen.token })).data.hospitals, []);
  assert.strictEqual((await t.call('/hospitals?ward=garden', { token: citizen.token })).status, 400);
});

test('hospitals api: only that hospital\'s doctor or the officer updates beds, and typed figures are "reported", never "live"', async () => {
  const ok = await t.call(`/hospitals/${ids.Area}/beds`, { method: 'PUT', token: docArea.token, body: beds({ total: 4, available: 2 }) });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.data));
  assert.strictEqual(ok.data.beds.icu.status, 'reported');
  assert.strictEqual(ok.data.beds.icu.source, 'staff');
  assert.strictEqual((await t.call(`/hospitals/${ids.District}/beds`, { method: 'PUT', token: docArea.token, body: beds({ total: 4, available: 2 }) })).status, 403);
  assert.strictEqual((await t.call(`/hospitals/${ids.Area}/beds`, { method: 'PUT', token: citizen.token, body: beds({ total: 4, available: 2 }) })).status, 403);
  assert.strictEqual((await t.call(`/hospitals/${ids.Area}/beds`, { method: 'PUT', token: admin.token, body: beds({ total: 4, available: 9 }) })).status, 400, 'available above total');
  assert.strictEqual((await t.call(`/hospitals/${ids.Area}/beds`, { method: 'PUT', token: admin.token, body: { wards: { garden: { total: 1, available: 1 } } } })).status, 400);
  assert.strictEqual((await t.call(`/hospitals/${ids.Area}/beds`, { method: 'PUT', token: admin.token, body: { wards: {} } })).status, 400);
  const list = await t.call('/hospitals?village=Banaganapalle&ward=icu', { token: citizen.token });
  assert.match(list.data.hospitals[0].name, /Area/, 'fresh free ICU beds rank first');
  assert.ok(list.data.hospitals.every((h) => h.beds_status !== 'live'));
});

test('hospitals api: a hospital system pushes counts with its own key and they show as live', async () => {
  assert.strictEqual((await t.call(`/hospitals/${ids.Teaching}/feed-key`, { method: 'POST', token: docArea.token })).status, 403);
  const k = await t.call(`/hospitals/${ids.Teaching}/feed-key`, { method: 'POST', token: admin.token });
  assert.strictEqual(k.status, 201);
  const key = k.data.key;
  assert.match(key, /^hbk_/);
  const body = { wards: { icu: { total: 24, available: 6 }, general: { total: 300, available: 41 } } };
  assert.strictEqual((await t.call('/ingest/beds', { method: 'POST', body })).status, 401, 'no key');
  assert.strictEqual((await t.call('/ingest/beds', { method: 'POST', body, headers: { 'x-hospital-key': 'hbk_nope' } })).status, 401);
  assert.strictEqual((await t.call('/ingest/beds', { method: 'POST', body: { ...body, as_of: Date.now() + 3600e3 }, headers: { 'x-hospital-key': key } })).status, 400, 'future time');
  assert.strictEqual((await t.call('/ingest/beds', { method: 'POST', body: { wards: { icu: { total: 2, available: 5 } } }, headers: { 'x-hospital-key': key } })).status, 400);
  const ok = await t.call('/ingest/beds', { method: 'POST', body, headers: { 'x-hospital-key': key } });
  assert.strictEqual(ok.status, 201);
  assert.strictEqual(ok.data.stored, 2);
  const v = await t.call(`/hospitals/${ids.Teaching}`, { token: citizen.token });
  assert.strictEqual(v.data.beds.icu.status, 'live');
  assert.strictEqual(v.data.has_feed, true);
  const feed = await t.call(`/hospitals/${ids.Teaching}/feed`, { token: admin.token });
  assert.strictEqual(feed.data.connected, true);
  assert.ok(feed.data.last_seen);
  const k2 = await t.call(`/hospitals/${ids.Teaching}/feed-key`, { method: 'POST', token: admin.token });
  assert.strictEqual((await t.call('/ingest/beds', { method: 'POST', body, headers: { 'x-hospital-key': key } })).status, 401, 'old key stops working');
  assert.strictEqual((await t.call('/ingest/beds', { method: 'POST', body, headers: { 'x-hospital-key': k2.data.key } })).status, 201);
  assert.strictEqual((await t.call(`/hospitals/${ids.Teaching}/feed-key`, { method: 'DELETE', token: admin.token })).status, 200);
  assert.strictEqual((await t.call('/ingest/beds', { method: 'POST', body, headers: { 'x-hospital-key': k2.data.key } })).status, 401);
});

test('hospitals api: the officer adds a private hospital; a doctor edits contact details but not identity', async () => {
  const body = { name: 'Sample Private Clinic', kind: 'Private hospital', ownership: 'private', lat: 15.48, lng: 78.49, phone: '08514 222222', facilities: ['icu', 'lab'] };
  assert.strictEqual((await t.call('/hospitals', { method: 'POST', token: docArea.token, body })).status, 403);
  const made = await t.call('/hospitals', { method: 'POST', token: admin.token, body });
  assert.strictEqual(made.status, 201);
  assert.strictEqual(made.data.ownership, 'private');
  assert.strictEqual(made.data.listing, 'entered');
  assert.strictEqual((await t.call('/hospitals', { method: 'POST', token: admin.token, body })).status, 409);
  const pr = await t.call('/hospitals?ownership=private', { token: citizen.token });
  assert.deepStrictEqual(pr.data.hospitals.map((h) => h.name), ['Sample Private Clinic']);
  const edit = await t.call(`/hospitals/${ids.Area}/profile`, { method: 'PUT', token: docArea.token, body: { emergency_phone: '08514 111111', facilities: ['emergency', 'xray'], open_24x7: true } });
  assert.strictEqual(edit.status, 200, JSON.stringify(edit.data));
  assert.strictEqual(edit.data.call, '08514111111');
  assert.deepStrictEqual(edit.data.facilities, ['emergency', 'xray']);
  assert.strictEqual((await t.call(`/hospitals/${ids.Area}/profile`, { method: 'PUT', token: docArea.token, body: { ownership: 'private' } })).status, 403);
  assert.strictEqual((await t.call(`/hospitals/${ids.Area}/profile`, { method: 'PUT', token: docArea.token, body: { phone: 'call me' } })).status, 400);
  assert.strictEqual((await t.call(`/hospitals/${ids.District}/profile`, { method: 'PUT', token: docArea.token, body: { phone: '08514 999999' } })).status, 403);
});

test('referrals api: send, the receiving doctor answers, the sender and patient can follow', async () => {
  const sent = await t.call('/referrals', { method: 'POST', token: vol.token, body: { patient_id: me.id, to_hospital_id: ids.Area, urgency: 'emergency', ward: 'icu', reason: 'Chest pain since morning' } });
  assert.strictEqual(sent.status, 201, JSON.stringify(sent.data));
  assert.strictEqual(sent.data.receivers, 1);
  assert.strictEqual(sent.data.warning, null);
  const id = sent.data.referral.id;
  assert.strictEqual((await t.call('/referrals', { method: 'POST', token: vol.token, body: { patient_id: me.id, to_hospital_id: ids.Area, urgency: 'urgent', reason: 'again' } })).status, 409);
  assert.strictEqual((await t.call('/referrals', { method: 'POST', token: citizen.token, body: { patient_id: me.id, to_hospital_id: ids.Area, reason: 'self' } })).status, 403, 'citizens do not refer');

  const inbox = await t.call('/referrals?scope=incoming', { token: docArea.token });
  assert.ok(inbox.data.some((r) => r.id === id));
  assert.strictEqual((await t.call('/referrals?scope=incoming', { token: citizen.token })).status, 403);
  assert.strictEqual((await t.call('/referrals?scope=incoming', { token: docDistrict.token })).data.some((r) => r.id === id), false, 'another hospital does not see it');
  assert.strictEqual((await t.call(`/referrals/${id}/status`, { method: 'POST', token: docDistrict.token, body: { status: 'accepted' } })).status, 403);
  assert.strictEqual((await t.call(`/referrals/${id}/status`, { method: 'POST', token: docArea.token, body: { status: 'arrived' } })).status, 409);
  const acc = await t.call(`/referrals/${id}/status`, { method: 'POST', token: docArea.token, body: { status: 'accepted', note: 'Send with ECG' } });
  assert.strictEqual(acc.status, 200);
  assert.strictEqual(acc.data.confirmed_by_hospital, true);
  assert.ok(acc.data.to.navigate_url.includes('google.com/maps/dir'));

  const mine = await t.call('/referrals?scope=mine', { token: vol.token });
  assert.strictEqual(mine.data.find((r) => r.id === id).status, 'accepted');
  const own = await t.call(`/patients/${me.id}/referrals`, { token: citizen.token });
  assert.strictEqual(own.data[0].id, id);
  const bell = await t.call('/notifications', { token: citizen.token });
  assert.ok(bell.data.items.some((n) => /accepted your referral/.test(n.title)));
});

test('referrals api: access is limited and declines need a reason', async () => {
  const other = await t.call('/auth/register', { method: 'POST', body: { name: 'Other Person', phone: '9333333333', password: 'secret12', age: 30, sex: 'M', village: 'Nandyal', lang: 'en' } });
  const first = t.db.prepare('SELECT id FROM referrals ORDER BY id LIMIT 1').get();
  assert.strictEqual((await t.call(`/referrals/${first.id}`, { token: other.data.token })).status, 403);
  assert.strictEqual((await t.call(`/referrals/${first.id}`, { token: citizen.token })).status, 200);
  assert.strictEqual((await t.call('/referrals/99999', { token: admin.token })).status, 404);

  const r2 = await t.call('/referrals', { method: 'POST', token: vol.token, body: { patient_id: mahesh, to_hospital_id: ids.District, urgency: 'urgent', reason: 'Needs dialysis review' } });
  assert.strictEqual(r2.status, 201);
  const id = r2.data.referral.id;
  assert.strictEqual((await t.call(`/referrals/${id}/status`, { method: 'POST', token: docDistrict.token, body: { status: 'declined' } })).status, 400);
  const dec = await t.call(`/referrals/${id}/status`, { method: 'POST', token: docDistrict.token, body: { status: 'declined', note: 'No dialysis slot this week' } });
  assert.strictEqual(dec.status, 200);
  assert.strictEqual(dec.data.status, 'declined');
  const bell = await t.call('/notifications', { token: vol.token });
  assert.ok(bell.data.items.some((n) => /No dialysis slot/.test(n.body)));
});

test('referrals api: a hospital with nobody on the platform gets a warning, and the sender records the phone answer', async () => {
  const sent = await t.call('/referrals', { method: 'POST', token: vol.token, body: { patient_id: mahesh, to_hospital_id: ids.Teaching, urgency: 'routine', reason: 'Eye check' } });
  assert.strictEqual(sent.status, 201);
  assert.strictEqual(sent.data.receivers, 0);
  assert.match(sent.data.warning, /cannot answer here/);
  const id = sent.data.referral.id;
  assert.strictEqual((await t.call(`/referrals/${id}/status`, { method: 'POST', token: vol.token, body: { status: 'seen' } })).status, 403);
  const rec = await t.call(`/referrals/${id}/status`, { method: 'POST', token: vol.token, body: { status: 'accepted', note: 'Spoke to the casualty desk' } });
  assert.strictEqual(rec.status, 200);
  assert.strictEqual(rec.data.confirmed_by_hospital, false);
});

test('referrals api: stats are for the officer', async () => {
  const s = await t.call('/referrals/stats', { token: admin.token });
  assert.strictEqual(s.status, 200);
  assert.ok(s.data.totals.sent >= 3);
  assert.ok(s.data.hospitals.some((h) => h.accepted >= 1));
  assert.strictEqual((await t.call('/referrals/stats', { token: citizen.token })).status, 403);
  assert.strictEqual((await t.call('/referrals?scope=open', { token: admin.token })).status, 200);
  assert.strictEqual((await t.call('/referrals?scope=open', { token: vol.token })).status, 403);
});
