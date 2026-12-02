import React, { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, useAsync, when } from '../ui.jsx';
import ConsultRoom from '../ConsultRoom.jsx';

const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);

export default function Care({ pid }) {
  const { t, say } = useApp();
  const [docs, setDocs] = useState([]); const [doc, setDoc] = useState(null);
  const [date, setDate] = useState(ymd(new Date(Date.now() + 864e5)));
  const [slots, setSlots] = useState([]); const [slot, setSlot] = useState(null); const [reason, setReason] = useState('');
  const [appts, setAppts] = useState([]); const [open, setOpen] = useState(null);
  const { busy, err, run } = useAsync();

  const loadAppts = () => api('/appointments').then((a) => setAppts(a.filter((x) => x.patient_id === pid))).catch(() => {});
  useEffect(() => { api('/doctors').then((d) => { setDocs(d); setDoc(d[0] && d[0].id); }).catch(() => {}); loadAppts(); }, [pid]);
  useEffect(() => { setSlot(null); if (doc) api(`/doctors/${doc}/slots?date=${date}`).then(setSlots).catch(() => setSlots([])); }, [doc, date]);

  const book = (e) => {
    e.preventDefault();
    run(async () => {
      try {
        const a = await api(`/patients/${pid}/appointments`, { method: 'POST', body: { doctorId: doc, at: slot, reason } });
        say('Teleconsult booked'); setReason(''); setSlot(null); loadAppts(); setOpen(a.id);
      } catch (e2) { api(`/doctors/${doc}/slots?date=${date}`).then(setSlots); throw e2; }
    });
  };
  const days = Array.from({ length: 7 }, (_, i) => ymd(new Date(Date.now() + (i + 0) * 864e5)));

  return (
    <div className="grid">
      <div>
        <form className="card" onSubmit={book}>
          <h2>{t('Teleconsult')}</h2>
          <div className="field"><label htmlFor="doc">Doctor</label>
            <select id="doc" value={doc || ''} onChange={(e) => setDoc(Number(e.target.value))}>{docs.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.specialty}{d.rating ? ` · ${d.rating}★` : ''}</option>)}</select></div>
          <div className="field"><label htmlFor="date">Date</label>
            <select id="date" value={date} onChange={(e) => setDate(e.target.value)}>{days.map((d) => <option key={d} value={d}>{new Date(d + 'T12:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</option>)}</select></div>
          <div className="slots" role="group" aria-label="Available times">{slots.map((s) => <button type="button" key={s.at} className="slot" disabled={!s.free} aria-pressed={slot === s.at} onClick={() => setSlot(s.at)}>{s.time}</button>)}</div>
          <div className="field" style={{ marginTop: '.7rem' }}><label htmlFor="rs">Reason</label><input id="rs" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="For example: high BP reading" /></div>
          <Err e={err} />
          <button className="btn" disabled={!slot || busy}>{t('Book')}</button>
        </form>
        <div className="card"><h3>My consults</h3>
          {!appts.length ? <p className="muted small">None yet.</p> : <ul className="list">{appts.map((a) => <li key={a.id} className="row between"><span><b>{a.doctor_name}</b><div className="small muted">{when(a.at)} · {a.status.replace('_', ' ')}</div></span><button className="btn ghost sm" onClick={() => setOpen(a.id)}>Open</button></li>)}</ul>}
        </div>
      </div>
      <div>{open ? <ConsultRoom id={open} onChange={loadAppts} /> : <div className="card muted">Pick a consult to chat with your doctor.</div>}</div>
    </div>
  );
}
