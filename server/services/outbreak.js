'use strict';
/**
 * Outbreak early warning from fever case reports (ASHA, doctors, citizens).
 * For each village: cases in the last 3 days against that village's normal rate (average per 3 days over the 14 days before).
 *   watch : at least 3 recent cases and at least 1.5x normal
 *   alert : at least 5 recent cases and at least 2x normal
 * Normal is never taken below 1 case per 3 days, so a quiet village does not alert on noise. Thresholds can be changed
 * with OUTBREAK_WATCH_MIN, OUTBREAK_ALERT_MIN, OUTBREAK_WATCH_RATIO, OUTBREAK_ALERT_RATIO.
 * This is a screening signal for the health officer. It does not diagnose a disease.
 */
const { VILLAGES } = require('./geo');
const { dayKey } = require('./reminders');
const { notifyRole } = require('../events');
const audit = require('./audit');

const DAY = 864e5, WIN = 3 * DAY, BASE = 14 * DAY;
const num = (k, d) => (Number.isFinite(Number(process.env[k])) && process.env[k] ? Number(process.env[k]) : d);
const thresholds = () => ({ windowDays: 3, baselineDays: 14, watchMin: num('OUTBREAK_WATCH_MIN', 3), alertMin: num('OUTBREAK_ALERT_MIN', 5), watchRatio: num('OUTBREAK_WATCH_RATIO', 1.5), alertRatio: num('OUTBREAK_ALERT_RATIO', 2) });
const SYMPTOMS = { rash: 'rash', cough: 'cough', vomiting: 'vomiting or loose motions', bodyache: 'body or joint pain', headache: 'headache', chills: 'chills or shivering', breath: 'breathlessness' };
const RANK = { normal: 0, watch: 1, alert: 2 };

function classify(recent, baselinePer3d, T = thresholds()) {
  const ratio = recent / Math.max(baselinePer3d, 1);
  if (recent >= T.alertMin && ratio >= T.alertRatio) return { level: 'alert', ratio };
  if (recent >= T.watchMin && ratio >= T.watchRatio) return { level: 'watch', ratio };
  return { level: 'normal', ratio };
}

function stats(db, now = Date.now()) {
  const T = thresholds();
  const rows = db.prepare('SELECT at,village,symptoms,days,temp_f FROM fever_cases WHERE at>=?').all(now - WIN - BASE);
  const names = [...new Set([...Object.keys(VILLAGES), ...rows.map((r) => r.village)])].sort();
  const days = Array.from({ length: 14 }, (_, i) => dayKey(new Date(now - (13 - i) * DAY)));
  return names.map((village) => {
    const mine = rows.filter((r) => r.village === village);
    const recent = mine.filter((r) => r.at >= now - WIN), prior = mine.filter((r) => r.at < now - WIN);
    const baseline = Math.round((prior.length / (BASE / WIN)) * 10) / 10;
    const { level, ratio } = classify(recent.length, baseline, T);
    const sym = {};
    for (const r of recent) { let s = {}; try { s = JSON.parse(r.symptoms); } catch { /* ignore */ } for (const k of Object.keys(SYMPTOMS)) if (s[k]) sym[k] = (sym[k] || 0) + 1; }
    const top = Object.entries(sym).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ symptom: k, label: SYMPTOMS[k], n }));
    const perDay = days.map((d) => ({ day: d, n: mine.filter((r) => dayKey(new Date(r.at)) === d).length }));
    const long = recent.filter((r) => r.days >= 5).length;
    const advice = level === 'normal' ? 'No unusual rise.' : `${recent.length} fever cases in 3 days against about ${Math.max(baseline, 1)} normally. Send a field team to check for a common cause (water, mosquitoes, a gathering).${top[0] && top[0].n >= 3 ? ` ${top[0].n} of them report ${top[0].label}; ask a doctor to review.` : ''}${long >= 2 ? ` ${long} have had fever for 5 days or more.` : ''}`;
    return { village, level, recent: recent.length, baseline, ratio: Math.round(ratio * 10) / 10, total14: mine.length, topSymptoms: top, perDay, longFever: long, advice };
  });
}

/** After a new case: if that village is now at watch or alert, tell the district officer and the village ASHA, once per level per day. */
function check(db, village, now = Date.now()) {
  const s = stats(db, now).find((x) => x.village === village);
  if (!s || s.level === 'normal') return s || null;
  const title = s.level === 'alert' ? `Outbreak alert: ${village}` : `Fever rise to watch: ${village}`;
  const n = { kind: 'outbreak', title, body: s.advice, dedupe: `outbreak:${village}:${s.level}:${dayKey(new Date(now))}` };
  const before = db.prepare('SELECT COUNT(*) c FROM notifications WHERE dedupe LIKE ?').get(`%:${n.dedupe}`).c;
  notifyRole(db, 'admin', n);
  notifyRole(db, 'volunteer', n, village);
  const after = db.prepare('SELECT COUNT(*) c FROM notifications WHERE dedupe LIKE ?').get(`%:${n.dedupe}`).c;
  if (after > before) audit.log(db, { user: { name: 'system', role: 'system' }, action: `outbreak_${s.level}`, target: village, detail: `${s.recent} cases in 3 days, normal ${s.baseline}` });
  return s;
}

module.exports = { stats, check, classify, thresholds, SYMPTOMS, RANK };
