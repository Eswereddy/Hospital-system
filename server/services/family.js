'use strict';
/**
 * Family health overview: history per member, repeated abnormal readings, missed checkups,
 * preventive checkup suggestions and a family-level summary.
 *
 * Safety rule: everything here is a SCREENING FLAG built from simple, visible rules.
 * Nothing is ever worded as a diagnosis. A flag counts as "validated" only after a doctor has
 * reviewed the underlying check (member_checks.review / screenings.review). Until then the UI
 * must show it as "not yet reviewed by a doctor".
 */
const parse = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };
const { LABEL, rank } = require('./risk');

const DAY = 864e5;
const DISCLAIMER = 'These are screening flags from simple rules, not a medical diagnosis. Only a doctor can confirm any condition. Please show these readings to a doctor.';

const bpHigh = (i) => i.sys >= 140 || i.dia >= 90;
const sugarHigh = (i) => i.glu > 0 && (i.gtype === 'fasting' ? i.glu >= 126 : i.glu >= 200);

/** checks: [{at, level, input, result, review}] in any order. */
function analyseChecks(checks) {
  const asc = [...checks].sort((a, b) => a.at - b.at);
  const flags = [];
  const bpRows = asc.filter((c) => c.input && c.input.sys > 0).slice(-3);
  const bpBad = bpRows.filter((c) => bpHigh(c.input)).length;
  if (bpRows.length >= 2 && bpBad >= 2) flags.push({ code: 'repeat_bp', level: 'high', text: `Blood pressure was in the high range (140/90 or above) in ${bpBad} of the last ${bpRows.length} checks.` });
  if (bpRows.length >= 3 && bpRows.every((c, i) => i === 0 || c.input.sys > bpRows[i - 1].input.sys) && bpRows[2].input.sys - bpRows[0].input.sys >= 10) {
    flags.push({ code: 'rising_bp', level: 'moderate', text: `Top BP number has gone up in each of the last 3 checks (${bpRows.map((c) => c.input.sys).join(' → ')}).` });
  }
  const gRows = asc.filter((c) => c.input && c.input.glu > 0).slice(-3);
  const gBad = gRows.filter((c) => sugarHigh(c.input)).length;
  if (gRows.length >= 2 && gBad >= 2) flags.push({ code: 'repeat_sugar', level: 'high', text: `Blood sugar was in the high range in ${gBad} of the last ${gRows.length} checks.` });
  if (gRows.length >= 3 && gRows.every((c, i) => i === 0 || c.input.glu > gRows[i - 1].input.glu) && gRows[2].input.glu - gRows[0].input.glu >= 20) {
    flags.push({ code: 'rising_sugar', level: 'moderate', text: `Blood sugar has gone up in each of the last 3 checks (${gRows.map((c) => c.input.glu).join(' → ')}).` });
  }
  const last = asc[asc.length - 1];
  if (last && last.result && last.result.urgentSym) flags.push({ code: 'warning_symptoms', level: 'urgent', text: 'The latest check recorded warning symptoms (chest pain, breathlessness or stroke signs). Needs emergency care, call 108.' });
  return flags.map((f) => ({ ...f, needs_doctor: true }));
}

/** Missed / upcoming checkup for one adult. */
function checkupStatus(age, latest, now) {
  if (age < 18) return { status: 'not_applicable', note: 'Adult BP and sugar screening starts at 18. Children follow the vaccine and growth schedule.' };
  if (!latest) return { status: 'never', note: age >= 30 ? 'No check on record. Adults aged 30 and above should have BP and sugar checked every year.' : 'No check on record yet.' };
  const dueDays = latest.level === 'urgent' ? 7 : (latest.result && latest.result.due) || 365;
  const dueAt = latest.at + dueDays * DAY;
  if (now > dueAt) return { status: 'overdue', dueAt, overdueDays: Math.floor((now - dueAt) / DAY), note: `Recheck was due ${new Date(dueAt).toISOString().slice(0, 10)}.` };
  if (dueAt - now <= 14 * DAY) return { status: 'due_soon', dueAt, note: `Recheck due in ${Math.max(1, Math.ceil((dueAt - now) / DAY))} day(s).` };
  return { status: 'ok', dueAt, note: 'Checkups are up to date.' };
}

/** Preventive checkup suggestions. Always "suggested", always "ask a doctor / PHC". */
function recommend({ age, sex }, latest, flags, checkup) {
  const out = [];
  const add = (text, why) => out.push({ text, why });
  if (age < 18) { add('Keep vaccines and growth checks up to date with your ASHA.', 'Children follow the immunisation schedule.'); return out; }
  if (checkup.status === 'never' || checkup.status === 'overdue') add('Get blood pressure and blood sugar checked this week at the village health volunteer or PHC.', checkup.status === 'never' ? 'No check on record.' : 'The recheck date has passed.');
  const lv = latest ? latest.level : null;
  if (lv === 'high' || lv === 'urgent' || flags.some((f) => f.code === 'repeat_bp' || f.code === 'repeat_sugar')) add('Book a teleconsult so a doctor can review these readings.', 'High or repeated readings need a doctor to confirm what they mean.');
  if (age >= 30) add('Blood pressure and blood sugar check once a year.', 'Recommended yearly screening for adults 30 and above.');
  else add('Blood pressure check once a year; sugar check if overweight or a parent has diabetes.', 'Adults 18 to 29.');
  if (age >= 30 && sex === 'F') add('Ask the PHC about breast and cervical screening.', 'Offered under the national NCD screening programme for women 30 and above.');
  if (latest && latest.input && latest.input.tob) add('Ask the PHC for a mouth (oral) check and for help to quit tobacco.', 'Tobacco use was recorded.');
  if (flags.some((f) => f.code === 'repeat_sugar' || f.code === 'rising_sugar') || (latest && latest.result && latest.result.gLv !== 'normal' && latest.input.glu)) add('Ask the doctor whether an eye, foot and kidney check is needed.', 'Raised sugar readings are usually followed up with these checks.');
  if (flags.some((f) => f.code === 'repeat_bp' || f.code === 'rising_bp')) add('Cut down salt and measure BP at the same time of day for a week to show the doctor.', 'Repeated or rising BP readings.');
  if (age >= 60) add('Yearly eye check and a talk with the doctor about falls and bone health.', 'Age 60 and above.');
  return out;
}

