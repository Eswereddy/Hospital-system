import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, download } from '../api.js';
import { useApp } from '../App.jsx';
import { Err, Tabs, useAsync } from './ui.jsx';
import LineChart from './LineChart.jsx';
import MapView from './MapView.jsx';

/* District officer analytics. Everything here is a count or a rate. A cell shown as "hidden" was too small to show without pointing at a person. */
const SUB = [['overview', 'Overview'], ['villages', 'Villages'], ['outbreaks', 'Outbreaks'], ['mch', 'Mother and child'], ['risk', 'High risk'], ['meds', 'Medicines'], ['plan', 'Where to act'], ['report', 'Monthly report']];
const Open = createContext(() => {});
const Hid = () => { const { t } = useApp(); return <span className="muted" title="Hidden: fewer than the minimum number of people, or hidden together with a smaller cell so it cannot be worked out">{t('hidden')}</span>; };
const VName = ({ v }) => { const open = useContext(Open), { t } = useApp(); if (v === 'District') return t('District'); return <button type="button" className="btn ghost sm" style={{ padding: '0 6px' }} onClick={() => open(v)} title={t('Open village')}>{v}</button>; };
const BANDCOL = { high: '#c0392b', medium: '#b7791f', low: '#0b7a4b', low_data: '#9aa8a0' };
const FACTOR = { outbreak: 'Fever outbreak', burden: 'Health burden', coverage: 'Screening gap', overdue: 'Overdue rechecks', mch: 'Mother and child gaps', access: 'Distance and ambulance', medicines: 'Medicine stock-outs' };
const pts = (weeks, counts) => weeks.map((w, i) => ({ t: Date.parse(w), v: counts[i] })).filter((p) => p.v !== null && p.v !== undefined && !Number.isNaN(p.t));
const N = ({ v, suffix = '' }) => (v === null || v === undefined ? <Hid /> : <>{v}{suffix}</>);
const BAND = { high: 'b-urgent', medium: 'b-moderate', low: 'b-normal' };
const LVL = { normal: 'b-normal', watch: 'b-moderate', alert: 'b-urgent' };
const MED = { out: 'b-urgent', low: 'b-moderate', ok: 'b-normal', unknown: 'b-info', not_reported: 'b-info' };
const MEDT = { out: 'out', low: 'low', ok: 'ok', unknown: 'old entry', not_reported: 'not reported' };

function Bar({ v, max = 100, color = '#0b7a4b' }) {
  if (v === null || v === undefined) return <Hid />;
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 90, height: 8, background: '#e3e9e5', borderRadius: 4, display: 'inline-block', overflow: 'hidden' }}><span style={{ display: 'block', height: 8, width: `${Math.min(100, (v / max) * 100)}%`, background: color }} /></span>{v}%</span>;
}
function Spark({ values }) {
  const max = Math.max(1, ...values.map((x) => x || 0)), w = 120, h = 28, step = w / (values.length - 1);
  return (<svg width={w} height={h} role="img" aria-label="weekly fever cases over 12 weeks" style={{ verticalAlign: 'middle' }}>
    {values.map((x, i) => x === null ? <circle key={i} cx={i * step} cy={h - 2} r="1.5" fill="#9aa8a0" /> : <rect key={i} x={i * step - 3} y={h - Math.max(1, (x / max) * (h - 2))} width="6" height={Math.max(1, (x / max) * (h - 2))} fill={i >= values.length - 2 ? '#c0392b' : '#7aa68c'} />)}
  </svg>);
}

