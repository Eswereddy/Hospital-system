'use strict';
/**
 * Smart Blood Donor Network.
 *
 * Rules (who can give to whom, who may donate now) are fixed code, never AI. A donor's phone number is only shown after the
 * donor accepts a request, and the requester's number only goes to donors who accepted. Blood bank stock is whatever hospital
 * staff last typed in, so every stock row carries its age. Final fitness to donate is always decided by the blood bank's
 * medical officer; the checks here only avoid pointless alerts.
 *
 * Services return { error: 'code' } for expected failures; the routes turn codes into HTTP errors.
 */
const { haversineKm, VILLAGES } = require('./geo');
const { notifyUser, notifyRole } = require('../events');
const { sendSms } = require('./notify');

const GROUPS = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];
// donor group -> recipient groups it can safely give red cells to
const GIVES = {
  'O-': GROUPS,
  'O+': ['O+', 'A+', 'B+', 'AB+'],
  'A-': ['A-', 'A+', 'AB-', 'AB+'],
  'A+': ['A+', 'AB+'],
  'B-': ['B-', 'B+', 'AB-', 'AB+'],
  'B+': ['B+', 'AB+'],
  'AB-': ['AB-', 'AB+'],
  'AB+': ['AB+']
};
const donorGroupsFor = (recipient) => GROUPS.filter((g) => GIVES[g].includes(recipient));
const isGroup = (g) => GROUPS.includes(g);

// Sample values in line with common Indian blood bank practice (men every 3 months, women every 4). Confirm with your blood bank / NBTC before real use.
const RULES = { minAge: 18, maxAge: 65, gapDays: { M: 90, F: 120 } };
const DAY = 864e5;
const WINDOW_H = { emergency: 24, urgent: 72, planned: 168 };
const MAX_NOTIFY = 25;
const DEFAULT_RADIUS_KM = 50;
const STALE_MS = 48 * 3600e3;

const L = (lang, en, te) => (lang === 'te' ? te : en);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'Donor';

const DONOR_SQL = `SELECT d.*, p.name, p.age, p.sex, p.village, p.user_id, u.lang,
  EXISTS(SELECT 1 FROM pregnancies g WHERE g.patient_id=p.id AND g.status='active') AS pregnant
  FROM blood_donors d JOIN patients p ON p.id=d.patient_id LEFT JOIN users u ON u.id=p.user_id`;

/** d: { age, sex, last_donated, pregnant } */
function eligibility(d, now = Date.now()) {
  const reasons = [];
  if (d.age < RULES.minAge) reasons.push({ code: 'too_young', en: 'Blood donors must be 18 or older.', te: 'రక్తదాతకు కనీసం 18 ఏళ్లు ఉండాలి.' });
  if (d.age > RULES.maxAge) reasons.push({ code: 'too_old', en: 'This network lists donors up to age 65.', te: 'ఈ వ్యవస్థలో 65 ఏళ్ల వరకు ఉన్నవారే రక్తదాతలుగా ఉంటారు.' });
  if (d.pregnant) reasons.push({ code: 'pregnant', en: 'Donation is not advised during pregnancy.', te: 'గర్భధారణ సమయంలో రక్తదానం చేయకూడదు.' });
  let next = null;
  if (d.last_donated) {
    const t = d.last_donated + (RULES.gapDays[d.sex] || RULES.gapDays.F) * DAY;
    if (t > now) { next = t; reasons.push({ code: 'recent', en: 'Donated recently. Wait until the next possible date.', te: 'ఇటీవల రక్తదానం చేశారు. తదుపరి సాధ్యమయ్యే తేదీ వరకు వేచి ఉండండి.' }); }
  }
  return { ok: !reasons.length, reasons, next_eligible: next };
}

function pointOf(o) {
  if (!o) return null;
  if (num(o.lat) && num(o.lng)) return [o.lat, o.lng];
  return VILLAGES[o.village] || null;
}
const km1 = (a, b) => (a && b ? Math.round(haversineKm(a[0], a[1], b[0], b[1]) * 10) / 10 : null);

