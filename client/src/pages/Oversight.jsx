import React, { useCallback, useEffect, useState } from 'react';
import { api, download } from '../api.js';
import { useApp } from '../App.jsx';
import { Err, useAsync, when } from './ui.jsx';

const LV = { normal: ['b-normal', 'Normal'], watch: ['b-moderate', 'Watch'], alert: ['b-urgent', 'ALERT'] };
const SYMPTOMS = [['rash', 'Rash'], ['cough', 'Cough'], ['vomiting', 'Vomiting or loose motions'], ['bodyache', 'Body or joint pain'], ['headache', 'Headache'], ['chills', 'Chills'], ['breath', 'Breathlessness']];

/* ---------- district officer: outbreak early warning ---------- */
export function Outbreak() {
  const { say } = useApp();
  const [o, setO] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { const l = () => api('/outbreak').then(setO).catch((e) => setErr(e.message)); l(); const t = setInterval(l, 30000); return () => clearInterval(t); }, []);
  const pdf = async () => { try { await download('/outbreak/report.pdf', 'fever-report.pdf'); } catch (e) { say(e.message); } };
  if (err) return <Err e={err} />;
  if (!o) return <p className="muted">Loading…</p>;
  const T = o.thresholds;
  return (
    <>
      <div className="card">
        <div className="row between"><h2>Fever early warning</h2><button className="btn sm" onClick={pdf}>Download PDF report</button></div>
        <p className="small muted">Cases reported by ASHA workers and doctors in the last {T.windowDays} days against each village's normal over the {T.baselineDays} days before. Watch at {T.watchMin}+ cases and {T.watchRatio}x normal; alert at {T.alertMin}+ cases and {T.alertRatio}x normal. This is a warning signal, not a diagnosis.</p>
      </div>
      <div className="grid" style={{ marginTop: '1rem' }}>
        {o.villages.map((v) => {
          const max = Math.max(1, ...v.perDay.map((d) => d.n));
          return (
            <div className="card" key={v.village} style={v.level === 'alert' ? { borderColor: 'var(--urgent, #c0392b)' } : undefined}>
              <div className="row between"><h3>{v.village}</h3><span className={`badge ${LV[v.level][0]}`}>{LV[v.level][1]}</span></div>
              <div className="row between small" style={{ margin: '.4rem 0' }}><span><b style={{ fontSize: '1.4rem' }}>{v.recent}</b> cases in 3 days</span><span className="muted">normal {Math.max(v.baseline, 1)} · {v.ratio}x</span></div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 40 }} aria-label="Cases per day, last 14 days">
                {v.perDay.map((d, i) => <div key={d.day} title={`${d.day}: ${d.n}`} style={{ flex: 1, height: `${Math.max(4, (d.n / max) * 100)}%`, background: d.n ? (i >= 11 ? 'var(--brand)' : '#9fb8a9') : '#e3e9e5', borderRadius: 2 }} />)}
              </div>
              <p className="small" style={{ marginTop: '.5rem' }}>{v.advice}</p>
              {v.topSymptoms.length > 0 && <p className="small muted">{v.topSymptoms.map((s) => `${s.label} (${s.n})`).join(' · ')}</p>}
            </div>
          );
        })}
      </div>
      <div className="card" style={{ marginTop: '1rem' }}><h3>Recent reports</h3>
        <div className="scroll"><table><thead><tr><th>When</th><th>Village</th><th>Fever days</th><th>Temp °F</th><th>Symptoms</th></tr></thead>
          <tbody>{o.recentCases.map((c) => <tr key={c.id}><td>{when(c.at)}</td><td>{c.village}</td><td>{c.days}</td><td>{c.temp_f ?? '–'}</td><td className="small">{Object.keys(c.symptoms).filter((k) => c.symptoms[k]).map((k) => o.symptomLabels[k]).join(', ') || '–'}</td></tr>)}</tbody></table></div>
        {!o.recentCases.length && <p className="muted">No fever cases reported yet.</p>}
      </div>
    </>
  );
}