export default function District() {
  const { t } = useApp();
  const [sub, setSub] = useState('overview'); const [sample, setSample] = useState(false); const [meta, setMeta] = useState(null); const [vil, setVil] = useState(null);
  useEffect(() => { api('/district/meta').then(setMeta).catch(() => {}); }, []);
  const q = sample ? '?sample=1' : '';
  return (
    <Open.Provider value={setVil}>
      <div className="grid">
        <div className="card">
          <h2>{t('District health intelligence')}</h2>
          <p className="small muted">{t('Counts and rates only: no names, phone numbers or health IDs.')} {meta ? `A number under ${meta.min_cell} people is hidden, and a neighbouring cell may be hidden with it.` : ''} {t('Every view you open is recorded in the audit log.')}</p>
          <label className="small"><input type="checkbox" checked={sample} onChange={(e) => setSample(e.target.checked)} /> {t('Include the demo people (invented, for practice)')}</label>
          {sample && <p className="alert info small">Showing real and demo people together. Turn this off for real figures.</p>}
        </div>
        <Tabs tabs={SUB.map(([k, l]) => [k, t(l)])} value={sub} onChange={setSub} />
        {vil && <VillageDetail name={vil} q={q} onClose={() => setVil(null)} />}
        {sub === 'overview' && <Overview q={q} />}{sub === 'villages' && <Villages q={q} />}{sub === 'outbreaks' && <Outbreaks q={q} />}{sub === 'mch' && <Mch q={q} />}{sub === 'risk' && <Risk q={q} />}
        {sub === 'meds' && <Meds q={q} />}{sub === 'plan' && <Plan q={q} />}{sub === 'report' && <Report q={q} sample={sample} />}
      </div>
    </Open.Provider>
  );
}

function useView(path) {
  const [d, setD] = useState(null); const [err, setErr] = useState('');
  const load = useCallback(() => { setD(null); api(path).then((x) => { setD(x); setErr(''); }).catch((e) => setErr(e.message)); }, [path]);
  useEffect(() => { load(); }, [load]);
  return [d, err, load];
}
const Empty = ({ d }) => (d.meta.people_counted === 0 ? <p className="alert info small">No real people are registered yet. Tick "Include the demo people" to see how this looks with practice data.</p> : null);

function Villages({ q }) {
  const { t } = useApp();
  const [d, err] = useView(`/district/health${q}`);
  if (err) return <Err e={err} />; if (!d) return <p className="muted">Loading…</p>;
  const tot = d.district;
  return (<><Empty d={d} />
    <div className="card"><h3>{t('Health conditions by village')}</h3><p className="small muted">Among screened people with a reading. Risk levels come from the app's screening rules, not from a diagnosis.</p>
      <div className="scroll"><table><thead><tr><th>{t('Village')}</th><th>{t('Registered')}</th><th>{t('Screened')}</th><th>{t('High or urgent')}</th><th>{t('High BP')}</th><th>{t('High sugar')}</th><th>{t('Obese (BMI 25+)')}</th><th>{t('Overdue high-risk')}</th></tr></thead><tbody>
        {d.villages.map((v) => <tr key={v.village}><td><VName v={v.village} /></td><td><N v={v.registered} /></td><td><N v={v.screened} /> <span className="small muted">{v.coverage_pct !== null && `(${v.coverage_pct}% of registered)`}</span></td>
          <td><Bar v={v.high_pct} color="#c0392b" /></td><td><Bar v={v.bp_high_pct} color="#b7791f" /></td><td><Bar v={v.glu_high_pct} color="#b7791f" /></td><td><Bar v={v.obese_pct} color="#6b7f72" /></td><td><N v={v.overdue_high} /></td></tr>)}
        <tr style={{ fontWeight: 700 }}><td>District</td><td><N v={tot.registered} /></td><td><N v={tot.screened} /> {tot.coverage_pct !== null && <span className="small muted">({tot.coverage_pct}%)</span>}</td><td><Bar v={tot.high_pct} color="#c0392b" /></td><td><Bar v={tot.bp_high_pct} color="#b7791f" /></td><td><Bar v={tot.glu_high_pct} color="#b7791f" /></td><td><Bar v={tot.obese_pct} color="#6b7f72" /></td><td><N v={tot.overdue_high} /></td></tr>
      </tbody></table></div></div></>);
}

