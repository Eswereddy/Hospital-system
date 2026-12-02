import React, { useEffect, useState, useRef } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Badge, Err, useAsync, when } from '../ui.jsx';
import { scoreRisk, reasons as mkReasons, ACTIONS } from '../../risk.js';
import { queueScreening, flush } from '../../offline.js';
import { supported, listen, speak, stopSpeaking } from '../../voice.js';
import VoiceFill from './VoiceFill.jsx';

const blank = { ht: '', wt: '', waist: '', sys: '', dia: '', glu: '', gtype: 'fasting', act: 'some', fam: 'none', tob: false, sym: {} };
const SYM = [['chest', 'Chest pain or pressure'], ['breath', 'Trouble breathing'], ['stroke', 'Face droop, arm weakness or slurred speech'], ['thirst', 'Unusual thirst or frequent urination'], ['vision', 'Blurred vision']];

export default function Risk({ pid, person, refresh }) {
  const { t, lang, say } = useApp();
  const [f, setF] = useState(() => ({ ...blank, ...(person.last_input || {}) }));
  const [res, setRes] = useState(null);
  const [hist, setHist] = useState([]);
  const [explain, setExplain] = useState(null);
  const { busy, err, run } = useAsync();
  const ex = useAsync();
  const loadHist = () => api(`/patients/${pid}/screenings`).then(setHist).catch(() => {});
  useEffect(() => { loadHist(); }, [pid]);

  const n = (v) => (v === '' || v == null ? undefined : Number(v));
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const body = { ht: n(f.ht), wt: n(f.wt), waist: n(f.waist), sys: n(f.sys), dia: n(f.dia), glu: n(f.glu), gtype: f.gtype, act: f.act, fam: f.fam, tob: !!f.tob, sym: f.sym };
      let r;
      try {
        r = await api(`/patients/${pid}/screenings`, { method: 'POST', body });
      } catch (e2) {
        if (!e2.offline) throw e2;
        // No signal: score on the phone with the same rules, keep it, and send when the network returns.
        const input = { age: person.age, sex: person.sex, ...body, sym: body.sym || {} };
        const result = scoreRisk(input);
        queueScreening(pid, body);
        r = { id: null, level: result.level, input, result, reasons: mkReasons(input, result), actions: ACTIONS[result.level], offline: true };
        say('Saved on this phone. It will sync when you are online.');
      }
      setRes(r); setExplain(null); loadHist(); refresh();
      if (r.level === 'urgent') say('Urgent result. Call 108.');
    });
  };
  const doExplain = () => ex.run(async () => setExplain(await api(`/screenings/${res.id}/explain`, { method: 'POST', body: { lang } })));
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  return (
    <div className="grid">
      <div>
        <form className="card" onSubmit={submit}>
          <h2>{t('Risk check')}</h2>
          <VoiceFill setF={setF} />
          <div className="grid2">
            <div className="field"><label htmlFor="sys">Systolic BP (top)</label><input id="sys" type="number" inputMode="numeric" value={f.sys} onChange={set('sys')} required /></div>
            <div className="field"><label htmlFor="dia">Diastolic BP (bottom)</label><input id="dia" type="number" inputMode="numeric" value={f.dia} onChange={set('dia')} required /></div>
            <div className="field"><label htmlFor="glu">{t('Blood sugar')} mg/dL</label><input id="glu" type="number" inputMode="numeric" value={f.glu} onChange={set('glu')} /></div>
            <div className="field"><label htmlFor="gt">Sugar type</label><select id="gt" value={f.gtype} onChange={set('gtype')}><option value="fasting">Fasting</option><option value="random">Random</option></select></div>
            <div className="field"><label htmlFor="ht">Height cm</label><input id="ht" type="number" value={f.ht} onChange={set('ht')} /></div>
            <div className="field"><label htmlFor="wt">Weight kg</label><input id="wt" type="number" value={f.wt} onChange={set('wt')} /></div>
            <div className="field"><label htmlFor="waist">Waist cm</label><input id="waist" type="number" value={f.waist} onChange={set('waist')} /></div>
            <div className="field"><label htmlFor="act">Physical activity</label><select id="act" value={f.act} onChange={set('act')}><option value="active">Regular exercise</option><option value="some">Some walking</option><option value="none">Mostly sitting</option></select></div>
            <div className="field"><label htmlFor="fam">Parents with diabetes</label><select id="fam" value={f.fam} onChange={set('fam')}><option value="none">None</option><option value="one">One</option><option value="both">Both</option></select></div>
          </div>
          <label><input type="checkbox" checked={!!f.tob} onChange={set('tob')} /> Uses tobacco</label>
          <fieldset style={{ border: '1px solid var(--line)', borderRadius: 10, margin: '.7rem 0' }}><legend className="small">Symptoms right now</legend>
            {SYM.map(([k, label]) => <label key={k} style={{ fontWeight: 400 }}><input type="checkbox" checked={!!f.sym[k]} onChange={(e) => setF({ ...f, sym: { ...f.sym, [k]: e.target.checked } })} /> {label}</label>)}
          </fieldset>
          <Err e={err} />
          <button className="btn" disabled={busy}>{busy ? '…' : t('Check my risk')}</button>
        </form>
        <Assistant pid={pid} />
      </div>
      <div>
        {res && (
          <div className="card" aria-live="polite">
            <div className="row between"><h2>Result</h2><Badge level={res.level} /></div>
            {res.offline && <div className="alert info">Saved on this phone. Result calculated offline with the same rules. It will upload and reach the doctor when you are online.</div>}
            {res.level === 'urgent' && <div className="alert urgent">{t('Call 108 now')}. Do not wait.</div>}
            <ul className="list">{res.reasons.map((r, i) => <li key={i}><Badge level={r.level} /> <span className="small">{r.text}</span></li>)}</ul>
            <h3 style={{ marginTop: '.8rem' }}>Next steps</h3>
            <ul>{res.actions.map((a, i) => <li key={i} className="small">{a}</li>)}</ul>
            {!res.offline && <button className="btn ghost" onClick={doExplain} disabled={ex.busy}>{ex.busy ? '…' : t('Explain in simple words')}</button>}
            <Err e={ex.err} />
            {explain && <div className="alert info"><p style={{ whiteSpace: 'pre-wrap' }}>{explain.text}</p><p className="small muted">Written by {explain.source === 'ai' ? `AI (${explain.provider})` : 'built-in rules'}. A screening aid, not a diagnosis.</p></div>}
          </div>
        )}
        <div className="card"><h3>History</h3>
          {!hist.length ? <p className="muted small">No checks yet.</p> : <ul className="list">{hist.map((s) => <li key={s.id} className="row between"><span className="small">{when(s.at)} · BP {s.input.sys}/{s.input.dia}{s.input.glu ? ` · sugar ${s.input.glu}` : ''}</span><span><Badge level={s.level} />{s.review && <span className="badge b-info" title={s.review.note}>reviewed</span>}</span></li>)}</ul>}
        </div>
      </div>
    </div>
  );
}