/**
 * Pure. rows are donor rows (see DONOR_SQL); req: { blood_group, lat, lng, village }.
 * Keeps available, eligible donors whose group can be given to req.blood_group and who are within radius,
 * nearest first (ties: same group, then verified).
 */
function matchDonors(rows, req, { radiusKm = DEFAULT_RADIUS_KM, now = Date.now() } = {}) {
  const ok = new Set(donorGroupsFor(req.blood_group));
  const here = pointOf(req);
  const out = [];
  for (const d of rows) {
    if (!d.available || !ok.has(d.blood_group) || !eligibility(d, now).ok) continue;
    const km = km1(here, pointOf(d));
    if (km != null) { if (km > radiusKm) continue; } else if (here && !(req.village && d.village === req.village)) continue;
    out.push({ row: d, km, exact: d.blood_group === req.blood_group });
  }
  return out.sort((a, b) => ((a.km ?? Infinity) - (b.km ?? Infinity)) || (b.exact - a.exact) || (!!b.row.verified_at - !!a.row.verified_at));
}
/** What other people may see about a donor: no phone, no surname. */
const publicDonor = (m) => ({ donor_id: m.row.id, first_name: firstName(m.row.name), village: m.row.village, blood_group: m.row.blood_group, exact: m.exact, verified: !!m.row.verified_at, km: m.km, donations: m.row.donations });

function donorView(db, patientId, now = Date.now()) {
  const d = db.prepare(`${DONOR_SQL} WHERE d.patient_id=?`).get(patientId);
  if (!d) return null;
  const by = d.verified_by ? db.prepare('SELECT name FROM users WHERE id=?').get(d.verified_by) : null;
  return {
    id: d.id, patient_id: d.patient_id, name: d.name, village: d.village, blood_group: d.blood_group, available: !!d.available, phone: d.phone,
    last_donated: d.last_donated, donations: d.donations, lat: d.lat, lng: d.lng,
    verified: d.verified_at ? { at: d.verified_at, by: by ? by.name : null, method: d.verify_method, note: d.verify_note } : null,
    eligibility: eligibility(d, now)
  };
}

/* ---------- blood banks ---------- */
function banksFor(db, group, origin, now = Date.now()) {
  const here = pointOf(origin);
  const ok = group && isGroup(group) ? donorGroupsFor(group) : GROUPS;
  const stock = new Map();
  for (const s of db.prepare('SELECT * FROM blood_stock').all()) {
    if (!stock.has(s.hospital_id)) stock.set(s.hospital_id, []);
    stock.get(s.hospital_id).push(s);
  }
  return db.prepare('SELECT * FROM hospitals').all().map((h) => {
    const rows = stock.get(h.id) || [];
    const units = Object.fromEntries(rows.map((s) => [s.blood_group, s.units]));
    const updated = rows.reduce((m, s) => Math.max(m, s.updated_at), 0) || null;
    return {
      id: h.id, name: h.name, kind: h.kind, km: km1(here, [h.lat, h.lng]), tracked: rows.length > 0, stock: units,
      exact: group ? (units[group] ?? 0) : null, compatible: ok.reduce((n, g) => n + (units[g] || 0), 0),
      updated_at: updated, stale: !updated || now - updated > STALE_MS
    };
  }).sort((a, b) => ((b.compatible > 0) - (a.compatible > 0)) || ((a.km ?? Infinity) - (b.km ?? Infinity)));
}

/** stock: { 'O+': 5, ... }, already validated by the route (known groups, integers 0..999). */
function setStock(db, hospitalId, stock, userId, now = Date.now()) {
  const up = db.prepare(`INSERT INTO blood_stock(hospital_id,blood_group,units,updated_at,updated_by) VALUES(?,?,?,?,?)
    ON CONFLICT(hospital_id,blood_group) DO UPDATE SET units=excluded.units, updated_at=excluded.updated_at, updated_by=excluded.updated_by`);
  db.transaction(() => { for (const [g, n] of Object.entries(stock)) up.run(hospitalId, g, n, now, userId); })();
}

