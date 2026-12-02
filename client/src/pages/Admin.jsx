import React, { useEffect, useState, lazy, Suspense } from 'react';
const MapView = lazy(() => import('./MapView.jsx'));
import { api, getToken } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge, Steps, Tabs, when } from './ui.jsx';
import { SosList } from './Volunteer.jsx';
import { Outbreak, AuditLog } from './Oversight.jsx';
import BloodDesk from './BloodDesk.jsx';
import Hospitals from './tabs/Hospitals.jsx';
import ReferralDesk from './ReferralDesk.jsx';
import AmbulanceDesk from './AmbulanceDesk.jsx';
import District from './District.jsx';

export default function Admin() {
  const [tab, setTab] = useState('dash');
  return (<><Tabs tabs={[['dash', 'Dashboard'], ['district', 'District'], ['map', 'Risk map'], ['claims', 'Claims'], ['grv', 'Grievances'], ['sos', 'SOS'], ['blood', 'Blood'], ['hospitals', 'Hospitals'], ['referrals', 'Referrals'], ['ambulance', 'Ambulance'], ['outbreak', 'Outbreak'], ['audit', 'Audit log'], ['ai', 'AI status']]} value={tab} onChange={setTab} />
    <main>{tab === 'dash' && <Dash />}{tab === 'district' && <District />}{tab === 'map' && <RiskMap />}{tab === 'claims' && <Claims />}{tab === 'grv' && <Grievances />}{tab === 'sos' && <SosList />}{tab === 'blood' && <BloodDesk />}{tab === 'hospitals' && <Hospitals />}{tab === 'referrals' && <ReferralDesk />}{tab === 'ambulance' && <AmbulanceDesk />}{tab === 'outbreak' && <Outbreak />}{tab === 'audit' && <AuditLog />}{tab === 'ai' && <AiStatus />}</main></>);
}

function Dash() {
  const [k, setK] = useState(null);
  useEffect(() => { const l = () => api('/pilot/kpis').then(setK).catch(() => {}); l(); const t = setInterval(l, 15000); return () => clearInterval(t); }, []);
  if (!k) return <p className="muted">Loading…</p>;
  const T = k.totals, max = Math.max(1, ...k.funnel.map((f) => f.n));
  const csv = async () => {
    const r = await fetch('/api/pilot/export.csv', { headers: { authorization: `Bearer ${getToken()}` } });
    const url = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = url; a.download = 'pilot-export.csv'; a.click(); URL.revokeObjectURL(url);
  };
  const kp = (label, v) => <div className="kpi"><b>{v ?? '–'}</b><span className="small muted">{label}</span></div>;
  return (
    <>
      <div className="grid2" style={{ marginBottom: '1rem' }}>
        {kp('Registered (real accounts)', T.patients)}{kp('Screened (incl. samples)', T.screened)}{kp('High or urgent', T.flagged)}{kp('Reviewed by a doctor', T.reviewedPct == null ? null : `${T.reviewedPct}%`)}
        {kp('Consulted', T.consulted)}{kp('Average rating', T.avgRating)}{kp('Open SOS', T.openSos)}{kp('Open grievances', T.openGrievances)}{kp('Avg pre-auth (hours)', k.avgPreauthHours)}{kp('Wearable alerts', T.wearableAlerts)}{kp('Overdue follow-ups', T.overdueFollowups)}{kp('High risk overdue', T.highOverdue)}
      </div>
      <div className="grid">
        <div className="card"><h3>Funnel</h3>{k.funnel.map((f) => <div key={f.stage} style={{ margin: '.5rem 0' }}><div className="row between small"><span>{f.stage}</span><b>{f.n}</b></div><div className="barbg"><div className="bar" style={{ width: `${(f.n / max) * 100}%` }} /></div></div>)}</div>
        <div className="card"><h3>Latest risk level</h3>{k.levels.map((l) => <div key={l.level} className="row between" style={{ margin: '.3rem 0' }}><Badge level={l.level} /><b>{l.n}</b></div>)}
          <h3 style={{ marginTop: '1rem' }}>By village</h3><table><tbody>{k.byVillage.map((v) => <tr key={v.village}><td>{v.village}</td><td>{v.patients} people</td><td>{v.flagged || 0} flagged</td></tr>)}</tbody></table>
          <button className="btn ghost sm" onClick={csv} style={{ marginTop: '.7rem' }}>Export CSV</button></div>
        <div className="card"><h3>Claims by step</h3>{k.claimsByStep.map((c) => <div key={c.name} className="row between small" style={{ margin: '.25rem 0' }}><span>{c.name}</span><b>{c.count}</b></div>)}</div>
      </div>
    </>
  );
}

