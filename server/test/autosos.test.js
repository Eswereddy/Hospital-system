'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');
const { autoSosTick, COUNTDOWN_MS } = require('../services/sos');

let t, citizen, vol, doc, admin, me, token;
test.before(async () => {
  t = await boot();
  citizen = await t.login('9000000001'); vol = await t.login('9000000010'); doc = await t.login('9000000020'); admin = await t.login('9000000099');
  me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
  token = (await t.call(`/patients/${me.id}/device-token`, { method: 'POST', token: citizen.token })).data.token;
});
test.after(() => t.close());

const send = (readings, extra = {}) => t.call('/ingest', { method: 'POST', headers: { 'x-device-token': token }, body: { patientId: me.id, readings, ...extra } });
const o2 = (v, minsAgo = 1, n = 3) => Array.from({ length: n }, (_, i) => ({ at: Date.now() - (minsAgo + n - i) * 1000, spo2: v, activity: 'rest' }));
const hr = (v, n = 8) => Array.from({ length: n }, (_, i) => ({ at: Date.now() - (n - i) * 1000, hr: v, activity: 'rest' }));
const state = () => t.call(`/patients/${me.id}/auto-sos`, { token: citizen.token }).then((r) => r.data);
const setAuto = (enabled, who = citizen) => t.call(`/patients/${me.id}/auto-sos`, { method: 'PUT', token: who.token, body: { enabled } });
const reset = () => { t.db.prepare('DELETE FROM auto_sos').run(); t.db.prepare('DELETE FROM sos_events').run(); t.db.prepare('DELETE FROM wearable_alerts').run(); t.db.prepare('DELETE FROM wearable_readings').run(); };
const sosCount = () => t.db.prepare('SELECT COUNT(*) c FROM sos_events').get().c;

test('off by default: a severe alert is recorded but no countdown starts', async () => {
  assert.strictEqual((await state()).enabled, false);
  const r = await send(o2(85));
  assert.strictEqual(r.data.alerts[0].kind, 'spo2'); assert.strictEqual(r.data.alerts[0].severe, true);
  assert.strictEqual((await state()).pending, null);
  assert.strictEqual(await autoSosTick(t.db, Date.now() + 10 * COUNTDOWN_MS), 0);
  assert.strictEqual(sosCount(), 0);
});

test('only the person or their ASHA can switch it; doctor and admin cannot', async () => {
  assert.strictEqual((await setAuto(true, doc)).status, 403);
  assert.strictEqual((await setAuto(true, admin)).status, 403);
  assert.strictEqual((await t.call(`/patients/${me.id}/auto-sos`, { token: admin.token })).status, 403);
  assert.strictEqual((await setAuto('yes')).status, 400);
  const on = await setAuto(true); assert.strictEqual(on.status, 200); assert.strictEqual(on.data.enabled, true);
  assert.strictEqual((await t.call(`/patients/${me.id}/auto-sos`, { method: 'PUT', token: vol.token, body: { enabled: true } })).status, 200);
});

test('severity: moderate alerts never start a countdown', async () => {
  reset();
  assert.strictEqual((await send(hr(125))).data.alerts[0].severe, false);     // 110 to 130 bpm: alert only
  assert.strictEqual((await send(o2(91), 20)).data.alerts[0].severe, false);  // 90 to 91 percent: alert only
  assert.strictEqual((await state()).pending, null);
});

