import React, { useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, Steps, useAsync } from '../ui.jsx';

const BADGE = { likely: 'b-normal', maybe: 'b-moderate', unlikely: 'b-info' };
const SHORT = { ntr: 'Vaidya Seva', pmjay: 'PM-JAY', vay_vandana: 'Vay Vandana' };
const REL = [['spouse', 'Spouse'], ['son', 'Son'], ['daughter', 'Daughter'], ['father', 'Father'], ['mother', 'Mother'], ['other', 'Other']];
const useLang = () => { const { lang, t, say } = useApp(); return { t, say, pick: (x) => (x ? (lang === 'te' ? x.te : x.en) : '') }; };

/* Family members: each person gets their own notes, and ages here feed the finder. */
export function Family({ pid, data, onData }) {
  const { t, pick } = useLang();
  const [m, setM] = useState({ name: '', relation: 'spouse', age: '', pmjay: 'unknown' });
  const a = useAsync();
  const add = (e) => { e.preventDefault(); a.run(async () => { onData(await api(`/patients/${pid}/cover/family`, { method: 'POST', body: { ...m, age: Number(m.age) } })); setM({ ...m, name: '', age: '' }); }); };
  const del = (id) => a.run(async () => { onData(await api(`/patients/${pid}/cover/family/${id}`, { method: 'DELETE' })); });
  return (
    <div className="card">
      <h3>{t('Family members')}</h3>
      <p className="small muted">{t('Add each person. Their ages help find schemes like Vay Vandana (70+).')}</p>
      <ul className="list">{data.family.map((f) => (
        <li key={f.id}>
          <b>{f.name}</b> <span className="muted small">· {t(REL.find((r) => r[0] === f.relation)[1])} · {f.age}</span>
          {data.insurance && f.notes.map((n) => <div key={n.scheme} className="small"><span className={`badge ${BADGE[n.status]}`}>{SHORT[n.scheme]}</span> <span className="muted">{pick(n.text)}</span></div>)}
          <button type="button" className="btn ghost sm" style={{ marginTop: '.3rem' }} onClick={() => del(f.id)} aria-label={`${t('Remove')} ${f.name}`}>{t('Remove')}</button>
        </li>))}</ul>
      {!data.insurance && data.family.length > 0 && <p className="small muted">{t('Tap Check in Scheme finder to see notes for each person.')}</p>}
      <form onSubmit={add}>
        <div className="grid2">
          <div className="field"><label htmlFor="fn">{t('Name')}</label><input id="fn" value={m.name} onChange={(e) => setM({ ...m, name: e.target.value })} minLength={2} maxLength={60} required /></div>
          <div className="field"><label htmlFor="fr">{t('Relation')}</label><select id="fr" value={m.relation} onChange={(e) => setM({ ...m, relation: e.target.value })}>{REL.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></div>
          <div className="field"><label htmlFor="fa">{t('Age')}</label><input id="fa" type="number" inputMode="numeric" min="0" max="120" value={m.age} onChange={(e) => setM({ ...m, age: e.target.value })} required /></div>
          <div className="field"><label htmlFor="fp">{t('On PM-JAY list?')}</label><select id="fp" value={m.pmjay} onChange={(e) => setM({ ...m, pmjay: e.target.value })}><option value="unknown">{t('Not sure')}</option><option value="yes">{t('Yes')}</option><option value="no">{t('No')}</option></select></div>
        </div>
        <Err e={a.err} /><button className="btn ghost" disabled={a.busy}>{t('Add member')}</button>
      </form>
    </div>
  );
}

/* What is covered, in plain words. */
export function Coverage({ data }) {
  const { t, pick } = useLang();
  return (
    <div className="card">
      <h3>{t('What is covered')}</h3>
      <ul className="small" style={{ margin: '0 0 .5rem 1.1rem', padding: 0 }}>{data.coverage.general.map((x, n) => <li key={n}>{pick(x)}</li>)}</ul>
      <details>
        <summary className="small">{t('Treatments usually covered when admitted')}</summary>
        <ul className="list">{data.coverage.treatments.map((x) => <li key={x.key}><b>{pick(x.name)}</b><div className="small muted">{pick(x.note)}</div></li>)}</ul>
      </details>
      <p className="small muted">{t('Packages and limits change. The hospital desk gives the final answer.')}</p>
    </div>
  );
}

/* Documents to carry: tick what you already have. */
export function Checklist({ pid, data, onData }) {
  const { t, pick } = useLang();
  const a = useAsync();
  const { items, ready, total } = data.checklist;
  const tick = (key, have) => a.run(async () => { onData(await api(`/patients/${pid}/cover/docs`, { method: 'PUT', body: { doc: key, have } })); });
  return (
    <div className="card">
      <h3>{t('Documents to carry')}</h3>
      <p className="small"><b>{ready} / {total}</b> {t('required documents ready')}</p>
      <Err e={a.err} />
      <ul className="list">{items.map((d) => (
        <li key={d.key}>
          <label><input type="checkbox" checked={d.have} disabled={a.busy} onChange={(e) => tick(d.key, e.target.checked)} /> {pick(d.label)}</label>{' '}
          <span className={`badge ${d.required ? 'b-moderate' : 'b-info'}`}>{d.required ? t('Needed') : t('If you have')}</span>
          <div className="small muted">{pick(d.why)}</div>
        </li>))}</ul>
    </div>
  );
}

/* Applications for a scheme card, tracked step by step. Self-reported. */
export function Applications({ pid, data, onData }) {
  const { t, pick } = useLang();
  const options = data.schemes.filter((s) => SHORT[s.key] && s.status !== 'unlikely');
  const [f, setF] = useState({ scheme: '', member: '' });
  const a = useAsync();
  const scheme = f.scheme || (options.find((s) => s.key === data.best) || options[0] || {}).key || '';
  const start = (e) => { e.preventDefault(); a.run(async () => { onData(await api(`/patients/${pid}/cover/applications`, { method: 'POST', body: { scheme, ...(f.member ? { member: f.member } : {}) } })); }); };
  const next = (id) => a.run(async () => { onData(await api(`/patients/${pid}/cover/applications/${id}/advance`, { method: 'POST' })); });
  return (
    <div className="card">
      <h3>{t('Scheme applications')}</h3>
      <p className="small muted">{t('Tick each step when it happens. This is your own record, not an official status.')}</p>
      {data.applications.map((x) => (
        <div key={x.id} style={{ marginBottom: '.6rem' }}>
          <b>{x.scheme_label}</b>{x.member ? <span className="muted small"> · {x.member}</span> : null}
          <Steps steps={x.steps.map((s, i) => t(s))} step={x.step} />
          {x.step < x.steps.length - 1 && <button type="button" className="btn ghost sm" disabled={a.busy} onClick={() => next(x.id)}>{t('Mark next step done')}: {t(x.steps[x.step + 1])}</button>}
        </div>))}
      {options.length > 0 ? (
        <form onSubmit={start}>
          <div className="grid2">
            <div className="field"><label htmlFor="as">{t('Scheme')}</label><select id="as" value={scheme} onChange={(e) => setF({ ...f, scheme: e.target.value })}>{options.map((s) => <option key={s.key} value={s.key}>{pick(s.name)}</option>)}</select></div>
            <div className="field"><label htmlFor="am">{t('For')}</label><select id="am" value={f.member} onChange={(e) => setF({ ...f, member: e.target.value })}><option value="">{t('Whole family')}</option>{data.family.map((m) => <option key={m.id} value={m.name}>{m.name}</option>)}</select></div>
          </div>
          <Err e={a.err} /><button className="btn" disabled={a.busy}>{t('Start tracking')}</button>
        </form>
      ) : <p className="small muted">{t('Run the Scheme finder first to see which schemes to apply for.')}</p>}
    </div>
  );
}