function Outbreaks({ q }) {
  const { t } = useApp();
  const [d, err] = useView(`/district/outbreaks${q}`);
  if (err) return <Err e={err} />; if (!d) return <p className="muted">Loading…</p>;
  return (<div className="card"><h3>{t('Fever trend, last 12 weeks')}</h3>
    {(d.alert_villages.length > 0 || d.watch_villages.length > 0) ? <p className="alert urgent"><b>{d.alert_villages.length ? `Alert: ${d.alert_villages.join(', ')}. ` : ''}</b>{d.watch_villages.length ? `Watch: ${d.watch_villages.join(', ')}.` : ''}</p> : <p>No village shows an unusual rise.</p>}
    {(() => { const series = pts(d.weeks, d.weeks.map((_, i) => d.district[`w${i}`])); return series.length > 1 ? <LineChart title={t('Fever cases per week, district')} unit="cases" series={[{ key: 'd', name: 'District', color: '#c0392b', points: series }]} yMin={0} /> : null; })()}
    <p className="small">District trend now: <b>{d.district_trend}</b>. Last 14 days: <N v={d.cases_14d} /> cases, <N v={d.fever_5_days_or_more_14d} /> with fever for 5 days or more.</p>
    <div className="scroll"><table><thead><tr><th>{t('Village')}</th><th>{t('Status')}</th><th>{t('Trend')}</th><th>12 weeks (oldest to newest)</th><th>{t('Total')}</th></tr></thead><tbody>
      {d.villages.map((v) => <tr key={v.village}><td><VName v={v.village} /></td><td><span className={`badge ${LVL[v.status]}`}>{v.status}</span>{v.times_normal && <span className="small muted"> {v.times_normal}x normal</span>}</td><td>{v.trend}</td>
        <td><Spark values={Array.from({ length: d.weeks.length }, (_, i) => v[`w${i}`])} /></td><td><N v={v.total12} /></td></tr>)}</tbody></table></div>
    {d.symptoms_14d.length > 0 && <p className="small">Symptoms reported, last 14 days: {d.symptoms_14d.map((s) => <span key={s.symptom} style={{ marginRight: 10 }}>{s.label} (<N v={s.n} />)</span>)}</p>}
    <p className="small muted">{d.note} Dots mark weeks hidden because the count was small.</p></div>);
}

function Mch({ q }) {
  const { t } = useApp();
  const [d, err] = useView(`/district/mch${q}`);
  if (err) return <Err e={err} />; if (!d) return <p className="muted">Loading…</p>;
  const tot = d.district;
  return (<><Empty d={d} />
    <div className="card"><h3>{t('Pregnancy care')}</h3><div className="scroll"><table><thead><tr><th>{t('Village')}</th><th>{t('Active pregnancies')}</th><th>{t('High risk')}</th><th>{t('Anaemic')}</th><th>{t('A visit missed')}</th><th>{t('Registered early (by 12 wks)')}</th><th>{t('Deliveries, 12 months')}</th></tr></thead><tbody>
      {[...d.villages, { ...tot, village: 'District' }].map((v) => <tr key={v.village} style={v.village === 'District' ? { fontWeight: 700 } : undefined}><td><VName v={v.village} /></td><td><N v={v.active} /></td><td><N v={v.high_risk} /></td><td><N v={v.anaemic} /></td><td><N v={v.missed_anc} /></td><td><Bar v={v.early_anc_pct} /></td><td><N v={v.delivered_12m} /></td></tr>)}</tbody></table></div></div>
    <div className="card"><h3>{t('Children and vaccines')}</h3><div className="scroll"><table><thead><tr><th>{t('Village')}</th><th>{t('Children under 5')}</th><th>{t('Fully immunised (age 12 months+)')}</th><th>{t('With an overdue vaccine')}</th></tr></thead><tbody>
      {[...d.villages, { ...tot, village: 'District' }].map((v) => <tr key={v.village} style={v.village === 'District' ? { fontWeight: 700 } : undefined}><td><VName v={v.village} /></td><td><N v={v.children_u5} /></td><td><Bar v={v.imm_pct} /></td><td><N v={v.vacc_overdue} /></td></tr>)}</tbody></table></div>
      <p className="small">Coverage of given vaccines among children who are past their due date: {d.vaccines.map((v) => <span key={v.vaccine} style={{ marginRight: 12 }}>{v.label} <N v={v.pct} suffix="%" /></span>)}</p>
      <ul className="small muted">{d.notes.map((n) => <li key={n}>{n}</li>)}</ul></div></>);
}

