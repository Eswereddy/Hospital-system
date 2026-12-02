'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { scoreRisk } = require('../services/risk');
const fam = require('../services/family');

const DAY = 864e5, NOW = Date.UTC(2026, 11, 1);
const base = { ht: 165, wt: 70, waist: 94, gtype: 'fasting', act: 'some', fam: 'none', tob: false, sym: {} };
const chk = (ago, o, age = 60, sex = 'M', review = null) => { const input = { ...base, ...o }; const result = scoreRisk({ age, sex, ...input }); return { at: NOW - ago * DAY, level: result.level, input, result, review }; };

test('repeated high BP and sugar are flagged, a single high reading is not', () => {
  const rep = fam.analyseChecks([chk(60, { sys: 150, dia: 95, glu: 135 }), chk(30, { sys: 152, dia: 96, glu: 140 }), chk(2, { sys: 120, dia: 80, glu: 90 })]);
  assert.ok(rep.some((f) => f.code === 'repeat_bp'));
  assert.ok(rep.some((f) => f.code === 'repeat_sugar'));
  const one = fam.analyseChecks([chk(60, { sys: 120, dia: 80, glu: 90 }), chk(2, { sys: 150, dia: 95, glu: 140 })]);
  assert.equal(one.length, 0);
});

test('rising BP across three checks is flagged', () => {
  const f = fam.analyseChecks([chk(60, { sys: 128, dia: 80 }), chk(30, { sys: 134, dia: 82 }), chk(2, { sys: 140, dia: 84 })]);
  assert.ok(f.some((x) => x.code === 'rising_bp'));
});

test('every flag needs a doctor and nothing is worded as a diagnosis', () => {
  const f = fam.analyseChecks([chk(60, { sys: 150, dia: 95, glu: 135 }), chk(2, { sys: 152, dia: 96, glu: 140 })]);
  assert.ok(f.length && f.every((x) => x.needs_doctor));
  assert.ok(f.every((x) => !/diabet(es|ic)\b|hypertension|diagnos/i.test(x.text)));
});

test('missed checkup: never, overdue, due soon, ok, child', () => {
  assert.equal(fam.checkupStatus(40, null, NOW).status, 'never');
  assert.equal(fam.checkupStatus(10, null, NOW).status, 'not_applicable');
  assert.equal(fam.checkupStatus(25, chk(400, { sys: 118, dia: 76, act: 'active', waist: 80 }, 25), NOW).status, 'overdue');
  assert.equal(fam.checkupStatus(25, chk(360, { sys: 118, dia: 76, act: 'active', waist: 80 }, 25), NOW).status, 'due_soon');
  assert.equal(fam.checkupStatus(25, chk(10, { sys: 118, dia: 76, act: 'active', waist: 80 }, 25), NOW).status, 'ok');
  assert.equal(fam.checkupStatus(60, chk(30, { sys: 150, dia: 95 }, 60), NOW).status, 'ok'); // a high result is rechecked in 90 days
  assert.equal(fam.checkupStatus(60, chk(100, { sys: 150, dia: 95 }, 60), NOW).status, 'overdue');
});

test('preventive suggestions follow age, sex and findings', () => {
  const v = fam.memberView({ key: 'm1', member_id: 1, name: 'A', relation: 'spouse', age: 48, sex: 'F' }, [], NOW);
  assert.equal(v.checkup.status, 'never');
  assert.ok(v.recommendations.some((r) => /breast and cervical/.test(r.text)));
  const kid = fam.memberView({ key: 'm2', member_id: 2, name: 'K', relation: 'daughter', age: 12, sex: 'F' }, [], NOW);
  assert.ok(kid.recommendations.every((r) => !/blood pressure/i.test(r.text)));
  const dad = fam.memberView({ key: 'm3', member_id: 3, name: 'D', relation: 'father', age: 74, sex: 'M' }, [chk(60, { sys: 150, dia: 95, glu: 135 }, 74), chk(2, { sys: 152, dia: 96, glu: 140 }, 74)], NOW);
  assert.ok(dad.recommendations.some((r) => /teleconsult/i.test(r.text)));
  assert.ok(dad.recommendations.some((r) => /eye, foot and kidney/i.test(r.text)));
});

test('a result is only "validated" after a doctor review', () => {
  const c = chk(2, { sys: 150, dia: 95 }, 60);
  assert.equal(fam.memberView({ key: 'x', member_id: 1, name: 'A', relation: 'father', age: 60, sex: 'M' }, [c], NOW).validated, false);
  const reviewed = { ...c, review: { by: 'Dr. Rao', decision: 'confirm', note: '', at: NOW } };
  const v = fam.memberView({ key: 'x', member_id: 1, name: 'A', relation: 'father', age: 60, sex: 'M' }, [reviewed], NOW);
  assert.equal(v.validated, true);
  assert.match(v.status_note, /Reviewed by Dr\. Rao/);
  assert.match(fam.memberView({ key: 'x', member_id: 1, name: 'A', relation: 'father', age: 60, sex: 'M' }, [c], NOW).status_note, /Not yet reviewed by a doctor/);
});

