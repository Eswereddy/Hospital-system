'use strict';
// Server-Sent Events hub. One long-lived response per open browser tab, keyed by user id.
const hub = new Map();

function subscribe(userId, res) {
  if (!hub.has(userId)) hub.set(userId, new Set());
  hub.get(userId).add(res);
  res.on('close', () => { const s = hub.get(userId); if (s) { s.delete(res); if (!s.size) hub.delete(userId); } });
}

function emit(userId, type, data = {}) {
  const set = hub.get(userId);
  if (!set) return;
  const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(frame);
}

function emitRole(db, role, type, data, village) {
  const rows = village
    ? db.prepare('SELECT id FROM users WHERE role=? AND (village=? OR village IS NULL)').all(role, village)
    : db.prepare('SELECT id FROM users WHERE role=?').all(role);
  for (const r of rows) emit(r.id, type, data);
}

/** Persist a notification and push it live. `dedupe` makes repeated calls idempotent. */
function notifyUser(db, userId, { kind, title, body = '', dedupe = null }) {
  const info = db.prepare('INSERT OR IGNORE INTO notifications(user_id,at,kind,title,body,dedupe) VALUES(?,?,?,?,?,?)').run(userId, Date.now(), kind, title, body, dedupe ? `${userId}:${dedupe}` : null);
  if (info.changes) emit(userId, 'notification', { id: Number(info.lastInsertRowid), kind, title, body });
  return !!info.changes;
}

function notifyRole(db, role, n, village) {
  const rows = village
    ? db.prepare('SELECT id FROM users WHERE role=? AND (village=? OR village IS NULL)').all(role, village)
    : db.prepare('SELECT id FROM users WHERE role=?').all(role);
  for (const r of rows) notifyUser(db, r.id, n);
}

function heartbeat() {
  for (const set of hub.values()) for (const res of set) res.write(': ping\n\n');
}

module.exports = { subscribe, emit, emitRole, notifyUser, notifyRole, heartbeat, hub };
