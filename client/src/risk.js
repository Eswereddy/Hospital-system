// GENERATED from server/services/risk.js by scripts/sync-risk.js. Do not edit.
/**
 * Transparent, rule-based cardiometabolic risk screening.
 * - Diabetes: Indian Diabetes Risk Score (IDRS, Madras Diabetes Research Foundation): age, waist, activity, family history.
 * - Blood pressure: 140/90 hypertension range, 180/120 crisis range.
 * - Glucose: fasting >=126 or random >=200 mg/dL diabetes range; fasting 100-125 / random 140-199 raised.
 * - BMI: Indian consensus cut-offs (overweight >=23, obese >=25).
 * This is a screening aid. It never diagnoses. A doctor reviews every high or urgent result.
 */
const LV = ['normal', 'moderate', 'high', 'urgent'];
const LABEL = { normal: 'Low risk', moderate: 'Moderate risk', high: 'High risk', urgent: 'Urgent' };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lvMax = (a) => LV[Math.max(...a.map((x) => LV.indexOf(x)))];
const rank = (l) => LV.indexOf(l);

function scoreRisk(i) {
  const bmi = i.ht > 0 && i.wt > 0 ? i.wt / Math.pow(i.ht / 100, 2) : null;
  let idrs = i.age >= 50 ? 30 : i.age >= 35 ? 20 : 0;
  const waist = i.waist || 0;
  idrs += i.sex === 'F' ? (waist >= 90 ? 20 : waist >= 80 ? 10 : 0) : (waist >= 100 ? 20 : waist >= 90 ? 10 : 0);
  idrs += { active: 0, some: 20, none: 30 }[i.act] ?? 0;
  idrs += { none: 0, one: 10, both: 20 }[i.fam] ?? 0;
  const dLv = idrs >= 60 ? 'high' : idrs >= 30 ? 'moderate' : 'normal';

  let bpLv = 'normal', bpPts = 0;
  if (i.sys > 0 && i.dia > 0) {
    bpLv = i.sys >= 180 || i.dia >= 120 ? 'urgent' : i.sys >= 140 || i.dia >= 90 ? 'high' : i.sys >= 130 || i.dia >= 85 ? 'moderate' : 'normal';
    bpPts = clamp(Math.max(i.sys - 110, (i.dia - 70) * 1.6) * 1.4, 0, 100);
  }
  let gLv = 'normal', gPts = 0;
  if (i.glu > 0) {
    if (i.gtype === 'fasting') { gLv = i.glu >= 126 ? 'high' : i.glu >= 100 ? 'moderate' : 'normal'; gPts = clamp((i.glu - 80) * 1.2, 0, 100); }
    else { gLv = i.glu >= 300 ? 'urgent' : i.glu >= 200 ? 'high' : i.glu >= 140 ? 'moderate' : 'normal'; gPts = clamp((i.glu - 100) * 0.5, 0, 100); }
  }
  const sym = i.sym || {};
  const urgentSym = !!(sym.chest || sym.breath || sym.stroke);
  const otherSym = !!(sym.thirst || sym.vision);
  const bmiLv = bmi && bmi >= 25 ? 'moderate' : 'normal';

  let level = lvMax([dLv, bpLv, gLv, ...(urgentSym ? ['urgent'] : [])]);
  const moderates = [dLv, bpLv, gLv, bmiLv, i.tob ? 'moderate' : 'normal'].filter((x) => x === 'moderate').length;
  if (level === 'moderate' && moderates >= 3) level = 'high';
  if (level === 'normal' && otherSym) level = 'moderate';
  const points = clamp(Math.round(Math.max(idrs, bpPts, gPts, urgentSym ? 95 : 0, level === 'high' ? 65 : 0)), 3, 99);
  const due = { urgent: 0, high: 90, moderate: 180, normal: 365 }[level];
  return { bmi: bmi ? Math.round(bmi * 10) / 10 : null, idrs, dLv, bpLv, gLv, bmiLv, urgentSym, otherSym, tob: !!i.tob, level, points, due };
}

/** Plain list of reasons, each with its own level. Used by the UI and as the AI's grounding data. */
function reasons(input, res) {
  const out = [];
  if (res.urgentSym) out.push({ level: 'urgent', text: 'Warning symptoms reported (chest pain, breathlessness or stroke signs). Get emergency care now.' });
  if (input.sys > 0) out.push({ level: res.bpLv, text: `Blood pressure ${input.sys}/${input.dia} mmHg. ${{ urgent: 'Very high, needs same-day care.', high: 'In the high range (140/90 or above).', moderate: 'Slightly raised (130/85 or above).', normal: 'In a healthy range.' }[res.bpLv]}` });
  if (input.glu > 0) out.push({ level: res.gLv, text: `Blood sugar ${input.glu} mg/dL (${input.gtype}). ${{ urgent: 'Very high, needs same-day care.', high: 'In the diabetes range.', moderate: 'Above normal (pre-diabetes range).', normal: 'In a healthy range.' }[res.gLv]}` });
  out.push({ level: res.dLv, text: `Diabetes risk score ${res.idrs} out of 100 (age, waist, activity, family history).` });
  if (res.bmi) out.push({ level: res.bmiLv, text: `BMI ${res.bmi}. ${res.bmi >= 25 ? 'Obese range for Indian adults (25 or above).' : res.bmi >= 23 ? 'Overweight range for Indian adults (23 or above).' : 'Healthy range.'}` });
  if (res.tob) out.push({ level: 'moderate', text: 'Tobacco use raises heart, lung and mouth cancer risk.' });
  if (res.otherSym) out.push({ level: 'moderate', text: 'Thirst, frequent urination or blurred vision can be signs of high sugar. Get a blood sugar test.' });
  return out;
}

const ACTIONS = {
  urgent: ['Call 108 or go to the nearest hospital now.', 'Do not wait for an appointment. Ask someone to stay with you.'],
  high: ['Book a teleconsult within 7 days.', 'Repeat the BP and sugar check in 1 week.', 'Cut salt, avoid tobacco, walk 30 minutes a day.'],
  moderate: ['Follow the lifestyle advice and recheck in 6 months.', 'Your village health volunteer will follow up.'],
  normal: ['Keep active and eat a balanced diet.', 'Recheck once a year.']
};

export { LV, LABEL, scoreRisk, reasons, ACTIONS, rank, clamp };
