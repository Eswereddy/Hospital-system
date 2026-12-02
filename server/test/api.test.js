'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot } = require('./helpers');

let t, citizen, vol, doc, admin, me;
test.before(async () => {
  t = await boot();
  citizen = await t.login('9000000001'); vol = await t.login('9000000010'); doc = await t.login('9000000020'); admin = await t.login('9000000099');
  me = (await t.call('/auth/me', { token: citizen.token })).data.patient;
});
test.after(() => t.close());

test('auth: wrong password rejected, no token rejected', async () => {
  assert.strictEqual((await t.call('/auth/login', { method: 'POST', body: { phone: '9000000001', password: 'nope' } })).status, 401);
  assert.strictEqual((await t.call('/patients')).status, 401);
});
test('register creates a citizen with a Health ID and validates input', async () => {
  const bad = await t.call('/auth/register', { method: 'POST', body: { name: 'A', phone: '123', password: 'x', age: 40, sex: 'M', village: 'Nandyal' } });
  assert.strictEqual(bad.status, 400);
  const ok = await t.call('/auth/register', { method: 'POST', body: { name: 'New Person', phone: '9111111111', password: 'secret12', age: 40, sex: 'F', village: 'Nandyal' } });
  assert.strictEqual(ok.status, 201);
  const m = await t.call('/auth/me', { token: ok.data.token });
  assert.match(m.data.patient.abha, /^\d{2}-\d{4}-\d{4}-\d{4}$/);
  assert.strictEqual((await t.call('/auth/register', { method: 'POST', body: { name: 'New Person', phone: '9111111111', password: 'secret12', age: 40, sex: 'F', village: 'Nandyal' } })).status, 409);
});

test('access: citizen cannot read another person; admin cannot read clinical records', async () => {
  const other = t.db.prepare("SELECT id FROM patients WHERE name='Venkata Ramana'").get().id;
  assert.strictEqual((await t.call(`/patients/${other}/screenings`, { token: citizen.token })).status, 403);
  assert.strictEqual((await t.call(`/patients/${other}/screenings`, { token: admin.token })).status, 403);
});
test('access: volunteer is limited to own village or own registrations', async () => {
  const far = t.db.prepare("SELECT id FROM patients WHERE village='Nandyal' AND created_by IS NULL LIMIT 1").get().id;
  assert.strictEqual((await t.call(`/patients/${far}`, { token: vol.token })).status, 403);
  const near = t.db.prepare("SELECT id FROM patients WHERE village='Banaganapalle' AND sample=1 LIMIT 1").get().id;
  assert.strictEqual((await t.call(`/patients/${near}`, { token: vol.token })).status, 200);
});

test('consent: doctor is locked out until the patient approves a request', async () => {
  const locked = t.db.prepare("SELECT p.id FROM patients p JOIN consents c ON c.patient_id=p.id WHERE c.doctor=0 AND p.sample=1 LIMIT 1").get().id;
  const view = await t.call(`/patients/${locked}`, { token: doc.token });
  assert.strictEqual(view.data.locked, true);
  assert.strictEqual(view.data.last_input, undefined);
  const scr = await t.call(`/patients/${locked}/screenings`, { token: doc.token });
  assert.strictEqual(scr.status, 403); assert.strictEqual(scr.data.code, 'consent_required');
  assert.strictEqual((await t.call(`/patients/${locked}/consent-requests`, { method: 'POST', token: doc.token, body: { purpose: 'Follow up on high BP' } })).status, 201);
  const reqs = (await t.call(`/patients/${locked}/consent-requests`, { token: vol.token })).data;
  assert.strictEqual(reqs[0].status, 'pending');
  assert.strictEqual((await t.call(`/consent-requests/${reqs[0].id}/respond`, { method: 'POST', token: vol.token, body: { approve: true } })).status, 200);
  assert.strictEqual((await t.call(`/patients/${locked}/screenings`, { token: doc.token })).status, 200);
});

