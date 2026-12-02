'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { scoreRisk } = require('../services/risk');
const base = { age: 40, sex: 'M', ht: 170, wt: 65, waist: 80, sys: 118, dia: 76, glu: 90, gtype: 'fasting', act: 'active', fam: 'none', tob: false, sym: {} };

test('normal values give low risk', () => assert.strictEqual(scoreRisk(base).level, 'normal'));
test('BP 140/90 is high', () => assert.strictEqual(scoreRisk({ ...base, sys: 142, dia: 88 }).level, 'high'));
test('BP 185/125 is urgent', () => assert.strictEqual(scoreRisk({ ...base, sys: 185, dia: 125 }).level, 'urgent'));
test('chest pain symptom is urgent whatever the numbers', () => assert.strictEqual(scoreRisk({ ...base, sym: { chest: true } }).level, 'urgent'));
test('fasting glucose 130 is high, random 150 is not diabetic range', () => {
  assert.strictEqual(scoreRisk({ ...base, glu: 130 }).level, 'high');
  assert.notStrictEqual(scoreRisk({ ...base, glu: 150, gtype: 'random' }).level, 'high');
});
test('IDRS adds up age, waist, inactivity, family history', () => {
  const r = scoreRisk({ ...base, age: 55, waist: 105, act: 'none', fam: 'both' });
  assert.strictEqual(r.idrs, 30 + 20 + 30 + 20);
});
test('BMI uses Indian cut-offs', () => assert.strictEqual(scoreRisk({ ...base, ht: 170, wt: 75 }).bmiLv, 'moderate'));
