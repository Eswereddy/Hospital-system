'use strict';
/**
 * Smart Hospital & Bed Availability.
 *
 * Honesty rules, enforced here and not left to the screens:
 *  - A bed count is "live" only when it was pushed by the hospital's own system (an authenticated feed) in the last 30 minutes.
 *  - A count typed in by hospital staff is "reported", with its age, for 6 hours. After that it is "stale" and must be confirmed by phone.
 *  - A hospital with no figures is "unknown". Nothing is ever estimated or filled in.
 *  - Demo figures (SEED_DEMO_BEDS=1) carry source 'demo', are labelled as demo and never count as fresh, so they cannot change a ranking.
 * Distances are straight-line (haversine) with a road factor, not routes. Navigation hands off to the phone's maps app.
 */
const crypto = require('node:crypto');
const { haversineKm, VILLAGES } = require('./geo');
const { notifyUser } = require('../events');

const WARDS = ['emergency', 'general', 'icu', 'nicu', 'maternity', 'ventilator'];
const FACILITIES = ['emergency', 'icu', 'nicu', 'ventilator', 'oxygen', 'dialysis', 'blood_bank', 'ct_scan', 'mri', 'xray', 'lab', 'ambulance', 'trauma', 'cath_lab', 'operation_theatre', 'pharmacy'];
const LIVE_MS = 30 * 60e3;
const FRESH_MS = 6 * 3600e3;
const REF_WINDOW_MIN = { emergency: 30, urgent: 120, routine: 1440 };   // how long a hospital has to answer before the referral shows "no reply"
const ROAD_FACTOR = 1.3, ROAD_KMH = 40;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const listOf = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const tel = (p) => (p ? String(p).replace(/[^\d+]/g, '') : null);

/* ---------- bed freshness ---------- */
function bedStatus(row, now = Date.now()) {
  if (!row) return 'unknown';
  if (row.source === 'demo') return 'demo';
  const age = now - row.updated_at;
  if (row.source === 'feed' && age <= LIVE_MS) return 'live';
  if (age <= FRESH_MS) return 'reported';
  return 'stale';
}
const isFresh = (s) => s === 'live' || s === 'reported';
const wardView = (row, now) => ({ total: row.total, available: row.available, status: bedStatus(row, now), source: row.source, updated_at: row.updated_at, age_min: Math.max(0, Math.round((now - row.updated_at) / 60000)) });

/* ---------- distance ---------- */
function originOf({ lat, lng, village } = {}) {
  if (num(lat) && num(lng)) return { point: [lat, lng], source: 'gps' };
  if (VILLAGES[village]) return { point: VILLAGES[village], source: 'village' };
  return { point: null, source: 'none' };
}
const approxMin = (km) => Math.round(((km * ROAD_FACTOR) / ROAD_KMH) * 60);
/** Hand off to the phone's maps app. Origin is sent only for a real GPS fix; otherwise the maps app uses the device location. */
const navigateUrl = (h, o) => `https://www.google.com/maps/dir/?api=1${o && o.source === 'gps' ? `&origin=${o.point[0]},${o.point[1]}` : ''}&destination=${h.lat},${h.lng}&travelmode=driving`;

function hospitalView(h, bedRows, o, hasFeed, now = Date.now()) {
  const beds = Object.fromEntries(bedRows.filter((b) => WARDS.includes(b.ward)).map((b) => [b.ward, wardView(b, now)]));
  const statuses = Object.values(beds).map((b) => b.status);
  const best = ['live', 'reported', 'stale', 'demo'].find((s) => statuses.includes(s)) || 'unknown';
  const km = o && o.point ? Math.round(haversineKm(o.point[0], o.point[1], h.lat, h.lng) * 10) / 10 : null;
  return {
    id: h.id, name: h.name, kind: h.kind, ownership: h.ownership || null, listing: h.listing || null, lat: h.lat, lng: h.lng, address: h.address || null,
    phone: h.phone || null, emergency_phone: h.emergency_phone || null, call: tel(h.emergency_phone || h.phone), open_24x7: h.open_24x7 == null ? null : !!h.open_24x7,
    facilities: listOf(h.facilities), specialties: listOf(h.specialties), schemes: listOf(h.schemes),
    km, approx_min: km == null ? null : approxMin(km), navigate_url: navigateUrl(h, o),
    beds, beds_status: best, beds_updated_at: bedRows.reduce((m, b) => Math.max(m, b.updated_at), 0) || null, has_feed: !!hasFeed
  };
}

