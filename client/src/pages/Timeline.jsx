import React, { useEffect, useState } from 'react';
import { api, getToken } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge, Err, useAsync, when, day } from './ui.jsx';
import LineChart from './LineChart.jsx';

const REF = { hba1c: [{ v: 6.5, label: '6.5' }], ldl: [{ v: 100, label: '100' }], chol: [{ v: 200, label: '200' }], tg: [{ v: 150, label: '150' }] };
const FL = { high: ['b-high', 'Concern'], good: ['b-normal', 'Better'], info: ['b-info', 'Note'] };

async function openPhoto(id) {
  const r = await fetch(`/api/reports/${id}/image`, { headers: { authorization: `Bearer ${getToken()}` } });
  if (r.ok) window.open(URL.createObjectURL(await r.blob()), '_blank', 'noopener');
}

/* One-page history: used by the doctor (with an AI summary button) and by the person and their ASHA (as "Trends"). */
export default function Timeline({ pid, doctor = false }) {
  const { user } = useApp();
  const [t, setT] = useState(null); const [err, setErr] = useState(''); const [sum, setSum] = useState(null);
  const s = useAsync();
  useEffect(() => { setT(null); setSum(null); setErr(''); api(`/patients/${pid}/timeline`).then(setT).catch((e) => setErr(e.message)); }, [pid]);
  if (err) return <div className="alert err">{err}</div>;
  if (!t) return <p className="muted">Loading…</p>;
  const v = t.vitals;
  const bp = [{ key: 'sys', name: 'Systolic', color: 'var(--brand)', points: v.map((x) => ({ t: x.at, v: x.sys })) }, { key: 'dia', name: 'Diastolic', color: 'var(--high)', points: v.map((x) => ({ t: x.at, v: x.dia })) }];
  const sugar = [['fasting', 'Fasting', 'var(--brand)'], ['random', 'Random or after meal', 'var(--mod)']].map(([k, n, c]) => ({ key: k, name: n, color: c, points: v.filter((x) => x.glu != null && x.gtype === k).map((x) => ({ t: x.at, v: x.glu })) })).filter((x) => x.points.length);
  const wt = v.filter((x) => x.wt != null).map((x) => ({ t: x.at, v: x.wt }));
  const summarize = () => s.run(async () => setSum(await api(`/patients/${pid}/timeline/summary`, { method: 'POST' })));
  return (
    <div>
      <div className="card">
        <div className="row between"><h2>{t.patient.name}, {t.patient.age}{t.patient.sex}</h2>{t.followup.status === 'overdue' ? <span className="badge b-high">Recheck overdue {t.followup.overdueDays} day(s)</span> : <span className="badge b-info">Next recheck {day(t.followup.dueAt)}</span>}</div>
        <p className="small muted">{t.patient.village} · {t.vitals.length} screening(s) on record</p>
        {t.flags.length ? <ul className="list">{t.flags.map((f, i) => <li key={i}><span className={`badge ${FL[f.level][0]}`}>{FL[f.level][1]}</span> <span className="small">{f.text}</span></li>)}</ul> : <p className="muted small">Nothing unusual found by the rules.</p>}
        {doctor && <><button className="btn ghost sm" onClick={summarize} disabled={s.busy}>{s.busy ? '…' : 'Summarise with AI'}</button><Err e={s.err} />
          {sum && <div className="alert info"><p style={{ whiteSpace: 'pre-wrap' }}>{sum.text}</p><p className="small muted">{sum.source === 'ai' ? `AI (${sum.provider})` : 'Built-in rules'}. Written from the data on this page. Check before relying on it.</p></div>}</>}
      </div>

      <div className="card">
        <h3>Vitals over time</h3>
        {v.length ? <>
          <LineChart title="Blood pressure" unit="mmHg" series={bp} refs={[{ v: 140, label: '140' }, { v: 90, label: '90' }]} />
          {sugar.length > 0 && <LineChart title="Blood sugar" unit="mg/dL" series={sugar} refs={[{ v: 126, label: '126 fasting' }]} />}
          {wt.length > 1 && <LineChart title="Weight" unit="kg" series={[{ key: 'wt', name: 'Weight', color: 'var(--brand)', points: wt }]} />}
        </> : <p className="muted">No screenings yet.</p>}
      </div>

      {Object.keys(t.labs).length > 0 && <div className="card"><h3>Lab results over time</h3><div className="grid">{Object.entries(t.labs).map(([k, l]) => <LineChart key={k} title={l.label} unit={l.unit} height={140} refs={REF[k] || []} series={[{ key: k, name: l.label, color: 'var(--brand)', points: l.points.map((p) => ({ t: p.at, v: p.value, note: p.status })) }]} />)}</div></div>}

      <div className="grid">
        <div className="card"><h3>Medicines</h3>
          {!t.meds.length ? <p className="muted small">None recorded.</p> : <ul className="list">{t.meds.map((m, i) => <li key={i}><b>{m.name}</b> <span className="small muted">{m.dose} · {m.times.join(', ')} · {m.stock} left</span>
            {m.adherence != null ? <div className="small row"><span className="barbg" style={{ flex: 1, minWidth: 80 }}><div className="bar" style={{ width: `${m.adherence}%`, background: m.adherence < 70 ? 'var(--high)' : 'var(--brand)' }} /></span>{m.adherence}% of doses marked taken (14 days)</div> : <div className="small muted">Too new to measure adherence</div>}</li>)}</ul>}
          {t.wearable.length > 0 && <><h3 style={{ marginTop: '1rem' }}>Resting heart rate (wearable)</h3><table><tbody>{t.wearable.map((d) => <tr key={d.day}><td>{d.day}</td><td>avg {d.avgRestHr}</td><td>max {d.maxHr}</td></tr>)}</tbody></table></>}
        </div>
        <div className="card"><h3>Reports and prescriptions</h3>
          {!t.reports.length ? <p className="muted small">None uploaded.</p> : <ul className="list">{t.reports.map((r) => <li key={r.id}><div className="row between"><span><b>{r.kind === 'lab' ? 'Lab report' : 'Prescription'}</b> <span className="small muted">{when(r.at)}</span>{r.overall && r.overall !== 'normal' && r.kind === 'lab' && <> <span className="badge b-high">{r.overall}</span></>}</span>{r.hasImage && <button className="btn ghost sm" onClick={() => openPhoto(r.id)}>View photo</button>}</div><div className="small muted">{r.summary}</div></li>)}</ul>}
        </div>
      </div>

      <div className="card"><h3>History</h3>
        <ul className="list">{t.events.map((e, i) => <li key={i}><b className="small">{e.title}</b> <span className="badge b-info">{e.type}</span>{e.detail && <div className="small muted">{e.detail}</div>}<div className="small muted">{when(e.at)}</div></li>)}{!t.events.length && <li className="muted small">No entries.</li>}</ul>
      </div>
    </div>
  );
}