/* ---------- requests ---------- */
function expireOld(db, now = Date.now()) {
  db.prepare("UPDATE blood_requests SET status='expired', closed_at=? WHERE status='open' AND expires_at<?").run(now, now);
}

function notifyDonor(db, r, hospital, m) {
  const d = m.row, units = `${r.units} unit${r.units > 1 ? 's' : ''}`;
  const where = hospital ? hospital.name : (r.village || '');
  const near = m.km != null ? `, about ${m.km} km from you` : '';
  const nearTe = m.km != null ? `సుమారు ${m.km} కి.మీ. దూరంలో, ` : '';
  const word = { emergency: 'Emergency', urgent: 'Urgent', planned: 'Planned' }[r.urgency];
  const wordTe = { emergency: 'అత్యవసర', urgent: 'తక్షణ', planned: 'ముందస్తు' }[r.urgency];
  const lang = d.lang === 'te' ? 'te' : 'en';
  const title = L(lang, `Blood needed: ${r.blood_group} (${units})`, `రక్తం కావాలి: ${r.blood_group} (${r.units} యూనిట్లు)`);
  const body = L(lang, `${word} request${where ? ` at ${where}` : ''}${near}. Open the Blood tab to accept or decline.`, `${wordTe} రక్త అభ్యర్థన${where ? `, ${where}` : ''}, ${nearTe}ఆమోదించడానికి లేదా తిరస్కరించడానికి "రక్తదానం" ట్యాబ్ తెరవండి.`);
  if (d.user_id) notifyUser(db, d.user_id, { kind: 'blood', title, body, dedupe: `blood:${r.id}` });
  else {
    // the donor was registered by a village volunteer and has no login: ask the volunteer to phone them
    notifyRole(db, 'volunteer', { kind: 'blood', title: `Blood needed (${r.blood_group}): ${firstName(d.name)} may be able to help`, body: `${d.name}, ${d.village}, phone ${d.phone}${near}. Call them, then answer for them in the person's Blood tab.`, dedupe: `blood:${r.id}:d${d.id}` }, d.village);
  }
  if (r.urgency !== 'planned') sendSms(d.phone, `Jeevan Kavach: ${r.blood_group} blood needed${where ? ` at ${where}` : ''}. Open the app (Blood tab) to accept or decline.`).catch(() => {});
}

