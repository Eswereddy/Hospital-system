'use strict';
const { generate, AIUnavailable } = require('./provider');

const fallback = (t) => {
  const bad = t.flags.filter((f) => f.level === 'high').map((f) => f.text);
  const good = t.flags.filter((f) => f.level === 'good').map((f) => f.text);
  const last = t.vitals[t.vitals.length - 1];
  const head = last ? `Latest check: BP ${last.sys}/${last.dia}${last.glu ? `, sugar ${last.glu} mg/dL` : ''}.` : 'No screening on file.';
  return [head, ...(bad.length ? ['Concerns: ' + bad.join(' ')] : ['No rule-based concerns.']), ...(good.length ? ['Improving: ' + good.join(' ')] : [])].join(' ');
};

/** One short paragraph for the clinician, written only from the computed facts and flags. */
async function summarize(t) {
  const facts = { age: t.patient.age, sex: t.patient.sex, vitals: t.vitals.slice(-8).map((v) => ({ date: new Date(v.at).toISOString().slice(0, 10), bp: `${v.sys}/${v.dia}`, sugar: v.glu, type: v.gtype })), labs: Object.values(t.labs).map((l) => ({ test: l.label, unit: l.unit, values: l.points.slice(-4).map((p) => p.value) })), medicines: t.meds.map((m) => ({ name: m.name, adherencePct: m.adherence })), flags: t.flags.map((f) => f.text) };
  try {
    const r = await generate({ kind: 'timeline', maxTokens: 350, system: 'You help a doctor prepare for a consult. Write one short paragraph (under 110 words) summarising the trends in the data, then one line starting "Consider asking:" with up to 2 questions. Use only the given facts. Do not diagnose, do not suggest drugs or doses, do not invent numbers.', messages: [{ role: 'user', content: JSON.stringify(facts) }] });
    return { text: r.text.trim(), source: 'ai', provider: r.provider };
  } catch (e) {
    if (!(e instanceof AIUnavailable)) throw e;
    return { text: fallback(t), source: 'rules', provider: null };
  }
}
module.exports = { summarize, fallback };