test('screening -> doctor queue -> review -> consult -> note -> rating', async () => {
  const s = await t.call(`/patients/${me.id}/screenings`, { method: 'POST', token: citizen.token, body: { sys: 172, dia: 108, glu: 150 } });
  assert.strictEqual(s.status, 201); assert.strictEqual(s.data.level, 'high');
  const q = (await t.call('/review-queue', { token: doc.token })).data;
  assert.ok(q.find((x) => x.id === s.data.id));
  assert.strictEqual((await t.call(`/screenings/${s.data.id}/review`, { method: 'POST', token: doc.token, body: { decision: 'refer', note: 'Book consult' } })).status, 200);
  assert.strictEqual((await t.call(`/screenings/${s.data.id}/review`, { method: 'POST', token: doc.token, body: { decision: 'confirm' } })).status, 409);

  const docId = t.ids.docs[0], at = Date.now() + 2 * 864e5;
  const appt = await t.call(`/patients/${me.id}/appointments`, { method: 'POST', token: citizen.token, body: { doctorId: docId, at, reason: 'High BP' } });
  assert.strictEqual(appt.status, 201);
  const dup = await t.call(`/patients/${me.id}/appointments`, { method: 'POST', token: vol.token.length ? citizen.token : '', body: { doctorId: docId, at } });
  assert.strictEqual(dup.status, 409);

  const id = appt.data.id;
  assert.strictEqual((await t.call(`/appointments/${id}/messages`, { method: 'POST', token: citizen.token, body: { body: 'Hello doctor' } })).status, 201);
  assert.strictEqual((await t.call(`/appointments/${id}/start`, { method: 'POST', token: doc.token })).data.status, 'in_progress');
  await t.call(`/appointments/${id}/messages`, { method: 'POST', token: doc.token, body: { body: 'Hello, tell me more' } });
  const msgs = (await t.call(`/appointments/${id}/messages`, { token: citizen.token })).data;
  assert.deepStrictEqual(msgs.map((m) => m.sender_role), ['citizen', 'doctor']);
  const draft = (await t.call(`/appointments/${id}/ai-draft`, { method: 'POST', token: doc.token })).data;
  assert.strictEqual(draft.source, 'rules'); assert.ok(draft.impression);
  assert.strictEqual((await t.call(`/appointments/${id}/ai-draft`, { method: 'POST', token: citizen.token })).status, 403);
  const note = await t.call(`/appointments/${id}/notes`, { method: 'POST', token: doc.token, body: { impression: draft.impression, advice: draft.advice, followUpDays: 14 } });
  assert.strictEqual(note.data.status, 'completed');
  assert.strictEqual((await t.call(`/appointments/${id}/rating`, { method: 'POST', token: citizen.token, body: { rating: 5 } })).status, 200);
  assert.strictEqual((await t.call(`/appointments/${id}/messages`, { method: 'POST', token: citizen.token, body: { body: 'late' } })).status, 409);
  const recs = (await t.call(`/patients/${me.id}/records`, { token: citizen.token })).data;
  assert.ok(recs.some((r) => r.title.startsWith('Consult note')));
});

test('claims advance only by admin, in order, and notify the patient', async () => {
  const c = (await t.call(`/patients/${me.id}/claims`, { method: 'POST', token: citizen.token, body: { hospital: 'Area hospital, Banaganapalle', proc: 'Angiography', estimate: 40000 } })).data;
  assert.strictEqual(c.status, 'Pre-authorisation requested');
  assert.strictEqual((await t.call(`/claims/${c.id}/advance`, { method: 'POST', token: citizen.token })).status, 403);
  let step;
  for (let i = 0; i < 4; i++) step = (await t.call(`/claims/${c.id}/advance`, { method: 'POST', token: admin.token })).data;
  assert.strictEqual(step.status, 'Claim settled');
  assert.ok(step.preauth_hours >= 0);
  assert.strictEqual((await t.call(`/claims/${c.id}/advance`, { method: 'POST', token: admin.token })).status, 409);
  const n = (await t.call('/notifications', { token: citizen.token })).data;
  assert.ok(n.items.some((x) => x.kind === 'claim'));
});

