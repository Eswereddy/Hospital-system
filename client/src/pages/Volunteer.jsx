import React, { useEffect, useState } from 'react';
import { api, on } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge, Err, Tabs, useAsync, when } from './ui.jsx';
import PersonApp from './PersonApp.jsx';
import FollowUps, { MyWork } from './FollowUps.jsx';
import { MchDue } from './tabs/MotherChild.jsx';
import { FeverForm } from './Oversight.jsx';
import BloodDesk from './BloodDesk.jsx';
import ReferralDesk from './ReferralDesk.jsx';
import AmbulanceDesk from './AmbulanceDesk.jsx';

export default function Volunteer() {
  const { user, say } = useApp();
  const [tab, setTab] = useState('visits'); const [sel, setSel] = useState(null);
  return (
    <>
      <Tabs tabs={[['visits', "Today's visits"], ['mch', 'Mother & child'], ['people', 'People'], ['work', 'My work'], ['fever', 'Report fever'], ['blood', 'Blood desk'], ['referrals', 'Referrals'], ['ambulance', 'Ambulance desk'], ['sos', 'SOS alerts']]} value={tab} onChange={(t) => { setTab(t); setSel(null); }} />
      {tab === 'sos' ? <main><SosList /></main> : tab === 'fever' ? <main><FeverForm /></main> : tab === 'blood' ? <main><BloodDesk /></main> : tab === 'referrals' ? <main><ReferralDesk /></main> : tab === 'ambulance' ? <main><AmbulanceDesk /></main> : tab === 'work' ? <main><MyWork /></main> : sel ? (
        <><div className="top" style={{ position: 'static' }}><button className="btn ghost sm" onClick={() => setSel(null)}>← All people</button><b>{sel.name}</b></div><PersonApp pid={sel.id} start={sel.start || 'home'} /></>
      ) : tab === 'mch' ? <main><MchDue onOpen={setSel} /></main> : tab === 'visits' ? <main><FollowUps onOpen={setSel} /></main> : <main><People onPick={setSel} village={user.village} /></main>}
    </>
  );
}

function People({ onPick, village }) {
  const { say } = useApp();
  const [q, setQ] = useState(''); const [rows, setRows] = useState([]); const [f, setF] = useState({ name: '', age: '', sex: 'M', phone: '' });
  const { busy, err, run } = useAsync();
  const load = () => api(`/patients?q=${encodeURIComponent(q)}`).then(setRows).catch(() => {});
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [q]);
  const add = (e) => { e.preventDefault(); run(async () => { const p = await api('/patients', { method: 'POST', body: { ...f, age: Number(f.age), phone: f.phone || undefined, village } }); say(`${p.name} registered`); setF({ name: '', age: '', sex: 'M', phone: '' }); load(); onPick(p); }); };
  return (
    <div className="grid">
      <div className="card"><h2>People in {village}</h2>
        <div className="field"><input aria-label="Search by name or Health ID" placeholder="Search by name or Health ID" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <ul className="list">{rows.map((p) => <li key={p.id} className="row between"><span><b>{p.name}</b> <span className="small muted">{p.age}{p.sex} · {p.village}</span></span><span>{p.latest ? <Badge level={p.latest.level} /> : <span className="small muted">not screened</span>} <button className="btn ghost sm" onClick={() => onPick(p)}>Open</button></span></li>)}{!rows.length && <li className="muted small">No one found.</li>}</ul></div>
      <form className="card" onSubmit={add}><h2>Register a person</h2>
        <div className="field"><label htmlFor="vn">Name</label><input id="vn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} /></div>
        <div className="grid2"><div className="field"><label htmlFor="va">Age</label><input id="va" type="number" min="1" max="110" value={f.age} onChange={(e) => setF({ ...f, age: e.target.value })} required /></div>
          <div className="field"><label htmlFor="vs">Sex</label><select id="vs" value={f.sex} onChange={(e) => setF({ ...f, sex: e.target.value })}><option value="M">Male</option><option value="F">Female</option></select></div>
          <div className="field"><label htmlFor="vp">Mobile (optional)</label><input id="vp" inputMode="numeric" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div></div>
        <Err e={err} /><button className="btn" disabled={busy}>Create Health ID</button></form>
    </div>
  );
}

export function SosList() {
  const { say } = useApp();
  const [rows, setRows] = useState([]);
  const load = () => api('/sos').then(setRows).catch(() => {});
  useEffect(() => { load(); const off = on('sos', load); const o2 = on('notification', load); const t = setInterval(load, 15000); return () => { off(); o2(); clearInterval(t); }; }, []);
  const ack = async (id) => { try { await api(`/sos/${id}/ack`, { method: 'POST' }); say('Acknowledged'); load(); } catch (e) { say(e.message); } };
  return (
    <div className="card"><h2>SOS alerts</h2>
      {!rows.length ? <p className="muted">No alerts.</p> : <div className="scroll"><table><thead><tr><th>When</th><th>Person</th><th>Nearest hospital</th><th>ETA</th><th>Status</th><th /></tr></thead><tbody>
        {rows.map((s) => <tr key={s.id}><td>{when(s.at)}</td><td>{s.name}, {s.village}</td><td>{s.hospital}</td><td>{s.eta_min} min</td><td><span className={`badge ${s.status === 'open' ? 'b-urgent' : 'b-normal'}`}>{s.status}</span></td><td>{s.status === 'open' && <button className="btn sm" onClick={() => ack(s.id)}>Acknowledge</button>}</td></tr>)}</tbody></table></div>}
    </div>
  );
}
