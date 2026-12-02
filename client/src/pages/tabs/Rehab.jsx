import React, { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, useAsync } from '../ui.jsx';

export const PLANS = {
  stroke: ['Hand and wrist opening, 10 reps', 'Seated leg lifts, 10 reps', 'Supported standing, 1 minute', 'Walking with support, 5 minutes', 'Speech practice, 5 minutes', 'Balance weight shifts, 10 reps'],
  knee: ['Quad sets, 10 reps', 'Heel slides, 10 reps', 'Straight leg raises, 10 reps', 'Seated knee extension, 10 reps', 'Short walk, 5 minutes', 'Calf stretch, 30 seconds'],
  heart: ['Slow walk, 10 minutes', 'Deep breathing, 2 minutes', 'Gentle arm raises, 10 reps', 'Seated marching, 1 minute', 'Cool down stretch, 3 minutes'],
  diab: ['Brisk walk, 20 minutes', 'Foot check and care', 'Chair stands, 10 reps', 'Arm circles, 10 reps', 'Evening walk, 10 minutes']
};
const NAMES = { stroke: 'After a stroke', knee: 'Knee recovery', heart: 'Heart health', diab: 'Diabetes care' };

export default function Rehab({ pid }) {
  const { say } = useApp();
  const [d, setD] = useState(null); const [plan, setPlan] = useState('heart'); const [times, setTimes] = useState(['07:00', '18:00']);
  const { busy, err, run } = useAsync();
  const load = () => api(`/patients/${pid}/rehab`).then((x) => { setD(x); if (x.plan) { setPlan(x.plan.plan); setTimes(x.plan.times); } });
  useEffect(() => { load(); }, [pid]);
  if (!d) return <p className="muted">Loading…</p>;
  const save = (e) => { e.preventDefault(); run(async () => { await api(`/patients/${pid}/rehab`, { method: 'PUT', body: { plan, times } }); say('Plan saved. Reminders are on.'); await load(); }); };
  const toggle = (i) => {
    const done = d.today.done.includes(i) ? d.today.done.filter((x) => x !== i) : [...d.today.done, i];
    run(async () => { await api(`/patients/${pid}/rehab/log`, { method: 'POST', body: { done, pain: d.today.pain } }); await load(); });
  };
  const pain = (v) => run(async () => { await api(`/patients/${pid}/rehab/log`, { method: 'POST', body: { done: d.today.done, pain: Number(v) } }); await load(); });
  const list = d.plan ? PLANS[d.plan.plan] : [];
  return (
    <div className="grid">
      <form className="card" onSubmit={save}>
        <h2>Rehab plan</h2>
        <div className="field"><label htmlFor="pl">Plan</label><select id="pl" value={plan} onChange={(e) => setPlan(e.target.value)}>{Object.entries(NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="grid2">{times.map((tm, i) => <div className="field" key={i}><label htmlFor={`tm${i}`}>Reminder {i + 1}</label><input id={`tm${i}`} type="time" value={tm} onChange={(e) => setTimes(times.map((x, j) => (j === i ? e.target.value : x)))} required /></div>)}</div>
        <div className="row"><button type="button" className="btn ghost sm" onClick={() => times.length < 4 && setTimes([...times, '12:00'])}>Add time</button>{times.length > 1 && <button type="button" className="btn ghost sm" onClick={() => setTimes(times.slice(0, -1))}>Remove last</button>}</div>
        <Err e={err} /><button className="btn" disabled={busy} style={{ marginTop: '.6rem' }}>Save plan</button>
        <p className="small muted">The server sends a reminder notification at these times if today's exercises are not finished.</p>
      </form>
      <div className="card">
        <h2>Today</h2>
        {!d.plan ? <p className="muted">Choose a plan to begin.</p> : <>
          <p className="small muted">{d.today.done.length} of {list.length} done{d.adherence != null ? ` · ${d.adherence}% over the last ${d.logs.length} logged days` : ''}</p>
          <div className="barbg"><div className="bar" style={{ width: `${(d.today.done.length / list.length) * 100}%` }} /></div>
          <ul className="list">{list.map((x, i) => <li key={i}><label style={{ fontWeight: 400 }}><input type="checkbox" checked={d.today.done.includes(i)} onChange={() => toggle(i)} /> {x}</label></li>)}</ul>
          <div className="field"><label htmlFor="pain">Pain today: {d.today.pain} / 10</label><input id="pain" type="range" min="0" max="10" value={d.today.pain} onChange={(e) => pain(e.target.value)} /></div>
          {d.today.pain >= 8 && <div className="alert urgent">High pain. Stop exercising and contact your volunteer or doctor.</div>}
        </>}
      </div>
    </div>
  );
}
