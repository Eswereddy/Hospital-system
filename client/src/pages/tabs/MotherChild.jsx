import React, { useEffect, useState, useCallback } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Badge, Err, useAsync, day } from '../ui.jsx';

const DANGER = [['bleeding', 'Vaginal bleeding'], ['fits', 'Fits'], ['headache_vision', 'Severe headache or blurred vision'], ['swelling', 'Swelling of face or hands'], ['fever', 'High fever'], ['less_movement', 'Baby moving much less'], ['water_leak', 'Water leaking'], ['belly_pain', 'Severe belly pain'], ['breathless', 'Difficulty breathing']];
const ST = { done: ['b-normal', 'Done'], due: ['b-high', 'Due now'], missed: ['b-urgent', 'Missed'], upcoming: ['b-info', 'Later'], given: ['b-normal', 'Given'], overdue: ['b-urgent', 'Overdue'] };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const Pill = ({ s }) => <span className={`badge ${ST[s][0]}`}>{ST[s][1]}</span>;

export default function MotherChild({ pid, person }) {
  const { user } = useApp();
  const asha = user.role === 'volunteer';
  const woman = person.sex === 'F' && person.age >= 12 && person.age <= 55;
  return (
    <div className="grid">
      {woman && <Pregnancy pid={pid} asha={asha} />}
      <Children pid={pid} asha={asha} />
    </div>
  );
}

