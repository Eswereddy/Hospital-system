'use strict';
/**
 * Outbound alerts for SOS. Two channels, both optional:
 *  - Twilio SMS or WhatsApp (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM; TWILIO_WHATSAPP=1 for WhatsApp)
 *  - generic webhook (SOS_WEBHOOK_URL)
 * Every attempt is returned so it can be stored and shown. Failures never break the SOS itself.
 */
const e164 = (p) => (String(p).startsWith('+') ? String(p) : `+91${String(p).replace(/\D/g, '').slice(-10)}`);

async function sendTwilio(to, body, opts = {}) {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: tok, TWILIO_FROM: from } = process.env;
  if (!sid || !tok || !from) return { channel: 'twilio', to, status: 'not_configured' };
  const wa = process.env.TWILIO_WHATSAPP === '1' && !opts.smsOnly; // OTP codes always go by plain SMS
  const base = process.env.TWILIO_BASE_URL || 'https://api.twilio.com';
  const form = new URLSearchParams({ To: wa ? `whatsapp:${e164(to)}` : e164(to), From: wa ? `whatsapp:${from}` : from, Body: body });
  try {
    const r = await fetch(`${base}/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${sid}:${tok}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: form, signal: AbortSignal.timeout(8000)
    });
    return { channel: wa ? 'whatsapp' : 'sms', to, status: r.ok ? 'sent' : `failed_${r.status}` };
  } catch (e) { return { channel: wa ? 'whatsapp' : 'sms', to, status: 'failed_network' }; }
}

async function sendWebhook(payload) {
  const url = process.env.SOS_WEBHOOK_URL;
  if (!url) return null;
  try { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(5000) }); return { channel: 'webhook', status: r.ok ? 'sent' : `failed_${r.status}` }; }
  catch { return { channel: 'webhook', status: 'failed_network' }; }
}

function sosMessage({ name, village, hospital, eta, lat, lng, trackUrl }) {
  return `SOS from Jeevan Kavach: ${name} (${village}) needs urgent help. Nearest hospital: ${hospital}, about ${eta} min. Location: https://maps.google.com/?q=${lat},${lng}${trackUrl ? ` Live: ${trackUrl}` : ''} Call 108 if you can.`;
}

async function alertContacts({ contacts, event, payload }) {
  const body = sosMessage(event);
  const out = await Promise.all(contacts.map((c) => sendTwilio(c.phone, body)));
  const hook = await sendWebhook({ event: 'sos', ...payload, message: body });
  if (hook) out.push(hook);
  return out;
}
const twilioConfigured = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);
const sendSms = (to, body) => sendTwilio(to, body, { smsOnly: true });
const sendMessage = (to, body) => sendTwilio(to, body);   // WhatsApp when TWILIO_WHATSAPP=1, else SMS
module.exports = { alertContacts, sosMessage, e164, sendSms, sendMessage, twilioConfigured };
