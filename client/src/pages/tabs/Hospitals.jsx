import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, useAsync } from '../ui.jsx';
import { BedLine, FAC_LABEL, WARD_LABEL, ReferralCard } from '../hospitalUi.jsx';

const here = () => new Promise((ok) => {
  if (!navigator.geolocation) return ok(null);
  navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), () => ok(null), { timeout: 5000, maximumAge: 60000 });
});

/* pid/person are given inside a person's app (citizen or volunteer). Without them it is a plain finder (doctor, officer). */
export default function Hospitals({ pid, person }) {
  const { user, t } = useApp();
  const [f, setF] = useState({ ownership: '', ward: '', facility: '' }); const [gps, setGps] = useState(null); const [gpsMsg, setGpsMsg] = useState('');
  const [data, setData] = useState(null); const [err, setErr] = useState(''); const [refer, setRefer] = useState(null);
  const canRefer = !!pid && user.role === 'volunteer';

  const load = useCallback(() => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
    if (gps) { q.set('lat', gps.lat); q.set('lng', gps.lng); }
    setErr('');
    api(`/hospitals?${q}`).then(setData).catch((e) => { setErr(e.message); setData(null); });
  }, [f, gps]);
  useEffect(() => { load(); }, [load]);

  const locate = async () => { setGpsMsg('Finding your location…'); const p = await here(); setGps(p); setGpsMsg(p ? '' : 'Could not get the phone location. Distances use your village centre.'); };
  const sel = (key, label, opts) => (
    <div className="field"><label htmlFor={`hf-${key}`}>{label}</label>
      <select id={`hf-${key}`} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}><option value="">Any</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
  );

  return (
    <div className="grid">
      <div className="card" style={{ gridColumn: '1 / -1' }}>
        <h2>{t('Hospitals')}</h2>
        <p className="small"><a className="btn danger sm" href="tel:108">{t('Call 108 now')}</a> For a life-threatening emergency call 108 first.</p>
        <div className="grid2">
          {sel('ownership', 'Type', [['government', 'Government'], ['private', 'Private']])}
          {sel('ward', 'Needs a bed in', Object.entries(WARD_LABEL))}
          {sel('facility', 'Must have', Object.entries(FAC_LABEL))}
        </div>
        <div className="row"><button className="btn ghost sm" onClick={locate}>{gps ? 'Location updated, tap to refresh' : 'Use my phone location'}</button><span className="small muted">{gpsMsg || (data ? (data.origin.source === 'gps' ? 'Distances from your phone location' : data.origin.source === 'village' ? 'Distances from your village centre' : 'No location, distances not shown') : '')}</span></div>
        <div className="alert info small" role="note">
          <b>How to read bed numbers.</b> We show only what a hospital reported, with its age. <b>Live</b> means the hospital’s own system sent it in the last 30 minutes. <b>Reported</b> was typed in by hospital staff. An <b>old figure</b> may be wrong. If a hospital shows nothing, we do not know, and it does not mean it is full or empty. Always phone before you travel. Distances are straight-line estimates, not road routes.
        </div>
        <Err e={err} />
      </div>

      {data && data.hiddenUnlisted > 0 && f.facility && <div className="alert info small" style={{ gridColumn: '1 / -1' }}>{data.hiddenUnlisted} hospital(s) have not listed their facilities, so they are hidden by this filter. Remove the filter to see them and phone to ask.</div>}
      {data && !data.hospitals.length && <div className="card"><p className="muted">No hospitals match. Try removing a filter.</p></div>}
      {data && data.hospitals.map((h) => (
        <div className="card" key={h.id}>
          <div className="row between"><h3 style={{ margin: 0 }}>{h.name}</h3>{h.km != null && <span className="badge b-info">{h.km} km</span>}</div>
          <p className="small muted" style={{ margin: '.2rem 0' }}>
            {h.kind} · {h.ownership === 'government' ? 'Government' : h.ownership === 'private' ? 'Private' : 'Type not listed'}
            {h.km != null && ` · about ${h.approx_min} min by road (estimate)`}{h.open_24x7 === true && ' · Open 24 hours'}{h.open_24x7 === false && ' · Not 24 hours'}
          </p>
          {h.listing === 'sample' && <p className="small"><span className="badge b-moderate">Sample listing</span> <span className="muted">Details are not confirmed. Check with the hospital.</span></p>}
          {h.address && <p className="small" style={{ margin: '.2rem 0' }}>{h.address}</p>}
          <div style={{ margin: '.4rem 0' }}>
            {Object.keys(h.beds).length
              ? Object.entries(h.beds).map(([w, b]) => <BedLine key={w} ward={w} b={b} />)
              : <p className="small muted" style={{ margin: 0 }}>No bed information from this hospital. Phone to ask.</p>}
          </div>
          <p className="small" style={{ margin: '.2rem 0' }}>
            {h.facilities.length ? h.facilities.map((x) => <span key={x} className="badge b-info" style={{ marginRight: 4 }}>{FAC_LABEL[x] || x}</span>) : <span className="muted">Facilities not listed</span>}
          </p>
          <div className="row">
            {h.call ? <a className="btn sm" href={`tel:${h.call}`}>{h.emergency_phone ? 'Emergency desk' : 'Call'}: {h.emergency_phone || h.phone}</a> : <span className="small muted">No phone listed</span>}
            <a className="btn ghost sm" href={h.navigate_url} target="_blank" rel="noopener noreferrer">Directions</a>
            {canRefer && <button className="btn ghost sm" onClick={() => setRefer(refer === h.id ? null : h.id)}>Refer {person ? person.name.split(' ')[0] : ''} here</button>}
          </div>
          {canRefer && refer === h.id && <ReferForm pid={pid} hospital={h} onDone={() => { setRefer(null); }} />}
        </div>
      ))}
      {pid && <PersonReferrals pid={pid} />}
    </div>
  );
}

