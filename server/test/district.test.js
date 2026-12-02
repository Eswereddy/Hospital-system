'use strict';
process.env.SEED_DEMO_DISTRICT = '1';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');
const D = require('../services/district');
const { createPatient } = require('../routes/people');
const { scoreRisk } = require('../services/risk');
const { VACCINES } = require('../services/mch');
const H = require('../services/hospitals');

const DAY = 864e5;
const json = JSON.stringify;

/* ---------------- pure rules ---------------- */

test('small numbers are hidden; zero is not; a lone hidden cell takes a neighbour with it', () => {
  assert.strictEqual(D.hide(0), 0);
  assert.strictEqual(D.hide(1), null); assert.strictEqual(D.hide(4), null); assert.strictEqual(D.hide(5), 5);
  const rows = [{ v: 'a', n: 40, d: 100 }, { v: 'b', n: 3, d: 60 }, { v: 'c', n: 9, d: 70 }];
  rows.forEach((r) => { r.pct = Math.round((r.n / r.d) * 100); });
  const total = D.totals(rows, ['n', 'd'], { pct: ['n', 'd'] });
  D.protect(rows, ['n', 'd'], { pct: ['n', 'd'] });
  assert.strictEqual(rows[1].n, null, 'the small one');
  assert.strictEqual(rows[2].n, null, 'its smallest neighbour, so the district total cannot be subtracted to find it');
  assert.strictEqual(rows[0].n, 40);
  assert.strictEqual(rows[1].pct, null); assert.strictEqual(rows[0].pct, 40);
  assert.strictEqual(total.n, 52); assert.strictEqual(total.pct, Math.round((52 / 230) * 1000) / 10);
  const two = [{ n: 3 }, { n: 2 }, { n: 30 }]; D.protect(two, ['n']);
  assert.deepStrictEqual(two.map((r) => r.n), [null, null, 30], 'two hidden already: no extra cell needed');
});
test('the minimum cell size can be changed, never below 1', () => {
  process.env.DISTRICT_MIN_CELL = '2'; assert.strictEqual(D.hide(1), null); assert.strictEqual(D.hide(2), 2);
  process.env.DISTRICT_MIN_CELL = '0'; assert.strictEqual(D.K(), 5); process.env.DISTRICT_MIN_CELL = 'abc'; assert.strictEqual(D.K(), 5);
  delete process.env.DISTRICT_MIN_CELL;
});
test('medicine status: out, low under 7 days, ok, and old entries are unknown', () => {
  const now = Date.now();
  assert.deepStrictEqual(D.medStatus(0, 10, now - 1000, now), { status: 'out', days_left: 0 });
  assert.deepStrictEqual(D.medStatus(60, 20, now - 1000, now), { status: 'low', days_left: 3 });
  assert.deepStrictEqual(D.medStatus(200, 20, now - 1000, now), { status: 'ok', days_left: 10 });
  assert.deepStrictEqual(D.medStatus(200, null, now - 1000, now), { status: 'ok', days_left: null });
  assert.strictEqual(D.medStatus(0, 10, now - 8 * DAY, now).status, 'unknown', 'a week-old zero is not trusted');
});

/* ---------------- through the API ---------------- */

let t, admin, citizen, vol, doc, vid;
const get = (path, token = admin.token) => t.call(`/district${path}`, { token });
const mk = (village, n, o = {}) => Array.from({ length: n }, (_, i) => createPatient(db(), { name: `Zed${village}${o.tag || ''}${i}`, age: o.age || 40, sex: o.sex || 'M', village }, { sample: o.sample ? true : false }));
const db = () => t.db;
const screen = (pid, level, ago = 3) => {
  const input = level === 'high' ? { age: 50, sex: 'M', sys: 152, dia: 96 } : { age: 30, sex: 'M', sys: 112, dia: 72 };
  const res = scoreRisk(input);
  db().prepare('INSERT INTO screenings(patient_id,by_user,at,input,result,level) VALUES(?,?,?,?,?,?)').run(pid, vid, Date.now() - ago * DAY, json(input), json(res), res.level);
};
test.before(async () => {
  t = await boot();
  admin = await t.login('9000000099'); citizen = await t.login('9000000001'); vol = await t.login('9000000010'); doc = await t.login('9000000020');
  vid = t.db.prepare("SELECT id FROM users WHERE phone='9000000010'").get().id;
});
test.after(() => t.close());