function Risk({ q }) {
  const { t } = useApp();
  const [d, err] = useView(`/district/high-risk${q}`);
  if (err) return <Err e={err} />; if (!d) return <p className="muted">Loading…</p>;
  const mx = Math.max(1, ...d.age_sex_high_or_urgent.flatMap((b) => [b.M || 0, b.F || 0]));
  return (<><Empty d={d} />
    <div className="card"><h3>{t('High-risk population by village')}</h3><p className="small muted">{d.note} "Priority people" = high or urgent screening result, a high-risk pregnancy, or aged 60 or more and never screened, each person counted once.</p>
      <div className="scroll"><table><thead><tr><th>{t('Village')}</th><th>{t('Registered')}</th><th>{t('High or urgent')}</th><th>{t('Overdue recheck')}</th><th>{t('High-risk pregnancy')}</th><th>{t('Children, overdue vaccine')}</th><th>{t('Aged 60+, never screened')}</th><th>{t('Priority people per 100')}</th></tr></thead><tbody>
        {[...d.villages, { ...d.district, village: 'District' }].map((v) => <tr key={v.village} style={v.village === 'District' ? { fontWeight: 700 } : undefined}><td><VName v={v.village} /></td><td><N v={v.registered} /></td><td><N v={v.high_or_urgent} /></td><td><N v={v.overdue_high} /></td><td><N v={v.high_risk_pregnancy} /></td><td><N v={v.children_overdue} /></td><td><N v={v.older_unscreened} /></td><td><Bar v={v.priority_per_100} max={60} color="#c0392b" /></td></tr>)}</tbody></table></div></div>
    <div className="card"><h3>{t('High or urgent risk by age and sex (district)')}</h3>
      {d.age_sex_high_or_urgent.map((b) => <div key={b.band} className="row" style={{ gap: 10, alignItems: 'center' }}><span style={{ width: 90 }} className="small">{b.band}</span>
        {['M', 'F'].map((s) => <span key={s} className="small" style={{ width: 150 }}>{s === 'M' ? 'Men' : 'Women'} {b[s] === null ? <Hid /> : <><span style={{ display: 'inline-block', height: 8, width: `${(b[s] / mx) * 80}px`, background: s === 'M' ? '#2c6fb0' : '#b0527c', verticalAlign: 'middle' }} /> {b[s]}</>}</span>)}</div>)}</div></>);
}

function Meds({ q }) {
  const { say, t } = useApp();
  const [d, err, reload] = useView(`/district/medicines${q}`); const [edit, setEdit] = useState(null); const [vals, setVals] = useState({}); const save = useAsync();
  if (err) return <Err e={err} />; if (!d) return <p className="muted">Loading…</p>;
  const f = d.facilities, h = d.household;
  const open = (hosp) => { setEdit(hosp.id); setVals(Object.fromEntries(hosp.items.map((i) => [i.key, { quantity: i.quantity ?? '', daily_use: i.daily_use ?? '' }]))); };
  const submit = (e) => { e.preventDefault(); save.run(async () => { const items = {}; for (const [k, v] of Object.entries(vals)) if (v.quantity !== '') items[k] = { quantity: Number(v.quantity), ...(v.daily_use !== '' ? { daily_use: Number(v.daily_use) } : {}) }; await api(`/district/medicines/${edit}`, { method: 'PUT', body: { items } }); say('Stock saved'); setEdit(null); reload(); }); };
  return (<>
    <div className="card"><h3>{t('Essential medicines in hospitals')}</h3><p className="small muted">{f.note}</p>
      <div className="scroll"><table><thead><tr><th>{t('Medicine')}</th>{f.hospitals.map((x) => <th key={x.id}>{x.name}</th>)}</tr></thead><tbody>
        {f.essential.map((m) => <tr key={m.key}><td>{m.label}</td>{f.hospitals.map((x) => { const i = x.items.find((y) => y.key === m.key); return <td key={x.id}><span className={`badge ${MED[i.status]}`}>{MEDT[i.status]}</span>{i.status !== 'not_reported' && i.status !== 'unknown' && <span className="small muted"> {i.quantity}{i.days_left !== null ? `, ${i.days_left} d` : ''}</span>}</td>; })}</tr>)}
        <tr><td className="small">Update</td>{f.hospitals.map((x) => <td key={x.id}><button className="btn ghost sm" onClick={() => open(x)}>Edit stock</button></td>)}</tr></tbody></table></div>
      {edit && <form onSubmit={submit} style={{ marginTop: 10 }}><h4>{f.hospitals.find((x) => x.id === edit).name}</h4>
        <div className="grid2">{f.essential.map((m) => <div key={m.key} className="field"><label htmlFor={`q${m.key}`}>{m.label} ({m.unit})</label><div className="row" style={{ gap: 6 }}><input id={`q${m.key}`} type="number" min="0" placeholder="in stock" value={vals[m.key].quantity} onChange={(e) => setVals({ ...vals, [m.key]: { ...vals[m.key], quantity: e.target.value } })} /><input type="number" min="0" step="any" aria-label={`${m.label} used per day`} placeholder="used per day" value={vals[m.key].daily_use} onChange={(e) => setVals({ ...vals, [m.key]: { ...vals[m.key], daily_use: e.target.value } })} /></div></div>)}</div>
        <Err e={save.err} /><button className="btn" disabled={save.busy}>Save</button> <button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button></form>}
    </div>
    <div className="card"><h3>{t('Medicines people have at home')}</h3><p className="small muted">{h.note}</p>
      <div className="scroll"><table><thead><tr><th>{t('Village')}</th><th>{t('People on regular medicines')}</th><th>7 days or less at home</th></tr></thead><tbody>
        {[...h.villages, { ...h.district, village: 'District' }].map((v) => <tr key={v.village} style={v.village === 'District' ? { fontWeight: 700 } : undefined}><td><VName v={v.village} /></td><td><N v={v.on_medicines} /></td><td><Bar v={v.low_supply_pct} max={60} color="#b7791f" /> <span className="small muted"><N v={v.low_supply} /> people</span></td></tr>)}</tbody></table></div>
      {h.most_used.length > 0 && <p className="small">Most used: {h.most_used.map((m) => `${m.name} (${m.people})`).join(', ')}. {h.medicines_with_too_few_people_hidden} other medicine names are not shown because too few people take them.</p>}</div></>);
}

