import React, { useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { Err, useAsync, when } from './ui.jsx';

export const WARD_LABEL = { emergency: 'Emergency beds', general: 'General beds', icu: 'ICU beds', nicu: 'NICU beds', maternity: 'Maternity beds', ventilator: 'Ventilators' };
export const FAC_LABEL = { emergency: 'Emergency', icu: 'ICU', nicu: 'NICU', ventilator: 'Ventilator', oxygen: 'Oxygen', dialysis: 'Dialysis', blood_bank: 'Blood bank', ct_scan: 'CT scan', mri: 'MRI', xray: 'X-ray', lab: 'Lab', ambulance: 'Ambulance', trauma: 'Trauma care', cath_lab: 'Cath lab', operation_theatre: 'Operation theatre', pharmacy: 'Pharmacy' };
export const STATUS_LABEL = { sent: 'Sent, waiting', seen: 'Seen by hospital', accepted: 'Accepted', declined: 'Declined', arrived: 'Patient arrived', cancelled: 'Cancelled', expired: 'No reply' };
const STATUS_CLASS = { sent: 'b-moderate', seen: 'b-info', accepted: 'b-normal', declined: 'b-high', arrived: 'b-normal', cancelled: 'b-info', expired: 'b-urgent' };

export const ago = (ms) => {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return 'just now';
  if (m < 90) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
};

/* One ward line. The label says exactly how trustworthy the number is. Nothing is called "live" unless the hospital's own system sent it. */
export function BedLine({ ward, b }) {
  const cls = { live: 'b-normal', reported: 'b-info', stale: 'b-moderate', demo: 'b-urgent' }[b.status];
  const label = {
    live: `Live from the hospital system, ${ago(b.updated_at)}`,
    reported: `Reported by hospital staff ${ago(b.updated_at)}`,
    stale: `Old figure, ${ago(b.updated_at)}. Call to confirm`,
    demo: 'DEMO figure, not real'
  }[b.status];
  const muted = b.status === 'stale' || b.status === 'demo';
  return (
    <div className="row between" style={{ padding: '.2rem 0' }}>
      <span>{WARD_LABEL[ward] || ward}: <b style={{ opacity: muted ? 0.55 : 1 }}>{b.available} free of {b.total}</b></span>
      <span className={`badge ${cls}`}>{label}</span>
    </div>
  );
}

const Step = ({ h }) => (
  <li className="small">
    <b>{STATUS_LABEL[h.status] || h.status}</b> · {h.by} · {when(h.at)}
    {h.via === 'phone' && <span className="muted"> (recorded after a phone call, not confirmed by the hospital)</span>}
    {h.note ? <span className="muted"> · “{h.note}”</span> : null}
  </li>
);

/**
 * mode 'receiver': the hospital answers. mode 'sender': the person who referred can cancel or record a phone answer. mode 'view': read only.
 */
export function ReferralCard({ r, mode = 'view', onChanged }) {
  const { say } = useApp();
  const { busy, err, run } = useAsync();
  const [note, setNote] = useState(''); const [ask, setAsk] = useState(null);
  const send = (status, n) => run(async () => { await api(`/referrals/${r.id}/status`, { method: 'POST', body: { status, ...(n ? { note: n } : {}) } }); setAsk(null); setNote(''); say(`Referral: ${STATUS_LABEL[status].toLowerCase()}`); if (onChanged) onChanged(); });
  const open = ['sent', 'seen', 'expired'].includes(r.status);
  const askBox = (status, label) => (ask === status ? (
    <div className="row" style={{ marginTop: '.3rem' }}>
      <input aria-label={label} placeholder={status === 'declined' ? 'Reason (required)' : 'Note (optional)'} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      <button className="btn sm" disabled={busy} onClick={() => send(status, note)}>Save</button>
      <button className="btn ghost sm" onClick={() => setAsk(null)}>Back</button>
    </div>
  ) : null);
  return (
    <li>
      <div className="row between">
        <b>{r.patient.name} <span className="muted small">{r.patient.age}{r.patient.sex}, {r.patient.village}</span></b>
        <span className={`badge ${STATUS_CLASS[r.status]}`}>{STATUS_LABEL[r.status]}</span>
      </div>
      <div className="small">To <b>{r.to.name}</b>{r.ward ? ` · ${WARD_LABEL[r.ward] || r.ward}` : ''} · <span className={`badge ${r.urgency === 'emergency' ? 'b-urgent' : r.urgency === 'urgent' ? 'b-high' : 'b-info'}`}>{r.urgency}</span> · from {r.from.name}{r.from.hospital ? `, ${r.from.hospital}` : ''}</div>
      <div className="small">{r.reason}</div>
      {r.status === 'expired' && <div className="alert urgent small">No reply from the hospital. Phone them{r.to.call ? <> on <a href={`tel:${r.to.call}`}>{r.to.call}</a></> : ''} or choose another hospital.</div>}
      {r.overdue && <div className="small muted">Waiting since {ago(r.created_at)}. The hospital was asked to reply within the time for this urgency.</div>}
      {r.response_min != null && <div className="small muted">First answer after {r.response_min} min{r.confirmed_by_hospital ? ', confirmed by the hospital' : ', recorded by the sender, not confirmed by the hospital'}</div>}
      <details className="small"><summary>History</summary><ul style={{ margin: '.2rem 0 0 1rem', padding: 0 }}>{r.history.map((h, i) => <Step key={i} h={h} />)}</ul></details>
      <div className="row" style={{ marginTop: '.3rem' }}>
        {r.to.call && <a className="btn ghost sm" href={`tel:${r.to.call}`}>Call hospital</a>}
        <a className="btn ghost sm" href={r.to.navigate_url} target="_blank" rel="noopener noreferrer">Directions</a>
        {mode === 'receiver' && open && r.status !== 'seen' && <button className="btn ghost sm" disabled={busy} onClick={() => send('seen')}>Seen</button>}
        {mode === 'receiver' && open && <button className="btn sm" disabled={busy} onClick={() => send('accepted')}>Accept</button>}
        {mode === 'receiver' && open && <button className="btn ghost sm" onClick={() => setAsk('declined')}>Decline</button>}
        {mode === 'receiver' && r.status === 'accepted' && <button className="btn sm" disabled={busy} onClick={() => send('arrived')}>Patient arrived</button>}
        {mode === 'sender' && open && <button className="btn sm" onClick={() => setAsk('accepted')}>Hospital accepted (phone)</button>}
        {mode === 'sender' && open && <button className="btn ghost sm" onClick={() => setAsk('declined')}>Hospital declined (phone)</button>}
        {mode === 'sender' && r.status === 'accepted' && <button className="btn sm" disabled={busy} onClick={() => send('arrived')}>Patient arrived</button>}
        {mode === 'sender' && ['sent', 'seen', 'accepted', 'expired'].includes(r.status) && <button className="btn ghost sm" disabled={busy} onClick={() => send('cancelled')}>Cancel referral</button>}
      </div>
      {askBox('accepted', 'Note about the phone call')}
      {askBox('declined', 'Reason')}
      <Err e={err} />
    </li>
  );
}
