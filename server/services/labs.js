'use strict';
/**
 * Reference ranges and classification for common blood tests (Indian adults), plus prescription frequency parsing.
 * The AI only READS values off the photo. Whether a value is normal, high or low is decided here, by fixed rules,
 * so a misread flag or text printed on the page can never make an abnormal value look normal.
 */
const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/)?.[0]); return Number.isFinite(n) ? n : null; };

// each: key, label, match regex, default unit, convert(value, unit) -> canonical value, judge(v, sex) -> status
const T = (key, label, re, unit, judge, convert) => ({ key, label, re, unit, judge, convert });
const band = (v, { low, borderHigh, high, critLow, critHigh }) => {
  if (critLow != null && v < critLow) return 'critical';
  if (critHigh != null && v >= critHigh) return 'critical';
  if (low != null && v < low) return 'low';
  if (high != null && v >= high) return 'high';
  if (borderHigh != null && v >= borderHigh) return 'borderline';
  return 'normal';
};
const mmolGlu = (v, u) => (/mmol/i.test(u) ? v * 18 : v);
const mmolChol = (v, u) => (/mmol/i.test(u) ? v * 38.67 : v);

const TESTS = [
  T('hba1c', 'HbA1c', /hba1c|a1c|glycosylated|glycated/i, '%', (v) => band(v, { borderHigh: 5.7, high: 6.5, critHigh: 14 }), (v, u) => (/mmol\/mol/i.test(u) ? v / 10.929 + 2.15 : v)),
  T('fbs', 'Fasting blood sugar', /fasting|fbs|fbg/i, 'mg/dL', (v) => band(v, { low: 70, borderHigh: 100, high: 126, critLow: 54, critHigh: 400 }), mmolGlu),
  T('rbs', 'Blood sugar (random or after meal)', /random|rbs|post.?prandial|ppbs|pp\s*sugar|glucose|blood\s*sugar|sugar/i, 'mg/dL', (v) => band(v, { low: 70, borderHigh: 140, high: 200, critLow: 54, critHigh: 400 }), mmolGlu),
  T('ldl', 'LDL cholesterol', /ldl/i, 'mg/dL', (v) => band(v, { borderHigh: 100, high: 160 }), mmolChol),
  T('hdl', 'HDL cholesterol', /hdl/i, 'mg/dL', (v, sex) => (v < (sex === 'F' ? 50 : 40) ? 'low' : 'normal'), mmolChol),
  T('tg', 'Triglycerides', /triglycerid|\btg\b/i, 'mg/dL', (v) => band(v, { borderHigh: 150, high: 200, critHigh: 500 }), (v, u) => (/mmol/i.test(u) ? v * 88.57 : v)),
  T('chol', 'Total cholesterol', /cholesterol/i, 'mg/dL', (v) => band(v, { borderHigh: 200, high: 240 }), mmolChol),
  T('creat', 'Creatinine', /creatinine/i, 'mg/dL', (v, sex) => band(v, { low: sex === 'F' ? 0.5 : 0.6, borderHigh: sex === 'F' ? 1.1 : 1.3, high: sex === 'F' ? 1.3 : 1.5, critHigh: 4 }), (v, u) => (/µ|u?mol/i.test(u) ? v / 88.4 : v)),
  T('hb', 'Haemoglobin', /h(a)?emoglobin|\bhb\b|\bhgb\b/i, 'g/dL', (v, sex) => band(v, { low: sex === 'F' ? 12 : 13, critLow: 7, high: 18 }), (v, u) => (/g\/l$/i.test(u.trim()) ? v / 10 : v)),
  T('tsh', 'TSH', /\btsh\b|thyroid stimulating/i, 'mIU/L', (v) => band(v, { low: 0.4, high: 4.5 })),
  T('alt', 'SGPT (ALT)', /sgpt|\balt\b|alanine/i, 'U/L', (v) => band(v, { borderHigh: 41, high: 80 })),
  T('k', 'Potassium', /potassium|\bk\+?\b/i, 'mmol/L', (v) => band(v, { low: 3.5, high: 5.2, critLow: 2.8, critHigh: 6.2 })),
  T('na', 'Sodium', /sodium|\bna\+?\b/i, 'mmol/L', (v) => band(v, { low: 135, high: 146, critLow: 120, critHigh: 160 })),
  T('ua', 'Uric acid', /uric/i, 'mg/dL', (v, sex) => band(v, { low: 2, high: sex === 'F' ? 6.1 : 7.3 }))
];

/** Classify one extracted row. Returns the row with key, label, status and a plain note. */
function classify(row, sex) {
  const name = String(row.name || '').trim().slice(0, 60);
  const unit = String(row.unit || '').trim().slice(0, 20);
  const raw = num(row.value);
  const out = { name, value: raw, unit, refLow: num(row.refLow), refHigh: num(row.refHigh), key: null, label: name, status: 'unknown', note: '' };
  if (raw == null) return out;
  const test = TESTS.find((t) => t.re.test(name));
  if (test) {
    const v = test.convert ? test.convert(raw, unit) : raw;
    out.key = test.key; out.label = test.label; out.status = test.judge(v, sex);
    if (v !== raw) out.note = `Converted to ${test.unit} for comparison`;
    return out;
  }
  // not in our table: only compare with the range printed on the report itself
  if (out.refLow != null && raw < out.refLow) { out.status = 'low'; out.note = 'Compared with the range printed on your report'; }
  else if (out.refHigh != null && raw > out.refHigh) { out.status = 'high'; out.note = 'Compared with the range printed on your report'; }
  else if (out.refLow != null || out.refHigh != null) { out.status = 'normal'; out.note = 'Compared with the range printed on your report'; }
  return out;
}

const ORDER = { critical: 0, high: 1, low: 2, borderline: 3, unknown: 4, normal: 5 };
const worst = (rows) => rows.reduce((w, r) => (ORDER[r.status] < ORDER[w] ? r.status : w), 'normal');

/* Prescription frequency text to reminder times. */
function timesFor(freq) {
  const f = String(freq || '').toLowerCase();
  const m = f.match(/(\d)\s*[-–]\s*(\d)\s*[-–]\s*(\d)/);
  if (m) { const t = []; if (+m[1]) t.push('08:00'); if (+m[2]) t.push('14:00'); if (+m[3]) t.push('21:00'); if (t.length) return t; }
  if (/\b(tds|tid|thrice|three times|3 times)\b/.test(f)) return ['08:00', '14:00', '21:00'];
  if (/\b(bd|bid|twice|two times|2 times)\b/.test(f)) return ['09:00', '21:00'];
  if (/\b(hs|bedtime|night)\b/.test(f)) return ['21:00'];
  return ['09:00'];
}

module.exports = { classify, worst, timesFor, num, TESTS, ORDER };
