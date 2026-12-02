'use strict';
/**
 * Audit log. Who did what, to whom, when. Never stores request bodies or health values, only the action,
 * the URL path (query string dropped, so tokens never land here) and the person id it touched.
 * Rows form a hash chain (each row's hash covers the previous row's hash), so editing or deleting an old
 * row is detectable with verify(). It records, it does not prevent: a database owner can still rewrite
 * everything, so export it off the server if you need stronger guarantees.
 */
const crypto = require('node:crypto');

const GENESIS = '0'.repeat(64);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const f = (v) => String(v ?? '');
const rowHash = (prev, r) => sha([prev, r.at, r.user_id, r.user_name, r.role, r.action, r.target, r.patient_id, r.status, r.detail].map(f).join('|'));

/** e: { user:{id,name,role}|null, action, target?, patientId?, status?, detail? }. Never throws. */
function log(db, e) {
  try {
    const u = e.user || {};
    const row = { at: Date.now(), user_id: u.id ?? null, user_name: u.name ?? null, role: u.role || 'anonymous', action: e.action, target: e.target ?? null, patient_id: e.patientId ?? null, status: e.status ?? null, detail: e.detail ?? null };
    db.transaction(() => {
      const last = db.prepare('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1').get();
      const prev = last ? last.hash : GENESIS;
      db.prepare('INSERT INTO audit_log(at,user_id,user_name,role,action,target,patient_id,status,detail,prev_hash,hash) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(row.at, row.user_id, row.user_name, row.role, row.action, row.target, row.patient_id, row.status, row.detail, prev, rowHash(prev, row));
    })();
  } catch (err) { console.error('audit log failed', err.message); }
}

function verify(db) {
  let prev = GENESIS, n = 0;
  for (const r of db.prepare('SELECT * FROM audit_log ORDER BY id').iterate()) {
    if (r.prev_hash !== prev || r.hash !== rowHash(prev, r)) return { ok: false, checked: n, brokenAtId: r.id };
    prev = r.hash; n++;
  }
  return { ok: true, checked: n };
}

const NOISE = new Set(['POST /sos/:id/location', 'POST /patients/:id/wearable/readings', 'POST /notifications/read', 'POST /medicines/:id/take']);
const READ_ALWAYS = new Set(['/pilot/export.csv', '/audit', '/audit/export.csv', '/audit/verify', '/outbreak/report.pdf']);
const recent = new Map(); // de-duplicate repeat reads (tab refreshes) for 60 s

/** Express middleware, mounted after sign-in. Logs every change a user makes and every non-citizen read of a person's data. */
function middleware(db) {
  return (req, res, next) => {
    res.on('finish', () => {
      const pattern = req.route && typeof req.route.path === 'string' ? req.route.path : null;
      if (!pattern || !req.user) return;
      const key = `${req.method} ${pattern}`;
      const isRead = req.method === 'GET';
      if (isRead) {
        const sensitive = req.user.role !== 'citizen' && (/^\/patients\/:id/.test(pattern) || /^\/reports\/:id/.test(pattern) || /\.pdf$/.test(pattern) || /^\/district\//.test(pattern) || READ_ALWAYS.has(pattern));
        if (!sensitive) return;
        const k = `${req.user.id}|${req.originalUrl.split('?')[0]}`;
        const now = Date.now();
        if (now - (recent.get(k) || 0) < 60e3) return;
        recent.set(k, now);
        if (recent.size > 5000) recent.clear();
      } else if (NOISE.has(key)) return;
      const pid = /:id/.test(pattern) && /^\/patients\//.test(pattern) ? Number(req.params.id) || null : null;
      log(db, { user: req.user, action: key, target: req.originalUrl.split('?')[0], patientId: pid, status: res.statusCode });
    });
    next();
  };
}

function query(db, { limit = 100, before, role, q, patientId, userId, from, to } = {}) {
  const w = [], a = [];
  if (before) { w.push('id<?'); a.push(Number(before)); }
  if (role) { w.push('role=?'); a.push(role); }
  if (patientId) { w.push('patient_id=?'); a.push(Number(patientId)); }
  if (userId) { w.push('user_id=?'); a.push(Number(userId)); }
  if (from) { w.push('at>=?'); a.push(Number(from)); }
  if (to) { w.push('at<=?'); a.push(Number(to)); }
  if (q) { w.push('(action LIKE ? OR target LIKE ? OR user_name LIKE ?)'); a.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const rows = db.prepare(`SELECT id,at,user_id,user_name,role,action,target,patient_id,status,detail FROM audit_log ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`).all(...a, lim + 1);
  const more = rows.length > lim;
  return { rows: rows.slice(0, lim), nextBefore: more ? rows[lim - 1].id : null };
}

module.exports = { log, verify, middleware, query, GENESIS };