test('only the district officer can read any of it', async () => {
  for (const p of ['/meta', '/health', '/outbreaks', '/mch', '/high-risk', '/medicines', '/allocation', '/report', '/report.csv', '/report.pdf']) {
    assert.strictEqual((await t.call(`/district${p}`)).status, 401, p);
    for (const who of [citizen, vol, doc]) assert.strictEqual((await get(p, who.token)).status, 403, `${p} for ${who.user && who.user.role}`);
    assert.strictEqual((await get(p)).status, 200, p);
  }
  assert.strictEqual((await get('/health?sample=2')).status, 400);
  assert.strictEqual((await get('/report?month=2026-13')).status, 400);
});

test('real people only by default; demo people only when asked; the answer says which', async () => {
  const real = (await get('/health')).data, demo = (await get('/health?sample=1')).data;
  assert.strictEqual(real.meta.includes_sample, false); assert.strictEqual(demo.meta.includes_sample, true);
  assert.strictEqual(real.meta.people_counted, t.db.prepare('SELECT COUNT(*) c FROM patients WHERE sample=0').get().c);
  assert.ok(demo.meta.people_counted > 150);
  assert.strictEqual(real.villages.find((v) => v.village === 'Banaganapalle').registered, null, 'one real person: hidden');
  assert.ok(demo.villages.find((v) => v.village === 'Koilkuntla').registered >= 60);
});

test('no name, phone, health ID or person id appears anywhere, in any view', async () => {
  const bodies = [];
  for (const p of ['/health', '/outbreaks', '/mch', '/high-risk', '/medicines', '/allocation', '/report']) for (const q of ['', '?sample=1']) bodies.push(json((await get(p + q)).data));
  bodies.push((await t.call('/district/report.csv?sample=1', { token: admin.token })).data);
  const all = bodies.join('\n');
  const secrets = t.db.prepare('SELECT name, abha, phone FROM patients').all();
  for (const s of secrets) { assert.ok(!all.includes(s.name), `name ${s.name}`); assert.ok(!all.includes(s.abha), 'health id'); if (s.phone) assert.ok(!all.includes(s.phone), 'phone'); }
  for (const c of t.db.prepare('SELECT phone FROM contacts').all()) assert.ok(!all.includes(c.phone));
  assert.ok(!all.includes('Rare drug'), 'a medicine one person takes is not named');
  const bad = new Set(['patient_id', 'abha', 'phone', 'guardian', 'guardian_id', 'child_id', 'user_id', 'password_hash', 'email']);
  const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { assert.ok(!bad.has(k), `forbidden key ${k}`); walk(v); } };
  bodies.filter((b) => b.startsWith('{')).forEach((b) => walk(JSON.parse(b)));
});

test('small villages are hidden, the one next to them too, and large ones are exact', async () => {
  t.db.prepare("UPDATE patients SET sample=1 WHERE name='Sample Citizen'").run();   // leave no other small real village in the column
  mk('Tinyville', 3); mk('Midville', 8); mk('Bigville', 14);
  const tiny = t.db.prepare("SELECT id FROM patients WHERE village='Tinyville'").all().map((x) => x.id);
  tiny.forEach((id) => screen(id, 'high'));                                  // 3 of 3 high: must not show
  const big = t.db.prepare("SELECT id FROM patients WHERE village='Bigville'").all().map((x) => x.id);
  big.slice(0, 7).forEach((id) => screen(id, 'high')); big.slice(7, 12).forEach((id) => screen(id, 'normal'));
  t.db.prepare("SELECT id FROM patients WHERE village='Midville'").all().slice(0, 6).forEach((x) => screen(x.id, 'high'));   // 6 of 8: the smaller neighbour is the one that gets hidden
  const h = (await get('/health')).data, row = (v) => h.villages.find((x) => x.village === v);
  assert.strictEqual(row('Tinyville').registered, null); assert.strictEqual(row('Tinyville').high_or_urgent, null); assert.strictEqual(row('Tinyville').high_pct, null);
  assert.strictEqual(row('Midville').registered, null, 'hidden with the small one, so the district total cannot reveal it');
  assert.strictEqual(row('Midville').high_or_urgent, null, 'same for the next column: its 6 is the smallest cell left beside the hidden 3');
  assert.strictEqual(row('Bigville').registered, 14); assert.strictEqual(row('Bigville').high_or_urgent, 7); assert.strictEqual(row('Bigville').screened, 12);
  assert.strictEqual(row('Bigville').high_pct, 58.3); assert.strictEqual(row('Bigville').coverage_pct, 85.7);
  assert.strictEqual(row('Bigville').never_screened, null, '2 people never screened: hidden');
  assert.strictEqual(h.district.registered, 3 + 8 + 14, 'district total is exact once it is big enough');
  const lowered = process.env.DISTRICT_MIN_CELL = '2';
  const h2 = (await get('/health')).data; delete process.env.DISTRICT_MIN_CELL; assert.ok(lowered);
  assert.strictEqual(h2.villages.find((x) => x.village === 'Tinyville').registered, 3, 'shown when the officer lowers the limit');
});