/* ---------- district officer: audit log ---------- */
export function AuditLog() {
  const { say } = useApp();
  const [rows, setRows] = useState([]); const [next, setNext] = useState(null); const [q, setQ] = useState(''); const [role, setRole] = useState('');
  const [verify, setVerify] = useState(null); const [err, setErr] = useState('');
  const load = useCallback(async (before) => {
    try {
      const p = new URLSearchParams({ limit: '50' }); if (q) p.set('q', q); if (role) p.set('role', role); if (before) p.set('before', before);
      const r = await api(`/audit?${p}`); setRows((cur) => (before ? [...cur, ...r.rows] : r.rows)); setNext(r.nextBefore); setErr('');
    } catch (e) { setErr(e.message); }
  }, [q, role]);
  useEffect(() => { const t = setTimeout(() => load(), 250); return () => clearTimeout(t); }, [load]);
  const check = async () => { try { setVerify(await api('/audit/verify')); } catch (e) { say(e.message); } };
  const csv = async () => { try { await download('/audit/export.csv', 'audit-log.csv'); } catch (e) { say(e.message); } };
  return (
    <div className="card">
      <div className="row between"><h2>Audit log</h2><span><button className="btn ghost sm" onClick={check}>Verify integrity</button> <button className="btn ghost sm" onClick={csv}>Export CSV</button></span></div>
      <p className="small muted">Every sign-in, every change, and every time staff open a person's records. No health values or passwords are stored here.</p>
      {verify && <div className={`alert ${verify.ok ? '' : 'err'}`} role="status">{verify.ok ? `Chain intact: ${verify.checked} entries checked, none altered.` : `Tampering detected at entry #${verify.brokenAtId} (after ${verify.checked} good entries).`}</div>}
      <div className="grid2">
        <div className="field"><label htmlFor="aq">Search user or action</label><input id="aq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. login, screenings, Lakshmi" /></div>
        <div className="field"><label htmlFor="ar">Role</label><select id="ar" value={role} onChange={(e) => setRole(e.target.value)}><option value="">All</option><option value="citizen">Citizen</option><option value="volunteer">Volunteer</option><option value="doctor">Doctor</option><option value="admin">Admin</option><option value="system">System</option></select></div>
      </div>
      <Err e={err} />
      <div className="scroll"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Person</th><th>Result</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="small">{when(r.at)}</td><td>{r.user_name || '–'} <span className="small muted">{r.role}</span></td><td className="small">{r.action}<div className="muted">{r.target}</div></td><td>{r.patient_id ? `#${r.patient_id}` : ''}</td><td><span className={`badge ${r.status && r.status >= 400 ? 'b-urgent' : 'b-normal'}`}>{r.status ?? '–'}</span></td></tr>)}</tbody></table></div>
      {!rows.length && <p className="muted">Nothing matches.</p>}
      {next && <button className="btn ghost sm" style={{ marginTop: '.6rem' }} onClick={() => load(next)}>Load older</button>}
    </div>
  );
}

/* ---------- ASHA worker: report a fever case ---------- */
export function FeverForm() {
  const { user, say } = useApp();
  const blank = { days: '1', temp_f: '', note: '', sym: {} };
  const [f, setF] = useState(blank); const [q, setQ] = useState(''); const [found, setFound] = useState([]); const [pid, setPid] = useState(null);
  const [res, setRes] = useState(null); const { busy, err, run } = useAsync();
  const [cid, setCid] = useState(() => (crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  useEffect(() => { if (q.trim().length < 2) { setFound([]); return undefined; } const t = setTimeout(() => api(`/patients?q=${encodeURIComponent(q)}`).then((r) => setFound(r.slice(0, 5))).catch(() => {}), 250); return () => clearTimeout(t); }, [q]);
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const body = { days: Number(f.days), symptoms: f.sym, client_id: cid, ...(f.temp_f ? { temp_f: Number(f.temp_f) } : {}), ...(f.note ? { note: f.note } : {}), ...(pid ? { patient_id: pid.id } : {}) };
      const r = await api('/fever-cases', { method: 'POST', body });
      setRes(r); setF(blank); setQ(''); setPid(null); setFound([]); setCid(crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now()}`); say('Fever case reported');
    });
  };
  return (
    <div className="grid">
      <form className="card" onSubmit={submit}>
        <h2>Report a fever case</h2>
        <p className="small muted">Village: <b>{user.village}</b>. Choose the person if you can, so the same person is not counted twice.</p>
        <div className="field"><label htmlFor="fq">Person (optional)</label>
          {pid ? <div className="row between"><b>{pid.name}</b><button type="button" className="btn ghost sm" onClick={() => setPid(null)}>Change</button></div>
            : <><input id="fq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" />
              {found.length > 0 && <ul className="list">{found.map((p) => <li key={p.id}><button type="button" className="btn ghost sm" onClick={() => { setPid(p); setFound([]); }}>{p.name} · {p.age}{p.sex}</button></li>)}</ul>}</>}
        </div>
        <div className="grid2">
          <div className="field"><label htmlFor="fd">Fever for (days)</label><input id="fd" type="number" min="1" max="30" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} required /></div>
          <div className="field"><label htmlFor="ft">Temperature °F (optional)</label><input id="ft" type="number" step="0.1" min="95" max="109" value={f.temp_f} onChange={(e) => setF({ ...f, temp_f: e.target.value })} /></div>
        </div>
        <fieldset style={{ border: 0, padding: 0, margin: '.5rem 0' }}><legend className="small muted">Other symptoms</legend>
          {SYMPTOMS.map(([k, label]) => <label key={k} style={{ display: 'block', margin: '.25rem 0' }}><input type="checkbox" checked={!!f.sym[k]} onChange={(e) => setF({ ...f, sym: { ...f.sym, [k]: e.target.checked } })} /> {label}</label>)}
        </fieldset>
        <div className="field"><label htmlFor="fn">Note (optional)</label><input id="fn" maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
        <Err e={err} /><button className="btn" disabled={busy}>Report case</button>
      </form>
      {res && <div className="card"><h3>{res.village}</h3>
        <p>Status now: <span className={`badge ${LV[res.status.level][0]}`}>{LV[res.status.level][1]}</span></p>
        <p className="small">{res.status.recent} cases in the last 3 days. {res.status.level !== 'normal' ? 'The district officer has been told.' : 'No unusual rise.'}</p></div>}
    </div>
  );
}