function Claims() {
  const { say } = useApp(); const [rows, setRows] = useState([]);
  const load = () => api('/claims').then(setRows).catch(() => {}); useEffect(() => { load(); }, []);
  const adv = async (id) => { try { await api(`/claims/${id}/advance`, { method: 'POST' }); load(); } catch (e) { say(e.message); } };
  return <div className="card"><h2>Claims</h2>{rows.map((c) => <div key={c.id} style={{ borderBottom: '1px solid var(--line)', padding: '.6rem 0' }}><div className="row between"><span><b>{c.patient_name}</b> · {c.proc} <span className="muted small">at {c.hospital} · ₹{c.estimate.toLocaleString('en-IN')}</span></span>{c.step < c.steps.length - 1 ? <button className="btn sm" onClick={() => adv(c.id)}>Advance to: {c.steps[c.step + 1]}</button> : <span className="badge b-normal">settled</span>}</div><Steps steps={c.steps} step={c.step} /></div>)}{!rows.length && <p className="muted">No claims.</p>}</div>;
}

function Grievances() {
  const { say } = useApp(); const [rows, setRows] = useState([]);
  const load = () => api('/grievances').then(setRows).catch(() => {}); useEffect(() => { load(); }, []);
  const adv = async (id) => { try { await api(`/grievances/${id}/advance`, { method: 'POST' }); load(); } catch (e) { say(e.message); } };
  return <div className="card"><h2>Grievances</h2><div className="scroll"><table><thead><tr><th>Ticket</th><th>Person</th><th>Category</th><th>Text</th><th>Status</th><th /></tr></thead><tbody>{rows.map((g) => <tr key={g.id}><td>{g.ticket}</td><td>{g.patient_name}, {g.village}</td><td>{g.category}</td><td>{g.text}</td><td><span className="badge b-info">{g.status}</span></td><td>{g.step < 2 && <button className="btn sm" onClick={() => adv(g.id)}>{g.step === 0 ? 'Assign' : 'Resolve'}</button>}</td></tr>)}</tbody></table></div>{!rows.length && <p className="muted">No tickets.</p>}</div>;
}

function AiStatus() {
  const [s, setS] = useState(null);
  useEffect(() => { api('/ai/status').then(setS); }, []);
  if (!s) return <p className="muted">Loading…</p>;
  return <div className="card"><h2>AI providers</h2><p>Order: {s.order.join(' → ')}. Active (have a key): <b>{s.configured.join(', ') || 'none, using built-in rules'}</b>.</p><p className="small muted">If every provider fails, screening explanations, the assistant and note drafts use the built-in rules. Emergency symptom replies never depend on a model.</p>
    <div className="scroll"><table><thead><tr><th>When</th><th>Feature</th><th>Provider</th><th>OK</th><th>ms</th><th>Error</th></tr></thead><tbody>{(s.recent || []).map((r, i) => <tr key={i}><td>{when(r.at)}</td><td>{r.kind}</td><td>{r.provider}</td><td>{r.ok ? '✓' : '✗'}</td><td>{r.ms}</td><td className="small">{r.error}</td></tr>)}</tbody></table></div></div>;
}

function RiskMap() {
  const [rows, setRows] = useState(null);
  useEffect(() => { api('/pilot/heatmap').then(setRows).catch(() => setRows([])); }, []);
  if (!rows) return <p className="muted">Loading…</p>;
  const color = (p) => (p >= 60 ? '#b91c1c' : p >= 35 ? '#c2410c' : p >= 15 ? '#a16207' : '#15803d');
  const markers = rows.map((v) => ({ lat: v.lat, lng: v.lng, r: 12 + v.screened * 2, color: color(v.pct), short: `${v.village} ${v.pct}%`, label: `${v.village}: ${v.flagged} of ${v.screened} screened are high or urgent (${v.pct}%)` }));
  return (
    <div className="grid">
      <div className="card" style={{ gridColumn: '1 / -1' }}><h2>Where high-risk people are</h2>
        <Suspense fallback={<p className="muted">Loading map…</p>}><MapView markers={markers} height={420} /></Suspense>
        <p className="small muted">Circle size is the number of people screened. Colour is the share who are high or urgent. Includes demo sample people.</p></div>
      <div className="card"><h3>By village</h3><table><thead><tr><th>Village</th><th>Screened</th><th>High or urgent</th><th>Share</th></tr></thead><tbody>{[...rows].sort((a, b) => b.pct - a.pct).map((v) => <tr key={v.village}><td>{v.village}</td><td>{v.screened}</td><td>{v.flagged}{v.urgent ? ` (${v.urgent} urgent)` : ''}</td><td><b style={{ color: color(v.pct) }}>{v.pct}%</b></td></tr>)}</tbody></table></div>
    </div>
  );
}
