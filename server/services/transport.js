'use strict';
/**
 * Emergency medical transport coordination.
 *
 * What is real: a request goes out to the nearest ambulance providers at the same time (SMS/WhatsApp link through Twilio, and/or a signed
 * webhook to the provider's own dispatch system). The first provider that accepts gets it, the others are told it was taken. If nobody
 * answers in time the next nearest providers are tried, and after the last round everyone is told to call 108. The provider answers by
 * tapping the link (no account needed), or its system posts to /api/ingest/ambulance with its key. Staff can also record a phone answer;
 * those are labelled "by phone", never as confirmed by the provider.
 *
 * What is NOT done: no connection to the 108 emergency service (EMRI) or any named operator. That needs an agreement and credentials
 * from the operator. Built-in providers are a labelled sample. Distances and times are estimates, not live traffic.
 */
const crypto = require('node:crypto');
const config = require('../config');
const { json, parse, addRecord } = require('../db');
const { VILLAGES, HOSPITALS, haversineKm, nearestHospitals } = require('./geo');
const { notifyUser, notifyRole, emitRole } = require('../events');
const notify = require('./notify');

const OPEN = ['requested', 'accepted', 'en_route', 'at_pickup', 'onboard'];
const ORDER = ['requested', 'accepted', 'en_route', 'at_pickup', 'onboard', 'delivered'];
const ACTIONS = ['accept', 'decline', 'en_route', 'at_pickup', 'onboard', 'delivered', 'location'];
const BATCH = 3;                                   // providers asked at the same time
const MAX_ROUNDS = 3;                              // rounds of BATCH before giving up and telling everyone to call 108
const WAIT_MS = { emergency: 3 * 60e3, urgent: 6 * 60e3 };
const EXPIRE_MS = 12 * 36e5;
const AVAIL_FRESH_MS = 12 * 36e5;                  // a reported "available / not available" older than this counts as unknown
const KINDS = ['government', 'private', 'ngo', 'hospital', 'community'];

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const bg = (p) => { Promise.resolve(p).catch((e) => console.error('transport background task failed', e.message)); };
const baseOf = (b) => process.env.PUBLIC_URL || b || `http://localhost:${config.port}`;
const hist = (r) => parse(r.history, []);
const pushHist = (r, e) => json([...hist(r), e]);
const round1 = (n) => Math.round(n * 10) / 10;
/** Road travel estimate: straight line x1.3 at 40 km/h. No dispatch delay, no live traffic. */
const travelMin = (km) => Math.max(1, Math.round((km * 1.3 / 40) * 60));

/* ---------------- pure rules (tested without a database) ---------------- */

const covers = (vehicle, need) => need === 'any' || vehicle === need;   // 'als' and 'neonatal' ask for exactly that vehicle; 'any' takes whatever is nearest

function availability(p, now = Date.now()) {
  if (p.available == null || !p.available_at || now - p.available_at > AVAIL_FRESH_MS) return 'unknown';
  return p.available ? 'available' : 'unavailable';
}

/**
 * Providers for a pickup point, best first. `auto` marks the ones the server may contact by itself: they have a phone or a webhook and have not
 * said (within 12 hours) that they are out of service. Providers with no contact detail are still listed so the family can look for another number.
 */
function rankProviders(rows, lat, lng, { need = 'any', now = Date.now() } = {}) {
  return rows
    .filter((p) => p.active !== 0 && covers(p.vehicle, need))
    .map((p) => {
      const km = round1(haversineKm(lat, lng, p.lat, p.lng)), av = availability(p, now);
      return { id: p.id, name: p.name, kind: p.kind, phone: p.phone || null, vehicle: p.vehicle, open_24x7: !!p.open_24x7, area: p.area || null, listing: p.listing, km, eta_min: travelMin(km),
        availability: av, availability_at: p.available_at || null, hospital_id: p.hospital_id || null, auto: !!((p.phone || p.webhook_url) && av !== 'unavailable') };
    })
    .sort((a, b) => (b.auto - a.auto) || (a.km - b.km) || a.name.localeCompare(b.name));
}

/** Can a request in `current` move to `target`? 'same' = a repeat (a retried tap or webhook), harmless. */
function canMove(current, target) {
  const c = ORDER.indexOf(current), t = ORDER.indexOf(target);
  if (c < 0 || t < 0) return 'bad';                // cancelled, no_provider, expired are final
  if (t === c) return c >= 1 ? 'same' : 'bad';
  return c >= 1 && t > c ? 'ok' : 'bad';            // forward only; a step may be skipped if the crew forgot to tap
}

/* ---------------- providers ---------------- */