test('assistant: red-flag message gets the emergency reply, never the model', async () => {
  const r = (await t.call(`/patients/${me.id}/assistant`, { method: 'POST', token: citizen.token, body: { message: 'I have chest pain and cannot breathe', lang: 'en' } })).data;
  assert.strictEqual(r.red_flag, true); assert.match(r.reply, /108/); assert.strictEqual(r.source, 'safety');
  const te = (await t.call(`/patients/${me.id}/assistant`, { method: 'POST', token: citizen.token, body: { message: 'ఛాతీ నొప్పి', lang: 'te' } })).data;
  assert.strictEqual(te.red_flag, true);
  const normal = (await t.call(`/patients/${me.id}/assistant`, { method: 'POST', token: citizen.token, body: { message: 'what is a normal bp?', lang: 'en' } })).data;
  assert.strictEqual(normal.red_flag, false); assert.ok(normal.reply.length > 10);
});

test('SOS picks the nearest hospital and alerts admin and village volunteer', async () => {
  const r = (await t.call(`/patients/${me.id}/sos`, { method: 'POST', token: citizen.token, body: { lat: 15.3167, lng: 78.2333 } })).data;
  assert.match(r.hospital, /Banaganapalle/); assert.ok(r.eta_min >= 6);
  const list = (await t.call('/sos', { token: admin.token })).data;
  assert.strictEqual(list[0].status, 'open');
  assert.ok((await t.call('/notifications', { token: vol.token })).data.items.some((n) => n.kind === 'sos'));
  assert.strictEqual((await t.call(`/sos/${r.id}/ack`, { method: 'POST', token: vol.token })).status, 200);
  assert.strictEqual((await t.call(`/sos/${r.id}/ack`, { method: 'POST', token: admin.token })).status, 409);
});

test('wearable: device token ingest triggers a tachycardia alert, wrong token is rejected', async () => {
  const tok = (await t.call(`/patients/${me.id}/device-token`, { method: 'POST', token: citizen.token })).data.token;
  const now = Date.now();
  const readings = Array.from({ length: 8 }, (_, i) => ({ at: now - (8 - i) * 60e3, hr: 128, activity: 'rest' }));
  assert.strictEqual((await t.call('/ingest', { method: 'POST', headers: { 'x-device-token': 'bad' }, body: { patientId: me.id, readings } })).status, 401);
  const ok = await t.call('/ingest', { method: 'POST', headers: { 'x-device-token': tok }, body: { patientId: me.id, readings } });
  assert.strictEqual(ok.status, 201); assert.strictEqual(ok.data.alerts[0].kind, 'tachycardia');
  const w = (await t.call(`/patients/${me.id}/wearable`, { token: citizen.token })).data;
  assert.strictEqual(w.readings.length, 8); assert.ok(w.alerts.length >= 1);
});

test('rehab: reminder tick creates one deduped notification, completing the day stops reminders', async () => {
  const { tick, hm } = require('../services/reminders');
  const now = new Date();
  await t.call(`/patients/${me.id}/rehab`, { method: 'PUT', token: citizen.token, body: { plan: 'heart', times: [hm(now)] } });
  assert.strictEqual(tick(t.db, now), 1);
  assert.strictEqual(tick(t.db, now), 0);
  await t.call(`/patients/${me.id}/rehab/log`, { method: 'POST', token: citizen.token, body: { done: [0, 1, 2, 3, 4], pain: 2 } });
  const later = new Date(now.getTime() + 60e3);
  await t.call(`/patients/${me.id}/rehab`, { method: 'PUT', token: citizen.token, body: { plan: 'heart', times: [hm(later)] } });
  assert.strictEqual(tick(t.db, later), 0);
});

test('admin KPIs and CSV export work; others are blocked', async () => {
  const k = await t.call('/pilot/kpis', { token: admin.token });
  assert.strictEqual(k.status, 200); assert.ok(k.data.funnel.length === 4);
  assert.strictEqual((await t.call('/pilot/kpis', { token: doc.token })).status, 403);
  const csv = await t.call('/pilot/export.csv', { token: admin.token });
  assert.match(csv.data, /^abha_demo_id,village/);
});