function memberView({ key, member_id, name, relation, age, sex }, checks, now) {
  const asc = [...checks].sort((a, b) => a.at - b.at);
  const latest = asc.length ? asc[asc.length - 1] : null;
  const flags = analyseChecks(checks);
  const checkup = checkupStatus(age, latest, now);
  const reviewed = (c) => !!(c && c.review);
  return {
    key, member_id, name, relation, age, sex: sex || null,
    latest: latest ? { at: latest.at, level: latest.level, label: LABEL[latest.level], sys: latest.input.sys, dia: latest.input.dia, glu: latest.input.glu || null, gtype: latest.input.gtype, reviewed: reviewed(latest), review: latest.review ? { by: latest.review.by, decision: latest.review.decision, note: latest.review.note, at: latest.review.at } : null } : null,
    history: asc.slice(-8).map((c) => ({ at: c.at, level: c.level, sys: c.input.sys, dia: c.input.dia, glu: c.input.glu || null, gtype: c.input.gtype, reviewed: reviewed(c) })),
    flags, checkup, recommendations: recommend({ age, sex, relation }, latest, flags, checkup),
    validated: reviewed(latest),
    status_note: !latest ? 'No check yet.' : reviewed(latest) ? `Reviewed by ${latest.review.by}.` : 'Screening flag only. Not yet reviewed by a doctor.'
  };
}

function summarize(members) {
  const checked = members.filter((m) => m.latest);
  const counts = { normal: 0, moderate: 0, high: 0, urgent: 0 };
  checked.forEach((m) => { counts[m.latest.level]++; });
  const attention = members.filter((m) => (m.latest && rank(m.latest.level) >= rank('high')) || m.flags.length || m.checkup.status === 'overdue' || m.checkup.status === 'never')
    .map((m) => ({ key: m.key, name: m.name, reasons: [
      ...(m.latest && rank(m.latest.level) >= rank('high') ? [`${m.latest.label} on the latest check`] : []),
      ...m.flags.map((f) => f.text),
      ...(m.checkup.status === 'overdue' ? ['Recheck overdue'] : m.checkup.status === 'never' ? ['Never checked'] : [])
    ] }))
    .sort((a, b) => b.reasons.length - a.reasons.length);
  const adults = members.filter((m) => m.age >= 18);
  const overdue = adults.filter((m) => m.checkup.status === 'overdue' || m.checkup.status === 'never');
  const notes = [];
  const bpN = checked.filter((m) => m.latest.sys >= 140 || m.latest.dia >= 90).length;
  const sgN = checked.filter((m) => m.latest.glu && (m.latest.gtype === 'fasting' ? m.latest.glu >= 126 : m.latest.glu >= 200)).length;
  if (bpN >= 2) notes.push(`${bpN} family members have high BP readings. Screening everyone at home together and cutting salt in family meals may help. Ask a doctor.`);
  if (sgN >= 2) notes.push(`${sgN} family members have high sugar readings. A doctor may want to check the whole family.`);
  const self = members.find((m) => m.key === 'self');
  const parent = members.find((m) => (m.relation === 'father' || m.relation === 'mother') && m.latest && m.latest.glu && (m.latest.gtype === 'fasting' ? m.latest.glu >= 126 : m.latest.glu >= 200));
  if (parent && self && self.latest) notes.push(`${parent.name} has a high sugar reading. Family history raises the diabetes risk score, so mention it when you update your own Risk check.`);
  return { total: members.length, checked: checked.length, unchecked: members.length - checked.length, counts, attention, overdue: overdue.map((m) => m.name), notes, disclaimer: DISCLAIMER };
}

/** Load everything for one patient and build the family view. */
function buildFamily(db, p, now = Date.now()) {
  const own = db.prepare('SELECT at, level, input, result, review FROM screenings WHERE patient_id=? ORDER BY at DESC LIMIT 20').all(p.id)
    .map((s) => ({ at: s.at, level: s.level, input: parse(s.input), result: parse(s.result), review: parse(s.review) }));
  const members = [memberView({ key: 'self', member_id: null, name: p.name, relation: 'self', age: p.age, sex: p.sex }, own, now)];
  for (const m of db.prepare('SELECT * FROM family_members WHERE patient_id=? ORDER BY id').all(p.id)) {
    const checks = db.prepare('SELECT at, level, input, result, review FROM member_checks WHERE member_id=? ORDER BY at DESC LIMIT 20').all(m.id)
      .map((s) => ({ at: s.at, level: s.level, input: parse(s.input), result: parse(s.result), review: parse(s.review) }));
    members.push(memberView({ key: `m${m.id}`, member_id: m.id, name: m.name, relation: m.relation, age: m.age, sex: m.sex }, checks, now));
  }
  return { members, summary: summarize(members), disclaimer: DISCLAIMER };
}

module.exports = { analyseChecks, checkupStatus, recommend, memberView, summarize, buildFamily, DISCLAIMER, bpHigh, sugarHigh };