const providerRows = (db) => db.prepare('SELECT * FROM ambulance_providers WHERE active=1').all();
const providerById = (db, id) => db.prepare('SELECT * FROM ambulance_providers WHERE id=?').get(Number(id));
function providerView(p) {
  return { id: p.id, name: p.name, kind: p.kind, phone: p.phone, lat: p.lat, lng: p.lng, area: p.area, vehicle: p.vehicle, open_24x7: !!p.open_24x7, hospital_id: p.hospital_id,
    listing: p.listing, active: !!p.active, webhook: !!p.webhook_url, connected: !!p.key_hash, last_seen: p.last_seen, availability: availability(p), availability_at: p.available_at };
}
function createProvider(db, d, now = Date.now()) {
  const id = Number(db.prepare('INSERT INTO ambulance_providers(name,kind,phone,lat,lng,area,vehicle,open_24x7,hospital_id,webhook_url,webhook_secret,listing,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(d.name, d.kind, d.phone || null, d.lat, d.lng, d.area || null, d.vehicle || 'basic', d.open_24x7 ? 1 : 0, d.hospital_id || null, d.webhook_url || null, d.webhook_secret || null, 'listed', now).lastInsertRowid);
  return providerById(db, id);
}
const PROVIDER_FIELDS = ['name', 'kind', 'phone', 'lat', 'lng', 'area', 'vehicle', 'hospital_id', 'webhook_url', 'webhook_secret', 'active'];
function updateProvider(db, id, d) {
  const sets = [], vals = [];
  for (const k of PROVIDER_FIELDS) if (d[k] !== undefined) { sets.push(`${k}=?`); vals.push(k === 'active' ? (d[k] ? 1 : 0) : d[k]); }
  if (d.open_24x7 !== undefined) { sets.push('open_24x7=?'); vals.push(d.open_24x7 ? 1 : 0); }
  if (d.listing_confirmed) sets.push("listing='listed'");   // the officer has checked the details against the operator
  if (sets.length) db.prepare(`UPDATE ambulance_providers SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  return providerById(db, id);
}
function rotateProviderKey(db, id) {
  const key = `abk_${crypto.randomBytes(24).toString('hex')}`;
  db.prepare('UPDATE ambulance_providers SET key_hash=? WHERE id=?').run(sha(key), id);
  return key;
}
const providerForKey = (db, key) => (key ? db.prepare('SELECT * FROM ambulance_providers WHERE key_hash=? AND active=1').get(sha(String(key))) : null);
function setAvailability(db, p, available, now = Date.now()) {
  db.prepare('UPDATE ambulance_providers SET available=?, available_at=?, last_seen=? WHERE id=?').run(available ? 1 : 0, now, now, p.id);
}

/** Sample providers so the screens have something to show. Clearly labelled sample; the demo phones only exist when demo data is on. */
function seedProviders(db, now = Date.now()) {
  if (db.prepare('SELECT COUNT(*) c FROM ambulance_providers').get().c) return;
  const ins = db.prepare("INSERT INTO ambulance_providers(name,kind,phone,lat,lng,area,vehicle,open_24x7,hospital_id,listing,created_at) VALUES(?,?,?,?,?,?,?,?,?,'sample',?)");
  HOSPITALS.forEach(([name, , lat, lng], i) => {
    const h = db.prepare('SELECT id FROM hospitals WHERE name=?').get(name);
    ins.run(`Ambulance, ${name}`, 'hospital', config.seedDemo ? `90000000${31 + i}` : null, lat, lng, name.split(', ')[1] || null, name.startsWith('Teaching') ? 'als' : 'basic', 1, h ? h.id : null, now);
  });
}

/* ---------------- locating the pickup and the hospital ---------------- */

function resolvePickup(p, { lat, lng } = {}, now = Date.now()) {
  if (lat != null && lng != null) return { lat, lng, source: 'gps' };
  if (p.last_lat != null && p.last_loc_at && now - p.last_loc_at < 30 * 60e3) return { lat: p.last_lat, lng: p.last_lng, source: 'last_known' };
  const v = VILLAGES[p.village] || VILLAGES.Nandyal;
  return { lat: v[0], lng: v[1], source: 'village' };
}
/** The nearest hospital that lists emergency care; if no hospital lists its facilities, simply the nearest. */
function pickDestination(db, lat, lng) {
  const all = nearestHospitals(db, lat, lng);
  const er = all.find((h) => (parse(h.facilities, []) || []).includes('emergency'));
  return er || all[0];
}

/* ---------------- messages ---------------- */

async function postWebhook(p, payload) {
  if (!p.webhook_url) return null;
  const body = JSON.stringify(payload), headers = { 'content-type': 'application/json' };
  if (p.webhook_secret) headers['x-jk-signature'] = crypto.createHmac('sha256', p.webhook_secret).update(body).digest('hex');
  try { const r = await fetch(p.webhook_url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) }); return { channel: 'webhook', status: r.ok ? 'sent' : `failed_${r.status}` }; }
  catch { return { channel: 'webhook', status: 'failed_network' }; }
}
const demoLinksOn = () => !notify.twilioConfigured() && !config.prod;

/** Tell the family contacts (SMS or WhatsApp through Twilio). Never throws; failures are only logged. */
async function tellFamily(db, r, text) {
  const contacts = db.prepare('SELECT phone FROM contacts WHERE patient_id=?').all(r.patient_id);
  const out = await Promise.all(contacts.map((c) => notify.sendMessage(c.phone, text)));
  return out;
}
const trackUrl = (r, base) => `${baseOf(base)}/track/${r.track_token}`;
const patientOf = (db, r) => db.prepare('SELECT * FROM patients WHERE id=?').get(r.patient_id);
const hospitalOf = (db, id) => (id ? db.prepare('SELECT * FROM hospitals WHERE id=?').get(id) : null);

function alertStaff(db, r, p, n, { admin = true } = {}) {
  notifyRole(db, 'volunteer', n, p.village);
  if (admin) { notifyRole(db, 'admin', n); emitRole(db, 'admin', 'sos', { transport: r.id }); }
}

/* ---------------- offers ---------------- */

/**
 * Ask the next nearest providers. Returns { contacted, demoLinks }. A compare-and-swap on `round` makes sure two timers
 * (or a timer and a decline) can never send the same round twice.
 */
async function sendOffers(db, r, { now = Date.now(), base, count = BATCH } = {}) {
  const taken = new Set(db.prepare('SELECT provider_id FROM transport_offers WHERE request_id=?').all(r.id).map((o) => o.provider_id));
  const list = rankProviders(providerRows(db), r.lat, r.lng, { need: r.need, now }).filter((p) => p.auto && !taken.has(p.id)).slice(0, count);
  if (!list.length) return { contacted: 0, demoLinks: [] };
  const claim = db.prepare("UPDATE transport_requests SET round=round+1, last_offer_at=?, updated_at=? WHERE id=? AND status='requested' AND round=?").run(now, now, r.id, r.round);
  if (!claim.changes) return { contacted: 0, demoLinks: [] };
  const round = r.round + 1, p = patientOf(db, r), dest = hospitalOf(db, r.dest_hospital_id), demoLinks = [];
  await Promise.all(list.map(async (c) => {
    const token = crypto.randomBytes(18).toString('hex'), url = `${baseOf(base)}/amb/${token}`, row = providerById(db, c.id);
    const text = `Jeevan Kavach: AMBULANCE NEEDED${r.urgency === 'emergency' ? ' (EMERGENCY)' : ''}${r.need !== 'any' ? `, ${r.need.toUpperCase()} vehicle` : ''}. Pickup ${c.km} km from you${r.village ? `, near ${r.village}` : ''}. Open to accept or decline: ${url}`;
    db.prepare('INSERT INTO transport_offers(request_id,provider_id,token_hash,status,km,round,sent_at) VALUES(?,?,?,?,?,?,?)').run(r.id, c.id, sha(token), 'sent', c.km, round, now);
    const channels = [];
    if (row.phone) channels.push(await notify.sendMessage(row.phone, text));
    const hook = await postWebhook(row, { event: 'ambulance_request', request_id: r.id, urgency: r.urgency, need: r.need, round, offered_at: now, respond_url: url,
      patient_first_name: p.name.split(' ')[0], pickup: { lat: r.lat, lng: r.lng, village: r.village, source: r.source }, destination: dest ? { name: dest.name, lat: dest.lat, lng: dest.lng } : null });
    if (hook) channels.push(hook);
    db.prepare('UPDATE transport_offers SET channels=? WHERE request_id=? AND provider_id=?').run(json(channels), r.id, c.id);
    if (demoLinksOn()) demoLinks.push({ provider: c.name, url });
  }));
  return { contacted: list.length, demoLinks };
}

async function giveUp(db, r, { now = Date.now(), base } = {}) {
  const res = db.prepare("UPDATE transport_requests SET status='no_provider', updated_at=?, closed_at=?, via='system', history=? WHERE id=? AND status='requested'")
    .run(now, now, pushHist(r, { at: now, status: 'no_provider', by: 'system', via: 'system', note: 'No provider accepted' }), r.id);
  if (!res.changes) return false;
  db.prepare("UPDATE transport_offers SET status='no_answer', responded_at=NULL WHERE request_id=? AND status='sent'").run(r.id);
  const p = patientOf(db, r);
  addRecord(db, p.id, 'transport', 'No ambulance provider accepted', 'The family was told to call 108', now);
  const n = { kind: 'sos', title: `No ambulance accepted for ${p.name}`, body: 'No provider answered. Call 108 now and arrange another vehicle.', dedupe: `tr:${r.id}:none` };
  if (p.user_id) notifyUser(db, p.user_id, n);
  alertStaff(db, r, p, n);
  bg(tellFamily(db, r, `Jeevan Kavach: no ambulance provider has accepted the request for ${p.name}. Call 108 now. Live location: ${trackUrl(r, base)}`));
  return true;
}

/** Called when every asked provider said no, or the wait ran out: next nearest providers, or give up after the last round. */
async function escalate(db, r, opts = {}) {
  const fresh = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id);
  if (!fresh || fresh.status !== 'requested') return { done: true };
  db.prepare("UPDATE transport_offers SET status='no_answer' WHERE request_id=? AND status='sent'").run(fresh.id);
  if (fresh.round >= MAX_ROUNDS) return { gaveUp: await giveUp(db, fresh, opts) };
  const out = await sendOffers(db, fresh, opts);
  if (!out.contacted) return { gaveUp: await giveUp(db, fresh, opts) };
  return { contacted: out.contacted, demoLinks: out.demoLinks };
}

/** Timer: escalate unanswered rounds, expire stale requests. Safe to run often and from several timers. */
async function transportTick(db, now = Date.now(), base) {
  const stale = db.prepare(`SELECT * FROM transport_requests WHERE status IN ('requested','accepted','en_route','at_pickup','onboard') AND created_at<?`).all(now - EXPIRE_MS);
  for (const r of stale) {
    db.prepare("UPDATE transport_requests SET status='expired', updated_at=?, closed_at=?, via='system', history=? WHERE id=? AND status IN ('requested','accepted','en_route','at_pickup','onboard')")
      .run(now, now, pushHist(r, { at: now, status: 'expired', by: 'system', via: 'system' }), r.id);
    db.prepare("UPDATE transport_offers SET status='no_answer' WHERE request_id=? AND status='sent'").run(r.id);
  }
  let escalated = 0;
  for (const r of db.prepare("SELECT * FROM transport_requests WHERE status='requested'").all()) {
    if (r.last_offer_at && now - r.last_offer_at >= WAIT_MS[r.urgency]) { await escalate(db, r, { now, base }); escalated++; }
  }
  return { expired: stale.length, escalated };
}

/* ---------------- creating a request ---------------- */

async function createRequest(db, p, user, d, { base, now = Date.now() } = {}) {
  const open = db.prepare(`SELECT id FROM transport_requests WHERE patient_id=? AND status IN ('requested','accepted','en_route','at_pickup','onboard')`).get(p.id);
  if (open) return { error: 'duplicate', id: open.id };
  const pick = resolvePickup(p, d, now);
  let dest = d.dest_hospital_id ? hospitalOf(db, d.dest_hospital_id) : pickDestination(db, pick.lat, pick.lng);
  if (!dest) return { error: 'no_hospital' };
  // an SOS raised in the last 30 minutes is the same emergency: share its live link so the family sees the ambulance on the page they already have
  let sos = d.sos_id ? db.prepare('SELECT * FROM sos_events WHERE id=? AND patient_id=?').get(d.sos_id, p.id) : db.prepare("SELECT * FROM sos_events WHERE patient_id=? AND status!='closed' AND at>? ORDER BY id DESC").get(p.id, now - 30 * 60e3);
  if (d.sos_id && !sos) return { error: 'no_sos' };
  const phone = d.contact_phone || p.phone || (db.prepare('SELECT phone FROM users WHERE id=?').get(user.id) || {}).phone || null;
  const first = json([{ at: now, status: 'requested', by: user.name, via: 'app' }]);
  const token = sos && sos.track_token ? sos.track_token : crypto.randomBytes(12).toString('hex');
  const id = Number(db.prepare(`INSERT INTO transport_requests(patient_id,sos_id,by_user,by_name,contact_phone,lat,lng,source,village,urgency,need,reason,dest_hospital_id,status,history,track_token,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'requested',?,?,?,?)`).run(p.id, sos ? sos.id : null, user.id, user.name, phone, pick.lat, pick.lng, pick.source, p.village, d.urgency, d.need, d.reason, dest.id, first, token, now, now).lastInsertRowid);
  let r = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(id);
  addRecord(db, p.id, 'transport', `Ambulance requested (${d.urgency})`, `${d.reason}. Hospital: ${dest.name}`, now);

  // the receiving hospital hears about it through the normal referral flow when an ASHA worker asks, and the patient has allowed hospital access
  let referral = null;
  if (d.refer !== false && user.role === 'volunteer') {
    try { referral = require('./hospitals').createReferral(db, user, { patient_id: p.id, to_hospital_id: dest.id, urgency: d.urgency === 'emergency' ? 'emergency' : 'urgent', reason: `Arriving by ambulance. ${d.reason}`.slice(0, 300) }, now); } catch (e) { console.error('referral failed', e.message); }
    if (referral && referral.id) { db.prepare('UPDATE transport_requests SET referral_id=? WHERE id=?').run(referral.id, id); r = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(id); }
  }

  const n = { kind: 'sos', title: `${d.urgency === 'emergency' ? 'EMERGENCY ambulance' : 'Ambulance'} requested: ${p.name}, ${p.village}`, body: `${d.reason}. To ${dest.name}. Asking the nearest providers now.`.slice(0, 280), dedupe: `tr:${id}:new` };
  alertStaff(db, r, p, n);
  if (p.user_id && p.user_id !== user.id) notifyUser(db, p.user_id, n);
  const offers = await sendOffers(db, r, { now, base });
  if (!offers.contacted) await giveUp(db, r, { now, base });
  else bg(tellFamily(db, r, `Jeevan Kavach: an ambulance has been requested for ${p.name} (${p.village}). We are asking the nearest providers. Live location: ${trackUrl(r, base)} Call 108 if you can.`));
  return { id, request: db.prepare('SELECT * FROM transport_requests WHERE id=?').get(id), demoLinks: offers.demoLinks, referral };
}

/* ---------------- provider answers and status changes ---------------- */

const OFFER_FOR = (db, rid, pid) => db.prepare('SELECT * FROM transport_offers WHERE request_id=? AND provider_id=?').get(rid, pid);
const closed = (s) => ['cancelled', 'no_provider', 'expired', 'delivered'].includes(s);

/**
 * One entry point for every answer from a provider: the link they tapped, their system's feed, or staff recording a phone call.
 * `via` is 'provider_link', 'provider_feed' or 'phone'. Returns { request } or { error }.
 */
async function applyUpdate(db, request, provider, upd, { via, actor = null, base, now = Date.now() } = {}) {
  const r = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(request.id);
  if (!r) return { error: 'not_found' };
  const by = actor ? actor.name : provider.name;
  let offer = OFFER_FOR(db, r.id, provider.id);
  if (!offer) {
    if (via !== 'phone') return { error: 'forbidden' };
    db.prepare("INSERT INTO transport_offers(request_id,provider_id,token_hash,status,km,round,channels,sent_at) VALUES(?,?,?,'sent',?,?,?,?)")
      .run(r.id, provider.id, sha(crypto.randomBytes(18).toString('hex')), round1(haversineKm(r.lat, r.lng, provider.lat, provider.lng)), r.round, json([{ channel: 'phone', status: 'by_staff' }]), now);
    offer = OFFER_FOR(db, r.id, provider.id);
  }
  const mine = r.provider_id === provider.id;
  const detail = {};
  for (const k of ['vehicle_no', 'driver_name', 'driver_phone', 'eta_min']) if (upd[k] != null && upd[k] !== '') detail[k] = upd[k];
  const loc = upd.lat != null && upd.lng != null ? { amb_lat: upd.lat, amb_lng: upd.lng, amb_at: now } : {};
  const setRow = (extra) => {
    const all = { ...detail, ...loc, ...extra, updated_at: now };
    db.prepare(`UPDATE transport_requests SET ${Object.keys(all).map((k) => `${k}=?`).join(',')} WHERE id=?`).run(...Object.values(all), r.id);
  };
  db.prepare('UPDATE ambulance_providers SET last_seen=? WHERE id=?').run(now, provider.id);

  if (upd.action === 'location') {
    if (!mine || closed(r.status)) return { error: 'bad_transition' };
    setRow({}); return { request: db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id) };
  }

  if (upd.action === 'accept') {
    if (mine && r.status !== 'requested') return { request: r, unchanged: true };            // a retried tap
    if (r.status !== 'requested') return { error: closed(r.status) ? 'closed' : 'taken' };
    if (offer.status === 'declined') return { error: 'bad_transition' };
    // first one wins: only one UPDATE can move the request out of 'requested'
    const eta = detail.eta_min != null ? detail.eta_min : (loc.amb_lat != null ? travelMin(haversineKm(loc.amb_lat, loc.amb_lng, r.lat, r.lng)) : travelMin(offer.km || 0));
    const win = db.prepare("UPDATE transport_requests SET status='accepted', provider_id=?, via=?, eta_min=?, vehicle_no=COALESCE(?,vehicle_no), driver_name=COALESCE(?,driver_name), driver_phone=COALESCE(?,driver_phone), amb_lat=COALESCE(?,amb_lat), amb_lng=COALESCE(?,amb_lng), amb_at=COALESCE(?,amb_at), history=?, updated_at=? WHERE id=? AND status='requested'")
      .run(provider.id, via, eta, detail.vehicle_no || null, detail.driver_name || null, detail.driver_phone || null, loc.amb_lat ?? null, loc.amb_lng ?? null, loc.amb_at ?? null,
        pushHist(r, { at: now, status: 'accepted', by, via, ...(upd.note ? { note: upd.note } : {}) }), now, r.id);
    if (!win.changes) return { error: 'taken' };
    db.prepare("UPDATE transport_offers SET status='accepted', responded_at=? WHERE request_id=? AND provider_id=?").run(now, r.id, provider.id);
    const lost = db.prepare("SELECT o.*, p.phone, p.name FROM transport_offers o JOIN ambulance_providers p ON p.id=o.provider_id WHERE o.request_id=? AND o.status='sent' AND o.provider_id!=?").all(r.id, provider.id);
    db.prepare("UPDATE transport_offers SET status='taken', responded_at=? WHERE request_id=? AND status='sent' AND provider_id!=?").run(now, r.id, provider.id);
    for (const l of lost) if (l.phone) bg(notify.sendMessage(l.phone, 'Jeevan Kavach: the ambulance request was taken by another provider. No action needed. Thank you.'));
    afterChange(db, db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id), provider, 'accepted', { via, base, now });
    return { request: db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id) };
  }

  if (upd.action === 'decline') {
    if (mine && ['accepted', 'en_route', 'at_pickup'].includes(r.status)) {            // the crew cannot go after all (breakdown): release it and ask the next providers
      db.prepare("UPDATE transport_requests SET status='requested', provider_id=NULL, eta_min=NULL, vehicle_no=NULL, driver_name=NULL, driver_phone=NULL, amb_lat=NULL, amb_lng=NULL, amb_at=NULL, via=?, history=?, updated_at=? WHERE id=?")
        .run(via, pushHist(r, { at: now, status: 'released', by, via, ...(upd.note ? { note: upd.note } : {}) }), now, r.id);
      db.prepare("UPDATE transport_offers SET status='declined', responded_at=? WHERE request_id=? AND provider_id=?").run(now, r.id, provider.id);
      const back = db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id), p = patientOf(db, back);
      const n = { kind: 'sos', title: `Ambulance dropped out: ${p.name}`, body: `${provider.name} cannot come. Asking the next providers now.`, dedupe: `tr:${r.id}:rel:${now}` };
      if (p.user_id) notifyUser(db, p.user_id, n);
      alertStaff(db, back, p, n);
      await escalate(db, back, { now, base });
      return { request: db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id), released: true };
    }
    if (r.status !== 'requested') return { error: mine ? 'bad_transition' : (closed(r.status) ? 'closed' : 'taken') };
    if (offer.status === 'sent') {
      db.prepare("UPDATE transport_offers SET status='declined', responded_at=? WHERE request_id=? AND provider_id=?").run(now, r.id, provider.id);
      db.prepare('UPDATE transport_requests SET history=?, updated_at=? WHERE id=?').run(pushHist(r, { at: now, status: 'declined', by, via, ...(upd.note ? { note: upd.note } : {}) }), now, r.id);
      if (!db.prepare("SELECT 1 FROM transport_offers WHERE request_id=? AND status='sent'").get(r.id)) await escalate(db, r, { now, base });   // everyone asked has said no
    }
    return { request: db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id) };
  }

  // en_route, at_pickup, onboard, delivered
  if (!mine) return { error: closed(r.status) ? 'closed' : 'forbidden' };
  const mv = canMove(r.status, upd.action);
  if (mv === 'bad') return { error: closed(r.status) ? 'closed' : 'bad_transition' };
  if (mv === 'same') { if (Object.keys(detail).length || loc.amb_lat != null) setRow({}); return { request: db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id), unchanged: true }; }
  setRow({ status: upd.action, via, history: pushHist(r, { at: now, status: upd.action, by, via, ...(upd.note ? { note: upd.note } : {}) }), ...(upd.action === 'delivered' ? { closed_at: now } : {}) });
  afterChange(db, db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id), provider, upd.action, { via, base, now });
  return { request: db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id) };
}

/** Notifications that follow a status change. Messages to family are sent in the background so an answer is never slowed down. */
function afterChange(db, r, provider, status, { via, base, now }) {
  const p = patientOf(db, r), dest = hospitalOf(db, r.dest_hospital_id), conf = via === 'phone' ? ' (reported by phone)' : '';
  const veh = r.vehicle_no ? ` ${r.vehicle_no}` : '';
  const url = trackUrl(r, base);
  const tell = (title, body, key, family) => {
    const n = { kind: 'sos', title, body, dedupe: `tr:${r.id}:${key}` };
    if (p.user_id) notifyUser(db, p.user_id, n);
    alertStaff(db, r, p, n);
    if (family) bg(tellFamily(db, r, `Jeevan Kavach: ${family} Live: ${url}`));
  };
  if (status === 'accepted') {
    addRecord(db, p.id, 'transport', `Ambulance accepted: ${provider.name}${conf}`, `${provider.vehicle.toUpperCase()}${veh}, about ${r.eta_min} min away (estimate)`, now);
    tell(`Ambulance accepted: ${provider.name}${conf}`, `${provider.vehicle.toUpperCase()}${veh}, about ${r.eta_min} min to reach ${p.name} (estimate).`, 'acc', `${provider.name} accepted the ambulance request for ${p.name}${veh ? ` (vehicle${veh})` : ''}. Expected in about ${r.eta_min} min (estimate).`);
  } else if (status === 'en_route') {
    tell('Ambulance is on the way', `${provider.name}${veh} is on the way to ${p.name}${conf}.`, 'enr', null);
  } else if (status === 'at_pickup') {
    tell('Ambulance has arrived', `${provider.name}${veh} reached ${p.name}${conf}.`, 'arr', `the ambulance has reached ${p.name}.`);
  } else if (status === 'onboard') {
    const km = dest ? haversineKm(r.amb_lat ?? r.lat, r.amb_lng ?? r.lng, dest.lat, dest.lng) : null, eta = km != null ? travelMin(km) : null;
    addRecord(db, p.id, 'transport', 'On the way to hospital', `${dest ? dest.name : ''}${eta ? `, about ${eta} min (estimate)` : ''}${conf}`, now);
    tell('On the way to hospital', `${p.name} is on the ambulance to ${dest ? dest.name : 'the hospital'}${eta ? `, about ${eta} min (estimate)` : ''}${conf}.`, 'onb', `${p.name} is on the way to ${dest ? dest.name : 'the hospital'}${eta ? `, about ${eta} min` : ''}.`);
    // the hospital hears before the patient arrives, only if the patient allows sharing with hospitals
    const c = db.prepare('SELECT hospital FROM consents WHERE patient_id=?').get(p.id);
    if (dest && (!c || c.hospital)) {
      for (const d of require('./hospitals').doctorsAt(db, dest)) notifyUser(db, d.id, { kind: 'referral', title: `${r.urgency === 'emergency' ? 'EMERGENCY arrival' : 'Arrival'}: ${p.name}, ${p.age}${p.sex}`, body: `On the way by ambulance${eta ? `, about ${eta} min` : ''}. ${r.reason}`.slice(0, 280), dedupe: `tr:${r.id}:hosp` });
    }
  } else if (status === 'delivered') {
    addRecord(db, p.id, 'transport', 'Reached hospital by ambulance', `${dest ? dest.name : ''}${conf}`, now);
    tell('Reached hospital', `${p.name} reached ${dest ? dest.name : 'the hospital'}${conf}.`, 'del', `${p.name} has reached ${dest ? dest.name : 'the hospital'}.`);
    if (dest) for (const d of require('./hospitals').doctorsAt(db, dest)) notifyUser(db, d.id, { kind: 'referral', title: `Ambulance arrived: ${p.name}`, body: `${p.name} reached ${dest.name} by ambulance${conf}.`, dedupe: `tr:${r.id}:hosp-in` });
  }
}

/** The patient side or the officer cancels. Not possible once the patient is on board. */
async function cancelRequest(db, r, actor, { note, base, now = Date.now() } = {}) {
  if (!OPEN.includes(r.status) || r.status === 'onboard') return { error: 'bad_transition' };
  const res = db.prepare("UPDATE transport_requests SET status='cancelled', updated_at=?, closed_at=?, via='app', history=? WHERE id=? AND status IN ('requested','accepted','en_route','at_pickup')")
    .run(now, now, pushHist(r, { at: now, status: 'cancelled', by: actor.name, via: 'app', ...(note ? { note } : {}) }), r.id);
  if (!res.changes) return { error: 'bad_transition' };
  const offers = db.prepare("SELECT o.status, p.phone, p.name, p.id pid FROM transport_offers o JOIN ambulance_providers p ON p.id=o.provider_id WHERE o.request_id=? AND o.status IN ('sent','accepted')").all(r.id);
  db.prepare("UPDATE transport_offers SET status='taken', responded_at=? WHERE request_id=? AND status='sent'").run(now, r.id);
  for (const o of offers) if (o.phone) bg(notify.sendMessage(o.phone, 'Jeevan Kavach: the ambulance request was cancelled. No need to go. Thank you.'));
  const p = patientOf(db, r);
  addRecord(db, p.id, 'transport', 'Ambulance request cancelled', `Cancelled by ${actor.name}`, now);
  alertStaff(db, r, p, { kind: 'sos', title: `Ambulance request cancelled: ${p.name}`, body: `Cancelled by ${actor.name}.`, dedupe: `tr:${r.id}:can` });
  return { request: db.prepare('SELECT * FROM transport_requests WHERE id=?').get(r.id) };
}

/* ---------------- views ---------------- */

const STATUS_TEXT = { requested: 'Asking providers', accepted: 'Ambulance accepted', en_route: 'On the way', at_pickup: 'Arrived at pickup', onboard: 'On the way to hospital', delivered: 'Reached hospital', cancelled: 'Cancelled', no_provider: 'No provider accepted: call 108', expired: 'Expired' };

/** For the patient side and staff. Driver phone and the contact number are shown only after a provider accepted. */
function requestView(db, r, now = Date.now()) {
  const provider = r.provider_id ? providerById(db, r.provider_id) : null, dest = hospitalOf(db, r.dest_hospital_id);
  const offers = db.prepare('SELECT o.*, p.name, p.phone, p.vehicle FROM transport_offers o JOIN ambulance_providers p ON p.id=o.provider_id WHERE o.request_id=? ORDER BY o.round, o.km').all(r.id)
    .map((o) => ({ provider_id: o.provider_id, name: o.name, phone: o.phone, vehicle: o.vehicle, status: o.status, km: o.km, round: o.round, channels: parse(o.channels, []), sent_at: o.sent_at, responded_at: o.responded_at }));
  const h = hist(r), last = h[h.length - 1] || {};
  const ambKm = r.amb_lat != null ? round1(haversineKm(r.amb_lat, r.amb_lng, r.lat, r.lng)) : null;
  return { id: r.id, patient_id: r.patient_id, sos_id: r.sos_id, status: r.status, status_text: STATUS_TEXT[r.status], open: OPEN.includes(r.status), urgency: r.urgency, need: r.need, reason: r.reason, by: r.by_name,
    pickup: { lat: r.lat, lng: r.lng, source: r.source, village: r.village }, contact_phone: r.contact_phone,
    destination: dest ? { id: dest.id, name: dest.name, phone: dest.emergency_phone || dest.phone || null, lat: dest.lat, lng: dest.lng } : null, referral_id: r.referral_id,
    provider: provider ? { id: provider.id, name: provider.name, phone: provider.phone, vehicle: provider.vehicle, listing: provider.listing } : null,
    vehicle_no: r.vehicle_no, driver_name: r.driver_name, driver_phone: r.driver_phone, eta_min: r.eta_min,
    ambulance: r.amb_lat != null ? { lat: r.amb_lat, lng: r.amb_lng, at: r.amb_at, km: ambKm, eta_min: travelMin(ambKm) } : null,
    confirmed_by: r.provider_id ? (last.via === 'phone' || r.via === 'phone' ? 'phone' : 'provider') : null,   // 'phone' = a staff member recorded a call; the provider's own system did not confirm it
    history: h, offers, round: r.round, rounds_max: MAX_ROUNDS, next_round_at: r.status === 'requested' && r.last_offer_at ? r.last_offer_at + WAIT_MS[r.urgency] : null,
    track_token: r.track_token, created_at: r.created_at, updated_at: r.updated_at, closed_at: r.closed_at };
}

/** What a provider sees on its link. Reason and contact number only for the provider that holds the request. */
function offerView(db, r, offer, provider) {
  const p = patientOf(db, r), dest = hospitalOf(db, r.dest_hospital_id), mine = r.provider_id === provider.id;
  return { request_id: r.id, status: r.status, status_text: STATUS_TEXT[r.status], your_offer: offer.status, you_hold_it: mine, provider: provider.name,
    urgency: r.urgency, need: r.need, patient: { first_name: p.name.split(' ')[0], age: p.age }, km: offer.km,
    pickup: { lat: r.lat, lng: r.lng, village: r.village, source: r.source }, destination: dest ? { name: dest.name, lat: dest.lat, lng: dest.lng } : null,
    ...(mine ? { reason: r.reason, contact_phone: r.contact_phone, vehicle_no: r.vehicle_no, driver_name: r.driver_name, driver_phone: r.driver_phone } : {}),
    actions: r.status === 'requested' && offer.status === 'sent' ? ['accept', 'decline'] : mine ? NEXT_FOR[r.status] || [] : [] };
}
const NEXT_FOR = { accepted: ['en_route', 'at_pickup', 'decline'], en_route: ['at_pickup', 'decline'], at_pickup: ['onboard', 'decline'], onboard: ['delivered'] };

/** For the family's public tracking page: no driver phone, no reason. */
function publicView(r) {
  return { status: r.status, status_text: STATUS_TEXT[r.status], eta_min: r.eta_min, vehicle_no: r.vehicle_no, lat: r.amb_lat, lng: r.amb_lng, at: r.amb_at, updated: r.updated_at };
}
function publicFor(db, token) {
  const r = db.prepare('SELECT * FROM transport_requests WHERE track_token=? ORDER BY id DESC').get(token);
  if (!r) return null;
  const provider = r.provider_id ? providerById(db, r.provider_id) : null, dest = hospitalOf(db, r.dest_hospital_id);
  return { ...publicView(r), provider: provider ? { name: provider.name, vehicle: provider.vehicle } : null, destination: dest ? dest.name : null, request: r };
}

function activeForPatient(db, pid) { return db.prepare("SELECT * FROM transport_requests WHERE patient_id=? ORDER BY (status IN ('requested','accepted','en_route','at_pickup','onboard')) DESC, id DESC LIMIT 1").get(pid); }

module.exports = { OPEN, ORDER, ACTIONS, KINDS, BATCH, MAX_ROUNDS, WAIT_MS, EXPIRE_MS, travelMin, availability, rankProviders, canMove, providerRows, providerById, providerView, createProvider, updateProvider, rotateProviderKey, providerForKey, setAvailability, seedProviders,
  resolvePickup, pickDestination, sendOffers, escalate, transportTick, createRequest, applyUpdate, cancelRequest, requestView, offerView, publicFor, activeForPatient, OFFER_FOR, sha, closed };
