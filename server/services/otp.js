'use strict';
/**
 * Phone OTP login. A 6 digit code is texted to a registered mobile number.
 *  - code is stored only as an HMAC, never in plain text; valid 5 minutes, single use, 5 wrong tries then dead
 *  - 30 s between requests per number, 5 requests per hour per number
 *  - the response is the same for unknown numbers, so the endpoint cannot be used to find who is registered
 *  - SMS goes through Twilio (TWILIO_*). With no Twilio keys, outside production the code is returned in the
 *    response as `devCode` so the demo works; in production it fails with a clear message instead.
 */
const crypto = require('node:crypto');
const config = require('../config');
const { HttpError } = require('../auth');
const { sendSms, twilioConfigured } = require('./notify');

const TTL = 5 * 60e3, COOLDOWN = 30e3, HOURLY = 5, MAX_TRIES = 5;
const hash = (phone, code) => crypto.createHmac('sha256', config.jwtSecret).update(`${phone}:${code}`).digest('hex');
const newCode = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');

async function request(db, phone) {
  const now = Date.now();
  const last = db.prepare('SELECT created_at FROM otp_codes WHERE phone=? ORDER BY created_at DESC LIMIT 1').get(phone);
  if (last && now - last.created_at < COOLDOWN) throw new HttpError(429, `Wait ${Math.ceil((COOLDOWN - (now - last.created_at)) / 1000)} seconds before asking for another code`);
  const n = db.prepare('SELECT COUNT(*) c FROM otp_codes WHERE phone=? AND created_at>?').get(phone, now - 3600e3).c;
  if (n >= HOURLY) throw new HttpError(429, 'Too many codes requested. Try again in an hour.');

  const canSms = twilioConfigured();
  if (!canSms && config.prod) throw new HttpError(503, 'SMS is not set up on this server. Use your password to sign in.');

  const known = db.prepare('SELECT 1 FROM users WHERE phone=?').get(phone);
  const code = newCode();
  // unknown numbers are recorded too, so timing and rate limits look identical, but nothing is sent
  db.prepare('INSERT INTO otp_codes(phone,code_hash,created_at,expires_at) VALUES(?,?,?,?)').run(phone, hash(phone, code), now, now + TTL);
  db.prepare('DELETE FROM otp_codes WHERE created_at<?').run(now - 24 * 3600e3);

  const out = { ok: true, expiresInSec: TTL / 1000, resendAfterSec: COOLDOWN / 1000 };
  if (!known) return out;
  if (canSms) {
    const r = await sendSms(phone, `Jeevan Kavach: your sign-in code is ${code}. It expires in 5 minutes. Do not share it with anyone.`);
    if (r.status !== 'sent') throw new HttpError(502, 'Could not send the SMS right now. Try again, or use your password.');
  } else {
    out.devCode = code; // demo only, never reached in production
  }
  return out;
}

/** Throws on any failure with one generic message; consumes the code on success. */
function verify(db, phone, code) {
  const now = Date.now();
  const bad = () => new HttpError(401, 'Wrong or expired code');
  const row = db.prepare('SELECT * FROM otp_codes WHERE phone=? AND used=0 ORDER BY created_at DESC LIMIT 1').get(phone);
  if (!row || row.expires_at < now || row.attempts >= MAX_TRIES) throw bad();
  const a = Buffer.from(hash(phone, code)), b = Buffer.from(row.code_hash);
  if (!crypto.timingSafeEqual(a, b)) {
    db.prepare('UPDATE otp_codes SET attempts=attempts+1 WHERE id=?').run(row.id);
    throw bad();
  }
  db.prepare('UPDATE otp_codes SET used=1 WHERE id=?').run(row.id);
}

module.exports = { request, verify, TTL, COOLDOWN, HOURLY, MAX_TRIES };
