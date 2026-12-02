'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { boot } = require('./helpers');
const T = require('../services/transport');

/* ---------- pure rules ---------- */

const P = (o) => ({ id: 1, name: 'A', kind: 'private', phone: '9000000001', lat: 15.48, lng: 78.48, vehicle: 'basic', active: 1, listing: 'sample', available: null, available_at: null, open_24x7: 1, ...o });

test('ranking: nearest contactable first, vehicle need respected, out-of-service ones not auto-contacted', () => {
  const now = Date.now();
  const rows = [P({ id: 1, name: 'Far', lat: 15.9 }), P({ id: 2, name: 'Near', lat: 15.481 }), P({ id: 3, name: 'NoPhone', phone: null, lat: 15.4801 }),
    P({ id: 4, name: 'Off', lat: 15.4802, available: 0, available_at: now - 3600e3 }), P({ id: 5, name: 'Gone', active: 0 }), P({ id: 6, name: 'Hook', phone: null, webhook_url: 'https://x.test/h', lat: 15.49 })];
  const out = T.rankProviders(rows, 15.48, 78.48, { now });
  assert.deepStrictEqual(out.map((p) => p.name), ['Near', 'Hook', 'Far', 'NoPhone', 'Off']);   // contactable first, then by distance; inactive removed
  assert.strictEqual(out.find((p) => p.name === 'Off').auto, false);
  assert.strictEqual(out.find((p) => p.name === 'NoPhone').auto, false);
  assert.strictEqual(T.rankProviders([P({ vehicle: 'basic' }), P({ id: 2, name: 'ALS', vehicle: 'als' })], 15.48, 78.48, { need: 'als' }).length, 1);
  assert.strictEqual(T.rankProviders([P({ vehicle: 'als' })], 15.48, 78.48, { need: 'neonatal' }).length, 0);
});

test('availability: a report older than 12 hours counts as unknown', () => {
  const now = Date.now();
  assert.strictEqual(T.availability(P({ available: 1, available_at: now - 3600e3 }), now), 'available');
  assert.strictEqual(T.availability(P({ available: 0, available_at: now - 3600e3 }), now), 'unavailable');
  assert.strictEqual(T.availability(P({ available: 1, available_at: now - 13 * 3600e3 }), now), 'unknown');
  assert.strictEqual(T.availability(P(), now), 'unknown');
});

test('status moves forward only; a repeat is harmless; final states stay final', () => {
  assert.strictEqual(T.canMove('accepted', 'en_route'), 'ok');
  assert.strictEqual(T.canMove('accepted', 'onboard'), 'ok', 'a skipped tap is allowed');
  assert.strictEqual(T.canMove('en_route', 'en_route'), 'same');
  assert.strictEqual(T.canMove('onboard', 'en_route'), 'bad');
  assert.strictEqual(T.canMove('requested', 'en_route'), 'bad', 'must be accepted first');
  for (const s of ['cancelled', 'no_provider', 'expired']) assert.strictEqual(T.canMove(s, 'delivered'), 'bad');
  assert.strictEqual(T.travelMin(20), 39);
});

/* ---------- through the API ---------- */

let t, citizen, vol, volOther, admin, doc, me, mahesh, hospitals;
test.before(async () => {
  delete process.env.TWILIO_ACCOUNT_SID;
  t = await boot();
  citizen = await t.login('9000000001'); vol = await t.login('9000000010'); admin = await t.login('9000000099'); doc = await t.login('9000000020');
  me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
  mahesh = t.db.prepare("SELECT id FROM patients WHERE name='Mahesh'").get().id;
  hospitals = Object.fromEntries(t.db.prepare('SELECT id,name FROM hospitals').all().map((h) => [h.name.split(',')[0].split(' ')[0], h.id]));
  const other = t.db.prepare("SELECT * FROM users WHERE role='volunteer' AND village!=?").get(t.db.prepare('SELECT village FROM users WHERE phone=?').get('9000000010').village);
  volOther = other ? await t.login(other.phone) : null;
});
test.after(() => t.close());

const ask = (token, pid, body = {}) => t.call(`/patients/${pid}/transport`, { method: 'POST', token, body: { reason: 'Chest pain, sweating', ...body } });
const tokenOf = (link) => link.url.split('/amb/')[1];
const respond = (link, body) => t.call(`/ambulance/respond/${tokenOf(link)}`, { method: 'POST', body });
const reset = () => { t.db.exec("DELETE FROM transport_offers; DELETE FROM transport_requests; DELETE FROM notifications;"); };