test('family summary counts levels, lists who needs attention and spots clusters', () => {
  const mk = (key, name, relation, age, sex, checks) => fam.memberView({ key, member_id: 1, name, relation, age, sex }, checks, NOW);
  const members = [
    mk('self', 'Head', 'self', 52, 'M', [chk(10, { sys: 138, dia: 86, glu: 112 }, 52)]),
    mk('m1', 'Dad', 'father', 74, 'M', [chk(40, { sys: 150, dia: 95, glu: 135 }, 74), chk(2, { sys: 156, dia: 97, glu: 140 }, 74)]),
    mk('m2', 'Mum', 'mother', 70, 'F', [chk(5, { sys: 148, dia: 92, glu: 130 }, 70, 'F')]),
    mk('m3', 'Son', 'son', 22, 'M', []),
    mk('m4', 'Kid', 'daughter', 9, 'F', [])
  ];
  const s = fam.summarize(members);
  assert.equal(s.total, 5); assert.equal(s.checked, 3);
  assert.ok(s.attention.some((a) => a.name === 'Dad'));
  assert.ok(s.overdue.includes('Son') && !s.overdue.includes('Kid'));
  assert.ok(s.notes.some((n) => /high BP/.test(n)));
  assert.ok(s.notes.some((n) => /Family history/.test(n)));
  assert.match(s.disclaimer, /not a medical diagnosis/);
});

test('AI summary never states a diagnosis (fallback is used instead)', async () => {
  process.env.NODE_ENV = 'test';
  const ai = require('../ai/features');
  const family = { summary: { total: 2, checked: 1, counts: {}, notes: [], overdue: ['Son'], attention: [{ name: 'Dad', reasons: [] }] }, members: [] };
  const en = ai.familyFallback(family, 'en'), te = ai.familyFallback(family, 'te');
  assert.match(en, /not a diagnosis/); assert.match(te, /రోగ నిర్ధారణ కాదు/);
  assert.doesNotMatch(en, /has diabetes|is diabetic/i);
});

test('API: family health view, member check, doctor review', async (t) => {
  let boot; try { require('better-sqlite3'); ({ boot } = require('./helpers')); } catch { t.skip('dependencies not installed'); return; }
  const h = await boot();
  try {
    const cit = await h.login('9000000001');
    const pid = h.db.prepare("SELECT id FROM patients WHERE user_id=(SELECT id FROM users WHERE phone='9000000001')").get().id;
    const v = await h.call(`/patients/${pid}/family/health`, { token: cit.token });
    assert.equal(v.status, 200);
    assert.ok(v.data.members.length >= 4);
    const dad = v.data.members.find((m) => m.relation === 'father');
    assert.ok(dad.flags.some((f) => f.code === 'repeat_bp') && dad.validated === false);
    const son = v.data.members.find((m) => m.relation === 'son');
    assert.equal(son.checkup.status, 'never');
    const post = await h.call(`/patients/${pid}/family/${son.member_id}/checks`, { method: 'POST', token: cit.token, body: { sys: 172, dia: 104, glu: 230, gtype: 'random' } });
    assert.equal(post.status, 201); assert.equal(post.data.validated, false);
    const kid = v.data.members.find((m) => m.relation === 'daughter');
    assert.equal((await h.call(`/patients/${pid}/family/${kid.member_id}/checks`, { method: 'POST', token: cit.token, body: { sys: 110, dia: 70 } })).status, 400);
    const doc = await h.login(h.db.prepare("SELECT phone FROM users WHERE role='doctor' LIMIT 1").get().phone);
    const q = await h.call('/member-review-queue', { token: doc.token });
    assert.ok(q.data.some((x) => x.id === post.data.id));
    assert.equal((await h.call(`/member-checks/${post.data.id}/review`, { method: 'POST', token: doc.token, body: { decision: 'refer', note: 'Please book a consult' } })).status, 200);
    const after = await h.call(`/patients/${pid}/family/health`, { token: cit.token });
    assert.equal(after.data.members.find((m) => m.member_id === son.member_id).validated, true);
    const ex = await h.call(`/patients/${pid}/family/explain`, { method: 'POST', token: cit.token, body: { lang: 'te' } });
    assert.equal(ex.status, 200); assert.ok(ex.data.text.length > 20);
  } finally { await h.close(); }
});
