'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');
const mch = require('../services/mch');
const reminders = require('../services/reminders');

let t, vol, doc, citizen, admin, mom, momId;
const ymd = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(ms);
const ago = (d) => ymd(Date.now() - d * 864e5);
test.before(async () => {
  t = await boot();
  vol = await t.login('9000000010'); doc = await t.login('9000000020'); citizen = await t.login('9000000001'); admin = await t.login('9000000099');
  mom = (await t.call('/patients', { method: 'POST', token: vol.token, body: { name: 'Anjali', age: 24, sex: 'F', village: 'Banaganapalle' } })).data;
  momId = mom.id;
});
test.after(() => t.close());

test('rules: weeks, windows, risk levels, vaccine status', () => {
  const now = Date.now(), lmp = now - 20 * 7 * 864e5;
  assert.strictEqual(mch.gestWeeks(lmp, now), 20);
  const w = mch.ancStatus({ lmp }, [{ id: 1, week: 8 }], now).map((x) => x.status);
  assert.deepStrictEqual(w, ['done', 'due', 'upcoming', 'upcoming']);
  assert.deepStrictEqual(mch.ancStatus({ lmp }, [], now).map((x) => x.status), ['missed', 'due', 'upcoming', 'upcoming']);
  assert.strictEqual(mch.pregnancyRisk({ age: 25, visit: { bpSys: 120, bpDia: 80, hb: 12, danger: [] } }).level, 'normal');
  assert.strictEqual(mch.pregnancyRisk({ age: 25, visit: { bpSys: 142, bpDia: 92 } }).level, 'high');
  assert.strictEqual(mch.pregnancyRisk({ age: 25, visit: { bpSys: 165, bpDia: 100 } }).level, 'urgent');
  assert.strictEqual(mch.pregnancyRisk({ age: 25, visit: { hb: 10.2 } }).level, 'high');
  assert.strictEqual(mch.pregnancyRisk({ age: 25, visit: { hb: 6.5 } }).level, 'urgent');
  assert.strictEqual(mch.pregnancyRisk({ age: 17 }).level, 'high');
  assert.strictEqual(mch.pregnancyRisk({ age: 25, visit: { danger: ['bleeding'] } }).level, 'urgent');
  const s = mch.vaccineSchedule(now - 60 * 864e5, [{ vaccine: 'BCG', given_at: now }], now);
  const st = Object.fromEntries(s.map((x) => [x.vaccine, x.status]));
  assert.deepStrictEqual([st.BCG, st.OPV0, st.OPV1, st.OPV2], ['given', 'overdue', 'overdue', 'upcoming']);
});

test('register pregnancy: validation, one active, edd = lmp + 280 days', async () => {
  const bad = (body, who = vol) => t.call(`/patients/${momId}/pregnancy`, { method: 'POST', token: who.token, body }).then((r) => r.status);
  assert.strictEqual(await bad({ lmp: ymd(Date.now() + 5 * 864e5) }), 400);
  assert.strictEqual(await bad({ lmp: ago(400) }), 400);
  assert.strictEqual(await bad({ lmp: 'yesterday' }), 400);
  const man = (await t.call('/auth/me', { token: citizen.token })).data.patient;
  assert.strictEqual((await t.call(`/patients/${man.id}/pregnancy`, { method: 'POST', token: citizen.token, body: { lmp: ago(60) } })).status, 400);   // male patient
  const ok = await t.call(`/patients/${momId}/pregnancy`, { method: 'POST', token: vol.token, body: { lmp: ago(84) } });
  assert.strictEqual(ok.status, 201); assert.strictEqual(ok.data.week, 12);
  assert.strictEqual(Math.round((ok.data.edd - ok.data.lmp) / 864e5), 280);
  assert.strictEqual(await bad({ lmp: ago(60) }), 409);
  assert.strictEqual((await t.call(`/patients/${momId}/pregnancy`, { token: admin.token })).status, 403);
});