function createRequest(db, user, d, now = Date.now()) {
  const hospital = d.hospital_id ? db.prepare('SELECT * FROM hospitals WHERE id=?').get(d.hospital_id) : null;
  if (d.hospital_id && !hospital) return { error: 'no_hospital' };
  const village = d.village || user.village || null;
  let lat = null, lng = null;
  if (num(d.lat) && num(d.lng)) { lat = d.lat; lng = d.lng; } else { const p = hospital ? [hospital.lat, hospital.lng] : pointOf({ village }); if (p) [lat, lng] = p; }
  const id = Number(db.prepare(`INSERT INTO blood_requests(requester_id,requester_name,contact_phone,patient_name,for_patient_id,blood_group,units,urgency,hospital_id,village,lat,lng,note,created_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(user.id, user.name, d.contact_phone || user.phone, d.patient_name || null, d.for_patient_id || null, d.blood_group, d.units, d.urgency, hospital ? hospital.id : null, village, lat, lng, d.note || null, now, now + WINDOW_H[d.urgency] * 3600e3).lastInsertRowid);
  const r = db.prepare('SELECT * FROM blood_requests WHERE id=?').get(id);

  const rows = db.prepare(DONOR_SQL).all().filter((x) => x.user_id !== user.id && x.patient_id !== (d.for_patient_id || -1));
  const ranked = matchDonors(rows, { blood_group: r.blood_group, lat, lng, village }, { radiusKm: d.radius_km || DEFAULT_RADIUS_KM, now });
  const top = ranked.slice(0, MAX_NOTIFY);
  const ins = db.prepare('INSERT OR IGNORE INTO blood_responses(request_id,donor_id,km,notified_at) VALUES(?,?,?,?)');
  for (const m of top) { ins.run(id, m.row.id, m.km, now); notifyDonor(db, r, hospital, m); }
  if (r.urgency === 'emergency') {
    const n = { kind: 'blood', title: `Emergency blood request: ${r.blood_group} (${r.units} unit${r.units > 1 ? 's' : ''})`, body: `${hospital ? hospital.name : village || 'District'}. ${top.length} donor(s) alerted.`, dedupe: `blood-staff:${id}` };
    notifyRole(db, 'admin', n); if (village) notifyRole(db, 'volunteer', n, village);
  }
  return { id, matched: ranked.length, notified: top.length, donors: ranked.map(publicDonor), banks: banksFor(db, r.blood_group, { lat, lng, village }, now) };
}

/** access: { requester, staff, donorId } */
function requestView(db, r, access = {}) {
  const hosp = r.hospital_id ? db.prepare('SELECT name FROM hospitals WHERE id=?').get(r.hospital_id) : null;
  const resp = db.prepare(`SELECT s.*, d.blood_group, d.phone, d.verified_at, p.name, p.village FROM blood_responses s
    JOIN blood_donors d ON d.id=s.donor_id JOIN patients p ON p.id=d.patient_id WHERE s.request_id=? ORDER BY s.km IS NULL, s.km`).all(r.id);
  const yes = (x) => x.status === 'accepted' || x.status === 'donated';
  const out = {
    id: r.id, blood_group: r.blood_group, units: r.units, urgency: r.urgency, status: r.status, hospital_id: r.hospital_id, hospital: hosp ? hosp.name : null,
    village: r.village, patient_name: r.patient_name, note: r.note, requester_name: r.requester_name, created_at: r.created_at, expires_at: r.expires_at, closed_at: r.closed_at,
    counts: { notified: resp.length, accepted: resp.filter(yes).length, declined: resp.filter((x) => x.status === 'declined').length, donated: resp.filter((x) => x.status === 'donated').length },
    mine: !!access.requester
  };
  if (access.requester || access.staff) {
    out.contact = { name: r.requester_name, phone: r.contact_phone };
    out.donors = resp.map((x) => ({ donor_id: x.donor_id, first_name: firstName(x.name), village: x.village, blood_group: x.blood_group, status: x.status, km: x.km, verified: !!x.verified_at, ...(yes(x) ? { name: x.name, phone: x.phone } : {}) }));
  }
  if (access.donorId) {
    const mine = resp.find((x) => x.donor_id === access.donorId);
    if (mine) { out.my = { status: mine.status, km: mine.km }; if (yes(mine)) out.contact = { name: r.requester_name, phone: r.contact_phone }; }
  }
  return out;
}

/** donor: a DONOR_SQL row. response: 'accept' | 'decline' */
function respond(db, requestId, donor, response, now = Date.now()) {
  expireOld(db, now);
  const r = db.prepare('SELECT * FROM blood_requests WHERE id=?').get(requestId);
  if (!r) return { error: 'not_found' };
  const s = db.prepare('SELECT * FROM blood_responses WHERE request_id=? AND donor_id=?').get(r.id, donor.id);
  if (!s) return { error: 'not_matched' };
  if (s.status === 'donated') return { error: 'already_donated' };
  if (r.status !== 'open') return { error: 'closed' };
  if (response === 'accept') {
    if (!donor.available) return { error: 'unavailable' };
    if (!eligibility(donor, now).ok) return { error: 'not_eligible' };
  }
  const status = response === 'accept' ? 'accepted' : 'declined';
  db.prepare('UPDATE blood_responses SET status=?, responded_at=? WHERE request_id=? AND donor_id=?').run(status, now, r.id, donor.id);
  if (status === 'accepted') notifyUser(db, r.requester_id, { kind: 'blood', title: `${firstName(donor.name)} can donate ${donor.blood_group} blood`, body: 'Open the Blood tab to see the contact number.', dedupe: `blood-accept:${r.id}:${donor.id}` });
  return { ok: true, status, contact: status === 'accepted' ? { name: r.requester_name, phone: r.contact_phone } : null };
}

const rec = (db, pid, title, detail, at) => db.prepare("INSERT INTO records(patient_id,at,type,title,detail) VALUES(?,?,'blood',?,?)").run(pid, at, title, detail);

/** Close a request as fulfilled. Donors in donorIds who had accepted are recorded as having donated (starts their waiting period). */
function fulfil(db, r, donorIds = [], now = Date.now()) {
  if (r.status !== 'open') return { error: 'closed' };
  let recorded = 0;
  db.transaction(() => {
    for (const did of new Set(donorIds)) {
      const s = db.prepare('SELECT * FROM blood_responses WHERE request_id=? AND donor_id=?').get(r.id, did);
      if (!s || s.status !== 'accepted') continue;
      const d = db.prepare('SELECT * FROM blood_donors WHERE id=?').get(did);
      db.prepare("UPDATE blood_responses SET status='donated', responded_at=? WHERE request_id=? AND donor_id=?").run(now, r.id, did);
      db.prepare('UPDATE blood_donors SET last_donated=?, donations=donations+1, updated_at=? WHERE id=?').run(now, now, did);
      rec(db, d.patient_id, `Blood donated (${d.blood_group})`, `Request #${r.id}`, now);
      recorded++;
    }
    db.prepare("UPDATE blood_requests SET status='fulfilled', closed_at=? WHERE id=?").run(now, r.id);
  })();
  return { ok: true, recorded };
}

