'use strict';
const { notifyUser } = require('../events');

const PLAN_SIZES = { stroke: 6, knee: 6, heart: 5, diab: 5 };
const dayKey = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: process.env.TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const hm = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: process.env.TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

/** Create a rehab reminder for every patient whose reminder time is now and whose day is not complete. Idempotent. */
function tick(db, now = new Date()) {
  const day = dayKey(now), time = hm(now);
  let sent = 0;
  const rows = db.prepare('SELECT r.*, p.user_id FROM rehab r JOIN patients p ON p.id=r.patient_id').all();
  for (const r of rows) {
    if (!r.user_id) continue;
    if (!JSON.parse(r.times).includes(time)) continue;
    const log = db.prepare('SELECT done FROM rehab_logs WHERE patient_id=? AND day=?').get(r.patient_id, day);
    const done = log ? JSON.parse(log.done).length : 0;
    if (done >= (PLAN_SIZES[r.plan] || 5)) continue;
    if (notifyUser(db, r.user_id, { kind: 'rehab', title: 'Time for your rehab exercises', body: `${done} of ${PLAN_SIZES[r.plan] || 5} done today`, dedupe: `rehab:${r.patient_id}:${day}:${time}` })) sent++;
  }
  return sent;
}

/** Medicine dose reminders and refill alerts. Idempotent per day and time. */
function medTick(db, now = new Date()) {
  const day = dayKey(now), time = hm(now);
  let sent = 0;
  const meds = db.prepare('SELECT m.*, p.user_id, p.name AS pname FROM medicines m JOIN patients p ON p.id=m.patient_id WHERE m.active=1').all();
  for (const m of meds) {
    if (!m.user_id) continue;
    const times = JSON.parse(m.times);
    if (times.includes(time) && !db.prepare('SELECT 1 FROM medicine_logs WHERE medicine_id=? AND day=? AND time=?').get(m.id, day, time)) {
      if (notifyUser(db, m.user_id, { kind: 'medicine', title: `Time for ${m.name}`, body: `${m.dose || ''} ${m.per_dose > 1 ? `(${m.per_dose} tablets)` : ''}`.trim(), dedupe: `med:${m.id}:${day}:${time}` })) sent++;
    }
    const perDay = Math.max(1, times.length * m.per_dose);
    const daysLeft = Math.floor(m.stock / perDay);
    if (daysLeft <= 3 && time === '09:00') {
      if (notifyUser(db, m.user_id, { kind: 'refill', title: `Refill ${m.name}`, body: daysLeft <= 0 ? 'No tablets left.' : `About ${daysLeft} day(s) left.`, dedupe: `refill:${m.id}:${day}` })) sent++;
    }
  }
  return sent;
}

/** Daily at 08:00: tell each patient on the day a recheck is due, and each ASHA how many people in their area are overdue. */
function followupTick(db, now = new Date()) {
  if (hm(now) !== '08:00') return 0;
  const fu = require('./followup');
  const day = dayKey(now); let sent = 0;
  const people = db.prepare('SELECT * FROM patients').all();
  const rows = fu.compute(db, people, now.getTime());
  for (const x of rows) {
    const p = people.find((q) => q.id === x.patient_id);
    if (p.user_id && (x.status === 'overdue' || x.status === 'due_soon') && !x.never) {
      if (notifyUser(db, p.user_id, { kind: 'followup', title: x.status === 'overdue' ? 'Your health recheck is overdue' : 'Your health recheck is due soon', body: x.reason, dedupe: `fu:${p.id}:${day}` })) sent++;
    }
  }
  for (const v of db.prepare("SELECT id, village FROM users WHERE role='volunteer'").all()) {
    const mine = rows.filter((x) => x.status === 'overdue' && (x.village === v.village || people.find((q) => q.id === x.patient_id).created_by === v.id));
    if (mine.length && notifyUser(db, v.id, { kind: 'followup', title: `${mine.length} follow-up(s) overdue`, body: `Most urgent: ${mine.sort((a, b) => b.priority - a.priority)[0].name}`, dedupe: `fusum:${v.id}:${day}` })) sent++;
  }
  return sent;
}

