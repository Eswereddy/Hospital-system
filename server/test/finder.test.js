'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { findSchemes } = require('../services/finder');
const { rankHospitals, VILLAGES, HOSPITAL_META } = require('../services/geo');
const { claimWarning } = require('../services/cover');

const get = (r, key) => r.schemes.find((s) => s.key === key);

test('finder: white card within income limit is likely for Dr. NTR Vaidya Seva', () => {
  const r = findSchemes({ card: 'white', income: 180000, size: 4, eldest_age: 52, pmjay: 'unknown' });
  assert.strictEqual(get(r, 'ntr').status, 'likely');
  assert.strictEqual(r.best, 'ntr');
  assert.strictEqual(r.schemes[0].key, 'ntr');
});
test('finder: income above ₹5 lakh rules out Vaidya Seva even with a white card', () => {
  const s = get(findSchemes({ card: 'white', income: 650000, size: 3, pmjay: 'no' }), 'ntr');
  assert.strictEqual(s.status, 'unlikely');
  assert.match(s.reasons[0].en, /above the ₹5 lakh/);
});
test('finder: no white card is "maybe", not a refusal, unless income is over the limit', () => {
  assert.strictEqual(get(findSchemes({ card: 'pink', income: 300000, size: 2 }), 'ntr').status, 'maybe');
  assert.strictEqual(get(findSchemes({ card: 'none', income: null, size: 2 }), 'ntr').status, 'maybe');
  assert.strictEqual(get(findSchemes({ card: 'none', income: 700000, size: 2 }), 'ntr').status, 'unlikely');
});
test('finder: PM-JAY follows the list answer, never income', () => {
  assert.strictEqual(get(findSchemes({ card: 'white', income: 100000, pmjay: 'yes' }), 'pmjay').status, 'likely');
  assert.strictEqual(get(findSchemes({ card: 'white', income: 100000, pmjay: 'no' }), 'pmjay').status, 'unlikely');
  assert.strictEqual(get(findSchemes({ card: 'white', income: 100000, pmjay: 'unknown' }), 'pmjay').status, 'maybe');
  assert.strictEqual(get(findSchemes({ card: 'none', income: 9000000, pmjay: 'yes' }), 'pmjay').status, 'likely');
});
test('finder: Vay Vandana needs age 70 or more and has no income limit', () => {
  assert.strictEqual(get(findSchemes({ card: 'none', income: 9000000, eldest_age: 70 }), 'vay_vandana').status, 'likely');
  assert.strictEqual(get(findSchemes({ card: 'white', eldest_age: 69 }), 'vay_vandana').status, 'unlikely');
  assert.strictEqual(get(findSchemes({ card: 'white', eldest_age: null, has70: true }), 'vay_vandana').status, 'likely');
  assert.strictEqual(get(findSchemes({ card: 'white', eldest_age: 30 }), 'vay_vandana').status, 'unlikely');
});
test('finder: CGHS holder is warned that the choice is one-time', () => {
  const s = get(findSchemes({ eldest_age: 74, staff: 'cghs' }), 'vay_vandana');
  assert.ok(s.reasons.some((x) => /choose one scheme/.test(x.en)));
});
test('finder: every result has English and Telugu text, the proposed pilot is last, and unlikely ones sort after likely', () => {
  const r = findSchemes({ card: 'white', income: 100000, size: 5, eldest_age: 72, pmjay: 'yes' });
  assert.strictEqual(r.schemes[r.schemes.length - 1].key, 'pilot');
  for (const s of r.schemes) {
    assert.ok(s.name.en && s.name.te && s.cover.en && s.cover.te);
    for (const x of [...s.reasons, ...s.steps, ...s.docs]) assert.ok(x.en && x.te);
  }
  const order = r.schemes.filter((s) => !s.proposed).map((s) => ({ likely: 0, maybe: 1, unlikely: 2 }[s.status]));
  assert.deepStrictEqual(order, [...order].sort((a, b) => a - b));
});
test('finder: nothing is promised as certain', () => {
  const r = findSchemes({ card: 'white', income: 100000, size: 5, eldest_age: 72, pmjay: 'yes' });
  assert.ok(r.schemes.every((s) => ['likely', 'maybe', 'unlikely'].includes(s.status)));
});

const rows = Object.entries(HOSPITAL_META).map(([name, m], i) => ({ id: i + 1, name, kind: 'x', lat: { 'District hospital, Nandyal': 15.48, 'Area hospital, Banaganapalle': 15.319, 'CHC, Koilkuntla': 15.233, 'Teaching hospital, Kurnool': 15.8281 }[name], lng: { 'District hospital, Nandyal': 78.487, 'Area hospital, Banaganapalle': 78.23, 'CHC, Koilkuntla': 78.317, 'Teaching hospital, Kurnool': 78.0373 }[name], schemes: JSON.stringify(m.schemes), specialties: JSON.stringify(m.specialties) }));

