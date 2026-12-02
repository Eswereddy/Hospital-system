import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, useAsync, when, day } from '../ui.jsx';

const GROUPS = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];
const URGENCY = { emergency: 'Emergency (within 24 hours)', urgent: 'Urgent (within 3 days)', planned: 'Planned (within a week)' };
const METHOD = { lab_report: 'Lab report', donor_card: 'Donor card', blood_bank: 'Blood bank record', in_person: 'Checked in person' };
const STATUS = { notified: 'Alerted', accepted: 'Can donate', declined: 'Declined', donated: 'Donated' };
const here = () => new Promise((ok) => {
  if (!navigator.geolocation) return ok(null);
  navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), () => ok(null), { timeout: 4000, maximumAge: 60000 });
});
const Group = ({ g }) => <span className="badge b-info" style={{ fontWeight: 800 }}>{g}</span>;

/* A phone number is shown only after the donor accepts. */
const Call = ({ name, phone }) => (phone ? <a className="btn sm" href={`tel:${phone}`}>Call {name}: {phone}</a> : null);

export default function Blood({ pid, person }) {
  const { user } = useApp();
  const staff = user.role === 'volunteer';
  return (
    <div className="grid">
      <DonorCard pid={pid} person={person} staff={staff} />
      <Incoming pid={pid} staff={staff} />
      <RequestCard />
      <MyRequests />
    </div>
  );
}

/* ---------- donor profile ---------- */
function DonorCard({ pid, person, staff }) {
  const { t, say } = useApp();
  const [d, setD] = useState(undefined); const [f, setF] = useState({ blood_group: 'O+', last_donated: '', phone: '' });
  const { busy, err, run } = useAsync();
  const load = useCallback(() => api(`/patients/${pid}/blood-donor`).then((x) => { setD(x.registered === false ? null : x); if (x.blood_group) setF({ blood_group: x.blood_group, last_donated: x.last_donated ? new Date(x.last_donated).toISOString().slice(0, 10) : '', phone: '' }); }).catch(() => setD(null)), [pid]);
  useEffect(() => { setD(undefined); load(); }, [load]);
  if (d === undefined) return <div className="card"><p className="muted">Loading…</p></div>;

  const save = (extra = {}) => run(async () => {
    const pos = extra.useLocation ? await here() : null;
    const body = { blood_group: f.blood_group, ...(f.last_donated ? { last_donated: f.last_donated } : {}), ...(f.phone ? { phone: f.phone } : {}), ...(pos || {}), ...(extra.available !== undefined ? { available: extra.available } : {}) };
    setD(await api(`/patients/${pid}/blood-donor`, { method: 'PUT', body })); say('Saved');
  });
  const donated = () => run(async () => { setD(await api(`/patients/${pid}/blood-donor/donated`, { method: 'POST' })); say('Donation recorded. Thank you!'); });
  const leave = () => { if (!window.confirm('Remove this person from the blood donor network?')) return; run(async () => { await api(`/patients/${pid}/blood-donor`, { method: 'DELETE' }); setD(null); say('Removed'); }); };

  return (
    <div className="card">
      <h2>{t('Blood donor')}{d && <> <Group g={d.blood_group} /></>}</h2>
      {!d && <p className="muted small">{staff ? `Register ${person.name} as a blood donor.` : 'Register to be alerted when someone near you needs blood.'} You choose when you are available. Your phone number is shown only to a person you agree to help.</p>}
      {d && (
        <>
          <p>
            {d.verified ? <span className="badge b-normal">✓ Verified: {METHOD[d.verified.method] || d.verified.method}{d.verified.by ? `, by ${d.verified.by}` : ''}</span> : <span className="badge b-moderate">Not verified yet</span>}{' '}
            <span className="badge b-info">{d.donations} donation{d.donations === 1 ? '' : 's'}</span>
          </p>
          {!d.verified && <p className="small muted">A doctor or your village volunteer can verify your blood group from a lab report or donor card.</p>}
          {!d.eligibility.ok && (
            <div className="alert info" role="status">
              <b>Not available to donate right now</b>
              <ul style={{ margin: '.3rem 0 0 1rem', padding: 0 }}>{d.eligibility.reasons.map((r) => <li key={r.code}>{r.en}</li>)}</ul>
              {d.eligibility.next_eligible && <p className="small" style={{ margin: '.3rem 0 0' }}>Next possible date: <b>{day(d.eligibility.next_eligible)}</b></p>}
            </div>
          )}
          <div className="row between" style={{ margin: '.5rem 0' }}>
            <label className="row" style={{ gap: '.4rem' }}><input type="checkbox" checked={d.available} disabled={busy} onChange={(e) => save({ available: e.target.checked })} /> Available for requests</label>
            <button className="btn ghost sm" onClick={donated} disabled={busy}>I donated today</button>
          </div>
        </>
      )}
      <div className="grid2">
        <div className="field"><label htmlFor="bg">Blood group</label><select id="bg" value={f.blood_group} onChange={(e) => setF({ ...f, blood_group: e.target.value })}>{GROUPS.map((g) => <option key={g}>{g}</option>)}</select></div>
        <div className="field"><label htmlFor="ld">Last donated (optional)</label><input id="ld" type="date" max={new Date().toISOString().slice(0, 10)} value={f.last_donated} onChange={(e) => setF({ ...f, last_donated: e.target.value })} /></div>
        {(!d || !person.phone) && <div className="field"><label htmlFor="bp">Mobile (if not on the Health ID)</label><input id="bp" inputMode="numeric" maxLength={10} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>}
      </div>
      {d && f.blood_group !== d.blood_group && <p className="small alert info">Changing the group removes the verification until it is checked again.</p>}
      <Err e={err} />
      <div className="row">
        <button className="btn" onClick={() => save()} disabled={busy}>{d ? t('Save') : 'Register as donor'}</button>
        <button className="btn ghost" onClick={() => save({ useLocation: true })} disabled={busy}>Save with my phone location</button>
        {d && <button className="btn ghost" onClick={leave} disabled={busy}>Leave network</button>}
      </div>
      <p className="small muted">Final fitness to donate is always decided by the blood bank doctor on the day.</p>
    </div>
  );
}

