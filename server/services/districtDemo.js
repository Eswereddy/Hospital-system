'use strict';
/**
 * Optional demo population for the district dashboards (SEED_DEMO_DISTRICT=1). About 180 invented people across the three villages with
 * screenings, pregnancies, children's vaccines, fever history, home medicines and hospital stock. Every person is marked `sample`, so they are
 * left out of the real counts and appear only when the officer asks to include demo people. Deterministic (fixed random seed).
 */
const { createPatient } = require('../routes/people');
const { scoreRisk } = require('./risk');
const { VACCINES } = require('./mch');
const { json } = require('../db');
const { setStock } = require('./district');

const DAY = 864e5;
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function seedDistrictDemo(db, { vol = null, now = Date.now() } = {}) {
  const rnd = rng(2047), pick = (a) => a[Math.floor(rnd() * a.length)], between = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const villages = { Banaganapalle: 0.8, Koilkuntla: 1.25, Nandyal: 0.7 };   // relative burden: Koilkuntla is worst
  const people = [];
  let n = 0;
  for (const [village, burden] of Object.entries(villages)) {
    for (let i = 0; i < 60; i++) {
      const sex = i % 2 ? 'F' : 'M', age = sex === 'F' && i % 4 === 1 ? between(19, 38) : between(18, 70);
      const id = createPatient(db, { name: `Demo Person ${++n}`, age, sex, village }, { createdBy: vol, sample: true });
      db.prepare('UPDATE patients SET created_at=? WHERE id=?').run(now - between(30, 400) * DAY, id);
      people.push({ id, age, sex, village });
      if (rnd() < (village === 'Koilkuntla' ? 0.55 : 0.8)) {        // fewer people screened in Koilkuntla
        const hot = rnd() < 0.15 * burden;
        const input = { age, sex, sys: hot ? between(140, 182) : between(104, 138), dia: hot ? between(88, 112) : between(66, 86), glu: rnd() < 0.85 ? (hot ? between(130, 260) : between(80, 130)) : 0, gtype: pick(['fasting', 'random']),
          waist: between(68, 96), ht: between(150, 178), wt: between(46, 84), act: pick(['active', 'active', 'active', 'active', 'some', 'none']), fam: pick(['none', 'none', 'none', 'one']), tob: rnd() < 0.14, sym: {} };
        const res = scoreRisk(input);
        db.prepare('INSERT INTO screenings(patient_id,by_user,at,input,result,level) VALUES(?,?,?,?,?,?)').run(id, vol, now - between(1, 220) * DAY, json(input), json(res), res.level);
      }
    }
  }
  let preg = 0, kids = 0;
  for (const village of Object.keys(villages)) {
    const women = people.filter((p) => p.village === village && p.sex === 'F' && p.age >= 19 && p.age <= 38);
    for (const w of women.slice(0, 8)) {
      const weeks = between(6, 38), lmp = now - weeks * 7 * DAY, active = weeks < 38 || rnd() < 0.5;
      const pid = Number(db.prepare('INSERT INTO pregnancies(patient_id,lmp,status,ended_at,by_user,created_at) VALUES(?,?,?,?,?,?)').run(w.id, lmp, active ? 'active' : 'delivered', active ? null : now - between(5, 60) * DAY, vol, lmp + 4 * 7 * DAY).lastInsertRowid);
      const coverage = village === 'Koilkuntla' ? 0.45 : 0.85;
      for (const wk of [8, 16, 30, 37]) {
        if (wk > weeks || rnd() > coverage) continue;
        const bad = rnd() < 0.2, dang = rnd() < 0.07 ? ['headache_vision'] : [];
        db.prepare('INSERT INTO anc_visits(pregnancy_id,patient_id,by_user,at,week,bp_sys,bp_dia,weight,hb,danger,td,ifa,level) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(pid, w.id, vol, lmp + wk * 7 * DAY, wk, bad ? between(142, 158) : between(104, 128), bad ? between(92, 100) : between(66, 82), between(48, 70), (rnd() < 0.4 ? between(88, 109) : between(110, 132)) / 10, json(dang), 1, 1, 'normal');
      }
      preg++;
    }
    for (const g of women.slice(8, 15)) {
      for (let c = 0; c < 2; c++) {
        const months = between(1, 40), dob = now - months * 30 * DAY;
        const cid = Number(db.prepare('INSERT INTO children(guardian_id,name,dob,sex,created_by,created_at) VALUES(?,?,?,?,?,?)').run(g.id, `Child ${g.id}-${c}`, dob, pick(['M', 'F']), vol, dob).lastInsertRowid);
        const comply = village === 'Koilkuntla' ? 0.62 : 0.93;
        for (const v of VACCINES) { const due = dob + v.days * DAY; if (due + 14 * DAY < now && rnd() < comply) db.prepare('INSERT INTO child_vaccines(child_id,vaccine,given_at,by_user) VALUES(?,?,?,?)').run(cid, v.k, due + between(0, 9) * DAY, vol); }
        kids++;
      }
    }
  }
  const mothers = { length: kids };
  // twelve weeks of fever reports so the trend charts have a history (the base seed already has the last two weeks)
  for (const village of Object.keys(villages)) for (let w = 3; w < 12; w++) for (let i = 0; i < between(0, 3); i++)
    db.prepare('INSERT INTO fever_cases(at,village,by_user,days,temp_f,symptoms) VALUES(?,?,?,?,?,?)').run(now - (w * 7 + between(0, 6)) * DAY, village, vol, between(1, 4), 100 + between(0, 3), json({ cough: rnd() < 0.5, headache: rnd() < 0.4, bodyache: rnd() < 0.3 }));
  // medicines people keep at home: several common ones, and two rare ones that must never be named
  const common = [['Metformin 500 mg', '500 mg'], ['Amlodipine 5 mg', '5 mg'], ['Atorvastatin 10 mg', '10 mg'], ['Telmisartan 40 mg', '40 mg']];
  people.filter((p) => p.age >= 45).slice(0, 50).forEach((p, i) => {
    const [name, dose] = i < 48 ? common[i % 4] : ['Rare drug (single patient)', '1 mg'];
    db.prepare('INSERT INTO medicines(patient_id,name,dose,times,per_dose,stock,created_at) VALUES(?,?,?,?,?,?,?)').run(p.id, name, dose, json(['09:00', '21:00']), 1, p.village === 'Koilkuntla' && i % 3 === 0 ? between(2, 12) : between(20, 80), now);
  });
  // hospital stock: Area hospital low on metformin, CHC out of ORS and low on insulin, one old entry, the rest fine
  const hid = Object.fromEntries(db.prepare('SELECT id,name FROM hospitals').all().map((h) => [h.name.split(',')[0], h.id]));
  const full = (h, over = {}) => setStock(db, hid[h], Object.fromEntries(['paracetamol', 'ors', 'zinc', 'metformin', 'amlodipine', 'atorvastatin', 'insulin', 'ifa', 'amoxicillin', 'salbutamol', 'oxytocin', 'mgso4'].map((k) => [k, over[k] || { quantity: 900, daily_use: 20 }])), null, 'demo', now);
  full('District hospital'); full('Teaching hospital');
  full('Area hospital', { metformin: { quantity: 60, daily_use: 20 } });
  full('CHC', { ors: { quantity: 0, daily_use: 12 }, insulin: { quantity: 8, daily_use: 3 }, oxytocin: { quantity: 40, daily_use: 1 } });
  db.prepare("UPDATE medicine_stock SET updated_at=? WHERE hospital_id=? AND med IN('zinc','salbutamol')").run(now - 10 * DAY, hid.CHC);
  return { people: people.length, pregnancies: preg, children: mothers.length };
}
module.exports = { seedDistrictDemo };