const bedMap = (db) => {
  const m = new Map();
  for (const b of db.prepare('SELECT * FROM hospital_beds').all()) { if (!m.has(b.hospital_id)) m.set(b.hospital_id, []); m.get(b.hospital_id).push(b); }
  return m;
};

/** Nearby hospitals. With a ward filter, hospitals with fresh free beds come first, then unknown or stale, then fresh-but-full. Never hides a hospital because its data is missing. */
function directory(db, f = {}, now = Date.now()) {
  const o = originOf(f), beds = bedMap(db), feeds = new Set(db.prepare('SELECT hospital_id FROM hospital_feeds').all().map((x) => x.hospital_id));
  let rows = db.prepare('SELECT * FROM hospitals').all(), hiddenUnlisted = 0;
  if (f.ownership) rows = rows.filter((h) => h.ownership === f.ownership);
  if (f.q) rows = rows.filter((h) => h.name.toLowerCase().includes(String(f.q).toLowerCase()));
  if (f.facility) { const has = rows.filter((h) => listOf(h.facilities).includes(f.facility)); hiddenUnlisted = rows.filter((h) => !h.facilities).length; rows = has; }
  const views = rows.map((h) => hospitalView(h, beds.get(h.id) || [], o, feeds.has(h.id), now));
  const group = (v) => { if (!f.ward) return 1; const w = v.beds[f.ward]; if (!w || !isFresh(w.status)) return 1; return w.available > 0 ? 0 : 2; };
  views.sort((a, b) => (group(a) - group(b)) || ((a.km ?? Infinity) - (b.km ?? Infinity)) || a.name.localeCompare(b.name));
  return { origin: { source: o.source }, hospitals: views, hiddenUnlisted };
}
function hospitalById(db, id, f = {}, now = Date.now()) {
  const h = db.prepare('SELECT * FROM hospitals WHERE id=?').get(id);
  if (!h) return null;
  return hospitalView(h, db.prepare('SELECT * FROM hospital_beds WHERE hospital_id=?').all(id), originOf(f), !!db.prepare('SELECT 1 FROM hospital_feeds WHERE hospital_id=?').get(id), now);
}
const hospitalOfUser = (db, user) => (user.location ? db.prepare('SELECT * FROM hospitals WHERE name=?').get(user.location) : null);
const doctorsAt = (db, h) => db.prepare("SELECT id FROM users WHERE role='doctor' AND location=?").all(h.name);

/* ---------- writing hospital data ---------- */
/** wards: { icu: { total, available } }, validated by the caller. source: 'staff' or 'feed'. */
function setBeds(db, hospitalId, wards, { userId = null, source = 'staff', at = Date.now() } = {}) {
  const up = db.prepare(`INSERT INTO hospital_beds(hospital_id,ward,total,available,updated_at,updated_by,source) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(hospital_id,ward) DO UPDATE SET total=excluded.total, available=excluded.available, updated_at=excluded.updated_at, updated_by=excluded.updated_by, source=excluded.source`);
  db.transaction(() => { for (const [w, v] of Object.entries(wards)) up.run(hospitalId, w, v.total, v.available, at, userId, source); })();
}

const PROFILE_COLS = ['name', 'kind', 'ownership', 'lat', 'lng', 'address', 'phone', 'emergency_phone', 'open_24x7'];
function setProfile(db, id, patch) {
  const sets = [], args = [];
  for (const c of PROFILE_COLS) if (patch[c] !== undefined) { sets.push(`${c}=?`); args.push(c === 'open_24x7' ? (patch[c] ? 1 : 0) : patch[c]); }
  if (patch.facilities !== undefined) { sets.push('facilities=?'); args.push(JSON.stringify([...new Set(patch.facilities)])); }
  if (!sets.length) return;
  sets.push("listing=COALESCE(listing,'entered')");
  db.prepare(`UPDATE hospitals SET ${sets.join(', ')} WHERE id=?`).run(...args, id);
}
function createHospital(db, d) {
  const id = Number(db.prepare("INSERT INTO hospitals(name,kind,lat,lng,ownership,phone,emergency_phone,address,facilities,open_24x7,listing) VALUES(?,?,?,?,?,?,?,?,?,?,'entered')")
    .run(d.name, d.kind, d.lat, d.lng, d.ownership, d.phone || null, d.emergency_phone || null, d.address || null, d.facilities ? JSON.stringify([...new Set(d.facilities)]) : null, d.open_24x7 == null ? null : (d.open_24x7 ? 1 : 0)).lastInsertRowid);
  return id;
}