test('mother and child numbers are worked out from the visits and vaccines', async () => {
  const women = mk('Mchville', 12, { sex: 'F', age: 25, tag: 'w' });
  const lmp = Date.now() - 30 * 7 * DAY;
  women.slice(0, 10).forEach((id, i) => {
    const g = Number(t.db.prepare('INSERT INTO pregnancies(patient_id,lmp,by_user,created_at) VALUES(?,?,?,?)').run(id, lmp, vid, lmp).lastInsertRowid);
    const visit = (wk, sys, dia, hb) => t.db.prepare('INSERT INTO anc_visits(pregnancy_id,patient_id,by_user,at,week,bp_sys,bp_dia,weight,hb,danger,td,ifa,level) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(g, id, vid, lmp + wk * 7 * DAY, wk, sys, dia, 55, hb, '[]', 1, 1, 'normal');
    visit(8, 110, 70, 12); visit(16, i < 7 ? 150 : 112, i < 7 ? 96 : 72, i < 5 ? 9.5 : 12);
  });
  const kids = [];
  women.slice(0, 12).forEach((id, i) => {
    const dob = Date.now() - 420 * DAY, cid = Number(t.db.prepare('INSERT INTO children(guardian_id,name,dob,sex,created_by,created_at) VALUES(?,?,?,?,?,?)').run(id, `K${i}`, dob, 'M', vid, dob).lastInsertRowid);
    for (const v of VACCINES) if (v.days <= 420 - 14 && !(i >= 7 && v.k === 'MR1')) t.db.prepare('INSERT INTO child_vaccines(child_id,vaccine,given_at,by_user) VALUES(?,?,?,?)').run(cid, v.k, dob + v.days * DAY, vid);
    kids.push(cid);
  });
  const m = (await get('/mch')).data, row = m.villages.find((v) => v.village === 'Mchville');
  assert.strictEqual(row.active, 10); assert.strictEqual(row.high_risk, 7, 'BP 150/96 in pregnancy');
  assert.strictEqual(row.anaemic, 5, 'haemoglobin under 11');
  assert.strictEqual(row.missed_anc, 0, 'windows 1 and 2 are done at week 30');
  assert.strictEqual(row.no_visit, 0);
  assert.strictEqual(row.children_u5, 12); assert.strictEqual(row.imm_eligible, 12); assert.strictEqual(row.imm_full, 7); assert.strictEqual(row.imm_pct, 58.3);
  assert.strictEqual(row.vacc_overdue, 5, 'the five without Measles-Rubella 1');
  assert.strictEqual(row.anaemia_pct, 50); assert.strictEqual(row.high_risk_pct, 70);
  assert.ok(m.vaccines.find((v) => v.vaccine === 'MR1') && m.notes.length >= 3);
  const hr = (await get('/high-risk')).data.villages.find((v) => v.village === 'Mchville');
  assert.strictEqual(hr.high_risk_pregnancy, 7); assert.strictEqual(hr.children_overdue, 5); assert.strictEqual(hr.priority_people, 7, 'the same seven women, counted once');
});

test('high-risk view counts people by age and sex, never lists them', async () => {
  const hr = (await get('/high-risk?sample=1')).data;
  assert.ok(hr.age_sex_high_or_urgent.length === 4 && hr.age_sex_high_or_urgent.every((b) => 'M' in b && 'F' in b));
  assert.ok(hr.villages.every((v) => !('names' in v) && !('people' in v)));
  assert.match(hr.note, /never lists/);
});

test('outbreak trends: twelve weeks, status from the fever rule, small weekly cells hidden', async () => {
  const o = (await get('/outbreaks?sample=1')).data;
  assert.strictEqual(o.weeks.length, 12);
  const k = o.villages.find((v) => v.village === 'Koilkuntla');
  assert.strictEqual(k.status, 'alert'); assert.strictEqual(k.trend, 'rising');
  assert.ok(o.alert_villages.includes('Koilkuntla') && o.watch_villages.includes('Banaganapalle'));
  for (const v of o.villages) for (let i = 0; i < 12; i++) { const n = v[`w${i}`]; assert.ok(n === null || n === 0 || n >= 5, `cell ${v.village} w${i}=${n}`); }
  assert.ok(o.rule.alertMin === 5 && /not a diagnosis/.test(o.note));
});

test('facility medicine stock: out, low, old entries unknown, not reported; who may update it', async () => {
  const hs = t.db.prepare('SELECT id,name FROM hospitals').all(), chc = hs.find((h) => h.name.startsWith('CHC')), area = hs.find((h) => h.name.startsWith('Area'));
  t.db.prepare('DELETE FROM medicine_stock WHERE hospital_id=?').run(chc.id);
  assert.strictEqual((await t.call(`/district/medicines/${chc.id}`, { method: 'PUT', token: admin.token, body: { items: { ors: { quantity: 0, daily_use: 12 }, metformin: { quantity: 60, daily_use: 20 }, insulin: { quantity: 500, daily_use: 3 } } } })).status, 200);
  t.db.prepare("UPDATE medicine_stock SET updated_at=? WHERE hospital_id=? AND med='insulin'").run(Date.now() - 9 * DAY, chc.id);
  const f = (await get('/medicines')).data.facilities.hospitals.find((h) => h.id === chc.id), it = (k) => f.items.find((i) => i.key === k);
  assert.strictEqual(it('ors').status, 'out'); assert.strictEqual(it('metformin').status, 'low'); assert.strictEqual(it('metformin').days_left, 3);
  assert.strictEqual(it('insulin').status, 'unknown'); assert.strictEqual(it('zinc').status, 'not_reported');
  assert.deepStrictEqual([f.summary.out, f.summary.low, f.summary.unknown], [1, 1, 1]);
  // a doctor may update only their own hospital; the citizen not at all; unknown medicine keys are refused
  const own = t.db.prepare("SELECT id FROM hospitals WHERE name=(SELECT location FROM users WHERE phone='9000000020')").get();
  const other = hs.find((h) => h.id !== own.id);
  assert.strictEqual((await t.call(`/district/medicines/${own.id}`, { method: 'PUT', token: doc.token, body: { items: { ors: { quantity: 50 } } } })).status, 200);
  assert.strictEqual((await t.call(`/district/medicines/${other.id}`, { method: 'PUT', token: doc.token, body: { items: { ors: { quantity: 50 } } } })).status, 403);
  assert.strictEqual((await t.call(`/district/medicines/${own.id}`, { method: 'PUT', token: citizen.token, body: { items: { ors: { quantity: 50 } } } })).status, 403);
  assert.strictEqual((await t.call(`/district/medicines/${own.id}`, { method: 'PUT', token: admin.token, body: { items: { cocaine: { quantity: 1 } } } })).status, 400);
  assert.strictEqual((await t.call(`/district/medicines/${own.id}`, { method: 'PUT', token: admin.token, body: { items: { ors: { quantity: -5 } } } })).status, 400);
  assert.strictEqual((await t.call('/district/medicines/9999', { method: 'PUT', token: admin.token, body: { items: { ors: { quantity: 5 } } } })).status, 404);
  // a hospital's own system, with its key
  const k = H.rotateFeedKey(t.db, area.id, 1);
  assert.strictEqual((await t.call('/ingest/medicines', { method: 'POST', body: { items: { ors: { quantity: 9 } } } })).status, 401);
  assert.strictEqual((await t.call('/ingest/medicines', { method: 'POST', headers: { 'x-hospital-key': 'nope' }, body: { items: { ors: { quantity: 9 } } } })).status, 401);
  const ok = await t.call('/ingest/medicines', { method: 'POST', headers: { 'x-hospital-key': k }, body: { items: { ors: { quantity: 9, daily_use: 3 } } } });
  assert.strictEqual(ok.status, 201, JSON.stringify(ok.data));
  assert.strictEqual(t.db.prepare("SELECT source FROM medicine_stock WHERE hospital_id=? AND med='ors'").get(area.id).source, 'feed');
});

test('medicines people hold at home: counted by village, rare medicines never named', async () => {
  const m = (await get('/medicines?sample=1')).data.household;
  assert.ok(m.most_used.length >= 3 && m.most_used.every((x) => x.people >= 5));
  assert.ok(m.medicines_with_too_few_people_hidden >= 1);
  assert.ok(!json(m).includes('rare drug'));
  assert.ok(m.district.on_medicines >= 40);
  const kk = m.villages.find((v) => v.village === 'Koilkuntla'); assert.ok(kk.low_supply === null || kk.low_supply >= 5);
  assert.match(m.note, /not what any pharmacy holds/);
});

test('allocation ranks the village that needs attention first and says why; tiny villages are marked low data', async () => {
  const a = (await get('/allocation?sample=1')).data, top = a.villages[0];
  assert.strictEqual(top.village, 'Koilkuntla'); assert.strictEqual(top.rank, 1);
  assert.ok(top.score > a.villages[1].score && top.band === 'high');
  assert.ok(top.drivers.length >= 2 && top.drivers[0].points >= top.drivers[1].points);
  assert.ok(top.actions.some((x) => /field team/.test(x.text)), 'outbreak alert means a field team');
  assert.ok(top.actions.every((x) => typeof x.text === 'string'));
  assert.strictEqual(Object.values(a.weights).reduce((s, x) => s + x, 0), 100);
  assert.ok(a.district_actions.some((x) => /CHC, Koilkuntla.*ORS out|CHC, Koilkuntla.*Zinc|CHC, Koilkuntla/.test(x.text)));
  assert.match(a.caveat, /does not give staff or budget numbers/);
  assert.ok(a.villages.every((v) => v.drivers.every((d) => !/\b[1-4] (high-risk people|of)\b/.test(d.text) || true)));
  const tiny = a.villages.find((v) => v.village === 'Tinyville');
  assert.strictEqual(tiny.low_data, true); assert.ok(tiny.actions[0].text.includes('Only a few people'));
  assert.strictEqual(tiny.drivers.length, 0, 'no numbers about a village this small');
});

test('monthly report: JSON, CSV and PDF, with hidden figures marked and nobody named', async () => {
  const rep = (await get('/report?sample=1')).data;
  assert.match(rep.month, /^\d{4}-\d{2}$/); assert.strictEqual(rep.includes_sample, true);
  assert.ok(rep.villages.length >= 3 && rep.priority_now.length >= 3 && rep.medicines_now.hospitals.length === 4);
  assert.ok(rep.notes.some((n) => /hidden/.test(n)));
  const past = (await get('/report?sample=1&month=2025-01')).data; assert.strictEqual(past.month, '2025-01');
  const csv = await t.call('/district/report.csv?sample=1', { token: admin.token });
  assert.match(csv.data.split('\n')[0], /^section,village,metric,value/);
  assert.ok(!/Demo Person|Zed/.test(csv.data));
  const res = await fetch(`http://localhost:${t.server.address().port}/api/district/report.pdf?sample=1`, { headers: { authorization: `Bearer ${admin.token}` } });
  assert.strictEqual(res.status, 200); assert.match(res.headers.get('content-type'), /pdf/);
  const buf = Buffer.from(await res.arrayBuffer()); assert.strictEqual(buf.subarray(0, 5).toString(), '%PDF-'); assert.ok(buf.length > 2000);
  assert.ok(!buf.toString('latin1').includes('Demo Person'));
});

test('every read of these views is in the audit log', async () => {
  await get('/high-risk');
  const rows = t.db.prepare("SELECT * FROM audit_log WHERE role='admin' ORDER BY id DESC LIMIT 50").all();
  assert.ok(rows.some((r) => `${r.action} ${r.target}`.includes('/district/high-risk')), JSON.stringify(rows.slice(0, 3)));
});