function cancel(db, r, now = Date.now()) {
  if (r.status !== 'open') return { error: 'closed' };
  db.prepare("UPDATE blood_requests SET status='cancelled', closed_at=? WHERE id=?").run(now, r.id);
  for (const x of db.prepare(`SELECT p.user_id FROM blood_responses s JOIN blood_donors d ON d.id=s.donor_id JOIN patients p ON p.id=d.patient_id WHERE s.request_id=? AND s.status='accepted' AND p.user_id IS NOT NULL`).all(r.id)) {
    notifyUser(db, x.user_id, { kind: 'blood', title: `Blood request #${r.id} was cancelled`, body: 'Thank you for being ready to help. No need to go.', dedupe: `blood-cancel:${r.id}` });
  }
  return { ok: true };
}

function summary(db, now = Date.now()) {
  const rows = db.prepare(DONOR_SQL).all();
  const byGroup = GROUPS.map((g) => {
    const x = rows.filter((d) => d.blood_group === g);
    return { group: g, donors: x.length, ready: x.filter((d) => d.available && eligibility(d, now).ok).length, verified: x.filter((d) => d.verified_at).length };
  });
  const one = (sql, ...a) => db.prepare(sql).get(...a).c;
  const low = [];
  for (const b of banksFor(db, null, null, now)) {
    if (!b.tracked) continue;
    for (const g of GROUPS) if ((b.stock[g] || 0) <= 2) low.push({ hospital: b.name, group: g, units: b.stock[g] || 0, stale: b.stale });
  }
  return {
    donors: { total: rows.length, ready: byGroup.reduce((n, g) => n + g.ready, 0), verified: rows.filter((d) => d.verified_at).length, awaitingVerification: rows.filter((d) => !d.verified_at).length },
    byGroup,
    requests: { open: one("SELECT COUNT(*) c FROM blood_requests WHERE status='open' AND expires_at>=?", now), emergency: one("SELECT COUNT(*) c FROM blood_requests WHERE status='open' AND urgency='emergency' AND expires_at>=?", now), fulfilledLast30d: one("SELECT COUNT(*) c FROM blood_requests WHERE status='fulfilled' AND closed_at>=?", now - 30 * DAY) },
    lowStock: low
  };
}

