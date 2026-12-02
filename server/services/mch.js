'use strict';
/* Maternal and child health rules. Transparent and fixed, no AI. Schedules are indicative (India's Universal Immunisation Programme and
   standard antenatal care contacts); the ANM or state schedule always wins. */
const DAY = 864e5;

const DANGER = {
  bleeding: 'Vaginal bleeding', fits: 'Fits or convulsions', headache_vision: 'Severe headache or blurred vision', swelling: 'Swelling of face or hands',
  fever: 'High fever', less_movement: 'Baby moving much less', water_leak: 'Water leaking', belly_pain: 'Severe belly pain', breathless: 'Difficulty breathing'
};

const lmpToEdd = (lmp) => lmp + 280 * DAY;
const gestWeeks = (lmp, at = Date.now()) => Math.max(0, Math.floor((at - lmp) / (7 * DAY)));

/** Four antenatal contacts, each with a window in completed weeks of pregnancy. */
const ANC_WINDOWS = [{ n: 1, from: 0, to: 12, label: 'First visit (by 12 weeks)' }, { n: 2, from: 14, to: 26, label: 'Second visit (14 to 26 weeks)' }, { n: 3, from: 28, to: 34, label: 'Third visit (28 to 34 weeks)' }, { n: 4, from: 36, to: 40, label: 'Fourth visit (36 weeks to term)' }];

function ancStatus(preg, visits, now = Date.now()) {
  const w = gestWeeks(preg.lmp, now);
  return ANC_WINDOWS.map((win) => {
    const done = visits.find((v) => v.week >= win.from && v.week <= win.to + 1) || null;
    const status = done ? 'done' : w > win.to ? 'missed' : w >= win.from ? 'due' : 'upcoming';
    return { ...win, status, visitId: done ? done.id : null, dueFrom: preg.lmp + win.from * 7 * DAY, dueBy: preg.lmp + (win.to + 1) * 7 * DAY };
  });
}

/** Level for one visit or for a mother's profile. urgent: go to a hospital today. high: doctor should review. */
function pregnancyRisk({ age, visit }) {
  const reasons = []; let level = 'normal';
  const up = (l, why) => { reasons.push(why); if (l === 'urgent' || (l === 'high' && level === 'normal')) level = l; };
  if (age != null && age < 18) up('high', 'Age under 18');
  if (age != null && age >= 35) up('high', 'Age 35 or more');
  if (visit) {
    const d = visit.danger || [];
    if (d.length) up('urgent', `Danger sign: ${d.map((k) => DANGER[k] || k).join(', ')}`);
    if (visit.bpSys >= 160 || visit.bpDia >= 110) up('urgent', `BP ${visit.bpSys}/${visit.bpDia}, severe`);
    else if (visit.bpSys >= 140 || visit.bpDia >= 90) up('high', `BP ${visit.bpSys}/${visit.bpDia}, high in pregnancy`);
    if (visit.hb != null) {
      if (visit.hb < 7) up('urgent', `Haemoglobin ${visit.hb} g/dL, severe anaemia`);
      else if (visit.hb < 11) up('high', `Haemoglobin ${visit.hb} g/dL, anaemia`);
    }
  }
  return { level, reasons };
}

/* Child vaccines: offset in days from birth. */
const V = (k, label, days, when) => ({ k, label, days, when });
const VACCINES = [
  V('BCG', 'BCG', 0, 'At birth'), V('OPV0', 'OPV 0', 0, 'At birth'), V('HEPB0', 'Hepatitis B birth dose', 0, 'At birth'),
  V('OPV1', 'OPV 1', 42, '6 weeks'), V('PENTA1', 'Pentavalent 1', 42, '6 weeks'), V('ROTA1', 'Rotavirus 1', 42, '6 weeks'), V('FIPV1', 'fIPV 1', 42, '6 weeks'), V('PCV1', 'PCV 1', 42, '6 weeks'),
  V('OPV2', 'OPV 2', 70, '10 weeks'), V('PENTA2', 'Pentavalent 2', 70, '10 weeks'), V('ROTA2', 'Rotavirus 2', 70, '10 weeks'),
  V('OPV3', 'OPV 3', 98, '14 weeks'), V('PENTA3', 'Pentavalent 3', 98, '14 weeks'), V('ROTA3', 'Rotavirus 3', 98, '14 weeks'), V('FIPV2', 'fIPV 2', 98, '14 weeks'), V('PCV2', 'PCV 2', 98, '14 weeks'),
  V('MR1', 'Measles-Rubella 1', 274, '9 months'), V('FIPV3', 'fIPV 3', 274, '9 months'), V('PCVB', 'PCV booster', 274, '9 months'),
  V('MR2', 'Measles-Rubella 2', 487, '16 months'), V('DPTB1', 'DPT booster 1', 487, '16 months'), V('OPVB', 'OPV booster', 487, '16 months'),
  V('DPTB2', 'DPT booster 2', 1826, '5 years')
];
const VACCINE_KEYS = VACCINES.map((v) => v.k);
const GRACE_DAYS = 14;

function vaccineSchedule(dob, given, now = Date.now()) {
  const g = new Map(given.map((x) => [x.vaccine, x.given_at]));
  return VACCINES.map((v) => {
    const dueAt = dob + v.days * DAY;
    const givenAt = g.get(v.k) || null;
    const status = givenAt ? 'given' : now > dueAt + GRACE_DAYS * DAY ? 'overdue' : now >= dueAt ? 'due' : 'upcoming';
    return { vaccine: v.k, label: v.label, when: v.when, dueAt, status, givenAt, overdueDays: status === 'overdue' ? Math.floor((now - dueAt) / DAY) : 0 };
  });
}

module.exports = { DAY, DANGER, ANC_WINDOWS, VACCINES, VACCINE_KEYS, lmpToEdd, gestWeeks, ancStatus, pregnancyRisk, vaccineSchedule };