test('sample providers are listed and labelled; the list needs sign-in', async () => {
  assert.strictEqual((await t.call('/transport/providers')).status, 401);
  const r = await t.call('/transport/providers?village=Banaganapalle', { token: citizen.token });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.providers.length >= 4);
  assert.ok(r.data.providers.every((p) => p.listing === 'sample'));
  assert.ok(r.data.providers[0].km <= r.data.providers[1].km, 'nearest first');
  assert.match(r.data.note, /not live traffic/);
  assert.strictEqual((await t.call('/transport/providers?need=boat', { token: citizen.token })).status, 400);
  assert.strictEqual((await t.call('/transport/providers?lat=15', { token: citizen.token })).status, 400, 'lat without lng');
});

test('a request asks the 3 nearest at once; the first to accept wins, the others are told it was taken', async () => {
  reset();
  const r = await ask(citizen.token, me.id, { lat: 15.3167, lng: 78.2333 });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.strictEqual(r.data.request.status, 'requested');
  assert.strictEqual(r.data.request.offers.length, 3);
  assert.strictEqual(r.data.demoLinks.length, 3, 'with no Twilio keys the links are shown, outside production');
  assert.strictEqual(r.data.request.destination.name.length > 0, true);
  const [a, b] = r.data.demoLinks;
  // public page: first name only, no reason and no phone before the provider holds the request
  const view = (await t.call(`/ambulance/respond/${tokenOf(a)}`)).data;
  assert.strictEqual(view.patient.first_name, 'Sample');
  assert.ok(!('reason' in view) && !('contact_phone' in view));
  assert.deepStrictEqual(view.actions, ['accept', 'decline']);
  const won = await respond(a, { action: 'accept', vehicle_no: 'AP 21 AB 1234', driver_name: 'Raju', driver_phone: '9876512345', lat: 15.3, lng: 78.22 });
  assert.strictEqual(won.status, 200, JSON.stringify(won.data));
  assert.strictEqual(won.data.you_hold_it, true);
  assert.strictEqual(won.data.reason, 'Chest pain, sweating');
  const lost = await respond(b, { action: 'accept' });
  assert.strictEqual(lost.status, 409);
  assert.match(lost.data.error, /already accepted/);
  const cur = (await t.call(`/patients/${me.id}/transport`, { token: citizen.token })).data.current;
  assert.strictEqual(cur.status, 'accepted');
  assert.strictEqual(cur.provider.name, a.provider);
  assert.strictEqual(cur.confirmed_by, 'provider');
  assert.strictEqual(cur.driver_phone, '9876512345');
  assert.ok(cur.eta_min >= 1);
  const offers = Object.fromEntries(cur.offers.map((o) => [o.name, o.status]));
  assert.strictEqual(offers[a.provider], 'accepted'); assert.strictEqual(offers[b.provider], 'taken');
  assert.ok(t.db.prepare("SELECT COUNT(*) c FROM notifications WHERE kind='sos' AND title LIKE 'Ambulance accepted%'").get().c >= 1);
});

test('the crew moves it forward; a repeat tap is harmless; going backwards is refused; the hospital hears before arrival', async () => {
  reset();
  const r = await ask(citizen.token, me.id, { lat: 15.3167, lng: 78.2333, dest_hospital_id: hospitals.District });
  const [a] = r.data.demoLinks;
  await respond(a, { action: 'accept' });
  assert.strictEqual((await respond(a, { action: 'accept' })).status, 200, 'a retried accept is harmless');
  assert.strictEqual((await respond(a, { action: 'en_route', lat: 15.31, lng: 78.23 })).status, 200);
  assert.strictEqual((await respond(a, { action: 'en_route' })).status, 200);
  assert.strictEqual((await respond(a, { action: 'at_pickup' })).status, 200);
  assert.strictEqual((await respond(a, { action: 'en_route' })).status, 409, 'cannot go back');
  assert.strictEqual((await respond(a, { action: 'onboard' })).status, 200);
  assert.strictEqual((await respond(a, { action: 'decline' })).status, 409, 'once the patient is on board the crew cannot drop out');
  const cancel = await t.call(`/transport/${r.data.request.id}/cancel`, { method: 'POST', token: citizen.token, body: {} });
  assert.strictEqual(cancel.status, 409, 'cannot cancel once on board');
  assert.strictEqual((await respond(a, { action: 'delivered' })).status, 200);
  const row = t.db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.data.request.id);
  assert.strictEqual(row.status, 'delivered'); assert.ok(row.closed_at);
  const district = t.db.prepare("SELECT id FROM users WHERE role='doctor' AND location='District hospital, Nandyal'").get();
  if (district) assert.ok(t.db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id=? AND title LIKE '%Sample Citizen%'").get(district.id).c >= 1, 'hospital doctor was told');
  assert.ok(t.db.prepare("SELECT 1 FROM records WHERE patient_id=? AND type='transport' AND title LIKE 'Reached hospital%'").get(me.id));
  // delivered is final: a new request is now allowed
  assert.strictEqual((await ask(citizen.token, me.id)).status, 201);
});

