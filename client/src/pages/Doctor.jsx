import React, { useEffect, useState } from 'react';
import { api, on } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge, Err, Tabs, useAsync, when } from './ui.jsx';
import ConsultRoom from './ConsultRoom.jsx';
import Timeline from './Timeline.jsx';
import BloodDesk from './BloodDesk.jsx';
import Hospitals from './tabs/Hospitals.jsx';
import ReferralDesk from './ReferralDesk.jsx';

export default function Doctor() {
  const { t } = useApp();
  const [tab, setTab] = useState('queue');
  return (<><Tabs tabs={[['queue', 'Review queue'], ['consults', t('Consults')], ['patients', t('Patients')], ['blood', t('Blood')], ['hospitals', t('Hospitals')], ['referrals', t('Referrals')]]} value={tab} onChange={setTab} />
    <main>{tab === 'queue' && <><Queue /><MemberQueue /></>}{tab === 'consults' && <Consults />}{tab === 'patients' && <PatientSearch />}{tab === 'blood' && <BloodDesk />}{tab === 'hospitals' && <Hospitals />}{tab === 'referrals' && <ReferralDesk />}</main></>);
}

function RequestAccess({ pid, onDone }) {
  const { say } = useApp(); const [purpose, setPurpose] = useState(''); const { busy, err, run } = useAsync();
  const go = (e) => { e.preventDefault(); run(async () => { await api(`/patients/${pid}/consent-requests`, { method: 'POST', body: { purpose } }); say('Request sent to the patient'); setPurpose(''); onDone && onDone(); }); };
  return <form onSubmit={go} className="row"><input aria-label="Why do you need access?" style={{ flex: 1, minWidth: 160 }} placeholder="Why do you need access?" value={purpose} onChange={(e) => setPurpose(e.target.value)} minLength={3} required /><button className="btn sm" disabled={busy}>Request access</button><Err e={err} /></form>;
}

function Queue() {
  const { say } = useApp();
  const [rows, setRows] = useState([]); const [open, setOpen] = useState(null); const [d, setD] = useState({ decision: 'confirm', note: '' });
  const { busy, err, run } = useAsync();
  const load = () => api('/review-queue').then(setRows).catch(() => {});
  useEffect(() => { load(); return on('notification', load); }, []);
  const submit = (id) => (e) => { e.preventDefault(); run(async () => { await api(`/screenings/${id}/review`, { method: 'POST', body: d }); say('Review saved'); setOpen(null); setD({ decision: 'confirm', note: '' }); load(); }); };
  return (
    <div className="card"><h2>High and urgent results waiting for review</h2>
      {!rows.length && <p className="muted">Queue is clear.</p>}
      <ul className="list">{rows.map((r) => (
        <li key={r.id}>
          <div className="row between"><span><b>{r.name}</b> <span className="small muted">{r.age}{r.sex} · {r.village} · {when(r.at)}</span></span><span><Badge level={r.level} /> {!r.locked && <button className="btn ghost sm" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Close' : 'Review'}</button>}</span></div>
          {r.locked && <div style={{ marginTop: '.4rem' }}><p className="small muted">The patient has not allowed doctor access to details.</p><RequestAccess pid={r.patient_id} onDone={load} /></div>}
          {open === r.id && r.input && (
            <form onSubmit={submit(r.id)} style={{ marginTop: '.6rem' }}>
              <p className="small">BP {r.input.sys}/{r.input.dia}{r.input.glu ? ` · sugar ${r.input.glu} (${r.input.gtype})` : ''}{r.input.ht && r.input.wt ? ` · BMI ${r.result.bmi}` : ''} · diabetes score {r.result.idrs}{r.result.urgentSym ? ' · WARNING SYMPTOMS' : ''}{r.input.tob ? ' · tobacco' : ''}</p>
              <div className="grid2"><div className="field"><label htmlFor={`d${r.id}`}>Decision</label><select id={`d${r.id}`} value={d.decision} onChange={(e) => setD({ ...d, decision: e.target.value })}><option value="confirm">Confirm level</option><option value="lower">Lower concern</option><option value="refer">Refer to teleconsult</option></select></div></div>
              <div className="field"><label htmlFor={`n${r.id}`}>Note for the patient</label><textarea id={`n${r.id}`} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} maxLength={400} /></div>
              <Err e={err} /><button className="btn" disabled={busy}>Save review</button>
            </form>)}
        </li>))}</ul>
    </div>
  );
}