/** Daily at 08:00: tell the mother when an antenatal visit is due, a guardian when vaccines are due, and each ASHA a count. */
function mchTick(db, now = new Date()) {
  if (hm(now) !== '08:00') return 0;
  const mch = require('./mch'); const day = dayKey(now); let sent = 0; const t = now.getTime();
  const perVillage = new Map();
  const bump = (village, k) => { const o = perVillage.get(village) || { anc: 0, vac: 0 }; o[k]++; perVillage.set(village, o); };
  for (const preg of db.prepare("SELECT g.*, p.user_id, p.village FROM pregnancies g JOIN patients p ON p.id=g.patient_id WHERE g.status='active'").all()) {
    const visits = db.prepare('SELECT id, week FROM anc_visits WHERE pregnancy_id=?').all(preg.id);
    const win = mch.ancStatus(preg, visits, t).find((w) => w.status === 'due' || w.status === 'missed');
    if (!win) continue;
    bump(preg.village, 'anc');
    if (preg.user_id && notifyUser(db, preg.user_id, { kind: 'maternal', title: win.status === 'missed' ? 'A pregnancy check was missed' : 'A pregnancy check is due', body: `${win.label}. Please meet your ASHA or visit the PHC.`, dedupe: `anc-due:${preg.id}:${win.n}:${day}` })) sent++;
  }
  for (const c of db.prepare('SELECT c.*, p.user_id, p.village FROM children c JOIN patients p ON p.id=c.guardian_id').all()) {
    const sched = mch.vaccineSchedule(c.dob, db.prepare('SELECT vaccine, given_at FROM child_vaccines WHERE child_id=?').all(c.id), t).filter((x) => x.status === 'due' || x.status === 'overdue');
    if (!sched.length) continue;
    bump(c.village, 'vac');
    if (c.user_id && notifyUser(db, c.user_id, { kind: 'maternal', title: `${c.name}: vaccines due`, body: sched.slice(0, 3).map((x) => x.label).join(', '), dedupe: `vac-due:${c.id}:${day}` })) sent++;
  }
  for (const v of db.prepare("SELECT id, village FROM users WHERE role='volunteer'").all()) {
    const o = perVillage.get(v.village);
    if (o && (o.anc || o.vac) && notifyUser(db, v.id, { kind: 'maternal', title: 'Mother and child work due', body: `${o.anc} pregnancy visit(s), ${o.vac} child(ren) with vaccines due`, dedupe: `mchsum:${v.id}:${day}` })) sent++;
  }
  return sent;
}

/** Daily at 08:00: tell the household head when family members have missed or never had a checkup. */
function familyTick(db, now = new Date()) {
  if (hm(now) !== '08:00') return 0;
  const { buildFamily } = require('./family'); const day = dayKey(now); let sent = 0;
  for (const p of db.prepare('SELECT * FROM patients WHERE user_id IS NOT NULL AND id IN (SELECT patient_id FROM family_members)').all()) {
    const late = buildFamily(db, p, now.getTime()).members.filter((m) => m.key !== 'self' && m.age >= 18 && (m.checkup.status === 'overdue' || m.checkup.status === 'never'));
    if (late.length && notifyUser(db, p.user_id, { kind: 'followup', title: `${late.length} family member(s) due for a health check`, body: late.slice(0, 3).map((m) => m.name).join(', '), dedupe: `famchk:${p.id}:${day}` })) sent++;
  }
  return sent;
}

function start(db, everyMs = 30000) {
  const t = setInterval(() => { try { tick(db); medTick(db); followupTick(db); familyTick(db); mchTick(db); require('./hospitals').expireReferrals(db); } catch (e) { console.error('reminder tick failed', e.message); } }, everyMs);
  t.unref();
  // the auto-SOS countdown is a minute long, so it is checked every 5 seconds
  const f = setInterval(() => { require('./sos').autoSosTick(db).catch((e) => console.error('auto SOS tick failed', e.message)); }, 5000);
  const tr = setInterval(() => { require('./transport').transportTick(db).catch((e) => console.error('transport tick failed', e.message)); }, 15000);
  f.unref(); tr.unref();
  return t;
}

module.exports = { tick, medTick, followupTick, familyTick, mchTick, start, dayKey, hm, PLAN_SIZES };