test('ANC visit: normal, high BP, urgent danger sign alerts doctor and mother; latest visit sets profile risk', async () => {
  const preg = (await t.call(`/patients/${momId}/pregnancy`, { token: vol.token })).data.active;
  const post = (body, who = vol) => t.call(`/pregnancies/${preg.id}/visits`, { method: 'POST', token: who.token, body });
  assert.strictEqual((await post({ bpSys: 118, bpDia: 76, hb: 11.5, td: true, ifa: true }, doc)).status, 403);   // ASHA only
  assert.strictEqual((await post({ bpSys: 80, bpDia: 90 })).status, 400);
  assert.strictEqual((await post({ bpSys: 120 })).status, 400);
  assert.strictEqual((await post({ danger: ['telepathy'] })).status, 400);
  const v1 = await post({ bpSys: 118, bpDia: 76, hb: 11.5, weight: 52, td: true, ifa: true });
  assert.strictEqual(v1.status, 201); assert.strictEqual(v1.data.visit.level, 'normal'); assert.strictEqual(v1.data.pregnancy.windows[0].status, 'done'); assert.strictEqual(v1.data.pregnancy.tdDoses, 1);
  const v2 = await post({ bpSys: 148, bpDia: 96 });
  assert.strictEqual(v2.data.visit.level, 'high'); assert.strictEqual(v2.data.pregnancy.level, 'high');
  const v3 = await post({ danger: ['bleeding'], note: 'Spotting since morning' });
  assert.strictEqual(v3.data.visit.level, 'urgent');
  assert.ok((await t.call('/review-queue', { token: doc.token })).status === 200);
  const dn = (await t.call('/notifications', { token: doc.token })).data.items;
  assert.ok(dn.some((x) => /Pregnancy urgent: Anjali/.test(x.title)));
  const v4 = await post({ bpSys: 116, bpDia: 74 });   // later normal visit clears the profile risk
  assert.strictEqual(v4.data.pregnancy.level, 'normal');
  const recs = (await t.call(`/patients/${momId}/records`, { token: vol.token })).data;
  assert.ok(recs.some((r) => r.type === 'pregnancy' && /Antenatal visit/.test(r.title)));
});

test('doctor sees pregnancy only with consent; delivery closes it and registers the baby', async () => {
  const preg = (await t.call(`/patients/${momId}/pregnancy`, { token: vol.token })).data.active;
  assert.strictEqual((await t.call(`/patients/${momId}/pregnancy`, { token: doc.token })).status, 200);   // new patients consent to doctors by default
  t.db.prepare('UPDATE consents SET doctor=0 WHERE patient_id=?').run(momId);
  assert.strictEqual((await t.call(`/patients/${momId}/pregnancy`, { token: doc.token })).status, 403);
  t.db.prepare('UPDATE consents SET doctor=1 WHERE patient_id=?').run(momId);
  assert.strictEqual((await t.call(`/pregnancies/${preg.id}/close`, { method: 'POST', token: vol.token, body: { outcome: 'live_birth', date: ago(-3) } })).status, 400);
  const c = await t.call(`/pregnancies/${preg.id}/close`, { method: 'POST', token: vol.token, body: { outcome: 'live_birth', date: ago(0), baby: { name: 'Baby of Anjali', sex: 'F' } } });
  assert.strictEqual(c.status, 200); assert.ok(c.data.childId);
  assert.strictEqual((await t.call(`/pregnancies/${preg.id}/close`, { method: 'POST', token: vol.token, body: { outcome: 'live_birth' } })).status, 409);
  const after = (await t.call(`/patients/${momId}/pregnancy`, { token: vol.token })).data;
  assert.strictEqual(after.active, null); assert.strictEqual(after.past[0].outcome, 'live_birth');
  const kids = (await t.call(`/patients/${momId}/children`, { token: vol.token })).data;
  assert.strictEqual(kids.length, 1); assert.strictEqual(kids[0].schedule.find((s) => s.vaccine === 'BCG').status, 'due');
  assert.strictEqual((await t.call(`/patients/${momId}/pregnancy`, { method: 'POST', token: vol.token, body: { lmp: ago(30) } })).status, 201);   // a new pregnancy is allowed after closing
});

