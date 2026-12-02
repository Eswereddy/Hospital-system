import React, { useEffect, useRef, useState, useCallback } from 'react';
import { api, on, download } from '../api.js';
import { useApp } from '../App.jsx';
import { Err, useAsync, when } from './ui.jsx';
import Timeline from './Timeline.jsx';

/* Real chat between patient side and doctor. New messages arrive over SSE; a slow poll covers a dropped connection. */
const FREQ = [['1-0-0', 'Morning'], ['0-0-1', 'Night'], ['1-0-1', 'Morning and night'], ['1-1-1', 'Three times a day']];
const TO = [['phc', 'PHC'], ['chc', 'CHC'], ['district', 'District hospital'], ['specialist', 'Specialist']];
const URG = [['routine', 'Routine (2 weeks)'], ['soon', 'Soon (2 to 3 days)'], ['urgent', 'Urgent (same day)']];
const blankMed = () => ({ name: '', dose: '', frequency: '1-0-1', days: 30, instructions: '' });
const blankRef = () => ({ to: 'phc', facility: '', specialty: '', urgency: 'routine', reason: '' });

export default function ConsultRoom({ id, onChange }) {
  const { user, say } = useApp();
  const [hist, setHist] = useState(false);
  const [a, setA] = useState(null); const [msgs, setMsgs] = useState([]); const [text, setText] = useState('');
  const [note, setNote] = useState({ impression: '', advice: '', followUpDays: 14 }); const [meds, setMeds] = useState([]); const [ref, setRef] = useState(null); const [draftSrc, setDraftSrc] = useState('');
  const { busy, err, run } = useAsync(); const end = useRef(null); const last = useRef(0);
  const isDoc = user.role === 'doctor';

  const loadA = useCallback(() => api(`/appointments/${id}`).then(setA), [id]);
  const pull = useCallback(async () => {
    const m = await api(`/appointments/${id}/messages?after=${last.current}`);
    if (m.length) { last.current = m[m.length - 1].id; setMsgs((x) => { const seen = new Set(x.map((y) => y.id)); return [...x, ...m.filter((y) => !seen.has(y.id))]; }); }
  }, [id]);
  useEffect(() => { last.current = 0; setMsgs([]); loadA().catch(() => {}); pull().catch(() => {}); }, [id, loadA, pull]);
  useEffect(() => on('message', (m) => { if (m.appointment_id === id) pull().catch(() => {}); }), [id, pull]);
  useEffect(() => { const t = setInterval(() => pull().catch(() => {}), 8000); return () => clearInterval(t); }, [pull]);
  useEffect(() => { end.current && end.current.scrollIntoView({ block: 'nearest' }); }, [msgs]);

  if (!a) return <div className="card muted">Loading…</div>;
  const closed = ['completed', 'cancelled'].includes(a.status);
  const send = (e) => { e.preventDefault(); const b = text.trim(); if (!b) return; setText(''); run(async () => { await api(`/appointments/${id}/messages`, { method: 'POST', body: { body: b } }); await pull(); }); };
  const start = () => run(async () => { setA(await api(`/appointments/${id}/start`, { method: 'POST' })); onChange && onChange(); });
  const draft = () => run(async () => { const d = await api(`/appointments/${id}/ai-draft`, { method: 'POST' }); setNote({ impression: d.impression, advice: d.advice, followUpDays: d.followUpDays }); setDraftSrc(d.source === 'ai' ? `AI draft (${d.provider}). Edit before saving.` : 'Rules draft. Edit before saving.'); });
  const save = (e) => {
    e.preventDefault();
    const medicines = meds.filter((m) => m.name.trim()).map((m) => ({ ...m, days: Number(m.days) || undefined }));
    run(async () => { setA(await api(`/appointments/${id}/notes`, { method: 'POST', body: { ...note, medicines, ...(ref ? { referral: ref } : {}) } })); say(medicines.length || ref ? 'Prescription saved' : 'Note saved'); onChange && onChange(); });
  };
  const getPdf = () => run(async () => { await download(`/appointments/${id}/prescription.pdf`); });
  const remind = () => run(async () => { const r = await api(`/appointments/${id}/prescription/reminders`, { method: 'POST' }); say(r.added.length ? `Reminders set for ${r.added.join(', ')}` : 'Already in your medicines'); });
  const setMed = (i, k, v) => setMeds(meds.map((m, j) => (j === i ? { ...m, [k]: v } : m)));
  const rate = (r) => run(async () => { await api(`/appointments/${id}/rating`, { method: 'POST', body: { rating: r } }); say('Thanks for rating'); loadA(); onChange && onChange(); });

  return (
    <div className="card">
      <div className="row between"><h2>{isDoc ? a.patient_name : a.doctor_name}</h2><span className="badge b-info">{a.status.replace('_', ' ')}</span></div>
      <p className="small muted">{when(a.at)}{a.reason ? ` · ${a.reason}` : ''}</p>
      {a.room && !closed && <p><a className="btn ghost sm" href={`https://meet.jit.si/${a.room}`} target="_blank" rel="noreferrer">Join video (Jitsi)</a> <span className="small muted">Opens a private video room.</span></p>}
      {isDoc && <p><button className="btn ghost sm" onClick={() => setHist(!hist)} aria-expanded={hist}>{hist ? 'Hide patient history' : 'Show patient history and trends'}</button></p>}
      {isDoc && hist && <div style={{ margin: '.5rem 0' }}><Timeline pid={a.patient_id} doctor /></div>}
      {isDoc && ['booked'].includes(a.status) && <button className="btn sm" onClick={start} disabled={busy}>Start consult</button>}
      <div className="chat" aria-live="polite">
        {!msgs.length && <p className="muted small">No messages yet.</p>}
        {msgs.map((m) => <div key={m.id} className={`msg ${m.sender_role === user.role ? 'me' : ''}`}>{m.body}<div className="small" style={{ opacity: .7 }}>{m.sender_name}, {when(m.at)}</div></div>)}
        <div ref={end} />
      </div>
      <Err e={err} />
      {!closed && <form className="row" onSubmit={send}><input aria-label="Message" style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder="Type a message" /><button className="btn" disabled={busy}>Send</button></form>}

      {a.notes && (
        <div className="alert info"><b>Consult note</b><p>{a.notes.impression}</p><p><b>Advice:</b> {a.notes.advice}</p>
          {a.notes.medicines && a.notes.medicines.length ? <><p><b>Medicines</b></p><ul className="list">{a.notes.medicines.map((m, i) => <li key={i}><b>{m.name}</b> {m.dose} <span className="small muted">{[m.frequency, m.days ? `${m.days} days` : '', m.instructions].filter(Boolean).join(' · ')}</span></li>)}</ul></> : null}
          {a.notes.followUpDays ? <p className="small">Follow up in {a.notes.followUpDays} days.</p> : null}
          {a.notes.referral && <div className="alert err" style={{ marginTop: '.5rem' }}><b>Referral: {TO.find((x) => x[0] === a.notes.referral.to)[1]}{a.notes.referral.facility ? `, ${a.notes.referral.facility}` : ''}{a.notes.referral.specialty ? ` (${a.notes.referral.specialty})` : ''}</b><p className="small">{URG.find((x) => x[0] === a.notes.referral.urgency)[1]}. {a.notes.referral.reason}</p></div>}
          <p className="small muted">{a.notes.by}</p>
          <div className="row"><button className="btn sm" onClick={getPdf} disabled={busy}>Download PDF{a.notes.referral ? ' (prescription + referral)' : ''}</button>{!isDoc && a.notes.medicines && a.notes.medicines.length ? <button className="btn ghost sm" onClick={remind} disabled={busy}>Set medicine reminders</button> : null}</div>
        </div>)}
      {isDoc && !closed && (
        <form onSubmit={save} style={{ marginTop: '.8rem' }}>
          <div className="row between"><h3>Consult note</h3><button type="button" className="btn ghost sm" onClick={draft} disabled={busy}>Draft with AI</button></div>
          {draftSrc && <p className="small muted">{draftSrc}</p>}
          <div className="field"><label htmlFor="imp">Impression</label><textarea id="imp" value={note.impression} onChange={(e) => setNote({ ...note, impression: e.target.value })} required minLength={3} /></div>
          <div className="field"><label htmlFor="adv">Advice</label><textarea id="adv" value={note.advice} onChange={(e) => setNote({ ...note, advice: e.target.value })} required minLength={3} /></div>
          <div className="field"><label htmlFor="fu">Follow up in days</label><input id="fu" type="number" min="0" max="365" value={note.followUpDays} onChange={(e) => setNote({ ...note, followUpDays: e.target.value })} /></div>
          <h3 style={{ marginTop: '.8rem' }}>Medicines <span className="small muted">(optional)</span></h3>
          {meds.map((m, i) => (
            <fieldset key={i} className="card" style={{ margin: '.4rem 0' }}>
              <legend className="small">Medicine {i + 1}</legend>
              <div className="grid2">
                <div className="field"><label htmlFor={`rn${i}`}>Name</label><input id={`rn${i}`} value={m.name} onChange={(e) => setMed(i, 'name', e.target.value)} minLength={2} maxLength={60} /></div>
                <div className="field"><label htmlFor={`rd${i}`}>Strength</label><input id={`rd${i}`} value={m.dose} onChange={(e) => setMed(i, 'dose', e.target.value)} placeholder="5 mg" maxLength={40} /></div>
                <div className="field"><label htmlFor={`rf${i}`}>How often</label><select id={`rf${i}`} value={m.frequency} onChange={(e) => setMed(i, 'frequency', e.target.value)}>{FREQ.map(([v, l]) => <option key={v} value={v}>{l} ({v})</option>)}</select></div>
                <div className="field"><label htmlFor={`rx${i}`}>For how many days</label><input id={`rx${i}`} type="number" min="1" max="365" value={m.days} onChange={(e) => setMed(i, 'days', e.target.value)} /></div>
              </div>
              <div className="field"><label htmlFor={`ri${i}`}>Instructions</label><input id={`ri${i}`} value={m.instructions} onChange={(e) => setMed(i, 'instructions', e.target.value)} placeholder="After food" maxLength={100} /></div>
              <button type="button" className="btn ghost sm" onClick={() => setMeds(meds.filter((_, j) => j !== i))}>Remove medicine {i + 1}</button>
            </fieldset>))}
          {meds.length < 12 && <p><button type="button" className="btn ghost sm" onClick={() => setMeds([...meds, blankMed()])}>Add medicine</button></p>}

          <h3 style={{ marginTop: '.8rem' }}>Referral <span className="small muted">(optional)</span></h3>
          {!ref ? <p><button type="button" className="btn ghost sm" onClick={() => setRef(blankRef())}>Refer to PHC or specialist</button></p> : (
            <fieldset className="card" style={{ margin: '.4rem 0' }}>
              <legend className="small">Referral</legend>
              <div className="grid2">
                <div className="field"><label htmlFor="rto">Refer to</label><select id="rto" value={ref.to} onChange={(e) => setRef({ ...ref, to: e.target.value })}>{TO.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                <div className="field"><label htmlFor="rur">Urgency</label><select id="rur" value={ref.urgency} onChange={(e) => setRef({ ...ref, urgency: e.target.value })}>{URG.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                <div className="field"><label htmlFor="rfa">Facility name</label><input id="rfa" value={ref.facility} onChange={(e) => setRef({ ...ref, facility: e.target.value })} maxLength={80} placeholder="PHC Banaganapalle" /></div>
                <div className="field"><label htmlFor="rsp">Specialty</label><input id="rsp" value={ref.specialty} onChange={(e) => setRef({ ...ref, specialty: e.target.value })} maxLength={60} placeholder="Cardiology" /></div>
              </div>
              <div className="field"><label htmlFor="rre">Reason</label><textarea id="rre" value={ref.reason} onChange={(e) => setRef({ ...ref, reason: e.target.value })} required minLength={3} maxLength={300} /></div>
              <button type="button" className="btn ghost sm" onClick={() => setRef(null)}>Remove referral</button>
            </fieldset>)}
          <button className="btn" disabled={busy}>Save note and close</button>
        </form>
      )}
      {!isDoc && a.status === 'completed' && !a.rating && <div className="row"><span className="small">Rate this consult:</span>{[1, 2, 3, 4, 5].map((r) => <button key={r} className="btn ghost sm" onClick={() => rate(r)}>{r}★</button>)}</div>}
      {!isDoc && a.rating ? <p className="small muted">You rated this {a.rating}★</p> : null}
    </div>
  );
}