test('one open request per person; the others are refused with the id of the open one', async () => {
  reset();
  const first = await ask(citizen.token, me.id);
  assert.strictEqual(first.status, 201);
  const second = await ask(citizen.token, me.id);
  assert.strictEqual(second.status, 409);
  assert.strictEqual(second.data.id, first.data.request.id);
});

test('when everyone asked says no, the next nearest are asked; after the last round everyone is told to call 108', async () => {
  reset();
  t.db.exec("UPDATE ambulance_providers SET active=1"); // 4 sample providers: 3 in round 1, 1 in round 2
  const r = await ask(citizen.token, me.id, { lat: 15.3167, lng: 78.2333 });
  assert.strictEqual(r.data.demoLinks.length, 3);
  for (const l of r.data.demoLinks) assert.strictEqual((await respond(l, { action: 'decline' })).status, 200);
  let row = t.db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.data.request.id);
  assert.strictEqual(row.round, 2, 'declines of all three asked the next provider');
  assert.strictEqual(row.status, 'requested');
  assert.strictEqual(t.db.prepare('SELECT COUNT(*) c FROM transport_offers WHERE request_id=?').get(row.id).c, 4);
  // the fourth does not answer: the timer notices after the wait and finds nobody left
  const later = Date.now() + T.WAIT_MS.emergency + 1000;
  await T.transportTick(t.db, later);
  row = t.db.prepare('SELECT * FROM transport_requests WHERE id=?').get(row.id);
  assert.strictEqual(row.status, 'no_provider');
  assert.ok(t.db.prepare("SELECT 1 FROM notifications WHERE title LIKE 'No ambulance accepted%'").get());
  assert.ok(t.db.prepare("SELECT 1 FROM records WHERE patient_id=? AND title='No ambulance provider accepted'").get(me.id));
  const late = await t.call(`/ambulance/respond/${tokenOf(r.data.demoLinks[0])}`, { method: 'POST', body: { action: 'accept' } });
  assert.strictEqual(late.status, 409, 'a late accept cannot revive a closed request');
});

test('unanswered after the wait: the timer asks the next providers once, never twice', async () => {
  reset();
  const r = await ask(citizen.token, me.id, { lat: 15.3167, lng: 78.2333 });
  const early = await T.transportTick(t.db, Date.now() + 60e3);
  assert.strictEqual(early.escalated, 0, 'too early');
  const later = Date.now() + T.WAIT_MS.emergency + 1000;
  await Promise.all([T.transportTick(t.db, later), T.transportTick(t.db, later)]);
  const row = t.db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.data.request.id);
  assert.strictEqual(row.round, 2, 'two timers at once still send one round');
  assert.strictEqual(t.db.prepare("SELECT COUNT(*) c FROM transport_offers WHERE request_id=? AND status='no_answer'").get(row.id).c, 3);
});

test('a provider that accepted can drop out (breakdown): the request goes to the next providers', async () => {
  reset();
  const r = await ask(citizen.token, me.id, { lat: 15.3167, lng: 78.2333 });
  const [a] = r.data.demoLinks;
  await respond(a, { action: 'accept' });
  const out = await respond(a, { action: 'decline', note: 'vehicle breakdown' });
  assert.strictEqual(out.status, 200);
  const row = t.db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.data.request.id);
  assert.strictEqual(row.status, 'requested'); assert.strictEqual(row.provider_id, null);
  assert.strictEqual(t.db.prepare('SELECT COUNT(*) c FROM transport_offers WHERE request_id=?').get(row.id).c, 4);
  assert.strictEqual((await respond(a, { action: 'en_route' })).status, 403, 'the one who dropped out no longer holds it');
});