function Plan({ q }) {
  const { t } = useApp();
  const [d, err] = useView(`/district/allocation${q}`);
  if (err) return <Err e={err} />; if (!d) return <p className="muted">Loading…</p>;
  return (<><div className="card"><h3>{t('Where to act first')}</h3><p className="small muted">{d.method}</p><p className="alert info small">{d.caveat}</p></div>
    {d.villages.map((v) => <div key={v.village} className="card"><div className="row between"><h3>{v.rank}. <VName v={v.village} /></h3><span className={`badge ${BAND[v.band]}`}>score {v.score}, {v.band}{v.low_data ? ', low data' : ''}</span></div>
      {v.drivers.length > 0 && <><b className="small">{t('Why')}</b><ul className="list">{v.drivers.map((x) => <li key={x.factor} className="small">{x.text} <span className="muted">(+{x.points})</span></li>)}</ul></>}
      {v.actions.length > 0 && <><b className="small">{t('Suggested actions')}</b><ul className="list">{v.actions.map((x, i) => <li key={i} className="small">{x.text}</li>)}</ul></>}</div>)}
    {d.district_actions.length > 0 && <div className="card"><h3>{t('District-wide')}</h3><ul className="list">{d.district_actions.map((x, i) => <li key={i} className="small">{x.text}</li>)}</ul></div>}</>);
}

function Report({ q, sample }) {
  const { t } = useApp();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7)); const dl = useAsync();
  const [d, err] = useView(`/district/report?month=${month}${sample ? '&sample=1' : ''}`);
  const get = (ext) => dl.run(() => download(`/district/report.${ext}?month=${month}${sample ? '&sample=1' : ''}`, `district-health-${month}.${ext}`));
  return (<div className="card"><h3>{t('Monthly health report')}</h3>
    <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><label className="small" htmlFor="rm">Month</label><input id="rm" type="month" value={month} max={new Date().toISOString().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      <button className="btn" onClick={() => get('pdf')} disabled={dl.busy}>Download PDF</button><button className="btn ghost" onClick={() => get('csv')} disabled={dl.busy}>Download CSV</button></div>
    <Err e={dl.err || err} />
    {d && <><p className="small">{d.district.people_screened === null ? <Hid /> : d.district.people_screened} people screened, <N v={d.district.flagged} /> high or urgent, <N v={d.district.fever_cases_all_villages} /> fever cases, <N v={d.district.anc_visits} /> antenatal visits, <N v={d.district.vaccines_given} /> vaccine doses, <N v={d.district.ambulance_requests} /> ambulance requests, <N v={d.district.referrals} /> referrals.</p>
      <p className="small muted">Medicine stock and priority villages in the report are as at the time you generate it. {d.notes[0]}</p></>}</div>);
}