function Assistant({ pid }) {
  const { t, lang } = useApp();
  const [msgs, setMsgs] = useState([]); const [text, setText] = useState('');
  const { busy, err, run } = useAsync(); const end = useRef(null);
  const [aloud, setAloud] = useState(false); const [rec, setRec] = useState(null); const [vnote, setVnote] = useState('');
  const V = supported();
  useEffect(() => () => stopSpeaking(), []);
  useEffect(() => { api(`/patients/${pid}/assistant`).then(setMsgs).catch(() => {}); }, [pid]);
  useEffect(() => { end.current && end.current.scrollIntoView({ block: 'nearest' }); }, [msgs]);
  const ask = (m, spoken) => {
    setText(''); setMsgs((x) => [...x, { role: 'user', body: m }]);
    run(async () => {
      const r = await api(`/patients/${pid}/assistant`, { method: 'POST', body: { message: m, lang } });
      setMsgs((x) => [...x, { role: 'assistant', body: r.reply, source: r.source, red: r.red_flag }]);
      if (aloud || spoken) { const ok = speak(r.reply, lang); if (!ok.voice && lang === 'te') setVnote('Telugu voice is not installed on this phone. Install it in the phone\'s text-to-speech settings.'); }
    });
  };
  const send = (e) => { e.preventDefault(); const m = text.trim(); if (m) ask(m, false); };
  const mic = () => {
    if (rec) { rec.stop(); return; }
    setVnote('');
    const r = listen(lang, { onText: (tx) => { setText(tx); if (tx.trim()) { setAloud(true); ask(tx.trim(), true); } }, onEnd: () => setRec(null), onError: (m) => setVnote(m) });
    setRec(r);
  };
  return (
    <div className="card"><h3>{t('Ask a question')}</h3>
      <div className="chat" aria-live="polite">
        {!msgs.length && <p className="muted small">Ask about blood pressure, sugar, booking a doctor or your cover. I cannot diagnose.</p>}
        {msgs.map((m, i) => <div key={i} className={`msg ${m.role === 'user' ? 'me' : ''}`} style={m.red ? { border: '2px solid var(--urg)' } : null}>{m.body}{m.role === 'assistant' && <div className="small muted">{m.source === 'ai' ? 'AI' : m.source === 'safety' ? 'safety reply' : 'rules'} {V.output && <button type="button" className="btn ghost sm" onClick={() => speak(m.body, lang)} aria-label="Read this answer aloud">🔊</button>}</div>}</div>)}
        <div ref={end} />
      </div>
      <Err e={err} />
      {vnote && <div className="alert info small" role="status">{vnote}</div>}
      <form className="row" onSubmit={send}>
        {V.input && <button type="button" className={`btn ${rec ? 'danger' : 'ghost'}`} onClick={mic} aria-label={rec ? 'Stop listening' : 'Speak your question'} aria-pressed={!!rec}>{rec ? '■ Listening' : '🎤 Speak'}</button>}
        <input aria-label="Your question" style={{ flex: 1, minWidth: 120 }} value={text} onChange={(e) => setText(e.target.value)} maxLength={500} placeholder={rec ? 'Listening…' : 'Type your question'} /><button className="btn" disabled={busy}>{busy ? '…' : t('Send')}</button>
      </form>
      {V.output && <label className="small" style={{ fontWeight: 400, marginTop: '.4rem' }}><input type="checkbox" checked={aloud} onChange={(e) => { setAloud(e.target.checked); if (!e.target.checked) stopSpeaking(); }} /> Read answers aloud</label>}
      {!V.input && <p className="small muted">Voice input needs Chrome on Android or desktop.</p>}
    </div>
  );
}
