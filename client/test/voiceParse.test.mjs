import test from 'node:test';
import assert from 'node:assert';
import { foldNumbers, normalize, parseSpeech, parseAnswer, describe, STEPS } from '../src/voiceParse.js';

test('telugu number words fold into digits and separate numbers stay separate', () => {
  assert.strictEqual(foldNumbers('నూట యాభై'), '150');
  assert.strictEqual(foldNumbers('నూట యాభై పై తొంభై ఐదు'), '150 పై 95');
  assert.strictEqual(foldNumbers('రెండు వందల ఇరవై'), '220');
  assert.strictEqual(foldNumbers('నూట యాభై తొంభై ఐదు'), '150 95'); // BP said with no linking word
  assert.strictEqual(foldNumbers('ఇరవై ఒకటి'), '21');
  assert.strictEqual(foldNumbers('డెబ్బై'), '70');
  assert.strictEqual(foldNumbers('one hundred and fifty'), '150');
  assert.strictEqual(foldNumbers('ఒకటి ఐదు'), '1 5');
  assert.strictEqual(normalize('౧౫౦ / ౯౫'), '150 / 95');
});

test('free speech: digits, telugu', () => {
  const r = parseSpeech('నా బీపీ 150 పై 95 షుగర్ 180 పరగడుపున ఎత్తు 165 బరువు 70 నడుము 94');
  assert.deepStrictEqual(r.fields, { sys: 150, dia: 95, glu: 180, gtype: 'fasting', ht: 165, wt: 70, waist: 94 });
});
test('free speech: number words and units', () => {
  const r = parseSpeech('బీపీ నూట యాభై పై తొంభై ఐదు షుగర్ నూట ఎనభై ఎత్తు ఐదు అడుగుల ఆరు అంగుళాలు బరువు డెబ్బై కిలోలు నడుము ముప్పై ఆరు అంగుళాలు');
  assert.deepStrictEqual([r.fields.sys, r.fields.dia, r.fields.glu, r.fields.ht, r.fields.wt, r.fields.waist], [150, 95, 180, 168, 70, 91]);
});
test('free speech: english, kg without keyword, bp pair without keyword', () => {
  const r = parseSpeech('my blood pressure is 140 over 90, sugar 210 after food, I weigh 82 kg and my height is 5 feet 8 inches');
  assert.deepStrictEqual([r.fields.sys, r.fields.dia, r.fields.glu, r.fields.gtype, r.fields.wt, r.fields.ht], [140, 90, 210, 'random', 82, 173]);
  assert.deepStrictEqual(parseSpeech('150/95 and 70 kg').fields, { sys: 150, dia: 95, wt: 70 });
});
test('the sugar number is not mistaken for the missing second BP number', () => {
  const r = parseSpeech('బీపీ 150 షుగర్ 180');
  assert.strictEqual(r.fields.sys, undefined); assert.strictEqual(r.fields.glu, 180); assert.ok(r.rejected.includes('bp'));
});
test('implausible values are rejected, not guessed', () => {
  const r = parseSpeech('ఎత్తు 20 బరువు 700 షుగర్ 5');
  assert.deepStrictEqual(r.fields, {}); assert.deepStrictEqual(r.rejected.sort(), ['glu', 'ht', 'wt']);
});
test('symptoms, with negation', () => {
  assert.deepStrictEqual(parseSpeech('ఛాతీలో నొప్పి ఉంది, ఊపిరి ఆడటం లేదు').fields.sym, { chest: true }); // breathing is negated
  assert.deepStrictEqual(parseSpeech('ఛాతీలో నొప్పి ఉంది ఊపిరి తీసుకోవడం కష్టంగా ఉంది').fields.sym, { chest: true, breath: true });
  assert.deepStrictEqual(parseSpeech('chest pain but no blurred vision').fields.sym, { chest: true });
  const a = parseSpeech('ఛాతీ నొప్పి లేదు'); assert.strictEqual(a.fields.sym, undefined);
  const b = parseSpeech('I have chest pain and blurred vision'); assert.deepStrictEqual(b.fields.sym, { chest: true, vision: true });
  const c = parseSpeech('no chest pain'); assert.strictEqual(c.fields.sym, undefined);
  assert.deepStrictEqual(parseSpeech('విపరీతమైన దాహం ఉంది').fields.sym, { thirst: true });
});
test('tobacco, activity, parents', () => {
  assert.strictEqual(parseSpeech('నేను బీడీ తాగుతాను').fields.tob, true);
  assert.strictEqual(parseSpeech('పొగాకు వాడను లేదు').fields.tob, false);
  assert.strictEqual(parseSpeech('i do not smoke').fields.tob, false);
  assert.strictEqual(parseSpeech('నేను ఎక్కువగా కూర్చుని ఉంటాను').fields.act, 'none');
  assert.strictEqual(parseSpeech('i do regular exercise').fields.act, 'active');
  assert.strictEqual(parseSpeech('అమ్మ నాన్న ఇద్దరికీ షుగర్ ఉంది').fields.fam, 'both');
  assert.strictEqual(parseSpeech('మా నాన్నకు షుగర్ ఉంది').fields.fam, 'one');
  assert.strictEqual(parseSpeech('father has diabetes').fields.fam, 'one');
  assert.strictEqual(parseSpeech('షుగర్ 120').fields.fam, undefined); // own sugar is not family history
});
test('guided answers: numbers, yes/no, skip, and unclear answers are asked again', () => {
  assert.deepStrictEqual(parseAnswer('bp', 'నూట నలభై తొంభై').fields, { sys: 140, dia: 90 });
  assert.deepStrictEqual(parseAnswer('bp', '130 by 85').fields, { sys: 130, dia: 85 });
  assert.strictEqual(parseAnswer('bp', 'తెలియదు').skipped, true);
  assert.deepStrictEqual(parseAnswer('glu', 'నూట అరవై పరగడుపున').fields, { glu: 160, gtype: 'fasting' });
  assert.deepStrictEqual(parseAnswer('ht', 'ఐదు అడుగుల నాలుగు అంగుళాలు').fields, { ht: 163 });
  assert.deepStrictEqual(parseAnswer('ht', '165').fields, { ht: 165 });
  assert.deepStrictEqual(parseAnswer('waist', '34 inches').fields, { waist: 86 });
  assert.deepStrictEqual(parseAnswer('chest', 'అవును ఉంది').fields, { sym: { chest: true } });
  assert.deepStrictEqual(parseAnswer('breath', 'లేదు').fields, { sym: { breath: false } });
  assert.strictEqual(parseAnswer('chest', 'ఉంది కానీ లేదు').ok, false); // contradictory: never guess about a symptom
  assert.strictEqual(parseAnswer('chest', 'hmm').ok, false);
  assert.deepStrictEqual(parseAnswer('tob', 'no').fields, { tob: false });
  assert.deepStrictEqual(parseAnswer('act', 'కొంచెం నడుస్తాను').fields, { act: 'some' });
  assert.deepStrictEqual(parseAnswer('fam', 'ఇద్దరికీ').fields, { fam: 'both' });
  assert.strictEqual(parseAnswer('wt', 'abc').ok, false);
  assert.ok(STEPS.every((s) => s.en && s.te));
});
test('describe lists what was understood in either language', () => {
  const f = { sys: 150, dia: 95, glu: 180, gtype: 'fasting', sym: { chest: true } };
  assert.deepStrictEqual(describe(f, 'en').map((x) => `${x.label}: ${x.value}`), ['Blood pressure: 150/95', 'Sugar: 180 (fasting)', 'Chest pain: yes']);
  assert.strictEqual(describe(f, 'te')[0].label, 'బీపీ');
});
