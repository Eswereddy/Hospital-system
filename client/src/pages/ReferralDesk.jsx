import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { Err, useAsync, when } from './ui.jsx';
import { FAC_LABEL, WARD_LABEL, ReferralCard } from './hospitalUi.jsx';

const WARDS = Object.keys(WARD_LABEL), FACS = Object.keys(FAC_LABEL);

/* Doctors answer referrals sent to their hospital, send their own, and keep their hospital's beds current.
   The district officer manages hospitals and feeds. Volunteers follow the referrals they sent. */
export default function ReferralDesk() {
  const { user } = useApp();
  return (
    <div className="grid">
      {(user.role === 'doctor' || user.role === 'admin') && <Incoming />}
      {user.role === 'doctor' && <SendReferral />}
      <Mine />
      {user.role === 'admin' && <Stats />}
      {(user.role === 'doctor' || user.role === 'admin') && <Manage />}
    </div>
  );
}

function Incoming() {
  const { user } = useApp();
  const [rows, setRows] = useState(null); const [closed, setClosed] = useState(false);
  const load = useCallback(() => api(`/referrals?scope=incoming&closed=${closed ? 1 : 0}`).then(setRows).catch(() => setRows([])), [closed]);
  useEffect(() => { load(); const i = setInterval(load, 15000); return () => clearInterval(i); }, [load]);
  return (
    <div className="card" style={{ gridColumn: '1 / -1' }}>
      <div className="row between"><h2>{user.role === 'admin' ? 'All incoming referrals' : 'Referrals to your hospital'}</h2>
        <label className="row small" style={{ gap: '.3rem' }}><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Show finished</label></div>
      {user.role === 'doctor' && !user.location && <div className="alert info small">Your account has no hospital set, so no referrals can reach you.</div>}
      {rows === null ? <p className="muted">Loading…</p> : !rows.length ? <p className="muted small">No referrals waiting.</p> : <ul className="list">{rows.map((r) => <ReferralCard key={r.id} r={r} mode="receiver" onChanged={load} />)}</ul>}
    </div>
  );
}

function Mine() {
  const [rows, setRows] = useState(null);
  const load = useCallback(() => api('/referrals?scope=mine').then(setRows).catch(() => setRows([])), []);
  useEffect(() => { load(); const i = setInterval(load, 20000); return () => clearInterval(i); }, [load]);
  if (rows !== null && !rows.length) return null;
  return (
    <div className="card" style={{ gridColumn: '1 / -1' }}>
      <h2>Referrals I sent</h2>
      <p className="small muted">If a hospital answers by phone, record it here. Those answers are marked as not confirmed by the hospital.</p>
      {rows === null ? <p className="muted">Loading…</p> : <ul className="list">{rows.map((r) => <ReferralCard key={r.id} r={r} mode="sender" onChanged={load} />)}</ul>}
    </div>
  );
}

function SendReferral() {
  const { say } = useApp();
  const [q, setQ] = useState(''); const [people, setPeople] = useState([]); const [p, setP] = useState(null); const [hospitals, setHospitals] = useState([]);
  const [f, setF] = useState({ to: '', urgency: 'urgent', ward: '', reason: '' }); const [warn, setWarn] = useState(''); const { busy, err, run } = useAsync();
  useEffect(() => { api('/hospitals').then((x) => { setHospitals(x.hospitals); }).catch(() => {}); }, []);
  useEffect(() => { if (q.trim().length < 2) { setPeople([]); return undefined; } const t = setTimeout(() => api(`/patients?q=${encodeURIComponent(q)}`).then((r) => setPeople(r.slice(0, 6))).catch(() => {}), 250); return () => clearTimeout(t); }, [q]);
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const r = await api('/referrals', { method: 'POST', body: { patient_id: p.id, to_hospital_id: Number(f.to), urgency: f.urgency, ...(f.ward ? { ward: f.ward } : {}), reason: f.reason } });
      say('Referral sent'); setWarn(r.warning || ''); if (!r.warning) { setP(null); setQ(''); setF({ to: '', urgency: 'urgent', ward: '', reason: '' }); }
    });
  };
  return (
    <div className="card">
      <h3>Refer a patient</h3>
      {!p ? (
        <>
          <div className="field"><input aria-label="Search patients" placeholder="Search by name or Health ID" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <ul className="list">{people.map((x) => <li key={x.id} className="row between"><span><b>{x.name}</b> <span className="small muted">{x.age}{x.sex} · {x.village}</span></span><button className="btn ghost sm" onClick={() => setP(x)}>Select</button></li>)}</ul>
        </>
      ) : (
        <form onSubmit={submit}>
          <p><b>{p.name}</b> <span className="small muted">{p.age}{p.sex} · {p.village}</span> <button type="button" className="btn ghost sm" onClick={() => setP(null)}>Change</button></p>
          <div className="field"><label htmlFor="sr-h">Refer to</label>
            <select id="sr-h" required value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })}><option value="">Choose a hospital</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}{h.km != null ? ` (${h.km} km)` : ''}</option>)}</select></div>
          <div className="grid2">
            <div className="field"><label htmlFor="sr-u">How soon</label><select id="sr-u" value={f.urgency} onChange={(e) => setF({ ...f, urgency: e.target.value })}><option value="emergency">Emergency (reply in 30 min)</option><option value="urgent">Urgent (reply in 2 h)</option><option value="routine">Routine (reply in 1 day)</option></select></div>
            <div className="field"><label htmlFor="sr-w">Bed needed</label><select id="sr-w" value={f.ward} onChange={(e) => setF({ ...f, ward: e.target.value })}><option value="">Not sure</option>{WARDS.map((w) => <option key={w} value={w}>{WARD_LABEL[w]}</option>)}</select></div>
          </div>
          <div className="field"><label htmlFor="sr-r">Reason and what the hospital should prepare</label><input id="sr-r" required minLength={3} maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
          <Err e={err} />{warn && <div className="alert urgent">{warn}</div>}
          <button className="btn" disabled={busy}>{busy ? 'Sending…' : 'Send referral'}</button>
        </form>
      )}
    </div>
  );
}

