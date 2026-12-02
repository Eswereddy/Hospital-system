'use strict';
/**
 * Follow-up policy. When is each person due for a recheck, and who should the ASHA visit first?
 *  - recheck interval by latest risk level: urgent 1 day, high 14 days, moderate 90 days, normal 365 days
 *  - a doctor's consult note with follow-up days replaces that interval, and an ASHA visit with a next date replaces it again
 *  - never screened people are due 7 days after registration
 * Priority = how serious the level is + how long overdue (so an overdue urgent person always tops the list).
 */
const DAY = 864e5;
const DAYS = { urgent: 1, high: 14, moderate: 90, normal: 365 };
const WEIGHT = { urgent: 100, high: 60, moderate: 25, normal: 5, none: 30 };

function compute(db, patients, now = Date.now()) {
  const scr = new Map(db.prepare('SELECT s.patient_id, s.level, s.at FROM screenings s WHERE s.at=(SELECT MAX(at) FROM screenings WHERE patient_id=s.patient_id)').all().map((x) => [x.patient_id, x]));
  const notes = new Map();
  for (const a of db.prepare("SELECT patient_id, notes FROM appointments WHERE status='completed' AND notes IS NOT NULL ORDER BY at").all()) {
    try { const n = JSON.parse(a.notes); if (n.followUpDays > 0) notes.set(a.patient_id, n); } catch { /* skip bad note */ }
  }
  const visits = new Map(db.prepare('SELECT v.* FROM visits v WHERE v.id=(SELECT MAX(id) FROM visits WHERE patient_id=v.patient_id)').all().map((x) => [x.patient_id, x]));
  const missQ = db.prepare('SELECT outcome FROM visits WHERE patient_id=? ORDER BY id DESC LIMIT 5');

  return patients.map((p) => {
    const s = scr.get(p.id), n = notes.get(p.id), v = visits.get(p.id);
    const level = s ? s.level : 'none';
    let dueAt, reason;
    if (!s) { dueAt = p.created_at + 7 * DAY; reason = 'Never screened'; }
    else {
      dueAt = s.at + DAYS[s.level] * DAY; reason = { urgent: 'Urgent result, recheck now', high: 'High risk, BP and sugar recheck', moderate: 'Moderate risk, 3 month recheck', normal: 'Yearly check' }[s.level];
      if (n && n.at > s.at) { dueAt = n.at + n.followUpDays * DAY; reason = `Doctor asked for follow-up in ${n.followUpDays} days`; }
    }
    if (v && v.next_due && v.at > (s ? s.at : 0) && v.at >= (n ? n.at : 0)) { dueAt = v.next_due; reason = 'Next visit planned'; }
    const diff = now - dueAt;
    const status = diff > 0 ? 'overdue' : -diff <= 3 * DAY ? 'due_soon' : 'ok';
    const overdueDays = diff > 0 ? Math.floor(diff / DAY) : 0;
    let misses = 0;
    if (status === 'overdue') for (const r of missQ.all(p.id)) { if (r.outcome === 'not_home' || r.outcome === 'refused') misses++; else break; }
    const priority = WEIGHT[level] + Math.min(60, overdueDays * 3) + (status === 'due_soon' ? 10 : 0) + (misses ? 5 : 0);
    return { patient_id: p.id, name: p.name, age: p.age, sex: p.sex, village: p.village, phone: p.phone, level, status: s || status === 'overdue' || status === 'due_soon' ? status : 'ok', never: !s, dueAt, overdueDays, reason, priority, misses, lastVisit: v ? { at: v.at, outcome: v.outcome, note: v.note } : null };
  });
}

/** The person the ASHA sees: own village or own registrations (same rule as patientFor). */
const scopeFor = (db, user) => (user.role === 'volunteer'
  ? db.prepare('SELECT * FROM patients WHERE village=? OR created_by=?').all(user.village, user.id)
  : db.prepare('SELECT * FROM patients').all());

const monthRange = (month) => {
  const m = /^\d{4}-(0[1-9]|1[0-2])$/.test(month || '') ? month : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
  const [y, mo] = m.split('-').map(Number);
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  return { month: m, from: new Date(`${m}-01T00:00:00+05:30`).getTime(), to: new Date(`${next}-01T00:00:00+05:30`).getTime() };
};

function workReport(db, userId, from, to) {
  const q = (sql, ...a) => db.prepare(sql).get(...a);
  const out = {
    registered: q('SELECT COUNT(*) c FROM patients WHERE created_by=? AND created_at>=? AND created_at<?', userId, from, to).c,
    screenings: q('SELECT COUNT(*) c FROM screenings WHERE by_user=? AND at>=? AND at<?', userId, from, to).c,
    peopleScreened: q('SELECT COUNT(DISTINCT patient_id) c FROM screenings WHERE by_user=? AND at>=? AND at<?', userId, from, to).c,
    highFound: q("SELECT COUNT(*) c FROM screenings WHERE by_user=? AND at>=? AND at<? AND level IN('high','urgent')", userId, from, to).c,
    visits: q('SELECT COUNT(*) c FROM visits WHERE by_user=? AND at>=? AND at<?', userId, from, to).c,
    referred: q("SELECT COUNT(*) c FROM visits WHERE by_user=? AND at>=? AND at<? AND outcome='referred'", userId, from, to).c,
    notHome: q("SELECT COUNT(*) c FROM visits WHERE by_user=? AND at>=? AND at<? AND outcome IN('not_home','refused')", userId, from, to).c
  };
  out.daysActive = q(`SELECT COUNT(DISTINCT d) c FROM (SELECT date(at/1000,'unixepoch','+5 hours','30 minutes') d FROM screenings WHERE by_user=? AND at>=? AND at<?
    UNION SELECT date(at/1000,'unixepoch','+5 hours','30 minutes') FROM visits WHERE by_user=? AND at>=? AND at<?)`, userId, from, to, userId, from, to).c;
  return out;
}

module.exports = { compute, scopeFor, monthRange, workReport, DAYS, DAY };