test('otp: request, verify, single use, wrong code lockout, no user enumeration', async () => {
  const { COOLDOWN } = require('../services/otp');
  const clear = () => t.db.prepare('UPDATE otp_codes SET created_at=created_at-?').run(COOLDOWN + 1000); // skip the 30 s cooldown
  assert.strictEqual((await t.call('/auth/otp/request', { method: 'POST', body: { phone: '123' } })).status, 400);

  const r1 = await t.call('/auth/otp/request', { method: 'POST', body: { phone: '9000000001' } });
  assert.strictEqual(r1.status, 200);
  assert.match(r1.data.devCode, /^\d{6}$/);
  assert.strictEqual((await t.call('/auth/otp/request', { method: 'POST', body: { phone: '9000000001' } })).status, 429); // cooldown
  assert.ok(!t.db.prepare('SELECT code_hash FROM otp_codes').all().some((x) => x.code_hash.includes(r1.data.devCode))); // not stored in clear

  const bad = r1.data.devCode === '000000' ? '111111' : '000000';
  assert.strictEqual((await t.call('/auth/otp/verify', { method: 'POST', body: { phone: '9000000001', code: bad } })).status, 401);
  const ok = await t.call('/auth/otp/verify', { method: 'POST', body: { phone: '9000000001', code: r1.data.devCode } });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual((await t.call('/auth/me', { token: ok.data.token })).data.user.phone, '9000000001');
  assert.strictEqual((await t.call('/auth/otp/verify', { method: 'POST', body: { phone: '9000000001', code: r1.data.devCode } })).status, 401); // single use

  clear();
  const r2 = await t.call('/auth/otp/request', { method: 'POST', body: { phone: '9000000001' } });
  const wrong = r2.data.devCode === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) assert.strictEqual((await t.call('/auth/otp/verify', { method: 'POST', body: { phone: '9000000001', code: wrong } })).status, 401);
  assert.strictEqual((await t.call('/auth/otp/verify', { method: 'POST', body: { phone: '9000000001', code: r2.data.devCode } })).status, 401); // locked after 5 tries

  clear();
  const r3 = await t.call('/auth/otp/request', { method: 'POST', body: { phone: '9000000001' } });
  t.db.prepare('UPDATE otp_codes SET expires_at=? WHERE phone=?').run(Date.now() - 1, '9000000001');
  assert.strictEqual((await t.call('/auth/otp/verify', { method: 'POST', body: { phone: '9000000001', code: r3.data.devCode } })).status, 401); // expired

  const unk = await t.call('/auth/otp/request', { method: 'POST', body: { phone: '9222222222' } });
  assert.strictEqual(unk.status, 200); assert.strictEqual(unk.data.devCode, undefined); // same answer, nothing sent or revealed
});

test('outbreak: seeded villages classify, a new case can push a village to alert, duplicates and access are guarded', async () => {
  const o = (await t.call('/outbreak', { token: admin.token })).data;
  const by = Object.fromEntries(o.villages.map((v) => [v.village, v]));
  assert.strictEqual(by.Koilkuntla.level, 'alert'); assert.strictEqual(by.Banaganapalle.level, 'watch'); assert.strictEqual(by.Nandyal.level, 'normal');
  assert.ok(o.recentCases.every((c) => c.name === undefined && c.patient_id === undefined)); // no personal data in the officer view
  assert.strictEqual((await t.call('/outbreak', { token: citizen.token })).status, 403);

  // the ASHA of Banaganapalle reports two more cases: watch -> alert, and the officer is notified
  const mk = (extra = {}) => t.call('/fever-cases', { method: 'POST', token: vol.token, body: { days: 3, symptoms: { cough: true }, ...extra } });
  assert.strictEqual((await mk({ client_id: 'cid-aaaaaaaa' })).status, 201);
  const second = await mk({ client_id: 'cid-bbbbbbbb' });
  assert.strictEqual(second.data.status.level, 'alert');
  assert.strictEqual((await mk({ client_id: 'cid-bbbbbbbb' })).data.duplicate, true); // retry does not count twice
  const notes = (await t.call('/notifications', { token: admin.token })).data.items;
  assert.ok(notes.some((n) => n.kind === 'outbreak' && /Banaganapalle/.test(n.title)));

  // a village the ASHA does not work in, bad input, and the same person twice in a day
  assert.strictEqual((await mk({ village: 'Nandyal' })).status, 403);
  assert.strictEqual((await mk({ temp_f: 150 })).status, 400);
  const pid = t.db.prepare("SELECT id FROM patients WHERE village='Banaganapalle' AND sample=1 LIMIT 1").get().id;
  assert.strictEqual((await mk({ patient_id: pid })).status, 201);
  assert.strictEqual((await mk({ patient_id: pid })).status, 409);

  const pdf = await fetch(`http://localhost:${t.server.address().port}/api/outbreak/report.pdf`, { headers: { authorization: `Bearer ${admin.token}` } });
  assert.strictEqual(pdf.status, 200); assert.strictEqual((await pdf.arrayBuffer()).byteLength > 1000, true);
  assert.strictEqual((await t.call('/outbreak/report.pdf', { token: doc.token })).status, 403);
});

