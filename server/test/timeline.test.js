'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');

let t, doc, citizen, admin, vol;
test.before(async () => { t = await boot(); doc = await t.login('9000000020'); citizen = await t.login('9000000001'); admin = await t.login('9000000099'); vol = await t.login('9000000010'); });
test.after(() => t.close());
const pid = (n) => t.db.prepare('SELECT id FROM patients WHERE name=?').get(n).id;
const consent = (n, v) => t.db.prepare('UPDATE consents SET doctor=? WHERE patient_id=?').run(v, pid(n));

test('timeline: vitals in time order, labs grouped by test, flags from rules', async () => {
  consent('Venkata Ramana', 1);
  const r = await t.call(`/patients/${pid('Venkata Ramana')}/timeline`, { token: doc.token });
  assert.strictEqual(r.status, 200);
  const v = r.data.vitals;
  assert.ok(v.length >= 4); assert.deepStrictEqual(v.map((x) => x.at), [...v.map((x) => x.at)].sort((a, b) => a - b));
  assert.deepStrictEqual(v.slice(0, 4).map((x) => x.sys), [142, 152, 160, 168]);
  assert.strictEqual(r.data.labs.hba1c.points.length, 2); assert.deepStrictEqual(r.data.labs.hba1c.points.map((p) => p.value), [6.4, 7.1]);
  const text = r.data.flags.map((f) => f.text).join(' | ');
  assert.match(text, /Blood pressure was 140\/90 or higher in/); assert.match(text, /Systolic pressure is rising/); assert.match(text, /HbA1c rose from 6.4 to 7.1/);
  assert.ok(r.data.reports.length === 2 && r.data.reports[0].summary.includes('HbA1c'));
  assert.ok(r.data.events.length >= 1);
});
test('timeline: improving BP is reported as good, sugar rise is flagged', async () => {
  consent('Sunitha', 1); consent('Rajeswari', 1);
  const a = (await t.call(`/patients/${pid('Sunitha')}/timeline`, { token: doc.token })).data;
  assert.ok(a.flags.some((f) => f.level === 'good' && /improving/.test(f.text)));
  const b = (await t.call(`/patients/${pid('Rajeswari')}/timeline`, { token: doc.token })).data;
  assert.ok(b.flags.some((f) => /sugar has risen from 160 to 210 mg\/dL over the last 4 readings/i.test(f.text)));
});
test('timeline: needs consent for doctors, refuses admin, open to the person and their ASHA', async () => {
  const locked = t.db.prepare("SELECT p.id FROM patients p JOIN consents c ON c.patient_id=p.id WHERE c.doctor=0 LIMIT 1").get().id;
  const r = await t.call(`/patients/${locked}/timeline`, { token: doc.token });
  assert.strictEqual(r.status, 403); assert.strictEqual(r.data.code, 'consent_required');
  assert.strictEqual((await t.call(`/patients/${pid('Venkata Ramana')}/timeline`, { token: admin.token })).status, 403);
  assert.strictEqual((await t.call(`/patients/${pid('Venkata Ramana')}/timeline`, { token: vol.token })).status, 200);
  const me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
  assert.strictEqual((await t.call(`/patients/${me.id}/timeline`, { token: citizen.token })).status, 200);
  assert.strictEqual((await t.call(`/patients/${pid('Venkata Ramana')}/timeline`, { token: citizen.token })).status, 403);
});
test('medicine adherence and unreviewed screenings appear as flags', async () => {
  const me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
  const old = Date.now() - 10 * 864e5;
  t.db.prepare('UPDATE medicines SET created_at=? WHERE patient_id=?').run(old, me.id);
  const d = (await t.call(`/patients/${me.id}/timeline`, { token: citizen.token })).data;
  assert.ok(d.meds[0].adherence === 0); assert.ok(d.flags.some((f) => /Takes only about 0% of BP tablet/.test(f.text)));
  assert.ok(d.flags.some((f) => /not yet reviewed/.test(f.text)) || d.vitals.every((v) => v.level !== 'high'));
});
test('AI summary for doctors only; rules fallback lists the flags', async () => {
  const id = pid('Venkata Ramana');
  const s = await t.call(`/patients/${id}/timeline/summary`, { method: 'POST', token: doc.token });
  assert.strictEqual(s.status, 200); assert.strictEqual(s.data.source, 'rules'); assert.match(s.data.text, /Concerns:/);
  assert.strictEqual((await t.call(`/patients/${id}/timeline/summary`, { method: 'POST', token: vol.token })).status, 403);
});