function Stats() {
  const [s, setS] = useState(null);
  useEffect(() => { api('/referrals/stats').then(setS).catch(() => {}); }, []);
  if (!s) return null;
  return (
    <div className="card" style={{ gridColumn: '1 / -1' }}>
      <h3>Referral acceptance</h3>
      <p className="small muted">{s.totals.sent} sent · {s.totals.open} open · {s.totals.noReply} with no reply. Accept rate counts only referrals the hospital answered.</p>
      {!s.hospitals.length ? <p className="muted small">No referrals yet.</p> : (
        <div className="scroll"><table>
          <thead><tr><th>Hospital</th><th>Sent</th><th>Accepted</th><th>Declined</th><th>No reply</th><th>Accept rate</th><th>Median reply</th></tr></thead>
          <tbody>{s.hospitals.map((h) => <tr key={h.hospital_id}><td>{h.hospital}</td><td>{h.sent}</td><td>{h.accepted}</td><td>{h.declined}</td><td>{h.no_reply}</td><td>{h.accept_rate == null ? '–' : `${h.accept_rate}%`}</td><td>{h.median_response_min == null ? '–' : `${h.median_response_min} min`}</td></tr>)}</tbody>
        </table></div>
      )}
    </div>
  );
}

/* Beds and contact details for one hospital, plus (officer only) the feed key and a new hospital form. */
function Manage() {
  const { user, say } = useApp();
  const admin = user.role === 'admin';
  const [list, setList] = useState([]); const [hid, setHid] = useState('');
  const load = useCallback(() => api('/hospitals').then((x) => { setList(x.hospitals); setHid((cur) => cur || String((x.hospitals.find((h) => h.name === user.location) || x.hospitals[0] || {}).id || '')); }).catch(() => {}), [user.location]);
  useEffect(() => { load(); }, [load]);
  const h = list.find((x) => String(x.id) === hid);
  return (
    <>
      <div className="card" style={{ gridColumn: '1 / -1' }}>
        <h2>Hospital beds and details</h2>
        <p className="small muted">Keep this current. Families and health workers use it to decide where to go. {admin ? 'You can edit any hospital.' : 'You can edit your own hospital.'}</p>
        <div className="field"><label htmlFor="mh">Hospital</label><select id="mh" value={hid} onChange={(e) => setHid(e.target.value)}>{list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        {h && <Editor key={h.id} h={h} admin={admin} canEdit={admin || h.name === user.location} onSaved={() => { load(); say('Saved'); }} />}
      </div>
      {admin && h && <Feed key={`f${h.id}`} h={h} onChanged={load} />}
      {admin && <NewHospital onDone={(id) => { load(); setHid(String(id)); }} />}
    </>
  );
}

function Editor({ h, admin, canEdit, onSaved }) {
  const [beds, setBeds] = useState(() => Object.fromEntries(WARDS.map((w) => [w, { total: h.beds[w] ? String(h.beds[w].total) : '', available: h.beds[w] ? String(h.beds[w].available) : '' }])));
  const [p, setP] = useState({ phone: h.phone || '', emergency_phone: h.emergency_phone || '', address: h.address || '', open_24x7: h.open_24x7 === true, facilities: h.facilities, ownership: h.ownership || '' });
  const b = useAsync(), pr = useAsync();
  const saveBeds = (e) => {
    e.preventDefault();
    b.run(async () => {
      const wards = {};
      for (const w of WARDS) { const x = beds[w]; if (x.total !== '' || x.available !== '') { if (x.total === '' || x.available === '') throw new Error(`${WARD_LABEL[w]}: enter both the total and the free number`); wards[w] = { total: Number(x.total), available: Number(x.available) }; } }
      await api(`/hospitals/${h.id}/beds`, { method: 'PUT', body: { wards } }); onSaved();
    });
  };
  const saveProfile = (e) => {
    e.preventDefault();
    pr.run(async () => {
      await api(`/hospitals/${h.id}/profile`, { method: 'PUT', body: { phone: p.phone || null, emergency_phone: p.emergency_phone || null, address: p.address || null, open_24x7: p.open_24x7, facilities: p.facilities, ...(admin && p.ownership ? { ownership: p.ownership } : {}) } }); onSaved();
    });
  };
  const toggle = (f) => setP({ ...p, facilities: p.facilities.includes(f) ? p.facilities.filter((x) => x !== f) : [...p.facilities, f] });
  return (
    <div className="grid">
      <form onSubmit={saveBeds}>
        <h3>Beds</h3>
        <p className="small muted">Count what is free right now. Leave a ward blank if you do not track it. {h.beds_updated_at ? `Last updated ${when(h.beds_updated_at)}.` : 'Nothing entered yet, so the hospital shows as unknown.'} Entries by staff are shown as “reported”, with their age. Only an automatic feed from your hospital system is shown as “live”.</p>
        {WARDS.map((w) => (
          <div className="row" key={w} style={{ marginBottom: '.3rem' }}>
            <span style={{ minWidth: 130 }}>{WARD_LABEL[w]}</span>
            <input aria-label={`${WARD_LABEL[w]} free`} type="number" min="0" max="9999" placeholder="free" style={{ width: 80 }} disabled={!canEdit} value={beds[w].available} onChange={(e) => setBeds({ ...beds, [w]: { ...beds[w], available: e.target.value } })} />
            <span>of</span>
            <input aria-label={`${WARD_LABEL[w]} total`} type="number" min="0" max="9999" placeholder="total" style={{ width: 80 }} disabled={!canEdit} value={beds[w].total} onChange={(e) => setBeds({ ...beds, [w]: { ...beds[w], total: e.target.value } })} />
          </div>
        ))}
        <Err e={b.err} />
        <button className="btn" disabled={!canEdit || b.busy}>Save beds</button>
      </form>
      <form onSubmit={saveProfile}>
        <h3>Contact and facilities</h3>
        <div className="field"><label htmlFor="ep">Emergency department phone</label><input id="ep" inputMode="tel" disabled={!canEdit} value={p.emergency_phone} onChange={(e) => setP({ ...p, emergency_phone: e.target.value })} /></div>
        <div className="field"><label htmlFor="hp">Main phone</label><input id="hp" inputMode="tel" disabled={!canEdit} value={p.phone} onChange={(e) => setP({ ...p, phone: e.target.value })} /></div>
        <div className="field"><label htmlFor="ha">Address</label><input id="ha" maxLength={160} disabled={!canEdit} value={p.address} onChange={(e) => setP({ ...p, address: e.target.value })} /></div>
        {admin && <div className="field"><label htmlFor="ho">Type</label><select id="ho" value={p.ownership} onChange={(e) => setP({ ...p, ownership: e.target.value })}><option value="">Not set</option><option value="government">Government</option><option value="private">Private</option></select></div>}
        <label className="row" style={{ gap: '.4rem' }}><input type="checkbox" disabled={!canEdit} checked={p.open_24x7} onChange={(e) => setP({ ...p, open_24x7: e.target.checked })} /> Emergency open 24 hours</label>
        <div className="row" style={{ margin: '.4rem 0' }}>{FACS.map((f) => <label key={f} className="row small" style={{ gap: '.25rem' }}><input type="checkbox" disabled={!canEdit} checked={p.facilities.includes(f)} onChange={() => toggle(f)} />{FAC_LABEL[f]}</label>)}</div>
        <Err e={pr.err} />
        <button className="btn" disabled={!canEdit || pr.busy}>Save details</button>
      </form>
    </div>
  );
}

/* The real data link: the hospital's own system posts counts with this key. */
function Feed({ h, onChanged }) {
  const [info, setInfo] = useState(null); const [key, setKey] = useState(''); const { busy, err, run } = useAsync();
  const load = useCallback(() => api(`/hospitals/${h.id}/feed`).then(setInfo).catch(() => {}), [h.id]);
  useEffect(() => { load(); }, [load]);
  const make = () => { if (info && info.connected && !window.confirm('This replaces the current key. The hospital system will stop sending until it uses the new one. Continue?')) return; run(async () => { setKey((await api(`/hospitals/${h.id}/feed-key`, { method: 'POST' })).key); load(); onChanged(); }); };
  const revoke = () => run(async () => { await api(`/hospitals/${h.id}/feed-key`, { method: 'DELETE' }); setKey(''); load(); onChanged(); });
  return (
    <div className="card" style={{ gridColumn: '1 / -1' }}>
      <h3>Live data feed: {h.name}</h3>
      <p className="small muted">Bed numbers become “live” only when this hospital’s own system sends them. Without a feed they are as good as the last time staff typed them in.</p>
      {info && <p className="small">{info.connected ? <>Feed key issued {when(info.created_at)}. {info.last_seen ? `Last data received ${when(info.last_seen)}.` : 'No data received yet.'}</> : 'No feed connected.'}</p>}
      {key && (
        <div className="alert info small">
          <b>Copy this key now. It is shown once.</b>
          <p style={{ wordBreak: 'break-all', margin: '.3rem 0' }}><code>{key}</code></p>
          <p style={{ margin: 0 }}>The hospital’s IT team sends counts every few minutes:</p>
          <pre style={{ whiteSpace: 'pre-wrap', margin: '.3rem 0' }}>{`curl -X POST ${window.location.origin}/api/ingest/beds \\\n  -H "x-hospital-key: <key>" -H "content-type: application/json" \\\n  -d '{"wards":{"icu":{"total":24,"available":6},"general":{"total":300,"available":41}}}'`}</pre>
        </div>
      )}
      <Err e={err} />
      <div className="row"><button className="btn sm" disabled={busy} onClick={make}>{info && info.connected ? 'Replace key' : 'Create feed key'}</button>{info && info.connected && <button className="btn ghost sm" disabled={busy} onClick={revoke}>Disconnect</button>}</div>
    </div>
  );
}

function NewHospital({ onDone }) {
  const { say } = useApp();
  const [f, setF] = useState({ name: '', kind: 'Private hospital', ownership: 'private', lat: '', lng: '', phone: '', emergency_phone: '', address: '' });
  const { busy, err, run } = useAsync();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const body = { name: f.name, kind: f.kind, ownership: f.ownership, lat: Number(f.lat), lng: Number(f.lng), ...(f.phone ? { phone: f.phone } : {}), ...(f.emergency_phone ? { emergency_phone: f.emergency_phone } : {}), ...(f.address ? { address: f.address } : {}) };
      const h = await api('/hospitals', { method: 'POST', body }); say('Hospital added'); setF({ ...f, name: '', lat: '', lng: '', phone: '', emergency_phone: '', address: '' }); onDone(h.id);
    });
  };
  return (
    <div className="card">
      <h3>Add a hospital</h3>
      <p className="small muted">Use the official facility details. The built-in list is only a sample. Find the exact latitude and longitude in a maps app by pressing and holding on the hospital.</p>
      <form onSubmit={submit}>
        <div className="field"><label htmlFor="nh-n">Name</label><input id="nh-n" required minLength={2} maxLength={80} value={f.name} onChange={set('name')} /></div>
        <div className="grid2">
          <div className="field"><label htmlFor="nh-k">Kind</label><input id="nh-k" required maxLength={40} value={f.kind} onChange={set('kind')} /></div>
          <div className="field"><label htmlFor="nh-o">Type</label><select id="nh-o" value={f.ownership} onChange={set('ownership')}><option value="private">Private</option><option value="government">Government</option></select></div>
          <div className="field"><label htmlFor="nh-la">Latitude</label><input id="nh-la" required inputMode="decimal" value={f.lat} onChange={set('lat')} /></div>
          <div className="field"><label htmlFor="nh-lo">Longitude</label><input id="nh-lo" required inputMode="decimal" value={f.lng} onChange={set('lng')} /></div>
          <div className="field"><label htmlFor="nh-p">Phone</label><input id="nh-p" inputMode="tel" value={f.phone} onChange={set('phone')} /></div>
          <div className="field"><label htmlFor="nh-e">Emergency phone</label><input id="nh-e" inputMode="tel" value={f.emergency_phone} onChange={set('emergency_phone')} /></div>
        </div>
        <div className="field"><label htmlFor="nh-a">Address</label><input id="nh-a" maxLength={160} value={f.address} onChange={set('address')} /></div>
        <Err e={err} />
        <button className="btn" disabled={busy}>Add hospital</button>
      </form>
    </div>
  );
}
