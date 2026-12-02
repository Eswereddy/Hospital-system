import React, { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { useAsync, Err, when } from '../ui.jsx';

const LABELS = { doctor: 'Doctors can see my records', hospital: 'Hospitals can see my records', insurer: 'Insurers can see my claims data', research: 'Anonymous data for research' };

export default function HealthId({ pid, person, refresh }) {
  const { say } = useApp();
  const [consents, setConsents] = useState(person.consents || {}); const [log, setLog] = useState([]); const [reqs, setReqs] = useState([]); const [recs, setRecs] = useState([]);
  const { err, run } = useAsync();
  const load = () => { api(`/patients/${pid}/consent-log`).then(setLog); api(`/patients/${pid}/consent-requests`).then(setReqs); api(`/patients/${pid}/records`).then(setRecs); };
  useEffect(() => { load(); }, [pid]);
  const flip = (k) => run(async () => { const c = await api(`/patients/${pid}/consents`, { method: 'PUT', body: { [k]: !consents[k] } }); setConsents(c); load(); });
  const answer = (id, approve) => run(async () => { await api(`/consent-requests/${id}/respond`, { method: 'POST', body: { approve } }); say(approve ? 'Access allowed' : 'Request declined'); const p = await api(`/patients/${pid}`); setConsents(p.consents); load(); refresh(); });
  const pending = reqs.filter((r) => r.status === 'pending');
  return (
    <div className="grid">
      <div>
        <div className="card"><h2>Health ID (demo)</h2><p className="big" style={{ fontSize: '1.5rem', letterSpacing: '.05em' }}>{person.abha}</p><p className="small muted">{person.name} · {person.age} · {person.village}. A demo ID in ABHA format, not linked to the real ABDM registry.</p></div>
        <div className="card"><h3>Who can see my data</h3>
          {Object.entries(LABELS).map(([k, label]) => <label key={k} className="row between" style={{ fontWeight: 400, padding: '.3rem 0' }}><span>{label}</span><input type="checkbox" checked={!!consents[k]} onChange={() => flip(k)} aria-label={label} /></label>)}
          <Err e={err} />
        </div>
        {pending.length > 0 && <div className="card"><h3>Requests waiting</h3>{pending.map((r) => <div key={r.id} className="alert info"><b>{r.doctor}</b> wants to see your records<div className="small">{r.purpose}</div><div className="row" style={{ marginTop: '.4rem' }}><button className="btn sm" onClick={() => answer(r.id, true)}>Allow</button><button className="btn ghost sm" onClick={() => answer(r.id, false)}>Decline</button></div></div>)}</div>}
        <div className="card"><h3>Consent history</h3><ul className="list">{log.map((l, i) => <li key={i} className="small">{l.text}<div className="muted">{when(l.at)}</div></li>)}</ul></div>
      </div>
      <div className="card"><h3>Health record</h3>
        <ul className="list">{recs.map((r) => <li key={r.id}><b className="small">{r.title}</b> <span className="badge b-info">{r.type}</span>{r.detail && <div className="small muted">{r.detail}</div>}<div className="small muted">{when(r.at)}</div></li>)}{!recs.length && <li className="muted small">No entries yet.</li>}</ul>
      </div>
    </div>
  );
}