/** Demo data: sample donors, blood bank stock and one open request. Called from the seed. */
function seedBlood(db, { ids, vol, docs, admin }) {
  const now = Date.now();
  const pid = (name) => ids.find((x) => x.name === name).id;
  const donors = [
    ['Mahesh', 'O+', 200, docs[0], 'lab_report'], ['Padmavathi', 'B+', 150, vol, 'donor_card'], ['Chandrudu', 'O-', null, docs[1], 'lab_report'],
    ['Anjaneyulu', 'A+', 400, vol, 'in_person'], ['Lalitha', 'B-', 60, vol, 'donor_card'], ['Obulesu', 'A+', null, null, null], ['Saraswathi', 'AB+', null, null, null]
  ];
  const ins = db.prepare('INSERT INTO blood_donors(patient_id,blood_group,available,last_donated,donations,phone,verified_at,verified_by,verify_method,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  donors.forEach(([name, g, ago, by, method], i) => ins.run(pid(name), g, 1, ago == null ? null : now - ago * DAY, ago == null ? 0 : 2, `90000001${String(i + 1).padStart(2, '0')}`, by ? now - 10 * DAY : null, by, method, vol, now - 20 * DAY, now - 20 * DAY));
  const hospitals = db.prepare('SELECT id,name FROM hospitals').all();
  const base = { 'O-': 2, 'O+': 9, 'A-': 1, 'A+': 7, 'B-': 0, 'B+': 6, 'AB-': 1, 'AB+': 3 };
  const up = db.prepare('INSERT INTO blood_stock(hospital_id,blood_group,units,updated_at,updated_by) VALUES(?,?,?,?,?)');
  hospitals.forEach((h, i) => {
    if (h.name.startsWith('CHC')) return; // a small centre that does not hold stock: shows "not tracked"
    for (const g of GROUPS) up.run(h.id, g, Math.max(0, base[g] * (i === 3 ? 3 : 1) - (i % 2)), now - (i === 1 ? 96 : 1) * 3600e3, admin);
  });
  const area = hospitals.find((h) => h.name.startsWith('Area')), g = (name) => db.prepare('SELECT id FROM blood_donors WHERE patient_id=?').get(pid(name)).id;
  const rid = Number(db.prepare(`INSERT INTO blood_requests(requester_id,requester_name,contact_phone,patient_name,blood_group,units,urgency,hospital_id,village,lat,lng,note,created_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(vol, 'Lakshmi (ASHA)', '9000000010', 'Ramulamma', 'B+', 2, 'urgent', area.id, 'Banaganapalle', 15.319, 78.23, 'Delivery next week, doctor asked for 2 units', now - 2 * 3600e3, now + 70 * 3600e3).lastInsertRowid);
  const rs = db.prepare('INSERT INTO blood_responses(request_id,donor_id,status,km,notified_at,responded_at) VALUES(?,?,?,?,?,?)');
  rs.run(rid, g('Padmavathi'), 'accepted', 13.3, now - 2 * 3600e3, now - 3600e3);
  rs.run(rid, g('Mahesh'), 'notified', 31, now - 2 * 3600e3, null);
}

module.exports = { GROUPS, GIVES, RULES, WINDOW_H, MAX_NOTIFY, DEFAULT_RADIUS_KM, DONOR_SQL, donorGroupsFor, isGroup, eligibility, pointOf, matchDonors, publicDonor, donorView, banksFor, setStock, expireOld, createRequest, requestView, respond, fulfil, cancel, summary, seedBlood, firstName };
