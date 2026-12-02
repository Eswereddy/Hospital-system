'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const twilio = { hits: [] };
let t, citizen, vol, admin, me, tw;
const { boot } = require('./helpers');

test.before(async () => {
  tw = await new Promise((r) => { const s = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { twilio.hits.push({ url: req.url, auth: req.headers.authorization, form: Object.fromEntries(new URLSearchParams(b)) }); res.writeHead(201, { 'content-type': 'application/json' }); res.end('{}'); }); }); s.listen(0, () => r(s)); });
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+15550001111', TWILIO_BASE_URL: `http://localhost:${tw.address().port}`, PUBLIC_URL: 'https://jk.example' });
  t = await boot();
  citizen = await t.login('9000000001'); vol = await t.login('9000000010'); admin = await t.login('9000000099');
  me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
});
test.after(async () => { await t.close(); tw.close(); });

test('medicines: add, take once, stock falls, low stock raises one refill alert', async () => {
  const m = (await t.call(`/patients/${me.id}/medicines`, { method: 'POST', token: citizen.token, body: { name: 'Test tablet', dose: '5 mg', times: ['09:00', '21:00'], stock: 5 } })).data;
  assert.strictEqual(m.daysLeft, 2);
  assert.strictEqual((await t.call(`/medicines/${m.id}/take`, { method: 'POST', token: citizen.token, body: { time: '10:00' } })).status, 400);
  const a = (await t.call(`/medicines/${m.id}/take`, { method: 'POST', token: citizen.token, body: { time: '09:00' } })).data;
  const b = (await t.call(`/medicines/${m.id}/take`, { method: 'POST', token: citizen.token, body: { time: '09:00' } })).data;
  assert.strictEqual(a.stock, 4); assert.strictEqual(b.stock, 4); assert.deepStrictEqual(b.takenToday, ['09:00']);
  const { medTick } = require('../services/reminders');
  const nine = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())}T09:00:00+05:30`);
  assert.ok(medTick(t.db, nine) >= 1);
  assert.strictEqual(medTick(t.db, nine), 0);
  const n = (await t.call('/notifications', { token: citizen.token })).data.items;
  assert.ok(n.some((x) => x.kind === 'refill' && x.title.includes('Test tablet')));
  const filled = (await t.call(`/medicines/${m.id}/refill`, { method: 'POST', token: citizen.token, body: { qty: 30 } })).data;
  assert.strictEqual(filled.stock, 34);
});
test('medicines: another citizen cannot touch them', async () => {
  const other = await t.call('/auth/register', { method: 'POST', body: { name: 'Other One', phone: '9222222222', password: 'secret12', age: 30, sex: 'M', village: 'Nandyal' } });
  const m = t.db.prepare('SELECT id FROM medicines LIMIT 1').get().id;
  assert.strictEqual((await t.call(`/medicines/${m}/take`, { method: 'POST', token: other.data.token, body: { time: '09:00' } })).status, 403);
});

test('offline sync: same clientId is stored once; capture time kept; future time clamped', async () => {
  const body = { sys: 150, dia: 95, glu: 120, clientId: 'dev1-0001-abcd', capturedAt: Date.now() - 3 * 36e5 };
  const first = await t.call(`/patients/${me.id}/screenings`, { method: 'POST', token: citizen.token, body });
  const again = await t.call(`/patients/${me.id}/screenings`, { method: 'POST', token: citizen.token, body });
  assert.strictEqual(first.status, 201); assert.strictEqual(again.status, 200); assert.strictEqual(again.data.duplicate, true);
  assert.strictEqual(first.data.id, again.data.id);
  assert.ok(Math.abs(first.data.at - body.capturedAt) < 5);
  const fut = await t.call(`/patients/${me.id}/screenings`, { method: 'POST', token: citizen.token, body: { sys: 120, dia: 80, clientId: 'dev1-0002-abcd', capturedAt: Date.now() + 9e8 } });
  assert.ok(fut.data.at <= Date.now());
  assert.strictEqual(t.db.prepare("SELECT COUNT(*) c FROM screenings WHERE client_id='dev1-0001-abcd'").get().c, 1);
});

test('heatmap: admin only, villages with counts', async () => {
  assert.strictEqual((await t.call('/pilot/heatmap', { token: vol.token })).status, 403);
  const h = (await t.call('/pilot/heatmap', { token: admin.token })).data;
  assert.ok(h.length >= 2); assert.ok(h.every((v) => v.lat && v.pct >= 0 && v.pct <= 100));
});

test('SOS: sends SMS to contacts with map and live link, family follows live position', async () => {
  const r = (await t.call(`/patients/${me.id}/sos`, { method: 'POST', token: citizen.token, body: { lat: 15.3167, lng: 78.2333 } })).data;
  assert.strictEqual(twilio.hits.length, 1);
  const h = twilio.hits[0];
  assert.match(h.url, /\/2010-04-01\/Accounts\/ACtest\/Messages\.json/);
  assert.strictEqual(h.form.To, '+919876500001'); assert.strictEqual(h.form.From, '+15550001111');
  assert.match(h.form.Body, /maps\.google\.com\/\?q=15\.3167,78\.2333/); assert.ok(h.form.Body.includes(r.trackUrl));
  assert.strictEqual(r.notified[0].status, 'sent');
  const token = r.trackUrl.split('/').pop();
  const pub = await t.call(`/track/${token}`);
  assert.strictEqual(pub.status, 200); assert.strictEqual(pub.data.name, 'Sample'); assert.strictEqual(pub.data.patient_id, undefined);
  assert.strictEqual((await t.call(`/sos/${r.id}/location`, { method: 'POST', token: citizen.token, body: { lat: 15.4, lng: 78.3 } })).status, 200);
  assert.strictEqual((await t.call(`/track/${token}`)).data.lat, 15.4);
  assert.strictEqual((await t.call(`/sos/${r.id}/location`, { method: 'POST', token: vol.token.length ? admin.token : '', body: { lat: 1, lng: 1 } })).status, 403);
  assert.strictEqual((await t.call('/track/nonsense')).status, 404);
  await t.call(`/sos/${r.id}/close`, { method: 'POST', token: citizen.token });
  assert.strictEqual((await t.call(`/track/${token}`)).data.status, 'closed');
});
test('SOS still succeeds when messaging is not configured or fails', async () => {
  const saved = process.env.TWILIO_AUTH_TOKEN; delete process.env.TWILIO_AUTH_TOKEN;
  const r = await t.call(`/patients/${me.id}/sos`, { method: 'POST', token: citizen.token, body: {} });
  assert.strictEqual(r.status, 201); assert.strictEqual(r.data.notified[0].status, 'not_configured');
  process.env.TWILIO_AUTH_TOKEN = saved;
  process.env.TWILIO_BASE_URL = 'http://localhost:1';
  const r2 = await t.call(`/patients/${me.id}/sos`, { method: 'POST', token: citizen.token, body: {} });
  assert.strictEqual(r2.status, 201); assert.strictEqual(r2.data.notified[0].status, 'failed_network');
});