function Kpi({ label, value, suffix = '', tone, sub }) {
  return (<div className="kpi" style={tone ? { borderColor: tone } : undefined}><span className="small muted">{label}</span><b>{value === null || value === undefined ? <Hid /> : <>{value}{suffix}</>}</b>{sub ? <span className="small muted">{sub}</span> : null}</div>);
}

function Overview({ q }) {
  const { t } = useApp(); const open = useContext(Open);
  const [d, err] = useView(`/district/overview${q}`); const [mp] = useView(`/district/map${q}`);
  if (err) return <Err e={err} />; if (!d) return <p className="muted">{t('Loading…')}</p>;
  const k = d.kpis;
  const markers = (mp ? mp.markers : []).map((m) => ({ lat: m.lat, lng: m.lng, r: m.score === null ? 8 : 10 + Math.round(m.score / 8), color: BANDCOL[m.band], short: m.village, label: `${m.village}: ${m.score === null ? t('low data') : `${t('score')} ${m.score}`}` }));
  return (<>
    <Empty d={{ meta: { people_counted: k.registered === 0 ? 0 : 1 } }} />
    {(d.alert_villages.length > 0 || d.watch_villages.length > 0) ? <p className="alert urgent">{d.alert_villages.length ? <b>{t('Fever alert')}: {d.alert_villages.join(', ')}. </b> : null}{d.watch_villages.length ? `${t('Fever watch')}: ${d.watch_villages.join(', ')}.` : ''}</p> : <p className="alert info small">{t('No village shows an unusual rise.')}</p>}
    <div className="grid2" style={{ gap: 10 }}>
      <Kpi label={t('Registered people')} value={k.registered} />
      <Kpi label={t('Screening coverage')} value={k.coverage_pct} suffix="%" />
      <Kpi label={t('High or urgent risk')} value={k.high_or_urgent} sub={k.high_pct === null ? null : `${k.high_pct}% ${t('Screened').toLowerCase()}`} tone={BANDCOL.high} />
      <Kpi label={t('Priority people')} value={k.priority_people} sub={k.priority_per_100 === null ? null : `${k.priority_per_100} / 100`} />
      <Kpi label={t('High-risk pregnancies')} value={k.high_risk_pregnancies} sub={k.active_pregnancies === null ? null : `${k.active_pregnancies} ${t('Active pregnancies').toLowerCase()}`} />
      <Kpi label={t('Fully immunised')} value={k.immunised_pct} suffix="%" sub={k.children_overdue_vaccine === null ? null : `${k.children_overdue_vaccine} ${t('With an overdue vaccine').toLowerCase()}`} />
      <Kpi label={t('Fever cases, 14 days')} value={k.fever_cases_14d} sub={t(k.fever_trend)} />
      <Kpi label={t('Hospitals with a stock-out')} value={`${k.hospitals_with_stockout} / ${k.hospitals_total}`} sub={`${k.stockout_items} ${t('out')}, ${k.low_items} ${t('low')}`} tone={k.hospitals_with_stockout ? BANDCOL.medium : undefined} />
      <Kpi label={t('Low tablets at home')} value={k.home_low_supply_pct} suffix="%" />
    </div>
    <div className="card"><h3>{t('Risk map')}</h3>
      {markers.length ? <MapView markers={markers} height={320} /> : <p className="small muted">{mp ? '' : t('Loading…')}</p>}
      <p className="small muted">{['high', 'medium', 'low', 'low_data'].map((b) => <span key={b} style={{ marginRight: 12 }}><span style={{ color: BANDCOL[b] }}>●</span> {b === 'low_data' ? t('low data') : b}</span>)} Village centres only, never a household.</p>
      {mp && mp.villages_without_position.length > 0 && <p className="small muted">Not on the map (no position recorded): {mp.villages_without_position.join(', ')}.</p>}</div>
    <div className="card"><h3>{t('Villages needing attention first')}</h3>
      {d.top_villages.length === 0 ? <p className="small muted">—</p> : d.top_villages.map((v) => <div key={v.village} className="row between" style={{ alignItems: 'flex-start', gap: 10, padding: '6px 0', borderTop: '1px solid var(--line)' }}>
        <div><b>{v.rank}. </b><VName v={v.village} /><ul className="list">{v.reasons.map((x, i) => <li key={i} className="small">{x}</li>)}</ul></div>
        <span className={`badge ${BAND[v.band]}`}>{t('score')} {v.score}</span></div>)}
      {d.low_data_villages.length > 0 && <p className="small muted">{t('Only a few people are registered here, so figures are not shown.')} ({d.low_data_villages.join(', ')})</p>}
      <p className="small muted">{t('Staff, vehicles and budget are not in this app, so these are priorities, not allocations.')} {t('Numbers and advice written by the server are in English.')}</p></div>
    {d.district_actions.length > 0 && <div className="card"><h3>{t('District-wide')}</h3><ul className="list">{d.district_actions.map((x, i) => <li key={i} className="small">{x.text}</li>)}</ul></div>}
  </>);
}