test('hospitals: nearest first from the village centre', () => {
  const [la, lo] = VILLAGES.Banaganapalle;
  const r = rankHospitals(rows, la, lo);
  assert.strictEqual(r[0].name, 'Area hospital, Banaganapalle');
  assert.ok(r[0].km < 2);
  assert.deepStrictEqual(r.map((h) => h.km), [...r.map((h) => h.km)].sort((a, b) => a - b));
});
test('hospitals: a needed specialty comes before nearer hospitals that lack it', () => {
  const [la, lo] = VILLAGES.Koilkuntla;
  const r = rankHospitals(rows, la, lo, { need: 'cancer' });
  assert.strictEqual(r[0].name, 'Teaching hospital, Kurnool');
  assert.strictEqual(r[0].matches, true);
  assert.ok(r.slice(1).every((h) => !h.matches));
});
test('hospitals: scheme filter drops hospitals that do not take it; Vay Vandana uses the PM-JAY network', () => {
  const only = rows.map((h) => (h.name === 'CHC, Koilkuntla' ? { ...h, schemes: '["ntr"]' } : h));
  assert.ok(!rankHospitals(only, 15.23, 78.31, { scheme: 'pmjay' }).some((h) => h.name === 'CHC, Koilkuntla'));
  assert.ok(rankHospitals(only, 15.23, 78.31, { scheme: 'ntr' }).some((h) => h.name === 'CHC, Koilkuntla'));
  assert.ok(!rankHospitals(only, 15.23, 78.31, { scheme: 'vay_vandana' }).some((h) => h.name === 'CHC, Koilkuntla'));
});
test('hospitals: bad or missing schemes data is treated as "takes nothing", not a crash', () => {
  const r = rankHospitals([{ id: 1, name: 'X', kind: 'k', lat: 15, lng: 78, schemes: null, specialties: 'oops' }], 15, 78, { scheme: 'ntr' });
  assert.deepStrictEqual(r, []);
  assert.strictEqual(rankHospitals([{ id: 1, name: 'X', kind: 'k', lat: 15, lng: 78, schemes: null, specialties: 'oops' }], 15, 78).length, 1);
});

test('claim warning: unknown hospital or a hospital outside the scheme gets a warning; matching one does not', () => {
  assert.strictEqual(claimWarning(rows, 'Area hospital, Banaganapalle', 'ntr'), null);
  assert.strictEqual(claimWarning(rows, 'area hospital, banaganapalle ', 'pmjay'), null);
  assert.match(claimWarning(rows, 'Some Private Hospital', 'ntr'), /not in our sample list/);
  assert.match(claimWarning(rows.map((h) => ({ ...h, schemes: '["ntr"]' })), 'CHC, Koilkuntla', 'pmjay'), /not listed as taking/);
  assert.strictEqual(claimWarning(rows, 'Anything', undefined), null);
  assert.strictEqual(claimWarning(rows, 'Anything', 'other'), null);
});

const { memberView } = require('../services/finder');
const { buildChecklist, COVERAGE, DOCS, APP_STEPS } = require('../services/coverage');

test('family: a member aged 70+ gets a Vay Vandana note, a 66 year old is told to wait, others get the family notes', () => {
  const fam = findSchemes({ card: 'white', income: 100000, size: 3, eldest_age: 74, pmjay: 'unknown' });
  const old = memberView({ id: 1, name: 'Appa', relation: 'father', age: 74, pmjay: 'yes' }, fam);
  assert.strictEqual(old.notes.find((n) => n.scheme === 'vay_vandana').status, 'likely');
  assert.strictEqual(old.notes.find((n) => n.scheme === 'pmjay').status, 'likely');
  assert.strictEqual(old.notes.find((n) => n.scheme === 'ntr').status, 'likely');
  const near = memberView({ id: 2, name: 'Amma', relation: 'mother', age: 66, pmjay: 'no' }, fam);
  assert.strictEqual(near.notes.find((n) => n.scheme === 'vay_vandana').status, 'unlikely');
  assert.strictEqual(near.notes.find((n) => n.scheme === 'pmjay').status, 'unlikely');
  const kid = memberView({ id: 3, name: 'Chinni', relation: 'son', age: 6, pmjay: 'unknown' }, fam);
  assert.ok(!kid.notes.some((n) => n.scheme === 'vay_vandana'));
  assert.strictEqual(kid.notes.find((n) => n.scheme === 'pmjay').status, 'maybe');
  for (const n of [...old.notes, ...near.notes, ...kid.notes]) assert.ok(n.text.en && n.text.te);
});

test('checklist: required documents follow the schemes that apply', () => {
  const white = findSchemes({ card: 'white', income: 100000, size: 4, eldest_age: 40, pmjay: 'unknown' });
  const cl = buildChecklist(white.schemes, { card: 'white' }, { aadhaar: true });
  const req = (k) => cl.items.find((i) => i.key === k).required;
  assert.ok(req('aadhaar') && req('ration') && req('ekyc') && req('photo'));
  assert.ok(!req('income') && !req('age_proof'));
  assert.strictEqual(cl.ready, 1);
  assert.strictEqual(cl.total, cl.items.filter((i) => i.required).length);
  assert.ok(cl.items.slice(0, cl.total).every((i) => i.required), 'required items come first');
  const senior = findSchemes({ card: 'none', income: null, size: 2, eldest_age: 75, pmjay: 'no' });
  const c2 = buildChecklist(senior.schemes, { card: 'none' }, {});
  const r2 = (k) => c2.items.find((i) => i.key === k).required;
  assert.ok(r2('income') && r2('age_proof') && r2('ekyc') && !r2('ration'));
  const none = buildChecklist([], null, {});
  assert.deepStrictEqual(none.items.filter((i) => i.required).map((i) => i.key), ['aadhaar']);
});

test('coverage and checklist text is bilingual and treatment keys match hospital specialties', () => {
  const { HOSPITAL_META } = require('../services/geo');
  const used = new Set(Object.values(HOSPITAL_META).flatMap((m) => m.specialties));
  assert.deepStrictEqual(new Set(COVERAGE.treatments.map((x) => x.key)), used);
  for (const x of [...COVERAGE.general, ...COVERAGE.treatments.flatMap((t) => [t.name, t.note]), ...DOCS.flatMap((d) => [d.label, d.why])]) assert.ok(x.en && x.te);
  assert.strictEqual(APP_STEPS.length, 4);
});