/* ---------- feeds from a hospital's own system ---------- */
/** Returns the key once. Only its hash is stored. Replaces any earlier key. */
function rotateFeedKey(db, hospitalId, userId, now = Date.now()) {
  const key = `hbk_${crypto.randomBytes(24).toString('hex')}`;
  db.prepare(`INSERT INTO hospital_feeds(hospital_id,key_hash,created_at,created_by) VALUES(?,?,?,?)
    ON CONFLICT(hospital_id) DO UPDATE SET key_hash=excluded.key_hash, created_at=excluded.created_at, created_by=excluded.created_by, last_seen=NULL`).run(hospitalId, sha(key), now, userId);
  return key;
}
const revokeFeedKey = (db, hospitalId) => db.prepare('DELETE FROM hospital_feeds WHERE hospital_id=?').run(hospitalId).changes > 0;
function hospitalForKey(db, key) {
  if (!key) return null;
  const f = db.prepare('SELECT hospital_id FROM hospital_feeds WHERE key_hash=?').get(sha(String(key)));
  return f ? db.prepare('SELECT * FROM hospitals WHERE id=?').get(f.hospital_id) : null;
}
function ingestBeds(db, hospital, wards, asOf, now = Date.now()) {
  setBeds(db, hospital.id, wards, { source: 'feed', at: asOf || now });
  db.prepare('UPDATE hospital_feeds SET last_seen=? WHERE hospital_id=?').run(now, hospital.id);
}

/* ---------- referrals ---------- */
const NEXT = { sent: ['seen', 'accepted', 'declined', 'cancelled'], seen: ['accepted', 'declined', 'cancelled'], accepted: ['arrived', 'cancelled'], expired: ['seen', 'accepted', 'declined', 'cancelled'], declined: [], arrived: [], cancelled: [] };
const OPEN = ['sent', 'seen', 'accepted'];
const hist = (r) => listOf(r.history);
const push = (r, e) => JSON.stringify([...hist(r), e]);