test('audit: logins and changes are recorded, reads of a person by staff are recorded, only admin can read, tampering is detected', async () => {
  const log = (await t.call('/audit?limit=500', { token: admin.token })).data.rows;
  assert.ok(log.some((x) => x.action === 'login' && x.role === 'citizen'));
  assert.ok(log.some((x) => x.action === 'login_failed'));
  assert.ok(log.some((x) => x.action === 'POST /fever-cases' && x.role === 'volunteer'));
  assert.ok(log.some((x) => x.action.startsWith('outbreak_') && x.role === 'system'));
  assert.ok(!JSON.stringify(log).includes('demo1234')); // no passwords or bodies

  await t.call(`/patients/${me.id}/screenings`, { token: vol.token }); // a staff read of a person
  const reads = (await t.call(`/audit?patient_id=${me.id}`, { token: admin.token })).data.rows;
  assert.ok(reads.some((x) => x.action === 'GET /patients/:id/screenings' && x.role === 'volunteer'));
  await t.call(`/patients/${me.id}/screenings`, { token: citizen.token }); // own reads are not logged
  assert.ok(!(await t.call(`/audit?patient_id=${me.id}&role=citizen`, { token: admin.token })).data.rows.some((x) => x.action.startsWith('GET')));

  for (const tk of [citizen.token, vol.token, doc.token]) assert.strictEqual((await t.call('/audit', { token: tk })).status, 403);
  assert.strictEqual((await t.call('/audit/verify', { token: admin.token })).data.ok, true);

  const first = t.db.prepare('SELECT id FROM audit_log ORDER BY id LIMIT 1 OFFSET 2').get().id;
  t.db.prepare("UPDATE audit_log SET action='nothing to see' WHERE id=?").run(first); // someone edits history
  const bad = (await t.call('/audit/verify', { token: admin.token })).data;
  assert.strictEqual(bad.ok, false); assert.strictEqual(bad.brokenAtId, first);
});

