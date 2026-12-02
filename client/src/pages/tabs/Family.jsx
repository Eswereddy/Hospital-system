import React, { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Badge, Err, useAsync, day } from '../ui.jsx';

const blank = { sex: '', sys: '', dia: '', glu: '', gtype: 'fasting', ht: '', wt: '', waist: '', act: 'some', fam: 'none', tob: false, sym: {} };
const SYM = [['chest', 'Chest pain or pressure'], ['breath', 'Trouble breathing'], ['stroke', 'Face droop, arm weakness or slurred speech'], ['thirst', 'Unusual thirst or frequent urination'], ['vision', 'Blurred vision']];
const CHECKUP = { never: ['b-high', 'Never checked'], overdue: ['b-high', 'Checkup overdue'], due_soon: ['b-info', 'Checkup due soon'], ok: ['b-info', 'Up to date'], not_applicable: ['b-info', 'Child'] };
const REL = { self: 'You', spouse: 'Spouse', son: 'Son', daughter: 'Daughter', father: 'Father', mother: 'Mother', other: 'Family' };

export default function Family({ pid, go }) {
  const { t, lang, say } = useApp();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [explain, setExplain] = useState(null);
  const ex = useAsync();
  const load = () => api(`/patients/${pid}/family/health`).then((d) => { setData(d); setErr(''); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [pid]);
  if (err) return <div className="card"><Err e={err} /></div>;
  if (!data) return <p className="muted">Loading…</p>;
  const { members, summary } = data;
  const doExplain = () => ex.run(async () => setExplain(await api(`/patients/${pid}/family/explain`, { method: 'POST', body: { lang } })));
  const C = summary.counts;

  return (
    <div className="grid">
      <div>
        <div className="card">
          <h2>{t('Family health')}</h2>
          <div className="alert info small" role="note">{data.disclaimer}</div>
          <p>
            <span className="badge b-info">{summary.checked} of {summary.total} checked</span>{' '}
            {C.urgent > 0 && <Badge level="urgent" />} {C.high > 0 && <><Badge level="high" /> ×{C.high}</>}{' '}
            {C.moderate > 0 && <><Badge level="moderate" /> ×{C.moderate}</>} {C.normal > 0 && <><Badge level="normal" /> ×{C.normal}</>}
          </p>
          {!!summary.attention.length && (<>
            <h3>Needs attention</h3>
            <ul className="list">{summary.attention.map((a) => <li key={a.key}><b>{a.name}</b><ul>{a.reasons.map((x, i) => <li key={i} className="small">{x}</li>)}</ul></li>)}</ul>
          </>)}
          {summary.notes.map((n, i) => <div key={i} className="alert info small">{n}</div>)}
          <button className="btn ghost" onClick={doExplain} disabled={ex.busy}>{ex.busy ? '…' : t('Explain in simple words')}</button>
          <Err e={ex.err} />
          {explain && <div className="alert info"><p style={{ whiteSpace: 'pre-wrap' }}>{explain.text}</p><p className="small muted">Written by {explain.source === 'ai' ? `AI (${explain.provider})` : 'built-in rules'}. Screening flags, not a diagnosis. A doctor must confirm.</p></div>}
        </div>
        {members.length === 1 && <div className="card"><p className="muted small">No family members added yet. <a href="#cover" onClick={(e) => { e.preventDefault(); go('cover'); }}>Add them in the Cover tab</a>, then record their BP and sugar here.</p></div>}
      </div>
      <div>{members.map((m) => <Member key={m.key} m={m} pid={pid} go={go} onSaved={(r) => { say(r.level === 'urgent' ? 'Urgent result. Call 108.' : 'Check saved'); load(); setExplain(null); }} />)}</div>
    </div>
  );
}

function Member({ m, pid, go, onSaved }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(blank);
  const [res, setRes] = useState(null);
  const { busy, err, run } = useAsync();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const n = (v) => (v === '' || v == null ? undefined : Number(v));
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const body = { sex: f.sex || undefined, sys: n(f.sys), dia: n(f.dia), glu: n(f.glu), gtype: f.gtype, ht: n(f.ht), wt: n(f.wt), waist: n(f.waist), act: f.act, fam: f.fam, tob: !!f.tob, sym: f.sym };
      const r = await api(`/patients/${pid}/family/${m.member_id}/checks`, { method: 'POST', body });
      setRes(r); setOpen(false); setF(blank); onSaved(r);
    });
  };
  const ck = CHECKUP[m.checkup.status];
  return (
    <div className="card">
      <div className="row between">
        <h3>{m.name} <span className="small muted">{REL[m.relation] || m.relation}, {m.age}{m.sex || ''}</span></h3>
        {m.latest ? <Badge level={m.latest.level} /> : <span className="badge b-info">No check</span>}
      </div>
      <p className="small"><span className={`badge ${ck[0]}`}>{ck[1]}</span> <span className="muted">{m.checkup.note}</span></p>
      <p className="small muted">{m.status_note}{m.latest && m.latest.review && m.latest.review.note ? ` Doctor's note: ${m.latest.review.note}` : ''}</p>
      {m.flags.map((fl) => <div key={fl.code} className={`alert ${fl.level === 'urgent' ? 'urgent' : 'info'} small`}><Badge level={fl.level} /> {fl.text} <i>Please show this to a doctor.</i></div>)}
      {!!m.history.length && (<>
        <h4>History</h4>
        <ul className="list">{[...m.history].reverse().map((h, i) => <li key={i} className="row between"><span className="small">{day(h.at)} · BP {h.sys}/{h.dia}{h.glu ? ` · sugar ${h.glu}` : ''}</span><span><Badge level={h.level} />{h.reviewed && <span className="badge b-info">doctor reviewed</span>}</span></li>)}</ul>
      </>)}
      {!!m.recommendations.length && (<>
        <h4>Suggested checkups</h4>
        <ul>{m.recommendations.map((r, i) => <li key={i} className="small">{r.text} <span className="muted">({r.why})</span></li>)}</ul>
      </>)}
      {res && res.level === 'urgent' && <div className="alert urgent">Call 108 now. Do not wait.</div>}
      {m.key === 'self'
        ? <button className="btn ghost sm" onClick={() => go('risk')}>Do my own Risk check</button>
        : m.age < 18 ? null
        : <button className="btn ghost sm" onClick={() => setOpen(!open)}>{open ? 'Close' : `Record a check for ${m.name}`}</button>}
      {open && (
        <form onSubmit={submit} style={{ marginTop: '.6rem' }}>
          <div className="grid2">
            {!m.sex && <div className="field"><label htmlFor={`sx${m.key}`}>Male or female</label><select id={`sx${m.key}`} value={f.sex} onChange={set('sex')} required><option value="">Choose</option><option value="M">Male</option><option value="F">Female</option></select></div>}
            <div className="field"><label htmlFor={`sy${m.key}`}>Systolic BP (top)</label><input id={`sy${m.key}`} type="number" inputMode="numeric" value={f.sys} onChange={set('sys')} required /></div>
            <div className="field"><label htmlFor={`di${m.key}`}>Diastolic BP (bottom)</label><input id={`di${m.key}`} type="number" inputMode="numeric" value={f.dia} onChange={set('dia')} required /></div>
            <div className="field"><label htmlFor={`gl${m.key}`}>Blood sugar mg/dL</label><input id={`gl${m.key}`} type="number" inputMode="numeric" value={f.glu} onChange={set('glu')} /></div>
            <div className="field"><label htmlFor={`gt${m.key}`}>Sugar type</label><select id={`gt${m.key}`} value={f.gtype} onChange={set('gtype')}><option value="fasting">Fasting</option><option value="random">Random</option></select></div>
            <div className="field"><label htmlFor={`ht${m.key}`}>Height cm</label><input id={`ht${m.key}`} type="number" value={f.ht} onChange={set('ht')} /></div>
            <div className="field"><label htmlFor={`wt${m.key}`}>Weight kg</label><input id={`wt${m.key}`} type="number" value={f.wt} onChange={set('wt')} /></div>
            <div className="field"><label htmlFor={`wa${m.key}`}>Waist cm</label><input id={`wa${m.key}`} type="number" value={f.waist} onChange={set('waist')} /></div>
            <div className="field"><label htmlFor={`ac${m.key}`}>Physical activity</label><select id={`ac${m.key}`} value={f.act} onChange={set('act')}><option value="active">Regular exercise</option><option value="some">Some walking</option><option value="none">Mostly sitting</option></select></div>
            <div className="field"><label htmlFor={`fa${m.key}`}>Parents with diabetes</label><select id={`fa${m.key}`} value={f.fam} onChange={set('fam')}><option value="none">None</option><option value="one">One</option><option value="both">Both</option></select></div>
          </div>
          <label><input type="checkbox" checked={!!f.tob} onChange={set('tob')} /> Uses tobacco</label>
          <fieldset style={{ border: '1px solid var(--line)', borderRadius: 10, margin: '.7rem 0' }}><legend className="small">Symptoms right now</legend>
            {SYM.map(([k, label]) => <label key={k} style={{ fontWeight: 400 }}><input type="checkbox" checked={!!f.sym[k]} onChange={(e) => setF({ ...f, sym: { ...f.sym, [k]: e.target.checked } })} /> {label}</label>)}
          </fieldset>
          <Err e={err} />
          <button className="btn" disabled={busy}>{busy ? '…' : 'Save check'}</button>
          <p className="small muted">Saved as a screening flag. A doctor reviews high and urgent results.</p>
        </form>)}
    </div>
  );
}