function Pregnancy({ pid, asha }) {
  const { say } = useApp();
  const [d, setD] = useState(null); const [lmp, setLmp] = useState('');
  const blank = { bpSys: '', bpDia: '', weight: '', hb: '', danger: [], td: false, ifa: false, note: '' };
  const [v, setV] = useState(blank); const [end, setEnd] = useState(null);
  const { busy, err, run } = useAsync();
  const load = useCallback(() => api(`/patients/${pid}/pregnancy`).then(setD).catch(() => setD({ active: null, past: [] })), [pid]);
  useEffect(() => { setD(null); load(); }, [load]);
  if (!d) return <div className="card muted">Loading…</div>;
  const a = d.active;
  const register = (e) => { e.preventDefault(); run(async () => { await api(`/patients/${pid}/pregnancy`, { method: 'POST', body: { lmp } }); say('Pregnancy registered'); await load(); }); };
  const num = (x) => (x === '' ? undefined : Number(x));
  const log = (e) => {
    e.preventDefault();
    run(async () => {
      const r = await api(`/pregnancies/${a.id}/visits`, { method: 'POST', body: { bpSys: num(v.bpSys), bpDia: num(v.bpDia), weight: num(v.weight), hb: num(v.hb), danger: v.danger, td: v.td, ifa: v.ifa, note: v.note } });
      say(r.visit.level === 'urgent' ? 'URGENT: send her to the hospital now' : r.visit.level === 'high' ? 'Saved: doctor review advised' : 'Visit saved'); setV(blank); await load();
    });
  };
  const close = (e) => {
    e.preventDefault();
    run(async () => { await api(`/pregnancies/${a.id}/close`, { method: 'POST', body: { outcome: end.outcome, date: end.date, ...(end.outcome === 'live_birth' && end.name ? { baby: { name: end.name, sex: end.sex } } : {}) } }); say('Pregnancy closed'); setEnd(null); await load(); });
  };
  const tog = (k) => setV({ ...v, danger: v.danger.includes(k) ? v.danger.filter((x) => x !== k) : [...v.danger, k] });

  if (!a) return (
    <form className="card" onSubmit={register}><h2>Pregnancy</h2>
      <p className="muted">No active pregnancy.{d.past.length ? ` Past: ${d.past.map((x) => x.outcome.replace('_', ' ')).join(', ')}.` : ''}</p>
      <div className="field"><label htmlFor="lmp">First day of last period</label><input id="lmp" type="date" value={lmp} max={today()} onChange={(e) => setLmp(e.target.value)} required /></div>
      <Err e={err} /><button className="btn" disabled={busy || !lmp}>Register pregnancy</button>
    </form>);

  return (
    <div>
      <div className="card"><div className="row between"><h2>Pregnancy, week {a.week}</h2>{a.level !== 'normal' && <Badge level={a.level} />}</div>
        <p className="small muted">Expected delivery {day(a.edd)} · Td doses recorded: {a.tdDoses} of 2</p>
        {a.level !== 'normal' && <div className={`alert ${a.level === 'urgent' ? 'err' : 'info'}`}><b>{a.level === 'urgent' ? 'Needs a hospital today.' : 'A doctor should review.'}</b><ul>{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul></div>}
        <ul className="list">{a.windows.map((w) => <li key={w.n} className="row between"><span>{w.label}<div className="small muted">{day(w.dueFrom)} to {day(w.dueBy)}</div></span><Pill s={w.status} /></li>)}</ul>
        {a.visits.length > 0 && <div className="scroll"><table><thead><tr><th>Date</th><th>Week</th><th>BP</th><th>Hb</th><th>Weight</th><th>Result</th></tr></thead><tbody>
          {[...a.visits].reverse().map((x) => <tr key={x.id}><td>{day(x.at)}</td><td>{x.week}</td><td>{x.bpSys ? `${x.bpSys}/${x.bpDia}` : '-'}</td><td>{x.hb ?? '-'}</td><td>{x.weight ? `${x.weight} kg` : '-'}</td><td>{x.level === 'normal' ? 'Normal' : <Badge level={x.level} />}</td></tr>)}</tbody></table></div>}
      </div>
      {asha && (
        <form className="card" onSubmit={log}><h3>Log an antenatal visit</h3>
          <div className="grid2">
            <div className="field"><label htmlFor="pbs">BP top number</label><input id="pbs" type="number" min="60" max="260" value={v.bpSys} onChange={(e) => setV({ ...v, bpSys: e.target.value })} /></div>
            <div className="field"><label htmlFor="pbd">BP bottom number</label><input id="pbd" type="number" min="30" max="160" value={v.bpDia} onChange={(e) => setV({ ...v, bpDia: e.target.value })} /></div>
            <div className="field"><label htmlFor="phb">Haemoglobin (g/dL)</label><input id="phb" type="number" step="0.1" min="2" max="20" value={v.hb} onChange={(e) => setV({ ...v, hb: e.target.value })} /></div>
            <div className="field"><label htmlFor="pw">Weight (kg)</label><input id="pw" type="number" step="0.1" min="25" max="200" value={v.weight} onChange={(e) => setV({ ...v, weight: e.target.value })} /></div>
          </div>
          <fieldset><legend className="small">Danger signs now</legend>{DANGER.map(([k, l]) => <label key={k} className="row" style={{ gap: '.4rem' }}><input type="checkbox" checked={v.danger.includes(k)} onChange={() => tog(k)} /> {l}</label>)}</fieldset>
          <div className="row"><label className="row" style={{ gap: '.4rem' }}><input type="checkbox" checked={v.td} onChange={(e) => setV({ ...v, td: e.target.checked })} /> Td injection given</label><label className="row" style={{ gap: '.4rem' }}><input type="checkbox" checked={v.ifa} onChange={(e) => setV({ ...v, ifa: e.target.checked })} /> IFA tablets given</label></div>
          <div className="field"><label htmlFor="pn">Note</label><input id="pn" value={v.note} maxLength={300} onChange={(e) => setV({ ...v, note: e.target.value })} /></div>
          <Err e={err} /><button className="btn" disabled={busy}>Save visit</button>
        </form>)}
      {asha && (!end ? <p><button className="btn ghost sm" onClick={() => setEnd({ outcome: 'live_birth', date: today(), name: '', sex: 'F' })}>Record delivery or end of pregnancy</button></p> : (
        <form className="card" onSubmit={close}><h3>Delivery or end of pregnancy</h3>
          <div className="grid2">
            <div className="field"><label htmlFor="eo">Outcome</label><select id="eo" value={end.outcome} onChange={(e) => setEnd({ ...end, outcome: e.target.value })}><option value="live_birth">Live birth</option><option value="stillbirth">Stillbirth</option><option value="miscarriage">Miscarriage</option></select></div>
            <div className="field"><label htmlFor="ed">Date</label><input id="ed" type="date" max={today()} value={end.date} onChange={(e) => setEnd({ ...end, date: e.target.value })} required /></div>
            {end.outcome === 'live_birth' && <><div className="field"><label htmlFor="en">Baby's name (starts vaccinations)</label><input id="en" value={end.name} onChange={(e) => setEnd({ ...end, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="es">Baby's sex</label><select id="es" value={end.sex} onChange={(e) => setEnd({ ...end, sex: e.target.value })}><option value="F">Girl</option><option value="M">Boy</option></select></div></>}
          </div>
          <Err e={err} /><div className="row"><button className="btn" disabled={busy}>Save</button><button type="button" className="btn ghost" onClick={() => setEnd(null)}>Cancel</button></div>
        </form>))}
    </div>
  );
}

function Children({ pid, asha }) {
  const { say } = useApp();
  const [kids, setKids] = useState(null); const [f, setF] = useState({ name: '', dob: '', sex: 'F' }); const [open, setOpen] = useState(null);
  const { busy, err, run } = useAsync();
  const load = useCallback(() => api(`/patients/${pid}/children`).then(setKids).catch(() => setKids([])), [pid]);
  useEffect(() => { setKids(null); load(); }, [load]);
  if (!kids) return <div className="card muted">Loading…</div>;
  const add = (e) => { e.preventDefault(); run(async () => { await api(`/patients/${pid}/children`, { method: 'POST', body: f }); say('Child added'); setF({ name: '', dob: '', sex: 'F' }); await load(); }); };
  const give = (c, vaccine) => run(async () => { await api(`/children/${c.id}/vaccinations`, { method: 'POST', body: { vaccine } }); await load(); });
  const undo = (c, vaccine) => run(async () => { await api(`/children/${c.id}/vaccinations/${vaccine}`, { method: 'DELETE' }); await load(); });
  const age = (d) => (d < 60 ? `${d} days` : d < 730 ? `${Math.floor(d / 30)} months` : `${Math.floor(d / 365)} years`);
  return (
    <div>
      <div className="card"><h2>Children and vaccines</h2>
        {!kids.length && <p className="muted">No children registered.</p>}
        <ul className="list">{kids.map((c) => (
          <li key={c.id}>
            <div className="row between"><span><b>{c.name}</b> <span className="small muted">{age(c.ageDays)} · {c.sex === 'F' ? 'girl' : 'boy'}</span>
              <div className="small">{c.summary.given} of {c.summary.total} given{c.summary.overdue ? <> · <span className="badge b-urgent">{c.summary.overdue} overdue</span></> : null}{c.summary.due ? <> · <span className="badge b-high">{c.summary.due} due</span></> : null}</div></span>
              <button className="btn ghost sm" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>{open === c.id ? 'Hide' : 'Schedule'}</button></div>
            {open === c.id && <div className="scroll"><table><thead><tr><th>Vaccine</th><th>When</th><th>Status</th>{asha && <th />}</tr></thead><tbody>
              {c.schedule.map((s) => <tr key={s.vaccine}><td>{s.label}</td><td>{s.when}</td><td><Pill s={s.status} />{s.givenAt ? <span className="small muted"> {day(s.givenAt)}</span> : null}</td>
                {asha && <td>{s.status === 'given' ? <button className="btn ghost sm" disabled={busy} onClick={() => undo(c, s.vaccine)} aria-label={`Undo ${s.label}`}>Undo</button> : <button className="btn sm" disabled={busy} onClick={() => give(c, s.vaccine)} aria-label={`Mark ${s.label} given`}>Given today</button>}</td>}</tr>)}</tbody></table>
              <p className="small muted">Indicative schedule (Universal Immunisation Programme). Your ANM or state schedule decides.</p></div>}
          </li>))}</ul>
      </div>
      <form className="card" onSubmit={add}><h3>Add a child</h3>
        <div className="grid2">
          <div className="field"><label htmlFor="cn">Name</label><input id="cn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} /></div>
          <div className="field"><label htmlFor="cd">Date of birth</label><input id="cd" type="date" max={today()} value={f.dob} onChange={(e) => setF({ ...f, dob: e.target.value })} required /></div>
          <div className="field"><label htmlFor="cs">Sex</label><select id="cs" value={f.sex} onChange={(e) => setF({ ...f, sex: e.target.value })}><option value="F">Girl</option><option value="M">Boy</option></select></div>
        </div>
        <Err e={err} /><button className="btn" disabled={busy}>Add child</button>
      </form>
    </div>
  );
}

/* ASHA work list: antenatal visits and vaccines due or missed in her area, most urgent first. */
export function MchDue({ onOpen }) {
  const [d, setD] = useState(null);
  useEffect(() => { api('/mch/due').then(setD).catch(() => setD({ summary: {}, items: [] })); }, []);
  if (!d) return <p className="muted">Loading…</p>;
  return (
    <div className="card"><h2>Mother and child, due now</h2>
      <p className="small muted">{d.summary.anc || 0} pregnant women · {d.summary.vaccine || 0} children with vaccines due{d.summary.urgent ? ` · ${d.summary.urgent} urgent` : ''}</p>
      {!d.items.length && <p className="muted">Nobody due. Good work.</p>}
      <ul className="list">{d.items.map((x) => (
        <li key={`${x.kind}${x.child_id || x.patient_id}`} className="row between">
          <span><b>{x.name}</b> <span className="small muted">{x.kind === 'anc' ? 'pregnant' : `child of ${x.guardian}`} · {x.village}</span>
            <div className="small">{x.level && x.level !== 'none' && x.level !== 'normal' ? <Badge level={x.level} /> : null} {x.text}</div>{x.reasons && x.reasons.length ? <div className="small muted">{x.reasons.join('; ')}</div> : null}</span>
          <span className="row">{x.phone && <a className="btn ghost sm" href={`tel:${x.phone}`}>📞 Call</a>}<button className="btn ghost sm" onClick={() => onOpen({ id: x.patient_id, name: x.kind === 'anc' ? x.name : x.guardian, start: 'mch' })}>Open</button></span>
        </li>))}</ul>
    </div>
  );
}