test('scheme finder: answers are stored and drive the result; older clients still work', async () => {
  t.db.prepare('DELETE FROM family_members WHERE patient_id=?').run(me.id); // the demo seed adds a family; these tests start from an empty list
  const body = { card: 'white', size: 4, income: 180000, eldest_age: 72, pmjay: 'yes', staff: 'none' };
  const put = await t.call(`/patients/${me.id}/cover`, { method: 'PUT', token: citizen.token, body });
  assert.strictEqual(put.status, 200);
  const by = (k) => put.data.schemes.find((s) => s.key === k);
  assert.strictEqual(by('ntr').status, 'likely'); assert.strictEqual(by('pmjay').status, 'likely'); assert.strictEqual(by('vay_vandana').status, 'likely');
  assert.strictEqual(put.data.best, 'ntr');
  assert.ok(by('ntr').name.te && by('ntr').steps.length > 0);
  const got = (await t.call(`/patients/${me.id}/cover`, { token: citizen.token })).data;
  assert.strictEqual(got.insurance.income, 180000); assert.strictEqual(got.insurance.eldest_age, 72); assert.strictEqual(got.insurance.has70, 1);
  assert.strictEqual(got.best, 'ntr');
  // body from the previous version of the app: no income, no age, only the has70 flag
  const old = await t.call(`/patients/${me.id}/cover`, { method: 'PUT', token: citizen.token, body: { card: 'pink', size: 2, has70: false, pmjay: 'unknown' } });
  assert.strictEqual(old.status, 200);
  assert.strictEqual(old.data.schemes.find((s) => s.key === 'ntr').status, 'maybe');
  assert.strictEqual(old.data.schemes.find((s) => s.key === 'vay_vandana').status, 'unlikely');
  // over the income limit, and bad input
  const rich = await t.call(`/patients/${me.id}/cover`, { method: 'PUT', token: citizen.token, body: { ...body, income: 900000 } });
  assert.strictEqual(rich.data.schemes.find((s) => s.key === 'ntr').status, 'unlikely');
  assert.strictEqual((await t.call(`/patients/${me.id}/cover`, { method: 'PUT', token: citizen.token, body: { ...body, eldest_age: 200 } })).status, 400);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover`, { method: 'PUT', token: doc.token, body })).status, 403);
});

test('empanelled hospitals: nearest first, filtered by scheme and need, position from phone or village', async () => {
  const base = (await t.call(`/patients/${me.id}/cover/hospitals`, { token: citizen.token })).data;
  assert.ok(['village', 'last_known'].includes(base.origin));
  assert.ok(base.sample === true && base.hospitals.length >= 3);
  assert.deepStrictEqual(base.hospitals.map((h) => h.km), [...base.hospitals.map((h) => h.km)].sort((a, b) => a - b));
  assert.ok(base.hospitals.every((h) => h.schemes.length > 0 && h.specialties.length > 0));
  const gps = (await t.call(`/patients/${me.id}/cover/hospitals?lat=15.83&lng=78.04&scheme=pmjay&need=cardiac`, { token: citizen.token })).data;
  assert.strictEqual(gps.origin, 'gps');
  assert.strictEqual(gps.hospitals[0].name, 'Teaching hospital, Kurnool');
  assert.ok(gps.hospitals[0].matches && gps.hospitals[0].schemes.includes('pmjay'));
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/hospitals?scheme=bogus`, { token: citizen.token })).status, 400);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/hospitals?lat=999&lng=78`, { token: citizen.token })).status, 400);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/hospitals`, { token: admin.token })).status, 403);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/hospitals`)).status, 401);
});

test('claim started from the finder keeps its scheme and warns about hospitals that may not take it', async () => {
  const ok = (await t.call(`/patients/${me.id}/claims`, { method: 'POST', token: citizen.token, body: { hospital: 'Teaching hospital, Kurnool', proc: 'Angiography', estimate: 50000, scheme: 'ntr' } })).data;
  assert.strictEqual(ok.scheme, 'ntr'); assert.strictEqual(ok.scheme_label, 'Dr. NTR Vaidya Seva'); assert.strictEqual(ok.warning, null);
  const unk = (await t.call(`/patients/${me.id}/claims`, { method: 'POST', token: citizen.token, body: { hospital: 'Some Private Hospital', proc: 'Angiography', estimate: 50000, scheme: 'pmjay' } })).data;
  assert.match(unk.warning, /not in our sample list/);
  const none = (await t.call(`/patients/${me.id}/claims`, { method: 'POST', token: citizen.token, body: { hospital: 'Area hospital, Banaganapalle', proc: 'Checkup', estimate: 1000 } })).data;
  assert.strictEqual(none.scheme, null); assert.strictEqual(none.warning, null);
  assert.strictEqual((await t.call(`/patients/${me.id}/claims`, { method: 'POST', token: citizen.token, body: { hospital: 'Area hospital, Banaganapalle', proc: 'Checkup', estimate: 1000, scheme: 'bogus' } })).status, 400);
  const list = (await t.call(`/patients/${me.id}/cover`, { token: citizen.token })).data.claims;
  assert.ok(list.some((c) => c.id === ok.id && c.scheme === 'ntr'));
});

test('family members change the result and get their own notes', async () => {
  t.db.prepare('DELETE FROM family_members WHERE patient_id=?').run(me.id); // the demo seed adds a family; these tests start from an empty list
  await t.call(`/patients/${me.id}/cover`, { method: 'PUT', token: citizen.token, body: { card: 'white', size: 2, income: 120000, eldest_age: 40, pmjay: 'unknown' } });
  const add = await t.call(`/patients/${me.id}/cover/family`, { method: 'POST', token: citizen.token, body: { name: 'Subbamma', relation: 'mother', age: 73, pmjay: 'yes' } });
  assert.strictEqual(add.status, 201);
  const v = add.data;
  assert.strictEqual(v.family.length, 1);
  assert.strictEqual(v.schemes.find((s) => s.key === 'vay_vandana').status, 'likely');   // age comes from the family list
  assert.strictEqual(v.schemes.find((s) => s.key === 'pmjay').status, 'likely');          // one member on the list lifts the family answer
  assert.strictEqual(v.family[0].notes.find((n) => n.scheme === 'vay_vandana').status, 'likely');
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/family`, { method: 'POST', token: citizen.token, body: { name: 'X', relation: 'mother', age: 73 } })).status, 400);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/family`, { method: 'POST', token: doc.token, body: { name: 'Someone', relation: 'son', age: 5 } })).status, 403);
  const del = await t.call(`/patients/${me.id}/cover/family/${v.family[0].id}`, { method: 'DELETE', token: citizen.token });
  assert.strictEqual(del.data.family.length, 0);
  assert.strictEqual(del.data.schemes.find((s) => s.key === 'vay_vandana').status, 'unlikely');
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/family/99999`, { method: 'DELETE', token: citizen.token })).status, 404);
});

