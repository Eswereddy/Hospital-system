'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');

let t, citizen, vol, doc, doc2, admin, me, base;
test.before(async () => {
  t = await boot();
  citizen = await t.login('9000000001'); vol = await t.login('9000000010'); doc = await t.login('9000000020'); doc2 = await t.login('9000000021'); admin = await t.login('9000000099');
  me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
  base = `http://localhost:${t.server.address().port}/api`;
});
test.after(() => t.close());

let n = 0;
async function consult(body) {
  const at = Date.now() + (3 + n++) * 864e5;
  const a = await t.call(`/patients/${me.id}/appointments`, { method: 'POST', token: citizen.token, body: { doctorId: t.ids.docs[0], at, reason: 'BP' } });
  assert.strictEqual(a.status, 201);
  await t.call(`/appointments/${a.data.id}/start`, { method: 'POST', token: doc.token });
  const note = await t.call(`/appointments/${a.data.id}/notes`, { method: 'POST', token: doc.token, body });
  return { id: a.data.id, note };
}
const pdf = (id, token) => fetch(`${base}/appointments/${id}/prescription.pdf`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

const RX = {
  impression: 'Stage 2 hypertension', advice: 'Reduce salt, walk 30 minutes daily.', followUpDays: 14,
  medicines: [{ name: 'Amlodipine', dose: '5 mg', frequency: '1-0-1', days: 30, instructions: 'After food' }, { name: 'Metformin', dose: '500 mg', frequency: 'twice daily', days: 15 }],
  referral: { to: 'phc', facility: 'PHC Banaganapalle', urgency: 'soon', reason: 'BP review and ECG' }
};

test('note with medicines and referral is stored, returned and recorded', async () => {
  const { note } = await consult(RX);
  assert.strictEqual(note.status, 200);
  assert.strictEqual(note.data.notes.medicines.length, 2);
  assert.strictEqual(note.data.notes.referral.to, 'phc');
  const recs = (await t.call(`/patients/${me.id}/records`, { token: citizen.token })).data;
  assert.ok(recs.some((r) => r.type === 'referral' && /PHC Banaganapalle/.test(r.title)));
  const ns = (await t.call('/notifications', { token: citizen.token })).data.items;
  assert.ok(ns.some((x) => x.title === 'Your prescription is ready'));
  assert.ok(ns.some((x) => x.kind === 'referral'));
});

test('ASHA of the village is told about a referral; other villages are not', async () => {
  const { id } = await consult({ ...RX, referral: { ...RX.referral, urgency: 'urgent' } });
  const volNs = (await t.call('/notifications', { token: vol.token })).data.items;
  const patientVillage = t.db.prepare('SELECT village FROM patients WHERE id=?').get(me.id).village;
  const volVillage = t.db.prepare("SELECT village FROM users WHERE phone='9000000010'").get().village;
  assert.strictEqual(volNs.some((x) => x.kind === 'referral' && /urgent/.test(x.title)), patientVillage === volVillage);
  assert.ok(id);
});

test('note validation: bad medicine line, bad referral, too many medicines', async () => {
  const bad = (extra) => consult({ impression: 'Check', advice: 'Rest well', ...extra }).then((x) => x.note.status);
  assert.strictEqual(await bad({ medicines: [{ name: 'A' }] }), 400);
  assert.strictEqual(await bad({ referral: { to: 'moon', reason: 'because' } }), 400);
  assert.strictEqual(await bad({ referral: { to: 'phc', reason: 'x' } }), 400);
  assert.strictEqual(await bad({ medicines: Array.from({ length: 13 }, (_, i) => ({ name: `Med ${i}` })) }), 400);
  assert.strictEqual(await bad({}), 200);   // old-style note without medicines still works
});

test('PDF: real PDF for doctor and patient; others and anonymous refused; no note -> 409', async () => {
  const { id } = await consult(RX);
  const r = await pdf(id, citizen.token);
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/pdf/);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.strictEqual(buf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(buf.length > 1500);
  assert.strictEqual((await pdf(id, doc.token)).status, 200);
  assert.strictEqual((await pdf(id, doc2.token)).status, 403);     // another doctor
  assert.strictEqual((await pdf(id, admin.token)).status, 403);    // admin has no clinical access
  assert.strictEqual((await pdf(id)).status, 401);

  const open = await t.call(`/patients/${me.id}/appointments`, { method: 'POST', token: citizen.token, body: { doctorId: t.ids.docs[0], at: Date.now() + 40 * 864e5, reason: 'x' } });
  assert.strictEqual((await pdf(open.data.id, citizen.token)).status, 409);
});

test('PDF works for a prescription with no medicines and for 12 medicines over several pages', async () => {
  const none = await consult({ impression: 'Viral fever', advice: 'Fluids and rest' });
  assert.strictEqual((await pdf(none.id, citizen.token)).status, 200);
  const many = await consult({ ...RX, medicines: Array.from({ length: 12 }, (_, i) => ({ name: `Medicine number ${i + 1}`, dose: '10 mg', frequency: '1-1-1', days: 5, instructions: 'Take with plenty of water after a full meal and avoid driving' })) });
  const r = await pdf(many.id, citizen.token);
  assert.strictEqual(r.status, 200);
  assert.ok(Buffer.from(await r.arrayBuffer()).length > 2000);
});

test('patient confirms reminders: created once, stock from days, duplicates skipped, doctor cannot', async () => {
  const { id } = await consult({ ...RX, medicines: [{ name: 'Telmisartan', dose: '40 mg', frequency: '1-0-1', days: 10 }, { name: 'Vitamin D', frequency: 'night' }] });
  assert.strictEqual((await t.call(`/appointments/${id}/prescription/reminders`, { method: 'POST', token: doc.token })).status, 403);
  const a = await t.call(`/appointments/${id}/prescription/reminders`, { method: 'POST', token: citizen.token });
  assert.deepStrictEqual(a.data.added, ['Telmisartan', 'Vitamin D']);
  const meds = (await t.call(`/patients/${me.id}/medicines`, { token: citizen.token })).data;
  const tel = meds.find((m) => m.name === 'Telmisartan');
  assert.deepStrictEqual(tel.times, ['08:00', '21:00']); assert.strictEqual(tel.stock, 20);
  assert.deepStrictEqual(meds.find((m) => m.name === 'Vitamin D').times, ['21:00']);
  assert.deepStrictEqual((await t.call(`/appointments/${id}/prescription/reminders`, { method: 'POST', token: citizen.token })).data.added, []);
  const noRx = await consult({ impression: 'Check', advice: 'Rest well' });
  assert.strictEqual((await t.call(`/appointments/${noRx.id}/prescription/reminders`, { method: 'POST', token: citizen.token })).status, 409);
});
