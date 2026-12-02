import React, { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, useAsync, when } from '../ui.jsx';

function HrChart({ data }) {
  const pts = data.filter((r) => r.hr);
  if (pts.length < 2) return <p className="muted small">No heart-rate data in the last 24 hours.</p>;
  const w = 600, h = 150, t0 = pts[0].at, t1 = pts[pts.length - 1].at || t0 + 1;
  const x = (t) => 8 + ((t - t0) / Math.max(1, t1 - t0)) * (w - 16), y = (v) => h - 12 - ((Math.min(Math.max(v, 40), 160) - 40) / 120) * (h - 24);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label={`Heart rate, latest ${Math.round(pts[pts.length - 1].hr)} beats per minute`}>
      <line x1="8" x2={w - 8} y1={y(110)} y2={y(110)} stroke="var(--urg)" strokeDasharray="4 4" /><text x={w - 10} y={y(110) - 3} textAnchor="end" fontSize="10" fill="var(--urg)">110 bpm</text>
      <polyline fill="none" stroke="var(--brand)" strokeWidth="2" points={pts.map((r) => `${x(r.at).toFixed(1)},${y(r.hr).toFixed(1)}`).join(' ')} />
    </svg>
  );
}

export default function Wearable({ pid }) {
  const { say } = useApp();
  const [d, setD] = useState(null); const [tok, setTok] = useState(null); const [auto, setAuto] = useState(null);
  const { busy, err, run } = useAsync();
  const load = () => { api(`/patients/${pid}/wearable`).then(setD); api(`/patients/${pid}/auto-sos`).then(setAuto).catch(() => {}); };
  const toggle = () => run(async () => { setAuto(await api(`/patients/${pid}/auto-sos`, { method: 'PUT', body: { enabled: !auto.enabled } })); say(auto.enabled ? 'Automatic SOS turned off' : 'Automatic SOS turned on'); });
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, [pid]);
  const post = (readings, msg) => run(async () => { const r = await api(`/patients/${pid}/wearable/readings`, { method: 'POST', body: { readings } }); say(r.alerts.length ? `Alert: ${r.alerts[0].text}` : msg); await load(); });
  const now = Date.now();
  const normal = () => post(Array.from({ length: 10 }, (_, i) => ({ at: now - (10 - i) * 60e3, hr: 68 + Math.round(Math.sin(i) * 3 + i % 3), spo2: 97, activity: 'rest' })), '10 normal readings added');
  const fast = () => post(Array.from({ length: 8 }, (_, i) => ({ at: now - (8 - i) * 60e3, hr: 122 + (i % 4), activity: 'rest' })), 'Readings added');
  const lowO2 = () => post(Array.from({ length: 3 }, (_, i) => ({ at: now - (3 - i) * 60e3, spo2: 89 + (i % 2), activity: 'rest' })), 'Readings added');
  const severeO2 = () => post(Array.from({ length: 3 }, (_, i) => ({ at: now - (3 - i) * 1000, spo2: 85 + (i % 2), activity: 'rest' })), 'Readings added');
  const severeHr = () => post(Array.from({ length: 8 }, (_, i) => ({ at: now - (8 - i) * 1000, hr: 138 + (i % 3), activity: 'rest' })), 'Readings added');
  const mkTok = () => run(async () => setTok(await api(`/patients/${pid}/device-token`, { method: 'POST' })));
  if (!d) return <p className="muted">Loading…</p>;
  const last = [...d.readings].reverse().find((r) => r.hr);
  return (
    <div className="grid">
      <div className="card"><h2>Heart rate, last 24 hours</h2>
        {last && <p><span className="big">{Math.round(last.hr)}</span> bpm <span className="muted small">at {when(last.at)}</span></p>}
        <HrChart data={d.readings} />
        <h3 style={{ marginTop: '.8rem' }}>Alerts</h3>
        {!d.alerts.length ? <p className="muted small">None. Alerts fire on sustained resting heart rate over 110, a jump far above your own baseline, or oxygen under 92% three times in a row.</p> : <ul className="list">{d.alerts.map((a, i) => <li key={i}><span className="badge b-high">{a.kind}</span> <span className="small">{a.text} · {when(a.at)}</span></li>)}</ul>}
      </div>
      <div className="card"><h3>Automatic SOS</h3>
        <p className="small muted">If the watch shows a dangerous reading (oxygen under 90% three times in a row, or resting pulse over 130 for 8 readings), the app starts a {auto ? auto.countdownSec : 60} second countdown. If you do not tap "I am OK", it sends an SOS to your ASHA, the district officer and your family contacts. Moderate alerts only notify you.</p>
        {auto && <p><button className={`btn ${auto.enabled ? 'ghost' : ''}`} onClick={toggle} disabled={busy} aria-pressed={auto.enabled}>{auto.enabled ? 'Turn off automatic SOS' : 'Turn on automatic SOS'}</button> <span className={`badge ${auto.enabled ? 'b-normal' : 'b-info'}`}>{auto.enabled ? 'On' : 'Off'}</span></p>}
        {auto && auto.enabled && !auto.contacts && <p className="alert info small">No emergency contact saved yet. Add one in the SOS tab so your family is alerted too.</p>}
        <p className="small muted">The SOS uses your last location sent by the device within 30 minutes, otherwise your village. It does not call an ambulance, so call 108 as well.</p>
        {auto && auto.recent.length > 0 && <ul className="list small">{auto.recent.slice(0, 4).map((x) => <li key={x.id}>{when(x.at)}: {x.reason} <span className="badge b-info">{x.status}</span></li>)}</ul>}
      </div>
      <div className="card"><h3>Connect a device</h3>
        <p className="small muted">A smartwatch bridge or phone app posts readings to the server. Create a token, then send readings with it.</p>
        <button className="btn ghost" onClick={mkTok} disabled={busy}>{d.device ? 'Create a new token' : 'Create device token'}</button>
        {tok && <pre aria-label="Device token example">{`curl -X POST ${location.origin}/api/ingest \\
  -H "x-device-token: ${tok.token}" \\
  -H "content-type: application/json" \\
  -d '{"patientId":${tok.patientId},"lat":15.31,"lng":78.22,"readings":[{"hr":72,"spo2":98,"activity":"rest"}]}'`}</pre>}
        {tok && <p className="small muted">Shown once. Copy it now.</p>}
        <h3 style={{ marginTop: '1rem' }}>Device simulator</h3>
        <p className="small muted">Sends readings through the same server path a real device uses.</p>
        <div className="row"><button className="btn ghost sm" onClick={normal} disabled={busy}>Normal readings</button><button className="btn ghost sm" onClick={fast} disabled={busy}>Fast resting pulse</button><button className="btn ghost sm" onClick={severeO2} disabled={busy}>Severe low oxygen</button><button className="btn ghost sm" onClick={severeHr} disabled={busy}>Very fast pulse</button><button className="btn ghost sm" onClick={lowO2} disabled={busy}>Low oxygen</button></div>
        <Err e={err} />
      </div>
    </div>
  );
}
