'use strict';
const VILLAGES = { Banaganapalle: [15.3167, 78.2333], Koilkuntla: [15.2333, 78.3167], Nandyal: [15.4786, 78.4836] };
const HOSPITALS = [
  ['District hospital, Nandyal', 'District hospital', 15.48, 78.487],
  ['Area hospital, Banaganapalle', 'Area hospital', 15.319, 78.23],
  ['CHC, Koilkuntla', 'Community health centre', 15.233, 78.317],
  ['Teaching hospital, Kurnool', 'Teaching hospital', 15.8281, 78.0373]
];

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function nearestHospitals(db, lat, lng) {
  return db.prepare('SELECT * FROM hospitals').all()
    .map((h) => ({ ...h, km: Math.round(haversineKm(lat, lng, h.lat, h.lng) * 10) / 10 }))
    .sort((a, b) => a.km - b.km);
}

// 6 minutes dispatch plus travel at an average 40 km/h on rural roads.
const etaMinutes = (km) => Math.round(6 + (km / 40) * 60);

// Sample empanelment data, NOT the official network list. Replace with the real Dr. NTR Vaidya Seva / PM-JAY hospital lists before real use.
// schemes: 'ntr' = Dr. NTR Vaidya Seva, 'pmjay' = Ayushman Bharat PM-JAY (also used for Vay Vandana).
const HOSPITAL_META = {
  'District hospital, Nandyal': { schemes: ['ntr', 'pmjay'], specialties: ['general', 'maternity', 'surgery', 'ortho', 'cardiac', 'dialysis'] },
  'Area hospital, Banaganapalle': { schemes: ['ntr', 'pmjay'], specialties: ['general', 'maternity', 'surgery', 'diabetes'] },
  'CHC, Koilkuntla': { schemes: ['ntr', 'pmjay'], specialties: ['general', 'maternity'] },
  'Teaching hospital, Kurnool': { schemes: ['ntr', 'pmjay'], specialties: ['general', 'maternity', 'surgery', 'ortho', 'cardiac', 'neuro', 'cancer', 'dialysis', 'diabetes'] }
};
const NEEDS = ['general', 'maternity', 'surgery', 'ortho', 'cardiac', 'neuro', 'cancer', 'dialysis', 'diabetes'];

function seedHospitals(db) {
  if (!db.prepare('SELECT COUNT(*) c FROM hospitals').get().c) {
    const ins = db.prepare('INSERT INTO hospitals(name,kind,lat,lng) VALUES(?,?,?,?)');
    for (const h of HOSPITALS) ins.run(...h);
  }
  // the built-in list is a sample, not an official directory; say so, and all four are government facilities
  const names = HOSPITALS.map((h) => h[0]), ph = names.map(() => '?').join(',');
  db.prepare(`UPDATE hospitals SET ownership='government' WHERE ownership IS NULL AND name IN (${ph})`).run(...names);
  db.prepare(`UPDATE hospitals SET listing='sample' WHERE listing IS NULL AND name IN (${ph})`).run(...names);
  // also fills databases created before empanelment data existed
  const up = db.prepare('UPDATE hospitals SET schemes=?, specialties=? WHERE name=? AND schemes IS NULL');
  for (const [name, m] of Object.entries(HOSPITAL_META)) up.run(JSON.stringify(m.schemes), JSON.stringify(m.specialties), name);
  require('./transport').seedProviders(db);   // sample ambulance providers, labelled as sample
}

const list = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };

/**
 * Hospitals that take a scheme, nearest first; those offering `need` come before the rest.
 * Pure: rows are hospitals rows, so it can be tested without a database.
 */
function rankHospitals(rows, lat, lng, { scheme = 'any', need = 'any' } = {}) {
  const key = scheme === 'vay_vandana' ? 'pmjay' : scheme;
  return rows
    .map((h) => ({ id: h.id, name: h.name, kind: h.kind, lat: h.lat, lng: h.lng, schemes: list(h.schemes), specialties: list(h.specialties), km: Math.round(haversineKm(lat, lng, h.lat, h.lng) * 10) / 10 }))
    .filter((h) => key === 'any' || h.schemes.includes(key))
    .map((h) => ({ ...h, matches: need === 'any' || h.specialties.includes(need) }))
    .sort((a, b) => (b.matches - a.matches) || (a.km - b.km));
}

module.exports = { VILLAGES, HOSPITALS, HOSPITAL_META, NEEDS, haversineKm, nearestHospitals, etaMinutes, seedHospitals, rankHospitals };