test('nobody to ask (no phone or webhook anywhere): fails at once and says to call 108', async () => {
  reset();
  t.db.exec('UPDATE ambulance_providers SET phone=NULL');
  const r = await ask(citizen.token, me.id);
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.data.request.status, 'no_provider');
  assert.match(r.data.request.status_text, /108/);
  t.db.exec("UPDATE ambulance_providers SET phone='90000000'||(30+id)");
});

test('permissions: only the person\'s side and staff can see or cancel; a doctor only sees an arrival at their own hospital', async () => {
  reset();
  const r = await ask(vol.token, mahesh, { dest_hospital_id: hospitals.Area });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  const id = r.data.request.id;
  assert.strictEqual((await t.call(`/transport/${id}`, { token: citizen.token })).status, 403, 'another citizen');
  assert.strictEqual((await t.call(`/patients/${mahesh}/transport`, { token: citizen.token })).status, 403);
  assert.strictEqual((await t.call(`/transport/${id}/cancel`, { method: 'POST', token: citizen.token, body: {} })).status, 403);
  assert.strictEqual((await t.call(`/transport/${id}`, { token: admin.token })).status, 200);
  assert.strictEqual((await t.call(`/transport/${id}`, { token: vol.token })).status, 200);
  if (volOther) assert.strictEqual((await t.call(`/transport/${id}`, { token: volOther.token })).status, 403);
  const area = t.db.prepare("SELECT location FROM users WHERE phone='9000000020'").get().location;
  assert.strictEqual((await t.call(`/transport/${id}`, { token: doc.token })).status, area === 'Area hospital, Banaganapalle' ? 200 : 403);
  assert.strictEqual((await t.call('/transport', { token: citizen.token })).status, 403, 'the desk is for staff');
  assert.ok((await t.call('/transport', { token: admin.token })).data.length >= 1);
  assert.strictEqual((await t.call(`/transport/${id}/cancel`, { method: 'POST', token: vol.token, body: { note: 'family is bringing him' } })).status, 200);
  assert.strictEqual((await t.call(`/transport/${id}/cancel`, { method: 'POST', token: vol.token, body: {} })).status, 409, 'already cancelled');
});

test('an ASHA worker\'s request also sends a referral to the hospital when the patient allows hospital access', async () => {
  reset();
  t.db.exec('DELETE FROM referrals');
  const r = await ask(vol.token, mahesh, { dest_hospital_id: hospitals.District });
  assert.ok(r.data.referral && r.data.referral.id, JSON.stringify(r.data));
  assert.strictEqual(t.db.prepare('SELECT referral_id FROM transport_requests WHERE id=?').get(r.data.request.id).referral_id, r.data.referral.id);
  reset(); t.db.exec('DELETE FROM referrals');
  t.db.prepare('UPDATE consents SET hospital=0 WHERE patient_id=?').run(mahesh);
  const r2 = await ask(vol.token, mahesh, { dest_hospital_id: hospitals.District });
  assert.strictEqual(r2.status, 201, 'the ambulance itself is not blocked by the sharing choice');
  assert.strictEqual(r2.data.referral, null, 'but nothing is shared with the hospital');
  t.db.prepare('UPDATE consents SET hospital=1 WHERE patient_id=?').run(mahesh);
});

test('staff can record a phone answer; it is labelled by phone, never confirmed by the provider', async () => {
  reset();
  const r = await ask(vol.token, mahesh);
  const id = r.data.request.id, prov = r.data.request.offers[0].provider_id;
  const bad = await t.call(`/transport/${id}/phone-update`, { method: 'POST', token: citizen.token, body: { provider_id: prov, action: 'accept' } });
  assert.strictEqual(bad.status, 403);
  const ok = await t.call(`/transport/${id}/phone-update`, { method: 'POST', token: vol.token, body: { provider_id: prov, action: 'accept', vehicle_no: 'AP 21 X 1', eta_min: 12, note: 'spoke to the dispatcher' } });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.data));
  assert.strictEqual(ok.data.status, 'accepted'); assert.strictEqual(ok.data.confirmed_by, 'phone'); assert.strictEqual(ok.data.eta_min, 12);
  assert.strictEqual(ok.data.history.at(-1).via, 'phone');
  assert.strictEqual((await t.call(`/transport/${id}/phone-update`, { method: 'POST', token: vol.token, body: { provider_id: prov, action: 'bogus' } })).status, 400);
});