test('document checklist keeps its ticks and rejects unknown documents', async () => {
  const a = (await t.call(`/patients/${me.id}/cover/docs`, { method: 'PUT', token: citizen.token, body: { doc: 'aadhaar', have: true } })).data;
  assert.strictEqual(a.checklist.items.find((i) => i.key === 'aadhaar').have, true);
  assert.ok(a.checklist.ready >= 1 && a.checklist.total >= 1);
  const b = (await t.call(`/patients/${me.id}/cover/docs`, { method: 'PUT', token: citizen.token, body: { doc: 'aadhaar', have: false } })).data;
  assert.strictEqual(b.checklist.items.find((i) => i.key === 'aadhaar').have, false);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/docs`, { method: 'PUT', token: citizen.token, body: { doc: 'passport', have: true } })).status, 400);
});

test('scheme applications move one step at a time and one open application per scheme and person', async () => {
  const s = await t.call(`/patients/${me.id}/cover/applications`, { method: 'POST', token: citizen.token, body: { scheme: 'vay_vandana', member: 'Subbamma' } });
  assert.strictEqual(s.status, 201);
  const app = s.data.applications[0];
  assert.strictEqual(app.status, 'Started');
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/applications`, { method: 'POST', token: citizen.token, body: { scheme: 'vay_vandana', member: 'Subbamma' } })).status, 409);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/applications`, { method: 'POST', token: citizen.token, body: { scheme: 'ntr' } })).status, 201);
  let last;
  for (let i = 0; i < 3; i++) last = (await t.call(`/patients/${me.id}/cover/applications/${app.id}/advance`, { method: 'POST', token: citizen.token })).data;
  assert.strictEqual(last.applications.find((x) => x.id === app.id).status, 'Card issued');
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/applications/${app.id}/advance`, { method: 'POST', token: citizen.token })).status, 409);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/applications`, { method: 'POST', token: citizen.token, body: { scheme: 'vay_vandana', member: 'Subbamma' } })).status, 201); // closed one no longer blocks
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/applications/${app.id}/advance`, { method: 'POST', token: doc.token })).status, 403);
  assert.strictEqual((await t.call(`/patients/${me.id}/cover/applications`, { method: 'POST', token: citizen.token, body: { scheme: 'bogus' } })).status, 400);
  const recs = (await t.call(`/patients/${me.id}/records`, { token: citizen.token })).data;
  assert.ok(recs.some((r) => r.title === 'Scheme card issued'));
});
