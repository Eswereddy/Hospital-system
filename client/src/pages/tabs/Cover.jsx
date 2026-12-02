import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, Steps, useAsync } from '../ui.jsx';
import { Family, Coverage, Checklist, Applications } from './CoverParts.jsx';

const STATUS = { likely: ['b-normal', 'Likely eligible'], maybe: ['b-moderate', 'Check'], unlikely: ['b-info', 'Unlikely'] };
const NEEDS = [['any', 'Any treatment'], ['general', 'General medicine'], ['maternity', 'Maternity'], ['surgery', 'Surgery'], ['ortho', 'Bones and joints'], ['cardiac', 'Heart'], ['neuro', 'Brain and nerves'], ['cancer', 'Cancer'], ['dialysis', 'Dialysis'], ['diabetes', 'Diabetes and foot care']];
const SCHEME_NAME = { ntr: 'Dr. NTR Vaidya Seva', pmjay: 'PM-JAY', vay_vandana: 'Vay Vandana' };
const CLAIMABLE = ['ntr', 'pmjay', 'vay_vandana'];
const ORIGIN = { gps: 'your phone location', last_known: 'your last known location' };

export default function Cover({ pid, person }) {
  const { say, t, lang } = useApp();
  const pick = (x) => (x ? (lang === 'te' ? x.te : x.en) : '');
  const [data, setData] = useState(null);
  const [f, setF] = useState({ card: 'white', size: 4, income: '', eldest: person && person.age != null ? String(person.age) : '', pmjay: 'unknown', staff: 'none' });
  const [hq, setHq] = useState({ scheme: 'any', need: 'any' });
  const [pos, setPos] = useState(null);
  const [hosp, setHosp] = useState(null);
  const [hErr, setHErr] = useState('');
  const [c, setC] = useState({ hospital: 'Area hospital, Banaganapalle', proc: '', estimate: '', scheme: '' });
  const [warn, setWarn] = useState('');
  const [g, setG] = useState({ category: 'Delay', text: '' });
  const a1 = useAsync(), a2 = useAsync(), a3 = useAsync();
  const claimRef = useRef(null), hospRef = useRef(null);

  const apply = (d) => setData(d);
  const load = () => api(`/patients/${pid}/cover`).then((d) => {
    apply(d);
    const i = d.insurance;
    if (i) setF({ card: i.card, size: i.size, income: i.income != null ? String(i.income) : '', eldest: i.eldest_age != null ? String(i.eldest_age) : (i.has70 ? '70' : ''), pmjay: i.pmjay, staff: i.staff || 'none' });
  });
  useEffect(() => { load(); }, [pid]);

  useEffect(() => {
    let dead = false;
    const q = new URLSearchParams({ scheme: hq.scheme, need: hq.need });
    if (pos) { q.set('lat', pos.lat); q.set('lng', pos.lng); }
    api(`/patients/${pid}/cover/hospitals?${q}`).then((d) => { if (!dead) { setHosp(d); setHErr(''); } }).catch((e) => { if (!dead) setHErr(e.message); });
    return () => { dead = true; };
  }, [pid, hq.scheme, hq.need, pos]);

  if (!data) return <p className="muted">{t('Loading…')}</p>;

  const check = (e) => {
    e.preventDefault();
    a1.run(async () => {
      const body = { card: f.card, size: Number(f.size), pmjay: f.pmjay, staff: f.staff, income: f.income === '' ? null : Number(f.income), eldest_age: f.eldest === '' ? null : Number(f.eldest) };
      apply(await api(`/patients/${pid}/cover`, { method: 'PUT', body }));
    });
  };
  const locate = () => {
    if (!navigator.geolocation) return say('Location is not available on this phone');
    navigator.geolocation.getCurrentPosition((p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude }), () => say('Could not get your location'), { timeout: 6000, maximumAge: 60000 });
  };
  const findHospitals = (key) => { setHq({ ...hq, scheme: key }); if (hospRef.current && hospRef.current.scrollIntoView) hospRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const claimHere = (h) => {
    const scheme = CLAIMABLE.includes(hq.scheme) ? hq.scheme : (CLAIMABLE.includes(data.best) ? data.best : '');
    setC((x) => ({ ...x, hospital: h.name, scheme }));
    setWarn('');
    const el = claimRef.current;
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => { const p = el && el.querySelector('#cp'); if (p) p.focus(); }, 300);
  };
  const claim = (e) => {
    e.preventDefault();
    a2.run(async () => {
      const body = { hospital: c.hospital, proc: c.proc, estimate: Number(c.estimate), ...(c.scheme ? { scheme: c.scheme } : {}) };
      const r = await api(`/patients/${pid}/claims`, { method: 'POST', body });
      say('Claim started'); setWarn(r.warning || ''); setC({ ...c, proc: '', estimate: '' }); await load();
    });
  };
  const grv = (e) => { e.preventDefault(); a3.run(async () => { const r = await api(`/patients/${pid}/grievances`, { method: 'POST', body: g }); say(`Ticket ${r.ticket} raised`); setG({ ...g, text: '' }); await load(); }); };

  return (
    <div className="grid">
      <div>
        <form className="card" onSubmit={check}>
          <h2>{t('Scheme finder')}</h2>
          <p className="small muted">{t('Answer a few questions to see which health schemes your family may get.')}</p>
          <div className="grid2">
            <div className="field"><label htmlFor="rc">{t('Ration card')}</label><select id="rc" value={f.card} onChange={(e) => setF({ ...f, card: e.target.value })}><option value="white">{t('White')}</option><option value="pink">{t('Pink')}</option><option value="none">{t('None')}</option></select></div>
            <div className="field"><label htmlFor="in">{t('Family income per year (₹), optional')}</label><input id="in" type="number" inputMode="numeric" min="0" step="1000" value={f.income} onChange={(e) => setF({ ...f, income: e.target.value })} /></div>
            <div className="field"><label htmlFor="sz">{t('Family size')}</label><input id="sz" type="number" min="1" max="20" value={f.size} onChange={(e) => setF({ ...f, size: e.target.value })} /></div>
            <div className="field"><label htmlFor="ea">{t('Age of the oldest person in the family')}</label><input id="ea" type="number" inputMode="numeric" min="0" max="120" value={f.eldest} onChange={(e) => setF({ ...f, eldest: e.target.value })} /></div>
            <div className="field"><label htmlFor="pm">{t('On PM-JAY list?')}</label><select id="pm" value={f.pmjay} onChange={(e) => setF({ ...f, pmjay: e.target.value })}><option value="unknown">{t('Not sure')}</option><option value="yes">{t('Yes')}</option><option value="no">{t('No')}</option></select></div>
            <div className="field"><label htmlFor="st">{t('Government employee or pensioner cover')}</label><select id="st" value={f.staff} onChange={(e) => setF({ ...f, staff: e.target.value })}><option value="none">{t('None')}</option><option value="cghs">CGHS</option><option value="esic">ESIC</option><option value="echs_capf">ECHS / CAPF</option></select></div>
          </div>
          <Err e={a1.err} /><button className="btn" disabled={a1.busy} style={{ marginTop: '.6rem' }}>{t('Check')}</button>
        </form>

        <Family pid={pid} data={data} onData={apply} />

        {data.schemes && data.schemes.length > 0 && <div className="card"><h3>{t('Schemes for you')}</h3>
          <ul className="list">{data.schemes.map((s) => {
            const [cls, label] = s.proposed ? ['b-info', 'Proposed'] : STATUS[s.status];
            const start = s.key === data.best;
            return (
              <li key={s.key}>
                <b>{pick(s.name)}</b> <span className={`badge ${cls}`}>{t(label)}</span>{start && <span className="badge b-normal" style={{ marginLeft: '.3rem' }}>{t('Start here')}</span>}
                <div className="small">{pick(s.cover)}</div>
                <ul className="small muted" style={{ margin: '.3rem 0 0 1rem', padding: 0 }}>{s.reasons.map((x, n) => <li key={n}>{pick(x)}</li>)}</ul>
                {(s.steps.length > 0 || s.docs.length > 0) && (
                  <details open={start} style={{ marginTop: '.3rem' }}>
                    <summary className="small">{t('What to do')}</summary>
                    {s.steps.length > 0 && <ol className="small" style={{ margin: '.3rem 0 0 1.1rem', padding: 0 }}>{s.steps.map((x, n) => <li key={n}>{pick(x)}</li>)}</ol>}
                    {s.docs.length > 0 && <p className="small muted" style={{ margin: '.3rem 0 0' }}><b>{t('Documents')}:</b> {s.docs.map(pick).join(', ')}</p>}
                  </details>
                )}
                {CLAIMABLE.includes(s.key) && s.status !== 'unlikely' && <button type="button" className="btn ghost sm" style={{ marginTop: '.4rem' }} onClick={() => findHospitals(s.key)}>{t('Find hospitals')}</button>}
              </li>
            );
          })}</ul>
          <p className="small muted">{t('Indicative only. Rules change. Confirm at your village or ward secretariat, PHC or an Ayushman Mitra desk.')}</p></div>}

        <Coverage data={data} />

        <div className="card" ref={hospRef}>
          <h3>{t('Nearest network hospitals')}</h3>
          <div className="grid2">
            <div className="field"><label htmlFor="hs">{t('Scheme')}</label><select id="hs" value={hq.scheme} onChange={(e) => setHq({ ...hq, scheme: e.target.value })}><option value="any">{t('Any scheme')}</option>{CLAIMABLE.map((k) => <option key={k} value={k}>{SCHEME_NAME[k]}</option>)}</select></div>
            <div className="field"><label htmlFor="hn">{t('Treatment needed')}</label><select id="hn" value={hq.need} onChange={(e) => setHq({ ...hq, need: e.target.value })}>{NEEDS.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></div>
          </div>
          <button type="button" className="btn ghost sm" onClick={locate}>{t('Use my phone location')}</button>
          <Err e={hErr} />
          {hosp && <p className="small muted">{t('Distances from')} {ORIGIN[hosp.origin] || `${t('the centre of')} ${hosp.village}`}.</p>}
          {hosp && hosp.hospitals.length === 0 && <p className="small muted">{t('No hospital in our list takes this scheme. Ask at the Ayushman Mitra desk.')}</p>}
          <ul className="list">{(hosp ? hosp.hospitals : []).map((h) => (
            <li key={h.id}>
              <b>{h.name}</b> <span className="muted small">· {h.km} km · {h.kind}</span>
              <div className="small">{h.schemes.map((k) => <span key={k} className="badge b-info" style={{ marginRight: '.3rem' }}>{SCHEME_NAME[k] || k}</span>)}</div>
              {hq.need !== 'any' && <div className="small">{h.matches ? <span className="badge b-normal">{t('Offers this treatment')}</span> : <span className="muted">{t('May not offer this treatment')}</span>}</div>}
              <div className="small muted">{h.specialties.map((k) => t((NEEDS.find((n) => n[0] === k) || [k, k])[1])).join(' · ')}</div>
              <button type="button" className="btn sm" style={{ marginTop: '.4rem' }} onClick={() => claimHere(h)}>{t('Start claim here')}</button>
            </li>))}</ul>
          <p className="small muted">{t('Sample list for the pilot. Confirm the hospital is empanelled for your scheme before you go.')}</p>
        </div>
      </div>

      <div>
        <Checklist pid={pid} data={data} onData={apply} />
        <Applications pid={pid} data={data} onData={apply} />
        <form className="card" onSubmit={claim} ref={claimRef}>
          <h2>{t('Start a cashless claim')}</h2>
          <div className="field"><label htmlFor="ch">{t('Hospital')}</label><input id="ch" value={c.hospital} onChange={(e) => setC({ ...c, hospital: e.target.value })} required /></div>
          <div className="field"><label htmlFor="cs">{t('Scheme')}</label><select id="cs" value={c.scheme} onChange={(e) => setC({ ...c, scheme: e.target.value })}><option value="">{t('Not sure')}</option>{CLAIMABLE.map((k) => <option key={k} value={k}>{SCHEME_NAME[k]}</option>)}<option value="other">{t('Other')}</option></select></div>
          <div className="field"><label htmlFor="cp">{t('Procedure')}</label><input id="cp" value={c.proc} onChange={(e) => setC({ ...c, proc: e.target.value })} required /></div>
          <div className="field"><label htmlFor="ce">{t('Estimate (₹)')}</label><input id="ce" type="number" min="100" value={c.estimate} onChange={(e) => setC({ ...c, estimate: e.target.value })} required /></div>
          <Err e={a2.err} />
          {warn && <div className="alert info" role="status">{warn}</div>}
          <button className="btn" disabled={a2.busy}>{t('Request pre-authorisation')}</button>
        </form>
        {data.claims.map((x) => <div key={x.id} className="card"><b>{x.proc}</b> <span className="muted small">at {x.hospital} · ₹{x.estimate.toLocaleString('en-IN')}{x.scheme_label ? ` · ${x.scheme_label}` : ''}</span><Steps steps={x.steps} step={x.step} />{x.preauth_hours != null && <p className="small muted">Pre-authorisation took {x.preauth_hours} h</p>}</div>)}
        <form className="card" onSubmit={grv}>
          <h3>{t('Raise a grievance')}</h3>
          <div className="field"><select aria-label="Category" value={g.category} onChange={(e) => setG({ ...g, category: e.target.value })}><option>Refused cashless</option><option>Wrong charges</option><option>Delay</option><option>Other</option></select></div>
          <div className="field"><textarea aria-label="Describe the problem" value={g.text} onChange={(e) => setG({ ...g, text: e.target.value })} minLength={5} maxLength={500} required /></div>
          <Err e={a3.err} /><button className="btn ghost" disabled={a3.busy}>{t('Submit')}</button>
          <ul className="list">{data.grievances.map((x) => <li key={x.id}><b className="small">{x.ticket}</b> <span className="badge b-info">{x.status}</span><div className="small muted">{x.category}</div></li>)}</ul>
        </form>
      </div>
    </div>
  );
}