test('family page: the ambulance shows on the SOS link, with no driver phone and no reason', async () => {
  reset(); t.db.exec('DELETE FROM sos_events');
  const sos = await t.call(`/patients/${me.id}/sos`, { method: 'POST', token: citizen.token, body: { lat: 15.3167, lng: 78.2333 } });
  const trackToken = sos.data.trackUrl.split('/track/')[1];
  const r = await ask(citizen.token, me.id, { lat: 15.3167, lng: 78.2333 });
  assert.strictEqual(r.data.request.sos_id, sos.data.id, 'the recent SOS is linked automatically');
  const before = (await t.call(`/track/${trackToken}`)).data;
  assert.strictEqual(before.ambulance.status, 'requested');
  await respond(r.data.demoLinks[0], { action: 'accept', vehicle_no: 'AP 21 Z 9', driver_phone: '9876500099', lat: 15.3, lng: 78.22 });
  const after = (await t.call(`/track/${trackToken}`)).data;
  assert.strictEqual(after.ambulance.status, 'accepted');
  assert.strictEqual(after.ambulance.vehicle_no, 'AP 21 Z 9');
  assert.ok(!JSON.stringify(after).includes('9876500099'), 'no driver phone on the public page');
  assert.ok(!JSON.stringify(after).includes('Chest pain'), 'no reason on the public page');
  // a request with no SOS has its own link
  reset();
  const r2 = await ask(citizen.token, me.id, { urgency: 'urgent' });
  const solo = await t.call(`/track/${r2.data.request.track_token}`);
  assert.strictEqual(solo.status, 200); assert.strictEqual(solo.data.ambulance.status, 'requested');
  assert.strictEqual((await t.call('/track/nope')).status, 404);
});

test('a provider\'s own system: key-authenticated feed, availability, polling; a wrong key or someone else\'s request is refused', async () => {
  reset();
  const prov = t.db.prepare("SELECT * FROM ambulance_providers WHERE name LIKE 'Ambulance, Area%'").get();
  assert.strictEqual((await t.call(`/transport/admin/providers/${prov.id}/key`, { method: 'POST', token: citizen.token })).status, 403);
  const key = (await t.call(`/transport/admin/providers/${prov.id}/key`, { method: 'POST', token: admin.token })).data.key;
  assert.match(key, /^abk_/);
  assert.ok(!JSON.stringify(t.db.prepare('SELECT key_hash FROM ambulance_providers WHERE id=?').get(prov.id)).includes(key), 'only a hash is stored');
  const feed = (body, k = key) => t.call('/ingest/ambulance', { method: 'POST', headers: { 'x-provider-key': k }, body });
  assert.strictEqual((await feed({ available: true }, 'abk_wrong')).status, 401);
  assert.strictEqual((await t.call('/ingest/ambulance', { method: 'POST', body: { available: true } })).status, 401);
  assert.strictEqual((await feed({ available: false })).data.available, false);
  assert.strictEqual(T.availability(t.db.prepare('SELECT * FROM ambulance_providers WHERE id=?').get(prov.id)), 'unavailable');
  assert.strictEqual((await feed({ available: true })).status, 200);
  const r = await ask(citizen.token, me.id, { lat: 15.319, lng: 78.23 });   // right next to the Area hospital
  assert.ok(r.data.request.offers.some((o) => o.provider_id === prov.id));
  const polled = await t.call('/ingest/ambulance/requests', { headers: { 'x-provider-key': key } });
  assert.strictEqual(polled.data.length, 1); assert.strictEqual(polled.data[0].request_id, r.data.request.id);
  const acc = await feed({ request_id: r.data.request.id, action: 'accept', vehicle_no: 'AP 21 F 1', eta_min: 9 });
  assert.strictEqual(acc.status, 200, JSON.stringify(acc.data));
  assert.strictEqual((await feed({ request_id: r.data.request.id, action: 'en_route', lat: 15.32, lng: 78.23 })).status, 200);
  assert.strictEqual((await feed({ request_id: 999999, action: 'accept' })).status, 404);
  // a different provider's key cannot answer a request it was never offered
  const other = t.db.prepare("SELECT * FROM ambulance_providers WHERE name LIKE 'Ambulance, CHC%'").get();
  const otherKey = (await t.call(`/transport/admin/providers/${other.id}/key`, { method: 'POST', token: admin.token })).data.key;
  const wrongOffer = t.db.prepare('SELECT 1 FROM transport_offers WHERE request_id=? AND provider_id=?').get(r.data.request.id, other.id);
  if (!wrongOffer) assert.strictEqual((await feed({ request_id: r.data.request.id, action: 'accept' }, otherKey)).status, 403);
  const cur = (await t.call(`/patients/${me.id}/transport`, { token: citizen.token })).data.current;
  assert.strictEqual(cur.confirmed_by, 'provider'); assert.strictEqual(cur.status, 'en_route'); assert.ok(cur.ambulance && cur.ambulance.km >= 0);
  assert.strictEqual((await t.call(`/transport/admin/providers/${prov.id}/key`, { method: 'DELETE', token: admin.token })).status, 200);
  assert.strictEqual((await feed({ available: true })).status, 401, 'revoked key stops working');
});