function MemberQueue() {
  const { say } = useApp();
  const [rows, setRows] = useState([]); const [open, setOpen] = useState(null); const [d, setD] = useState({ decision: 'confirm', note: '' });
  const { busy, err, run } = useAsync();
  const load = () => api('/member-review-queue').then(setRows).catch(() => {});
  useEffect(() => { load(); return on('notification', load); }, []);
  const submit = (id) => (e) => { e.preventDefault(); run(async () => { await api(`/member-checks/${id}/review`, { method: 'POST', body: d }); say('Review saved'); setOpen(null); setD({ decision: 'confirm', note: '' }); load(); }); };
  if (!rows.length) return null;
  return (
    <div className="card"><h2>Family-member results waiting for review</h2>
      <p className="small muted">These are screening flags entered by a family head or volunteer. They stay unvalidated until you review them.</p>
      <ul className="list">{rows.map((r) => (
        <li key={r.id}>
          <div className="row between"><span><b>{r.name}</b> <span className="small muted">{r.age}{r.sex || ''} · {r.relation} of {r.head} · {r.village} · {when(r.at)}</span></span><span><Badge level={r.level} /> {!r.locked && <button className="btn ghost sm" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Close' : 'Review'}</button>}</span></div>
          {r.locked && <p className="small muted">The household head has not allowed doctor access to details.</p>}
          {open === r.id && r.input && (
            <form onSubmit={submit(r.id)} style={{ marginTop: '.6rem' }}>
              <p className="small">BP {r.input.sys}/{r.input.dia}{r.input.glu ? ` · sugar ${r.input.glu} (${r.input.gtype})` : ''} · diabetes score {r.result.idrs}{r.result.urgentSym ? ' · WARNING SYMPTOMS' : ''}{r.input.tob ? ' · tobacco' : ''}</p>
              <div className="grid2"><div className="field"><label htmlFor={`md${r.id}`}>Decision</label><select id={`md${r.id}`} value={d.decision} onChange={(e) => setD({ ...d, decision: e.target.value })}><option value="confirm">Confirm level</option><option value="lower">Lower concern</option><option value="refer">Refer for teleconsult</option></select></div></div>
              <div className="field"><label htmlFor={`mn${r.id}`}>Note for the family</label><textarea id={`mn${r.id}`} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} maxLength={400} /></div>
              <Err e={err} /><button className="btn" disabled={busy}>Save review</button>
            </form>)}
        </li>))}</ul>
    </div>
  );
}

function Consults() {
  const [rows, setRows] = useState([]); const [open, setOpen] = useState(null);
  const load = () => api('/appointments').then(setRows).catch(() => {});
  useEffect(() => { load(); return on('notification', load); }, []);
  const order = { in_progress: 0, booked: 1, awaiting_notes: 2, completed: 3, cancelled: 4 };
  return (
    <div className="grid">
      <div className="card"><h2>Consults</h2>
        <ul className="list">{[...rows].sort((a, b) => order[a.status] - order[b.status] || a.at - b.at).map((a) => <li key={a.id} className="row between"><span><b>{a.patient_name}</b><div className="small muted">{when(a.at)} · {a.status.replace('_', ' ')}</div></span><button className="btn ghost sm" onClick={() => setOpen(a.id)}>Open</button></li>)}{!rows.length && <li className="muted small">No consults yet.</li>}</ul></div>
      <div>{open ? <ConsultRoom id={open} onChange={load} /> : <div className="card muted">Select a consult.</div>}</div>
    </div>
  );
}

function PatientSearch() {
  const [q, setQ] = useState(''); const [rows, setRows] = useState([]); const [rec, setRec] = useState(null);
  const load = () => api(`/patients?q=${encodeURIComponent(q)}`).then(setRows).catch(() => {});
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [q]);
  const view = async (p) => { try { const d = await api(`/patients/${p.id}`); const r = d.locked ? null : await api(`/patients/${p.id}/records`); setRec({ p: d, r }); } catch { /* ignore */ } };
  return (
    <div className="grid">
      <div className="card"><h2>Patients</h2><div className="field"><input aria-label="Search patients" placeholder="Search by name or Health ID" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <ul className="list">{rows.map((p) => <li key={p.id} className="row between"><span><b>{p.name}</b> <span className="small muted">{p.age}{p.sex} · {p.village}</span></span><span>{p.latest && <Badge level={p.latest.level} />} <button className="btn ghost sm" onClick={() => view(p)}>Open</button></span></li>)}</ul></div>
      <div>{rec && !rec.p.locked && <Timeline key={rec.p.id} pid={rec.p.id} doctor />}{(!rec || rec.p.locked) && <div className="card">{!rec ? <p className="muted">Select a patient.</p> : <>
        <h2>{rec.p.name}</h2><p className="small muted">{rec.p.age}{rec.p.sex} · {rec.p.village} · {rec.p.abha}</p>
        {rec.p.locked && <><div className="alert info">Records are private. Ask the patient to allow access.</div><RequestAccess pid={rec.p.id} onDone={() => view(rec.p)} /></>}</>}</div>}</div>
    </div>
  );
}