function ReferForm({ pid, hospital, onDone }) {
  const { say } = useApp();
  const [f, setF] = useState({ urgency: 'urgent', ward: '', reason: '' }); const [warn, setWarn] = useState(''); const { busy, err, run } = useAsync();
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const r = await api('/referrals', { method: 'POST', body: { patient_id: pid, to_hospital_id: hospital.id, urgency: f.urgency, ...(f.ward ? { ward: f.ward } : {}), reason: f.reason } });
      say('Referral sent'); setWarn(r.warning || ''); if (!r.warning) onDone();
    });
  };
  return (
    <form onSubmit={submit} style={{ marginTop: '.5rem' }}>
      <div className="grid2">
        <div className="field"><label htmlFor="rf-u">How soon</label><select id="rf-u" value={f.urgency} onChange={(e) => setF({ ...f, urgency: e.target.value })}><option value="emergency">Emergency (reply in 30 min)</option><option value="urgent">Urgent (reply in 2 h)</option><option value="routine">Routine (reply in 1 day)</option></select></div>
        <div className="field"><label htmlFor="rf-w">Bed needed</label><select id="rf-w" value={f.ward} onChange={(e) => setF({ ...f, ward: e.target.value })}><option value="">Not sure</option>{Object.entries(WARD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      </div>
      <div className="field"><label htmlFor="rf-r">Why is this person being referred?</label><input id="rf-r" required minLength={3} maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
      <p className="small muted">Shares the person’s name, age, village, risk level and this reason with the hospital. It uses the person’s hospital-access consent.</p>
      <Err e={err} />
      {warn && <div className="alert urgent">{warn}</div>}
      <button className="btn" disabled={busy}>{busy ? 'Sending…' : 'Send referral'}</button>
    </form>
  );
}

function PersonReferrals({ pid }) {
  const [rows, setRows] = useState([]);
  const load = useCallback(() => api(`/patients/${pid}/referrals`).then(setRows).catch(() => setRows([])), [pid]);
  useEffect(() => { load(); const i = setInterval(load, 20000); return () => clearInterval(i); }, [load]);
  if (!rows.length) return null;
  return (
    <div className="card" style={{ gridColumn: '1 / -1' }}>
      <h3>Referrals</h3>
      <ul className="list">{rows.map((r) => <ReferralCard key={r.id} r={r} mode={r.mine ? 'sender' : 'view'} onChanged={load} />)}</ul>
    </div>
  );
}