function VillageDetail({ name, q, onClose }) {
  const { t } = useApp();
  const [d, err] = useView(`/district/village/${encodeURIComponent(name)}${q}`);
  const body = () => {
    if (err) return <Err e={err} />; if (!d) return <p className="muted">{t('Loading…')}</p>;
    const h = d.health || {}, m = d.mch || {}, r = d.risk || {}, o = d.outbreak, p = d.plan;
    const series = o ? pts(o.weeks, o.counts) : [];
    return (<>
      {d.low_data && <p className="alert info small">{t('Only a few people are registered here, so figures are not shown.')}</p>}
      {p && p.score !== null && <p><span className={`badge ${BAND[p.band]}`}>{t('score')} {p.score} / 100</span> <span className="small muted">#{p.rank}</span></p>}
      <div className="grid2" style={{ gap: 10 }}>
        <Kpi label={t('Registered')} value={h.registered} /><Kpi label={t('Screened')} value={h.screened} sub={h.coverage_pct === null || h.coverage_pct === undefined ? null : `${h.coverage_pct}%`} />
        <Kpi label={t('High or urgent')} value={h.high_or_urgent} sub={h.high_pct === null || h.high_pct === undefined ? null : `${h.high_pct}%`} />
        <Kpi label={t('Priority people per 100')} value={r.priority_per_100} />
        <Kpi label={t('High BP')} value={h.bp_high_pct} suffix="%" /><Kpi label={t('High sugar')} value={h.glu_high_pct} suffix="%" />
        <Kpi label={t('Active pregnancies')} value={m.active} sub={m.high_risk === null || m.high_risk === undefined ? null : `${m.high_risk} ${t('High risk').toLowerCase()}`} />
        <Kpi label={t('Children under 5')} value={m.children_u5} sub={m.imm_pct === null || m.imm_pct === undefined ? null : `${m.imm_pct}% ${t('Fully immunised').toLowerCase()}`} />
      </div>
      {series.length > 1 && <LineChart title={t('Fever cases per week')} unit="cases" series={[{ key: 'v', name: name, color: '#c0392b', points: series }]} yMin={0} />}
      {o && <p className="small">{t('Status')}: <span className={`badge ${LVL[o.status]}`}>{t(o.status)}</span> · {t('Trend')}: {t(o.trend)}{o.times_normal ? ` · ${o.times_normal}x normal` : ''}</p>}
      {p && p.components && <><b className="small">{t('What is driving the score')}</b>
        {Object.entries(p.components).map(([k, v]) => <div key={k} className="row" style={{ gap: 8, alignItems: 'center' }}><span className="small" style={{ width: 170 }}>{t(FACTOR[k])}</span><span style={{ width: 120, height: 8, background: '#e3e9e5', borderRadius: 4, overflow: 'hidden', display: 'inline-block' }}><span style={{ display: 'block', height: 8, width: `${Math.min(100, (v / p.weights[k]) * 100)}%`, background: BANDCOL.high }} /></span><span className="small muted">{v} / {p.weights[k]}</span></div>)}</>}
      {p && p.drivers.length > 0 && <ul className="list">{p.drivers.map((x) => <li key={x.factor} className="small">{x.text}</li>)}</ul>}
      {p && p.actions.length > 0 && <><b className="small">{t('Suggested actions')}</b><ul className="list">{p.actions.map((x, i) => <li key={i} className="small">{x.text}</li>)}</ul></>}
      <p className="small muted">{d.note}</p>
    </>);
  };
  return (<div className="card" role="region" aria-label={name}><div className="row between"><h3>{name}</h3><button className="btn ghost sm" onClick={onClose}>{t('Close')}</button></div>{body()}</div>);
}