test('severe alert -> countdown -> nothing before the deadline -> one SOS after it, once', async () => {
  reset();
  const r = await send(o2(86));
  assert.ok(r.data.alerts[0].autoSos);
  const s = await state();
  assert.ok(s.pending); assert.strictEqual(s.pending.kind, 'spo2');
  const ns = (await t.call('/notifications', { token: citizen.token })).data.items;
  assert.ok(ns.some((x) => /Automatic SOS in/.test(x.title)));
  assert.strictEqual(await autoSosTick(t.db, Date.now() + 5000), 0); assert.strictEqual(sosCount(), 0);
  assert.strictEqual(await autoSosTick(t.db, Date.now() + COUNTDOWN_MS + 1000), 1);
  assert.strictEqual(sosCount(), 1);
  assert.strictEqual(await autoSosTick(t.db, Date.now() + COUNTDOWN_MS + 2000), 0);   // claimed once
  assert.strictEqual(sosCount(), 1);
  const ev = t.db.prepare('SELECT * FROM sos_events').get();
  assert.strictEqual(ev.source, 'village');
  const row = t.db.prepare('SELECT * FROM auto_sos').get();
  assert.strictEqual(row.status, 'sent'); assert.strictEqual(row.sos_id, ev.id);
  const recs = (await t.call(`/patients/${me.id}/records`, { token: citizen.token })).data;
  assert.ok(recs.some((x) => x.title === 'Automatic SOS from wearable'));
  const vn = (await t.call('/notifications', { token: vol.token })).data.items;
  assert.ok(vn.some((x) => /AUTO SOS/.test(x.title)));
  assert.ok((await t.call('/notifications', { token: citizen.token })).data.items.some((x) => x.title === 'Automatic SOS sent'));
});

test('cancel: "I am OK" stops it, and the same alert cannot restart a countdown for an hour', async () => {
  reset();
  await send(hr(140));
  assert.ok((await state()).pending);
  assert.strictEqual((await t.call(`/patients/${me.id}/auto-sos/cancel`, { method: 'POST', token: doc.token })).status, 403);
  const c = await t.call(`/patients/${me.id}/auto-sos/cancel`, { method: 'POST', token: citizen.token });
  assert.strictEqual(c.status, 200); assert.strictEqual(c.data.pending, null);
  assert.strictEqual(await autoSosTick(t.db, Date.now() + 10 * COUNTDOWN_MS), 0); assert.strictEqual(sosCount(), 0);
  assert.strictEqual((await t.call(`/patients/${me.id}/auto-sos/cancel`, { method: 'POST', token: citizen.token })).status, 409);
  t.db.prepare('DELETE FROM wearable_alerts').run();
  await send(hr(142));
  assert.strictEqual((await state()).pending, null);                  // cooldown after "I am OK"
  t.db.prepare('DELETE FROM wearable_alerts').run(); t.db.prepare('DELETE FROM wearable_readings').run();
  await send(o2(85));
  assert.ok((await state()).pending);                                  // a different kind of alert is not blocked
});

test('stale readings, an existing SOS, and a running countdown do not create another countdown', async () => {
  reset();
  const old = o2(84).map((x) => ({ ...x, at: x.at - 20 * 60e3 }));
  assert.strictEqual((await send(old)).data.alerts[0].severe, true);
  assert.strictEqual((await state()).pending, null);                   // history, not an emergency
  reset();
  await t.call(`/patients/${me.id}/sos`, { method: 'POST', token: citizen.token, body: {} });
  await send(o2(84));
  assert.strictEqual((await state()).pending, null);                   // an SOS from the last 30 minutes already covers this
  reset();
  await send(o2(84)); const first = (await state()).pending.id;
  t.db.prepare('DELETE FROM wearable_alerts').run();
  await send(hr(150));
  assert.strictEqual((await state()).pending.id, first);               // one countdown at a time
  assert.strictEqual(t.db.prepare('SELECT COUNT(*) c FROM auto_sos').get().c, 1);
});

test('last known location from the device is used; turning it off stops a countdown', async () => {
  reset();
  await send(o2(84), { lat: 15.31, lng: 78.22 });
  await autoSosTick(t.db, Date.now() + COUNTDOWN_MS + 1000);
  const ev = t.db.prepare('SELECT * FROM sos_events').get();
  assert.strictEqual(ev.source, 'gps'); assert.ok(Math.abs(ev.lat - 15.31) < 1e-9);
  reset();
  assert.strictEqual((await send(o2(84), { lat: 95, lng: 0 })).status, 400);
  await send(o2(84)); assert.ok((await state()).pending);
  const off = await setAuto(false);
  assert.strictEqual(off.data.enabled, false); assert.strictEqual(off.data.pending, null);
  assert.strictEqual(await autoSosTick(t.db, Date.now() + 10 * COUNTDOWN_MS), 0); assert.strictEqual(sosCount(), 0);
});