/* ---------- requests that were sent to this donor ---------- */
function Incoming({ pid, staff }) {
  const { say } = useApp();
  const [rows, setRows] = useState([]); const [donorId, setDonorId] = useState(null); const { busy, err, run } = useAsync();
  const load = useCallback(async () => {
    try {
      const [list, prof] = await Promise.all([api(`/blood/requests?scope=incoming&patient_id=${pid}`), api(`/patients/${pid}/blood-donor`)]);
      setRows(list); setDonorId(prof.id || null);
    } catch { setRows([]); }
  }, [pid]);
  useEffect(() => { load(); }, [load]);
  const answer = (id, response) => run(async () => { await api(`/blood/requests/${id}/respond`, { method: 'POST', body: { response, ...(staff ? { donor_id: donorId } : {}) } }); say(response === 'accept' ? 'Thank you. The requester can now see your number.' : 'Noted'); load(); });
  if (!rows.length) return null;
  return (
    <div className="card">
      <h3>Requests sent to {staff ? 'this donor' : 'you'}</h3>
      <Err e={err} />
      <ul className="list">
        {rows.map((r) => (
          <li key={r.id}>
            <div className="row between"><b><Group g={r.blood_group} /> {r.units} unit{r.units > 1 ? 's' : ''}{r.hospital ? ` at ${r.hospital}` : ''}</b><span className={`badge ${r.urgency === 'emergency' ? 'b-urgent' : r.urgency === 'urgent' ? 'b-high' : 'b-info'}`}>{r.urgency}</span></div>
            <div className="small muted">{r.my && r.my.km != null ? `About ${r.my.km} km away · ` : ''}{when(r.created_at)}{r.note ? ` · ${r.note}` : ''}</div>
            {r.status !== 'open' && <div className="small">Request {r.status}</div>}
            {r.status === 'open' && r.my && (r.my.status === 'notified' || r.my.status === 'declined') && (
              <div className="row" style={{ marginTop: '.4rem' }}>
                <button className="btn sm" disabled={busy} onClick={() => answer(r.id, 'accept')}>I can donate</button>
                {r.my.status === 'notified' && <button className="btn ghost sm" disabled={busy} onClick={() => answer(r.id, 'decline')}>Not now</button>}
              </div>
            )}
            {r.my && r.my.status === 'accepted' && r.contact && <div style={{ marginTop: '.4rem' }}><span className="badge b-normal">You said yes</span> <Call name={r.contact.name} phone={r.contact.phone} /></div>}
            {r.my && r.my.status === 'donated' && <span className="badge b-normal">Donated. Thank you!</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- ask for blood ---------- */
function RequestCard() {
  const { say } = useApp();
  const [f, setF] = useState({ blood_group: 'B+', units: 1, urgency: 'urgent', hospital_id: '', patient_name: '', note: '' });
  const [banks, setBanks] = useState([]); const [res, setRes] = useState(null); const { busy, err, run } = useAsync();
  useEffect(() => { api('/blood/banks').then((x) => setBanks(x.banks)).catch(() => {}); }, []);
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const pos = await here();
      const body = { blood_group: f.blood_group, units: Number(f.units), urgency: f.urgency, ...(f.hospital_id ? { hospital_id: Number(f.hospital_id) } : {}), ...(f.patient_name ? { patient_name: f.patient_name } : {}), ...(f.note ? { note: f.note } : {}), ...(pos || {}) };
      const r = await api('/blood/requests', { method: 'POST', body }); setRes(r);
      say(r.notified ? `${r.notified} donor(s) alerted` : 'Request saved. No donor is free nearby right now.');
    });
  };
  return (
    <div className="card">
      <h3>Need blood?</h3>
      <p className="small muted">For a real emergency, also call <a href="tel:108">108</a> and the hospital blood bank. We alert matching donors nearby; they decide whether to help.</p>
      <form onSubmit={submit}>
        <div className="grid2">
          <div className="field"><label htmlFor="rg">Blood group needed</label><select id="rg" value={f.blood_group} onChange={(e) => setF({ ...f, blood_group: e.target.value })}>{GROUPS.map((g) => <option key={g}>{g}</option>)}</select></div>
          <div className="field"><label htmlFor="ru">Units</label><input id="ru" type="number" min="1" max="10" value={f.units} onChange={(e) => setF({ ...f, units: e.target.value })} /></div>
        </div>
        <div className="field"><label htmlFor="rurg">How soon</label><select id="rurg" value={f.urgency} onChange={(e) => setF({ ...f, urgency: e.target.value })}>{Object.entries(URGENCY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="field"><label htmlFor="rh">Hospital</label><select id="rh" value={f.hospital_id} onChange={(e) => setF({ ...f, hospital_id: e.target.value })}><option value="">Not decided</option>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
        <div className="field"><label htmlFor="rp">Patient name (optional)</label><input id="rp" maxLength={80} value={f.patient_name} onChange={(e) => setF({ ...f, patient_name: e.target.value })} /></div>
        <div className="field"><label htmlFor="rn">Note for donors (optional)</label><input id="rn" maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
        <Err e={err} />
        <button className="btn danger" disabled={busy}>{busy ? 'Finding donors…' : 'Alert nearby donors'}</button>
      </form>
      {res && (
        <div className="alert info" aria-live="polite" style={{ marginTop: '.8rem' }}>
          <b>Request #{res.request.id} sent.</b> {res.notified} donor{res.notified === 1 ? '' : 's'} alerted{res.matched > res.notified ? ` (of ${res.matched} who match)` : ''}.
          {res.donors.length > 0 && <p className="small" style={{ margin: '.3rem 0' }}>Nearest: {res.donors.slice(0, 5).map((d) => `${d.first_name}${d.km != null ? ` ${d.km} km` : ''}${d.verified ? ' ✓' : ''}`).join(', ')}. Their numbers appear here when they say yes.</p>}
          {!res.notified && <p className="small" style={{ margin: '.3rem 0' }}>No available donor matched. Try the blood banks below, or ask a village volunteer to call donors.</p>}
          <Banks banks={res.banks} group={res.request.blood_group} />
        </div>
      )}
    </div>
  );
}

/* Blood banks, with how old the stock figure is. Only banks that hold stock are listed first. */
export function Banks({ banks, group }) {
  const rows = banks.slice(0, 4);
  return (
    <div style={{ marginTop: '.5rem' }}>
      <b className="small">Blood banks{group ? ` (usable for ${group})` : ''}</b>
      <ul className="list">
        {rows.map((b) => (
          <li key={b.id} className="small">
            <div className="row between"><span>{b.name}{b.km != null ? ` · ${b.km} km` : ''}</span>
              {b.tracked ? <b>{b.compatible} unit{b.compatible === 1 ? '' : 's'}{group ? ` (${b.exact} ${group})` : ''}</b> : <span className="muted">stock not tracked</span>}</div>
            {b.tracked && <div className="muted">{b.stale ? 'Figure may be out of date. ' : ''}Updated {b.updated_at ? when(b.updated_at) : 'never'}</div>}
          </li>
        ))}
      </ul>
      <p className="small muted">Stock is what hospital staff last entered. Phone the blood bank before you travel.</p>
    </div>
  );
}

/* ---------- requests I made ---------- */
function MyRequests() {
  const { say } = useApp();
  const [rows, setRows] = useState([]); const { busy, err, run } = useAsync();
  const load = useCallback(() => api('/blood/requests?scope=mine').then(setRows).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  const fulfil = (r) => run(async () => { const ids = (r.donors || []).filter((d) => d.status === 'accepted').map((d) => d.donor_id); await api(`/blood/requests/${r.id}/fulfil`, { method: 'POST', body: { donor_ids: ids } }); say('Marked as received. Thank you.'); load(); });
  const cancel = (r) => run(async () => { await api(`/blood/requests/${r.id}/cancel`, { method: 'POST' }); say('Request cancelled'); load(); });
  if (!rows.length) return null;
  return (
    <div className="card">
      <h3>Requests I made</h3>
      <Err e={err} />
      <ul className="list">
        {rows.map((r) => (
          <li key={r.id}>
            <div className="row between"><b><Group g={r.blood_group} /> {r.units} unit{r.units > 1 ? 's' : ''}{r.patient_name ? ` for ${r.patient_name}` : ''}</b><span className={`badge ${r.status === 'open' ? 'b-high' : 'b-normal'}`}>{r.status}</span></div>
            <div className="small muted">{when(r.created_at)}{r.hospital ? ` · ${r.hospital}` : ''} · {r.counts.notified} alerted, {r.counts.accepted} said yes{r.status === 'open' ? ` · open until ${when(r.expires_at)}` : ''}</div>
            {(r.donors || []).filter((d) => d.status === 'accepted' || d.status === 'donated').map((d) => (
              <div key={d.donor_id} className="row" style={{ marginTop: '.3rem' }}>
                <span>{d.name} <Group g={d.blood_group} />{d.verified ? ' ✓' : ''}{d.km != null ? ` · ${d.km} km` : ''}{d.status === 'donated' ? ' · donated' : ''}</span>
                {d.status === 'accepted' && <Call name={d.first_name} phone={d.phone} />}
              </div>
            ))}
            {r.status === 'open' && <div className="row" style={{ marginTop: '.4rem' }}><button className="btn sm" disabled={busy} onClick={() => fulfil(r)}>We got the blood</button><button className="btn ghost sm" disabled={busy} onClick={() => cancel(r)}>Cancel</button></div>}
          </li>
        ))}
      </ul>
    </div>
  );
}
