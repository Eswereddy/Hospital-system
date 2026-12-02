import React, { useEffect, useState, useCallback } from 'react';
import { api, on } from '../api.js';
import { useApp } from '../App.jsx';
import { Badge, Err, useAsync, day, when } from './ui.jsx';
import { queueVisit } from '../offline.js';

const OUT = { screened: 'Screened', visited: 'Visited, advice given', not_home: 'Not at home', refused: 'Declined', referred: 'Referred to doctor or PHC' };
const FILTERS = [['all', 'All'], ['overdue', 'Overdue'], ['soon', 'Due this week'], ['never', 'Never screened']];

function dueText(x) {
  if (x.never) return x.status === 'overdue' ? `Not screened yet, ${x.overdueDays} day(s) since registration` : 'Not screened yet';
  if (x.status === 'overdue') return `${x.overdueDays === 0 ? 'Due today' : `${x.overdueDays} day(s) overdue`}`;
  return `Due ${day(x.dueAt)}`;
}

export default function FollowUps({ onOpen }) {
  const { say } = useApp();
  const [d, setD] = useState(null); const [f, setF] = useState('all'); const [log, setLog] = useState(null);
  const load = useCallback(() => api('/followups').then(setD).catch(() => {}), []);
  useEffect(() => { load(); const o = on('notification', load); const t = setInterval(load, 60000); return () => { o(); clearInterval(t); }; }, [load]);
  if (!d) return <p className="muted">Loading…</p>;
  const S = d.summary;
  const shown = d.items.filter((x) => f === 'all' || (f === 'overdue' && x.status === 'overdue') || (f === 'soon' && x.status === 'due_soon') || (f === 'never' && x.never));
  const kp = (label, v, tone) => <div className="kpi"><b style={tone ? { color: `var(--${tone})` } : null}>{v}</b><span className="small muted">{label}</span></div>;
  return (
    <>
      <div className="grid2" style={{ marginBottom: '1rem' }}>{kp('Urgent, overdue', S.urgentOverdue, 'urg')}{kp('High risk, overdue', S.highOverdue, 'high')}{kp('All overdue', S.overdue)}{kp('Due this week', S.dueSoon)}{kp('Never screened', S.never)}</div>
      <div className="card">
        <div className="row between"><h2>Visit list, most urgent first</h2>
          <div className="row" role="group" aria-label="Filter">{FILTERS.map(([k, l]) => <button key={k} className={`btn sm ${f === k ? '' : 'ghost'}`} aria-pressed={f === k} onClick={() => setF(k)}>{l}</button>)}</div></div>
        {!shown.length && <p className="muted">Nobody here. Good work.</p>}
        <ul className="list">{shown.map((x, i) => (
          <li key={x.patient_id}>
            <div className="row between">
              <span><b>{i + 1}. {x.name}</b> <span className="small muted">{x.age}{x.sex} · {x.village}</span>
                <div className="small"><span className={x.status === 'overdue' ? 'badge b-high' : 'badge b-info'}>{dueText(x)}</span> {x.level !== 'none' && <Badge level={x.level} />}</div>
                <div className="small muted">{x.reason}{x.lastVisit ? ` · last visit ${when(x.lastVisit.at)}: ${OUT[x.lastVisit.outcome]}` : ''}{x.misses >= 2 ? ` · ${x.misses} visits without contact` : ''}</div></span>
              <span className="row">
                {x.phone && <a className="btn ghost sm" href={`tel:${x.phone}`} aria-label={`Call ${x.name}`}>📞 Call</a>}
                <button className="btn ghost sm" onClick={() => setLog(log === x.patient_id ? null : x.patient_id)}>Log visit</button>
                <button className="btn sm" onClick={() => onOpen({ id: x.patient_id, name: x.name })}>Open</button>
              </span>
            </div>
            {log === x.patient_id && <VisitForm pid={x.patient_id} onDone={() => { setLog(null); load(); say('Visit saved'); }} />}
          </li>))}</ul>
      </div>
    </>
  );
}

function VisitForm({ pid, onDone }) {
  const { say } = useApp();
  const [f, setF] = useState({ outcome: 'visited', note: '', nextDueDays: '' });
  const { busy, err, run } = useAsync();
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const body = { outcome: f.outcome, note: f.note, ...(f.nextDueDays !== '' ? { nextDueDays: Number(f.nextDueDays) } : {}) };
      try { await api(`/patients/${pid}/visits`, { method: 'POST', body }); }
      catch (e2) { if (!e2.offline) throw e2; queueVisit(pid, body); say('Saved on this phone. It will upload when you are online.'); }
      onDone();
    });
  };
  return (
    <form onSubmit={submit} style={{ marginTop: '.6rem', background: 'var(--bg)', padding: '.7rem', borderRadius: 12 }}>
      <div className="grid2">
        <div className="field"><label htmlFor={`o${pid}`}>What happened?</label><select id={`o${pid}`} value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}>{Object.entries(OUT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="field"><label htmlFor={`n${pid}`}>Visit again in (days)</label><input id={`n${pid}`} type="number" min="0" max="365" value={f.nextDueDays} onChange={(e) => setF({ ...f, nextDueDays: e.target.value })} placeholder="optional" /></div>
      </div>
      <div className="field"><label htmlFor={`t${pid}`}>Note</label><input id={`t${pid}`} value={f.note} maxLength={300} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
      <Err e={err} /><button className="btn sm" disabled={busy}>Save visit</button>
    </form>
  );
}

export function MyWork() {
  const [month, setMonth] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7));
  const [w, setW] = useState(null);
  useEffect(() => { setW(null); api(`/work-report?month=${month}`).then(setW).catch(() => {}); }, [month]);
  const rows = w ? [['People registered', w.registered], ['Screenings done', w.screenings], ['Different people screened', w.peopleScreened], ['High or urgent found', w.highFound], ['Home visits logged', w.visits], ['Referred to doctor or PHC', w.referred], ['Not at home or declined', w.notHome], ['Days worked', w.daysActive]] : [];
  return (
    <div className="card"><div className="row between"><h2>My monthly work</h2><input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} style={{ width: 'auto' }} /></div>
      {!w ? <p className="muted">Loading…</p> : <div className="grid2">{rows.map(([l, v]) => <div className="kpi" key={l}><b>{v}</b><span className="small muted">{l}</span></div>)}</div>}
      <p className="small muted">Counted from the screenings and visits you recorded in the app. Use it with your official register for incentive claims.</p></div>
  );
}