test('provider webhook: the request is posted with a signature the provider can check', async () => {
  reset();
  const got = [];
  const srv = await new Promise((ok) => { const s = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push({ headers: req.headers, body: JSON.parse(b) }); res.end('ok'); }); }).listen(0, () => ok(s)); });
  try {
    const url = `http://localhost:${srv.address().port}/hook`;
    const mk = await t.call('/transport/admin/providers', { method: 'POST', token: admin.token, body: { name: 'Test 108 bridge', kind: 'government', lat: 15.3167, lng: 78.2333, vehicle: 'als', webhook_url: url, webhook_secret: 'a-long-shared-secret-1' } });
    assert.strictEqual(mk.status, 201, JSON.stringify(mk.data));
    assert.strictEqual(mk.data.webhook, true); assert.ok(!('webhook_secret' in mk.data), 'secret never returned');
    assert.strictEqual((await t.call('/transport/admin/providers', { method: 'POST', token: admin.token, body: { name: 'Test 108 bridge', kind: 'government', lat: 1, lng: 1 } })).status, 409);
    assert.strictEqual((await t.call('/transport/admin/providers', { method: 'POST', token: admin.token, body: { name: 'Bad hook', kind: 'ngo', lat: 1, lng: 1, webhook_url: 'ftp://x' } })).status, 400);
    const r = await ask(citizen.token, me.id, { lat: 15.3167, lng: 78.2333, need: 'als' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(got.length, 1);
    const crypto = require('node:crypto');
    const raw = JSON.stringify(got[0].body);
    assert.strictEqual(got[0].headers['x-jk-signature'], crypto.createHmac('sha256', 'a-long-shared-secret-1').update(raw).digest('hex'));
    assert.strictEqual(got[0].body.event, 'ambulance_request'); assert.strictEqual(got[0].body.patient_first_name, 'Sample');
    assert.ok(!raw.includes('Chest pain'), 'the reason is not in the webhook');
    assert.ok(r.data.request.offers.every((o) => o.vehicle === 'als'), 'only ALS vehicles were asked');
    assert.deepStrictEqual(r.data.request.offers.find((o) => o.name === 'Test 108 bridge').channels.map((c) => `${c.channel}:${c.status}`), ['webhook:sent']);
  } finally { srv.close(); }
});

test('validation and an expired request', async () => {
  reset();
  assert.strictEqual((await ask(citizen.token, me.id, { reason: 'x' })).status, 400);
  assert.strictEqual((await ask(citizen.token, me.id, { urgency: 'whenever' })).status, 400);
  assert.strictEqual((await ask(citizen.token, me.id, { lat: 15.3 })).status, 400);
  assert.strictEqual((await ask(citizen.token, me.id, { dest_hospital_id: 9999 })).status, 404);
  assert.strictEqual((await ask(doc.token, me.id)).status, 403, 'doctors do not request ambulances');
  const r = await ask(citizen.token, me.id);
  await T.transportTick(t.db, Date.now() + T.EXPIRE_MS + 1000);
  assert.strictEqual(t.db.prepare('SELECT status FROM transport_requests WHERE id=?').get(r.data.request.id).status, 'expired');
  assert.strictEqual((await t.call(`/ambulance/respond/${tokenOf(r.data.demoLinks[0])}`)).status, 200, 'link still readable so the provider sees it is closed');
});
