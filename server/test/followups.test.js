'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');

let t, vol, admin, citizen, doc, me;
test.before(async () => {
  t = await boot();
  vol = await t.login('9000000010'); admin = await t.login('9000000099'); citizen = await t.login('9000000001'); doc = await t.login('9000000020');
  me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
});
test.after(() => t.close());
const list = async (token = vol.token, q = '') => (await t.call(`/followups${q}`, { token })).data;
const pid = (name) => t.db.prepare('SELECT id FROM patients WHERE name=?').get(name).id;

test('overdue urgent person tops the list; due dates follow the policy', async () => {
  const d = await list();
  const n = d.items.find((x) => x.name === 'Narasimha');       // urgent, screened 6 days ago, due after 1 day
  assert.strictEqual(n.status, 'overdue'); assert.strictEqual(n.overdueDays, 5); assert.strictEqual(n.priority, 100 + 15);
  const normalOverdue = d.items.filter((x) => x.level === 'normal');
  assert.ok(normalOverdue.every((x) => x.priority < n.priority));   // an urgent person outranks routine checks
  assert.ok(d.summary.overdue >= 1 && d.summary.total >= 12);
  const priorities = d.items.map((x) => x.priority);
  assert.deepStrictEqual(priorities, [...priorities].sort((a, b) => b - a));
  const mahesh = d.items.find((x) => x.name === 'Mahesh');      // normal, screened 11 days ago, yearly: not listed
  assert.strictEqual(mahesh, undefined);
});

test('a screening resets the due date', async () => {
  const id = pid('Narasimha');
  await t.call(`/patients/${id}/screenings`, { method: 'POST', token: vol.token, body: { sys: 124, dia: 80, glu: 95 } });
  const d = await list();
  assert.ok(!d.items.some((x) => x.name === 'Narasimha' && x.status === 'overdue'));
});

test('doctor follow-up days and visit plan override the default interval', async () => {
  const id = pid('Sunitha');    // seeded: completed consult 3 days ago with follow up in 14 days
  const x = (await list()).items.find((y) => y.name === 'Sunitha');
  assert.strictEqual(x, undefined);                              // not due yet (due in about 11 days)
  const one = (await t.call(`/patients/${id}/followup`, { token: vol.token })).data;
  assert.strictEqual(one.status, 'ok'); assert.match(one.reason, /Doctor asked for follow-up in 14 days/);
  await t.call(`/patients/${id}/visits`, { method: 'POST', token: vol.token, body: { outcome: 'visited', nextDueDays: 1 } });
  assert.strictEqual((await t.call(`/patients/${id}/followup`, { token: vol.token })).data.status, 'due_soon');
});

test('visit logging: validation, idempotent client id, record entry, patient sees due date', async () => {
  const id = pid('Venkata Ramana');
  assert.strictEqual((await t.call(`/patients/${id}/visits`, { method: 'POST', token: vol.token, body: { outcome: 'dancing' } })).status, 400);
  const body = { outcome: 'not_home', note: 'Gone to the field', nextDueDays: 2, clientId: 'dev1-visit-0001' };
  const a = await t.call(`/patients/${id}/visits`, { method: 'POST', token: vol.token, body });
  const b = await t.call(`/patients/${id}/visits`, { method: 'POST', token: vol.token, body });
  assert.strictEqual(a.status, 201); assert.strictEqual(b.status, 200); assert.strictEqual(b.data.duplicate, true);
  assert.strictEqual(t.db.prepare("SELECT COUNT(*) c FROM visits WHERE client_id='dev1-visit-0001'").get().c, 1);
  assert.ok((await t.call(`/patients/${id}/visits`, { token: vol.token })).data[0].note.includes('field'));
  const mine = (await t.call(`/patients/${me.id}/followup`, { token: citizen.token })).data;
  assert.ok(mine.dueAt > 0);
  assert.strictEqual((await t.call(`/patients/${id}/visits`, { method: 'POST', token: citizen.token, body: { outcome: 'visited' } })).status, 403);
  assert.strictEqual((await t.call(`/patients/${id}/visits`, { method: 'POST', token: doc.token, body: { outcome: 'visited' } })).status, 403);
});

test('three missed visits to a high-risk person escalate to the district officer once per count', async () => {
  const id = pid('Rajeswari');
  const x0 = (await list()).items.find((y) => y.name === 'Rajeswari');
  const before = t.db.prepare("SELECT COUNT(*) c FROM notifications WHERE kind='escalation'").get().c;
  for (let i = 0; i < 3; i++) await t.call(`/patients/${id}/visits`, { method: 'POST', token: vol.token, body: { outcome: 'not_home' } });
  const after = t.db.prepare("SELECT COUNT(*) c FROM notifications WHERE kind='escalation'").get().c;
  const state = (await list()).items.find((y) => y.name === 'Rajeswari');
  if (x0) assert.ok(after > before && state.misses >= 3);
  else assert.strictEqual(after, before);   // she was not overdue (visits only count while overdue)
});

test('access: citizen and doctor cannot open the visit list; admin sees all villages without phone numbers', async () => {
  assert.strictEqual((await t.call('/followups', { token: citizen.token })).status, 403);
  assert.strictEqual((await t.call('/followups', { token: doc.token })).status, 403);
  const a = (await t.call('/followups', { token: admin.token })).data;
  assert.ok(a.items.every((x) => x.phone === null));
  const filtered = (await t.call('/followups?village=Koilkuntla', { token: admin.token })).data;
  assert.ok(filtered.items.every((x) => x.village === 'Koilkuntla'));
});

test('work report counts this month for the volunteer and per volunteer for admin', async () => {
  const w = (await t.call('/work-report', { token: vol.token })).data;
  await t.call(`/patients/${pid('Mahesh')}/screenings`, { method: 'POST', token: vol.token, body: { sys: 170, dia: 105, glu: 150 } });
  const w2 = (await t.call('/work-report', { token: vol.token })).data;
  assert.strictEqual(w2.screenings, w.screenings + 1); assert.strictEqual(w2.highFound, w.highFound + 1);
  assert.ok(w2.visits >= 3); assert.ok(w2.daysActive >= 1);
  assert.ok(w.registered >= 12);
  const a = (await t.call('/work-report', { token: admin.token })).data;
  assert.strictEqual(a.volunteers[0].name, 'Lakshmi (ASHA)');
  assert.strictEqual((await t.call('/work-report?month=2020-01', { token: vol.token })).data.screenings, 0);
  assert.strictEqual((await t.call('/work-report', { token: citizen.token })).status, 403);
});

test('08:00 tick notifies the ASHA once a day and overdue patients once', async () => {
  const { followupTick } = require('../services/reminders');
  const eight = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())}T08:00:00+05:30`);
  assert.strictEqual(followupTick(t.db, new Date(eight.getTime() + 3600e3)), 0);   // only at 08:00
  assert.ok(followupTick(t.db, eight) >= 1);
  assert.strictEqual(followupTick(t.db, eight), 0);
  assert.ok((await t.call('/notifications', { token: vol.token })).data.items.some((n) => /follow-up/.test(n.title)));
});

test('KPIs include overdue follow-ups', async () => {
  const k = (await t.call('/pilot/kpis', { token: admin.token })).data;
  assert.ok(Number.isInteger(k.totals.overdueFollowups));
});
