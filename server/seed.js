'use strict';
const bcrypt = require('bcryptjs');
const { json, addRecord } = require('./db');
const { scoreRisk } = require('./services/risk');
const { createPatient } = require('./routes/people');
const { seedHospitals } = require('./services/geo');
const { CLAIM_STEPS } = require('./services/cover');
const { dayKey } = require('./services/reminders');

const PASS = 'demo1234';
const DAY = 864e5;

function seed(db) {
  seedHospitals(db);
  const hash = bcrypt.hashSync(PASS, 8);
  const mkUser = (role, name, phone, extra = {}) => Number(db.prepare('INSERT INTO users(role,name,phone,password_hash,village,lang,specialty,location,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(role, name, phone, hash, extra.village || null, extra.lang || 'en', extra.specialty || null, extra.location || null, Date.now()).lastInsertRowid);

  const citizen = mkUser('citizen', 'Sample Citizen', '9000000001', { village: 'Banaganapalle' });
  const vol = mkUser('volunteer', 'Lakshmi (ASHA)', '9000000010', { village: 'Banaganapalle', lang: 'te' });
  const docs = [
    mkUser('doctor', 'Dr. J. Maheswara Reddy', '9000000020', { specialty: 'Physician', location: 'Area hospital, Banaganapalle' }),
    mkUser('doctor', 'Dr. Pooja Rani', '9000000021', { specialty: 'Cardiology', location: 'District hospital, Nandyal', lang: 'te' }),
    mkUser('doctor', 'Dr. S. Imran', '9000000022', { specialty: 'Diabetology', location: 'CHC, Koilkuntla' })
  ];
  const admin = mkUser('admin', 'District Health Officer', '9000000099', { village: null });

  const me = createPatient(db, { name: 'Sample Citizen', age: 52, sex: 'M', village: 'Banaganapalle', phone: '9000000001' }, { userId: citizen });
  db.prepare('INSERT INTO contacts(patient_id,name,phone) VALUES(?,?,?)').run(me, 'Ravi (son)', '9876500001');

  db.prepare('INSERT INTO medicines(patient_id,name,dose,times,per_dose,stock,created_at) VALUES(?,?,?,?,?,?,?)').run(me, 'BP tablet (example)', '5 mg', json(['09:00', '21:00']), 1, 6, Date.now());

  const base = { ht: 165, wt: 70, waist: 94, glu: 110, gtype: 'fasting', act: 'some', fam: 'none', tob: false, sym: {} };
  const people = [
    ['Venkata Ramana', 61, 'M', 'Banaganapalle', { ...base, age: 61, sex: 'M', sys: 168, dia: 104, glu: 182, wt: 82, waist: 104, fam: 'one', act: 'none', tob: true }, 3, 0],
    ['Sunitha', 47, 'F', 'Banaganapalle', { ...base, age: 47, sex: 'F', sys: 150, dia: 94, glu: 131, waist: 92, wt: 68 }, 5, 1],
    ['Narasimha', 58, 'M', 'Koilkuntla', { ...base, age: 58, sex: 'M', sys: 188, dia: 122, sym: { chest: true } }, 6, 0],
    ['Padmavathi', 39, 'F', 'Koilkuntla', { ...base, age: 39, sex: 'F', sys: 122, dia: 80, glu: 96, waist: 78, wt: 55, act: 'active' }, 9, 1],
    ['Mahesh', 33, 'M', 'Nandyal', { ...base, age: 33, sex: 'M', sys: 118, dia: 76, glu: 92, waist: 84, wt: 64, act: 'active' }, 11, 1],
    ['Rajeswari', 66, 'F', 'Banaganapalle', { ...base, age: 66, sex: 'F', sys: 142, dia: 88, glu: 210, gtype: 'random', waist: 96, wt: 74, fam: 'both' }, 4, 1],
    ['Subbarayudu', 71, 'M', 'Nandyal', { ...base, age: 71, sex: 'M', sys: 136, dia: 86, glu: 118, wt: 60 }, 14, 1],
    ['Anjaneyulu', 44, 'M', 'Koilkuntla', { ...base, age: 44, sex: 'M', sys: 146, dia: 92, glu: 104, wt: 78, waist: 98, tob: true }, 5, 0],
    ['Lalitha', 55, 'F', 'Banaganapalle', { ...base, age: 55, sex: 'F', sys: 128, dia: 82, glu: 99, waist: 88, wt: 63 }, 20, 1],
    ['Chandrudu', 49, 'M', 'Nandyal', { ...base, age: 49, sex: 'M', sys: 160, dia: 100, glu: 144, wt: 88, waist: 102, fam: 'one' }, 2, 1],
    ['Saraswathi', 36, 'F', 'Koilkuntla', { ...base, age: 36, sex: 'F', sys: 116, dia: 74, glu: 90, waist: 76, wt: 52 }, 30, 1],
    ['Obulesu', 63, 'M', 'Banaganapalle', { ...base, age: 63, sex: 'M', sys: 154, dia: 96, glu: 162, wt: 79, waist: 101, act: 'none' }, 1, 1]
  ];
  const addScr = (pid, input, daysAgo, byUser) => {
    const res = scoreRisk(input);
    return Number(db.prepare('INSERT INTO screenings(patient_id,by_user,at,input,result,level) VALUES(?,?,?,?,?,?)').run(pid, byUser, Date.now() - daysAgo * DAY, json(input), json(res), res.level).lastInsertRowid);
  };
  const ids = [];
  for (const [name, age, sex, village, input, ago, consent] of people) {
    const id = createPatient(db, { name, age, sex, village }, { createdBy: vol, sample: true });
    db.prepare('UPDATE consents SET doctor=? WHERE patient_id=?').run(consent, id);
    const sid = addScr(id, input, ago, vol);
    db.prepare('UPDATE patients SET last_input=? WHERE id=?').run(json(input), id);
    addRecord(db, id, 'screening', 'Risk check recorded by volunteer', '', Date.now() - ago * DAY);
    ids.push({ id, sid, name, level: scoreRisk(input).level });
  }

  // history so trend charts have something to show: rising BP, improving BP, and lab results over time
  const hist = (idx, rows) => rows.forEach(([ago, sys, dia, glu, wt]) => addScr(ids[idx].id, { ...people[idx][4], sys, dia, glu, wt }, ago, vol));
  hist(0, [[75, 142, 90, 118, 78], [50, 152, 94, 132, 80], [26, 160, 98, 150, 81]]);   // Venkata Ramana: getting worse
  hist(1, [[75, 168, 104, 140, 70], [52, 158, 98, 134, 69], [30, 150, 94, 128, 68]]);   // Sunitha: improving
  hist(5, [[80, 140, 86, 160, 73], [50, 142, 88, 185, 74], [22, 146, 90, 205, 74]]);    // Rajeswari: sugar rising
  const addLab = (idx, ago, values) => db.prepare("INSERT INTO reports(patient_id,at,kind,status,extracted,by_user) VALUES(?,?,'lab','done',?,?)").run(ids[idx].id, Date.now() - ago * DAY, json({ type: 'lab', date: null, values, medicines: [], overall: values.some((v) => v.status === 'high') ? 'high' : 'normal', source: 'seed' }), vol);
  const lab = (key, label, unit, value, status) => ({ name: label, key, label, unit, value, status, refLow: null, refHigh: null, note: '' });
  addLab(0, 70, [lab('hba1c', 'HbA1c', '%', 6.4, 'borderline'), lab('ldl', 'LDL cholesterol', 'mg/dL', 148, 'borderline')]);
  addLab(0, 10, [lab('hba1c', 'HbA1c', '%', 7.1, 'high'), lab('ldl', 'LDL cholesterol', 'mg/dL', 166, 'high')]);
  addLab(5, 60, [lab('hba1c', 'HbA1c', '%', 7.6, 'high')]);
  addLab(5, 8, [lab('hba1c', 'HbA1c', '%', 8.4, 'high')]);

  // the demo citizen starts with a moderate history so the app is not empty
  addScr(me, { ...base, age: 52, sex: 'M', sys: 138, dia: 86, glu: 112 }, 40, citizen);

  // demo family for the family health view: a father with repeated high readings, a spouse who is overdue, an adult son never checked, and a child
  const addMember = (name, relation, age, sex) => Number(db.prepare('INSERT INTO family_members(patient_id,name,relation,age,sex,pmjay,created_at) VALUES(?,?,?,?,?,?,?)').run(me, name, relation, age, sex, 'unknown', Date.now()).lastInsertRowid);
  const addChk = (mid, input, daysAgo) => { const res = scoreRisk(input); db.prepare('INSERT INTO member_checks(patient_id,member_id,by_user,at,input,result,level) VALUES(?,?,?,?,?,?,?)').run(me, mid, citizen, Date.now() - daysAgo * DAY, json(input), json(res), res.level); };
  const dad = addMember('Narasimhulu', 'father', 74, 'M');
  [[70, 146, 92, 132], [40, 152, 96, 141], [9, 158, 98, 149]].forEach(([ago, sys, dia, glu]) => addChk(dad, { ...base, age: 74, sex: 'M', sys, dia, glu, act: 'none', fam: 'none' }, ago));
  const wife = addMember('Padmavathi', 'spouse', 48, 'F');
  addChk(wife, { ...base, age: 48, sex: 'F', sys: 124, dia: 80, glu: 96, waist: 82 }, 410);
  addMember('Kiran', 'son', 22, 'M');
  addMember('Anitha', 'daughter', 12, 'F');

  // one completed consult with a note, so the doctor and patient views have history
  const done = Number(db.prepare("INSERT INTO appointments(patient_id,doctor_id,at,reason,status,notes,rating,created_at) VALUES(?,?,?,?,'completed',?,?,?)")
    .run(ids[1].id, docs[0], Date.now() - 3 * DAY, 'BP follow up', json({ impression: 'Stage 1 hypertension range on two readings.', advice: 'Reduce salt, walk 30 minutes daily, repeat BP in two weeks.', followUpDays: 14, by: 'Dr. J. Maheswara Reddy', at: Date.now() - 3 * DAY }), 5, Date.now() - 4 * DAY).lastInsertRowid);
  db.prepare('INSERT INTO messages(appointment_id,sender_id,sender_role,body,at) VALUES(?,?,?,?,?)').run(done, docs[0], 'doctor', 'Hello, I have your readings. How are you feeling?', Date.now() - 3 * DAY);

  // claims at different steps, a grievance, rehab with logs
  const addClaim = (pid, hospital, proc, est, step) => {
    const t0 = Date.now() - (step + 1) * DAY;
    const hist = Array.from({ length: step + 1 }, (_, i) => ({ step: i, at: t0 + i * 6 * 36e5 }));
    db.prepare('INSERT INTO claims(patient_id,hospital,proc,estimate,step,history,preauth_hours,created_at) VALUES(?,?,?,?,?,?,?,?)').run(pid, hospital, proc, est, step, json(hist), step >= 1 ? 6 : null, t0);
  };
  addClaim(ids[0].id, 'District hospital, Nandyal', 'Angiography', 45000, 2);
  addClaim(ids[2].id, 'Teaching hospital, Kurnool', 'Cardiac stenting', 180000, 0);
  addClaim(ids[5].id, 'Area hospital, Banaganapalle', 'Diabetic foot care', 22000, 4);
  db.prepare('INSERT INTO grievances(patient_id,ticket,category,text,step,created_at) VALUES(?,?,?,?,?,?)').run(ids[0].id, `JK-${new Date().getFullYear()}-00001`, 'Delay', 'Pre-authorisation is taking longer than promised.', 0, Date.now() - DAY);

  db.prepare('INSERT INTO rehab(patient_id,plan,times,started_at) VALUES(?,?,?,?)').run(ids[1].id, 'heart', json(['07:00', '18:00']), Date.now() - 6 * DAY);
  for (let i = 1; i <= 5; i++) {
    db.prepare('INSERT INTO rehab_logs(patient_id,day,done,pain) VALUES(?,?,?,?)').run(ids[1].id, dayKey(new Date(Date.now() - i * DAY)), json([0, 1, 2, 3, 4].slice(0, 2 + (i % 4))), i % 3);
  }
  addRecord(db, ids[1].id, 'rehab', 'Started heart rehab plan');
  // mother and child demo: a pregnant woman at week 22 with one antenatal visit, and an infant with early vaccines given and later ones due
  const mom = ids.find((x) => x.name === 'Saraswathi'), lmp = Date.now() - 22 * 7 * DAY;
  const pregId = Number(db.prepare('INSERT INTO pregnancies(patient_id,lmp,by_user,created_at) VALUES(?,?,?,?)').run(mom.id, lmp, vol, lmp).lastInsertRowid);
  db.prepare('INSERT INTO anc_visits(pregnancy_id,patient_id,by_user,at,week,bp_sys,bp_dia,weight,hb,danger,td,ifa,level) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(pregId, mom.id, vol, lmp + 9 * 7 * DAY, 9, 118, 76, 51, 10.4, '[]', 1, 1, 'high');
  const baby = ids.find((x) => x.name === 'Sunitha'), dob = Date.now() - 100 * DAY;
  const kid = Number(db.prepare('INSERT INTO children(guardian_id,name,dob,sex,created_by,created_at) VALUES(?,?,?,?,?,?)').run(baby.id, 'Baby Sunitha', dob, 'F', vol, dob).lastInsertRowid);
  for (const [k, d] of [['BCG', 0], ['OPV0', 0], ['HEPB0', 1], ['OPV1', 43], ['PENTA1', 43], ['ROTA1', 43], ['FIPV1', 43], ['PCV1', 43]]) db.prepare('INSERT INTO child_vaccines(child_id,vaccine,given_at,by_user) VALUES(?,?,?,?)').run(kid, k, dob + d * DAY, vol);

  // fever case reports so the outbreak page has something to show: Koilkuntla is on alert, Banaganapalle on watch, Nandyal normal
  const fever = (village, ago, sym, days = 2, temp = 101) => db.prepare('INSERT INTO fever_cases(at,village,by_user,days,temp_f,symptoms) VALUES(?,?,?,?,?,?)').run(Date.now() - ago * DAY, village, vol, days, temp, json(sym));
  [0.1, 0.4, 0.9, 1.3, 1.8, 2.4].forEach((a, i) => fever('Koilkuntla', a, { rash: i < 4, bodyache: true, headache: i % 2 === 0 }, i < 2 ? 5 : 2, 102));
  [5, 9].forEach((a) => fever('Koilkuntla', a, { cough: true }));
  [0.3, 1.1, 2.2].forEach((a) => fever('Banaganapalle', a, { cough: true, chills: true }));
  [4, 6, 8, 10, 12, 13].forEach((a) => fever('Banaganapalle', a, { cough: true }));
  fever('Nandyal', 1.5, { headache: true }); [6, 11].forEach((a) => fever('Nandyal', a, { headache: true }));

  require('./services/blood').seedBlood(db, { ids, vol, docs, admin });
  if (process.env.SEED_DEMO_BEDS === '1') require('./services/hospitals').seedDemoBeds(db);   // labelled demo figures, off by default
  if (process.env.SEED_DEMO_DISTRICT === '1') require('./services/districtDemo').seedDistrictDemo(db, { vol });   // ~180 invented people for the district dashboards, off by default

  return { citizen, vol, docs, admin };
}
module.exports = { seed, PASS };

if (require.main === module) {
  const config = require('./config');
  const { createDb } = require('./db');
  const db = createDb(config.dbPath);
  if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) { console.log('Database already has users. Delete data/ to reseed.'); process.exit(0); }
  seed(db);
  console.log('Seeded. Demo logins (password demo1234): citizen 9000000001, volunteer 9000000010, doctors 9000000020/21/22, admin 9000000099');
}