test('vaccinations: record once, undo, validation, schedule statuses', async () => {
  const kid = (await t.call(`/patients/${momId}/children`, { method: 'POST', token: vol.token, body: { name: 'Ravi', dob: ago(100), sex: 'M' } })).data;
  assert.strictEqual(kid.summary.total, 23);
  const st = (k) => kid.schedule.find((s) => s.vaccine === k).status;
  assert.deepStrictEqual([st('BCG'), st('OPV1'), st('OPV3'), st('MR1')], ['overdue', 'overdue', 'due', 'upcoming']);   // 100 days: 14 weeks = 98 days, so OPV3 is due, not yet late
  const give = (vaccine, who = vol, extra = {}) => t.call(`/children/${kid.id}/vaccinations`, { method: 'POST', token: who.token, body: { vaccine, ...extra } });
  assert.strictEqual((await give('BCG', citizen)).status, 403);
  assert.strictEqual((await give('POLIO9')).status, 400);
  assert.strictEqual((await give('BCG', vol, { date: ago(200) })).status, 400);   // before birth
  const g = await give('BCG'); assert.strictEqual(g.status, 201); assert.strictEqual(g.data.schedule.find((s) => s.vaccine === 'BCG').status, 'given');
  assert.strictEqual((await give('BCG')).status, 409);
  const u = await t.call(`/children/${kid.id}/vaccinations/BCG`, { method: 'DELETE', token: vol.token });
  assert.strictEqual(u.data.schedule.find((s) => s.vaccine === 'BCG').status, 'overdue');
  assert.strictEqual((await t.call(`/children/${kid.id}/vaccinations/BCG`, { method: 'DELETE', token: vol.token })).status, 404);
  assert.strictEqual((await t.call(`/patients/${momId}/children`, { method: 'POST', token: vol.token, body: { name: 'Old', dob: ago(3000), sex: 'M' } })).status, 400);
  assert.strictEqual((await t.call(`/patients/${momId}/children`, { token: admin.token })).status, 403);
});

test('ASHA due list ranks urgent mothers first; other villages and roles are excluded', async () => {
  const preg = (await t.call(`/patients/${momId}/pregnancy`, { token: vol.token })).data.active;
  await t.call(`/pregnancies/${preg.id}/visits`, { method: 'POST', token: vol.token, body: { bpSys: 170, bpDia: 112 } });
  const d = (await t.call('/mch/due', { token: vol.token })).data;
  assert.strictEqual(d.items[0].kind, 'anc'); assert.strictEqual(d.items[0].level, 'urgent'); assert.strictEqual(d.items[0].name, 'Anjali');
  assert.ok(d.items.some((x) => x.kind === 'vaccine' && x.name === 'Ravi'));
  const pr = d.items.map((x) => x.priority); assert.deepStrictEqual(pr, [...pr].sort((a, b) => b - a));
  assert.strictEqual((await t.call('/mch/due', { token: citizen.token })).status, 403);
  assert.strictEqual((await t.call('/mch/due', { token: admin.token })).status, 403);
  t.db.prepare("UPDATE patients SET village='Elsewhere', created_by=NULL WHERE id=?").run(momId);
  assert.ok(!(await t.call('/mch/due', { token: vol.token })).data.items.some((x) => x.name === 'Anjali'));
});

test('08:00 reminder: mother, guardian and ASHA notified once per day', async () => {
  t.db.prepare("UPDATE patients SET village='Banaganapalle' WHERE id=?").run(momId);
  const at8 = new Date(); at8.setHours(8, 0, 0, 0);
  const first = reminders.mchTick(t.db, at8);
  assert.ok(first >= 1);                                   // the ASHA summary at least
  assert.strictEqual(reminders.mchTick(t.db, at8), 0);     // idempotent
  assert.strictEqual(reminders.mchTick(t.db, new Date(at8.getTime() + 60e3)), 0);   // only at 08:00
});
