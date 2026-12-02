'use strict';
process.env.SEED_DEMO_DISTRICT = '1';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');
const { createPatient } = require('../routes/people');

/* Overview, one-village view and map are built from the already-protected district tables. These tests check access, that they agree with
   those tables, that a tiny village gets no numbers, and that nothing personal leaks. */

let t, admin, citizen, vol, doc;
const get = (p, token = admin.token) => t.call(`/district${p}`, { token });
test.before(async () => {
  t = await boot();
  admin = await t.login('9000000099'); citizen = await t.login('9000000001'); vol = await t.login('9000000010'); doc = await t.login('9000000020');
});
test.after(() => t.close());

test('overview, village and map: officer only, audited, unknown village is 404', async () => {
  for (const p of ['/overview', '/map', '/village/Koilkuntla']) {
    assert.strictEqual((await t.call(`/district${p}`)).status, 401, p);
    for (const who of [citizen, vol, doc]) assert.strictEqual((await get(p, who.token)).status, 403, p);
    assert.strictEqual((await get(p)).status, 200, p);
  }
  assert.strictEqual((await get('/village/Nowhere')).status, 404);
  assert.strictEqual((await get('/village/Koilkuntla?sample=2')).status, 400);
  const acts = t.db.prepare("SELECT action FROM audit_log WHERE role='admin'").all().map((r) => r.action);
  for (const p of ['/district/overview', '/district/map', '/district/village/:name']) assert.ok(acts.includes(`GET ${p}`), `${p} is in the audit log`);
});

test('one village agrees with the district tables and keeps hidden cells hidden', async () => {
  const v = (await get('/village/Koilkuntla?sample=1')).data, h = (await get('/health?sample=1')).data, o = (await get('/outbreaks?sample=1')).data, a = (await get('/allocation?sample=1')).data;
  assert.deepStrictEqual(v.health, h.villages.find((x) => x.village === 'Koilkuntla'));
  assert.deepStrictEqual(v.district.health, h.district);
  const ov = o.villages.find((x) => x.village === 'Koilkuntla');
  assert.deepStrictEqual(v.outbreak.counts, o.weeks.map((_, i) => ov[`w${i}`]));
  assert.strictEqual(v.plan.score, a.villages.find((x) => x.village === 'Koilkuntla').score);
  for (const n of v.outbreak.counts) assert.ok(n === null || n === 0 || n >= 5, `weekly cell ${n}`);
});

test('overview totals equal the district rows', async () => {
  const ov = (await get('/overview?sample=1')).data, h = (await get('/health?sample=1')).data.district, m = (await get('/mch?sample=1')).data.district;
  assert.strictEqual(ov.kpis.registered, h.registered); assert.strictEqual(ov.kpis.coverage_pct, h.coverage_pct); assert.strictEqual(ov.kpis.high_or_urgent, h.high_or_urgent);
  assert.strictEqual(ov.kpis.active_pregnancies, m.active); assert.strictEqual(ov.kpis.immunised_pct, m.imm_pct);
  assert.ok(ov.top_villages.length <= 5 && ov.top_villages.every((x, i, arr) => i === 0 || arr[i - 1].score >= x.score), 'ranked by score');
});

test('map: village centres only, a village with a handful of people gets no score', async () => {
  for (let i = 0; i < 2; i++) createPatient(t.db, { name: `Tiny ${i}`, age: 40, sex: 'F', village: 'Nandyal' }, { createdBy: null, sample: false });
  const real = (await get('/map')).data;
  const nd = real.markers.find((m) => m.village === 'Nandyal');
  assert.ok(nd.low_data && nd.score === null && nd.priority_per_100 === null && nd.band === 'low_data', 'two registered people: no numbers');
  for (const m of real.markers) assert.deepStrictEqual(Object.keys(m).sort(), ['band', 'fever_status', 'lat', 'lng', 'low_data', 'priority_per_100', 'rank', 'score', 'village']);
  const demo = (await get('/map?sample=1')).data;
  assert.ok(demo.markers.every((m) => !m.low_data && m.score !== null), 'with the demo people every village has enough');
});

test('nothing personal in any of the three views', async () => {
  const text = JSON.stringify([(await get('/overview?sample=1')).data, (await get('/map?sample=1')).data, (await get('/village/Koilkuntla?sample=1')).data, (await get('/village/Nandyal')).data]);
  assert.ok(!/Demo Person|Tiny \d/.test(text), 'no names');
  assert.ok(!/\b\d{2}-\d{4}-\d{4}-\d{4}\b/.test(text), 'no health IDs');
  assert.ok(!/\b[6-9]\d{9}\b/.test(text), 'no phone numbers');
  for (const k of ['"patient_id"', '"abha"', '"phone"', '"name"']) assert.ok(!text.includes(k), `no ${k}`);
});