function createReferral(db, user, d, now = Date.now()) {
  const p = db.prepare('SELECT * FROM patients WHERE id=?').get(d.patient_id);
  if (!p) return { error: 'no_patient' };
  const c = db.prepare('SELECT hospital FROM consents WHERE patient_id=?').get(p.id);
  if (c && !c.hospital) return { error: 'consent_required' };
  const to = db.prepare('SELECT * FROM hospitals WHERE id=?').get(d.to_hospital_id);
  if (!to) return { error: 'no_hospital' };
  const dup = db.prepare(`SELECT id FROM referrals WHERE patient_id=? AND to_hospital_id=? AND status IN('sent','seen','accepted')`).get(p.id, to.id);
  if (dup) return { error: 'duplicate', id: dup.id };
  const from = user.role === 'doctor' ? hospitalOfUser(db, user) : null;
  const first = JSON.stringify([{ at: now, status: 'sent', by: user.name, via: 'app' }]);
  const id = Number(db.prepare('INSERT INTO referrals(patient_id,from_user,from_name,from_hospital_id,to_hospital_id,urgency,ward,reason,history,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(p.id, user.id, user.name, from ? from.id : null, to.id, d.urgency, d.ward || null, d.reason, first, now, now).lastInsertRowid);
  const receivers = doctorsAt(db, to);
  for (const r of receivers) notifyUser(db, r.id, { kind: 'referral', title: `${d.urgency === 'emergency' ? 'EMERGENCY referral' : 'Referral'}: ${p.name}, ${p.age}${p.sex}`, body: `${user.name} refers this patient to ${to.name}${d.ward ? ` (${d.ward} bed)` : ''}. ${d.reason}`.slice(0, 280), dedupe: `ref:${id}` });
  if (p.user_id) notifyUser(db, p.user_id, { kind: 'referral', title: `You were referred to ${to.name}`, body: 'Open the Hospitals tab for the phone number and directions. Please wait for confirmation if you can.', dedupe: `ref:${id}:patient` });
  return { id, receivers: receivers.length, hospital: to.name, phone: to.emergency_phone || to.phone || null };
}

const STATUS_NOTE = { seen: 'has seen', accepted: 'accepted', declined: 'declined', arrived: 'marked as arrived', cancelled: 'cancelled' };

/**
 * actor: the signed-in user. A doctor of the receiving hospital (or the officer) answers for the hospital (via 'app').
 * The person who sent the referral can cancel it, or record a phone answer (via 'phone'), which is shown as not confirmed by the hospital.
 */
function respondReferral(db, ref, actor, { status, note }, now = Date.now()) {
  const to = db.prepare('SELECT * FROM hospitals WHERE id=?').get(ref.to_hospital_id);
  const receiver = actor.role === 'admin' || (actor.role === 'doctor' && actor.location === to.name);
  const sender = ref.from_user === actor.id;
  if (!receiver && !sender) return { error: 'forbidden' };
  if (!NEXT[ref.status].includes(status)) return { error: 'bad_transition', from: ref.status };
  if (status === 'seen' && !receiver) return { error: 'forbidden' };
  if (status === 'cancelled' && !(sender || actor.role === 'admin')) return { error: 'forbidden' };   // a hospital declines, it does not cancel
  if (status === 'declined' && !(note && note.trim().length >= 3)) return { error: 'reason_required' };
  const via = status === 'cancelled' ? 'app' : receiver ? 'app' : 'phone';
  const first = !ref.first_response_at && (status === 'accepted' || status === 'declined') ? now : ref.first_response_at;
  db.prepare('UPDATE referrals SET status=?, updated_at=?, history=?, note=COALESCE(?,note), first_response_at=?, via=? WHERE id=?')
    .run(status, now, push(ref, { at: now, status, by: actor.name, via, ...(note ? { note } : {}) }), note || null, first == null ? null : first, via, ref.id);
  const p = db.prepare('SELECT * FROM patients WHERE id=?').get(ref.patient_id);
  const who = via === 'phone' ? `${actor.name} (by phone, not confirmed by the hospital)` : to.name;
  const body = `${who} ${STATUS_NOTE[status]} the referral for ${p.name}.${note ? ` ${note}` : ''}${status === 'declined' ? ' Please choose another hospital or phone them.' : ''}`;
  if (status !== 'seen') {
    if (ref.from_user !== actor.id) notifyUser(db, ref.from_user, { kind: 'referral', title: `Referral ${status}: ${p.name}`, body, dedupe: `ref:${ref.id}:${status}:${now}` });
    if (p.user_id && p.user_id !== actor.id) {
      const t = { accepted: `${to.name} accepted your referral`, declined: `${to.name} could not take the referral`, arrived: 'Arrival recorded', cancelled: 'Your referral was cancelled' }[status];
      notifyUser(db, p.user_id, { kind: 'referral', title: t, body: status === 'accepted' ? 'Open the Hospitals tab for directions.' : status === 'declined' ? 'Your health worker will arrange another hospital.' : '', dedupe: `ref:${ref.id}:${status}:patient:${now}` });
    }
  }
  return { ok: true };
}

/** Referrals nobody answered in time become "expired" (shown as "no reply") so the sender knows to phone. */
function expireReferrals(db, now = Date.now()) {
  let n = 0;
  for (const r of db.prepare("SELECT * FROM referrals WHERE status IN('sent','seen')").all()) {
    if (now - r.created_at <= REF_WINDOW_MIN[r.urgency] * 60e3) continue;
    const to = db.prepare('SELECT name, phone, emergency_phone FROM hospitals WHERE id=?').get(r.to_hospital_id);
    db.prepare("UPDATE referrals SET status='expired', updated_at=?, history=? WHERE id=?").run(now, push(r, { at: now, status: 'expired', by: 'system', via: 'system' }), r.id);
    const p = db.prepare('SELECT name, user_id FROM patients WHERE id=?').get(r.patient_id);
    const call = to.emergency_phone || to.phone;
    notifyUser(db, r.from_user, { kind: 'referral', title: `No reply from ${to.name} for ${p.name}`, body: `They have not answered the referral.${call ? ` Phone ${call}` : ' Phone the hospital'} or choose another hospital.`, dedupe: `ref:${r.id}:expired` });
    n++;
  }
  return n;
}

const respMin = (r) => (r.first_response_at ? Math.round((r.first_response_at - r.created_at) / 60000) : null);
function referralView(db, r, now = Date.now()) {
  const p = db.prepare('SELECT id,name,age,sex,village,user_id FROM patients WHERE id=?').get(r.patient_id);
  const to = db.prepare('SELECT * FROM hospitals WHERE id=?').get(r.to_hospital_id);
  const from = r.from_hospital_id ? db.prepare('SELECT name FROM hospitals WHERE id=?').get(r.from_hospital_id) : null;
  const lvl = db.prepare('SELECT level FROM screenings WHERE patient_id=? ORDER BY at DESC LIMIT 1').get(r.patient_id);
  const h = hist(r);
  return {
    id: r.id, status: r.status, urgency: r.urgency, ward: r.ward, reason: r.reason, created_at: r.created_at, updated_at: r.updated_at,
    due_at: r.created_at + REF_WINDOW_MIN[r.urgency] * 60e3, overdue: OPEN.slice(0, 2).includes(r.status) && now > r.created_at + REF_WINDOW_MIN[r.urgency] * 60e3,
    patient: { id: p.id, name: p.name, age: p.age, sex: p.sex, village: p.village, level: lvl ? lvl.level : null },
    from: { name: r.from_name, hospital: from ? from.name : null },
    to: { id: to.id, name: to.name, call: tel(to.emergency_phone || to.phone), lat: to.lat, lng: to.lng, navigate_url: navigateUrl(to, null) },
    history: h, response_min: respMin(r),
    confirmed_by_hospital: h.some((e) => e.via === 'app' && ['accepted', 'declined', 'arrived'].includes(e.status))
  };
}

function referralStats(db, now = Date.now()) {
  const rows = db.prepare('SELECT * FROM referrals').all();
  const by = new Map();
  for (const r of rows) {
    const x = by.get(r.to_hospital_id) || { sent: 0, accepted: 0, declined: 0, arrived: 0, expired: 0, cancelled: 0, open: 0, times: [] };
    x.sent++;
    if (r.status === 'accepted') x.accepted++;
    if (r.status === 'arrived') { x.arrived++; x.accepted++; }
    if (r.status === 'declined') x.declined++;
    if (r.status === 'expired') x.expired++;
    if (r.status === 'cancelled') x.cancelled++;
    if (OPEN.includes(r.status)) x.open++;
    if (r.first_response_at) x.times.push(respMin(r));
    by.set(r.to_hospital_id, x);
  }
  const names = new Map(db.prepare('SELECT id,name FROM hospitals').all().map((h) => [h.id, h.name]));
  const med = (a) => { if (!a.length) return null; const s = [...a].sort((p, q) => p - q), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
  return {
    totals: { sent: rows.length, open: rows.filter((r) => OPEN.includes(r.status)).length, noReply: rows.filter((r) => r.status === 'expired').length },
    hospitals: [...by.entries()].map(([id, x]) => {
      const answered = x.accepted + x.declined;
      return { hospital_id: id, hospital: names.get(id), sent: x.sent, accepted: x.accepted, declined: x.declined, arrived: x.arrived, no_reply: x.expired, cancelled: x.cancelled, open: x.open, accept_rate: answered ? Math.round((x.accepted / answered) * 100) : null, median_response_min: med(x.times) };
    }).sort((a, b) => b.sent - a.sent)
  };
}

/** Optional demo figures, opt in with SEED_DEMO_BEDS=1. Source 'demo': shown with a "demo" label, never "live", and ignored for ranking. */
function seedDemoBeds(db, now = Date.now()) {
  const hs = db.prepare('SELECT id,name FROM hospitals ORDER BY id').all();
  const demo = [{ icu: [10, 3], general: [120, 34], emergency: [12, 5], maternity: [30, 9] }, { icu: [4, 0], general: [60, 18], emergency: [6, 2], maternity: [20, 7] }, { general: [20, 8] }, { icu: [24, 6], nicu: [12, 2], general: [300, 41], emergency: [30, 9], ventilator: [14, 3], maternity: [60, 11] }];
  const fac = [['emergency', 'icu', 'oxygen', 'dialysis', 'xray', 'lab', 'ambulance', 'blood_bank', 'operation_theatre'], ['emergency', 'oxygen', 'xray', 'lab', 'ambulance', 'operation_theatre'], ['oxygen', 'lab'], ['emergency', 'icu', 'nicu', 'ventilator', 'oxygen', 'dialysis', 'ct_scan', 'mri', 'xray', 'lab', 'ambulance', 'blood_bank', 'trauma', 'cath_lab', 'operation_theatre']];
  hs.slice(0, 4).forEach((h, i) => {
    const w = Object.fromEntries(Object.entries(demo[i]).map(([k, [total, available]]) => [k, { total, available }]));
    setBeds(db, h.id, w, { source: 'demo', at: now });
    db.prepare("UPDATE hospitals SET facilities=?, open_24x7=? WHERE id=? AND facilities IS NULL").run(JSON.stringify(fac[i]), i === 2 ? 0 : 1, h.id);
  });
}

module.exports = { WARDS, FACILITIES, LIVE_MS, FRESH_MS, REF_WINDOW_MIN, NEXT, bedStatus, isFresh, originOf, approxMin, navigateUrl, directory, hospitalById, hospitalOfUser, doctorsAt, setBeds, setProfile, createHospital, rotateFeedKey, revokeFeedKey, hospitalForKey, ingestBeds, createReferral, respondReferral, expireReferrals, referralView, referralStats, seedDemoBeds, listOf };
