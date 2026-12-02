import React, { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, useAsync } from '../ui.jsx';

export default function Medicines({ pid }) {
  const { say } = useApp();
  const [list, setList] = useState(null);
  const [f, setF] = useState({ name: '', dose: '', times: ['09:00'], perDose: 1, stock: 30 });
  const { busy, err, run } = useAsync();
  const load = () => api(`/patients/${pid}/medicines`).then(setList).catch(() => setList([]));
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [pid]);
  const add = (e) => { e.preventDefault(); run(async () => { await api(`/patients/${pid}/medicines`, { method: 'POST', body: { ...f, perDose: Number(f.perDose), stock: Number(f.stock) } }); say('Reminder set'); setF({ ...f, name: '', dose: '' }); await load(); }); };
  const take = (m, time) => run(async () => { await api(`/medicines/${m.id}/take`, { method: 'POST', body: { time } }); await load(); });
  const refill = (m) => run(async () => { await api(`/medicines/${m.id}/refill`, { method: 'POST', body: { qty: 30 } }); say('Added 30 tablets'); await load(); });
  const del = (m) => run(async () => { await api(`/medicines/${m.id}`, { method: 'DELETE' }); await load(); });
  const setTime = (i, v) => setF({ ...f, times: f.times.map((x, j) => (j === i ? v : x)) });
  if (!list) return <p className="muted">Loading…</p>;
  return (
    <div className="grid">
      <div className="card"><h2>Today's medicines</h2>
        {!list.length && <p className="muted">No medicines added yet.</p>}
        <ul className="list">{list.map((m) => (
          <li key={m.id}>
            <div className="row between"><span><b>{m.name}</b> <span className="muted small">{m.dose}{m.perDose > 1 ? ` · ${m.perDose} tablets each time` : ''}</span></span><button className="btn ghost sm" onClick={() => del(m)} aria-label={`Remove ${m.name}`}>Remove</button></div>
            <div className="row" style={{ margin: '.4rem 0' }}>{m.times.map((tm) => <button key={tm} className={`btn sm ${m.takenToday.includes(tm) ? '' : 'ghost'}`} disabled={m.takenToday.includes(tm)} onClick={() => take(m, tm)} aria-label={`${m.name} ${tm} ${m.takenToday.includes(tm) ? 'taken' : 'mark as taken'}`}>{m.takenToday.includes(tm) ? '✓' : '○'} {tm}</button>)}</div>
            <div className="row between small"><span className={m.daysLeft <= 3 ? 'badge b-high' : 'muted'}>{m.stock} tablets left · about {m.daysLeft} day(s)</span><button className="btn ghost sm" onClick={() => refill(m)}>I refilled (+30)</button></div>
          </li>))}</ul>
        <p className="small muted">You get a notification at each time, and a refill alert when 3 days or less are left.</p>
      </div>
      <form className="card" onSubmit={add}><h2>Add a medicine</h2>
        <div className="field"><label htmlFor="mn">Name</label><input id="mn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} /></div>
        <div className="grid2">
          <div className="field"><label htmlFor="md">Strength</label><input id="md" value={f.dose} onChange={(e) => setF({ ...f, dose: e.target.value })} placeholder="for example 5 mg" /></div>
          <div className="field"><label htmlFor="mp">Tablets each time</label><input id="mp" type="number" min="1" max="4" value={f.perDose} onChange={(e) => setF({ ...f, perDose: e.target.value })} /></div>
          <div className="field"><label htmlFor="ms">Tablets in hand</label><input id="ms" type="number" min="0" value={f.stock} onChange={(e) => setF({ ...f, stock: e.target.value })} /></div>
        </div>
        <div className="grid2">{f.times.map((tm, i) => <div className="field" key={i}><label htmlFor={`mt${i}`}>Time {i + 1}</label><input id={`mt${i}`} type="time" value={tm} onChange={(e) => setTime(i, e.target.value)} required /></div>)}</div>
        <div className="row"><button type="button" className="btn ghost sm" onClick={() => f.times.length < 6 && setF({ ...f, times: [...f.times, '21:00'] })}>Add time</button>{f.times.length > 1 && <button type="button" className="btn ghost sm" onClick={() => setF({ ...f, times: f.times.slice(0, -1) })}>Remove last</button>}</div>
        <Err e={err} /><button className="btn" disabled={busy} style={{ marginTop: '.6rem' }}>Set reminder</button>
        <p className="small muted">Take medicines as your doctor prescribed. This app only reminds you.</p>
      </form>
    </div>
  );
}
