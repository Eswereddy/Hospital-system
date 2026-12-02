import React, { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Badge, when } from '../ui.jsx';

const NEXT = { normal: 'Keep active, eat a balanced diet and recheck once a year.', moderate: 'Make lifestyle changes and recheck in 6 months.', high: 'Book a teleconsult within a week.', urgent: 'Call 108 or go to the nearest hospital now.' };

export default function Home({ pid, person, go }) {
  const { t } = useApp();
  const [appts, setAppts] = useState([]);
  const [recs, setRecs] = useState([]);
  const [fu, setFu] = useState(null);
  useEffect(() => { api('/appointments').then((a) => setAppts(a.filter((x) => x.patient_id === pid && ['booked', 'in_progress'].includes(x.status)))).catch(() => {}); api(`/patients/${pid}/followup`).then(setFu).catch(() => {}); api(`/patients/${pid}/records`).then((r) => setRecs(r.slice(0, 6))).catch(() => {}); }, [pid]);
  const lv = person.latest && person.latest.level;
  return (
    <>
      <div className={`card hero hero-${lv || 'none'}`}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2>{person.name}, {person.age}</h2>
          <p className="muted small">{person.village} · Health ID {person.abha} (demo)</p>
          {lv ? <p><Badge level={lv} /> <span className="small muted">checked {when(person.latest.at)}</span></p> : <p className="muted">No risk check yet.</p>}
          {fu && !fu.never && <p className="small"><span className={`badge ${fu.status === 'overdue' ? 'b-high' : 'b-info'}`}>{fu.status === 'overdue' ? `Recheck overdue by ${fu.overdueDays} day(s)` : `Next recheck: ${new Date(fu.dueAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })}`}</span> <span className="muted">{fu.reason}</span></p>}
          <p>{lv ? NEXT[lv] : 'Start with a quick check of blood pressure and sugar.'}</p>
        </div>
        <button className="btn" onClick={() => go('risk')}>{t('Check my risk')}</button>
      </div>
      <div className="quick" role="group" aria-label="Quick actions">
        {[['sos', '🚨', 'SOS', 'sos'], ['care', '👨‍⚕️', 'Teleconsult', 'care'], ['ambulance', '🚑', 'Ambulance', 'ambulance'], ['blood', '🩸', 'Blood', 'blood'], ['hospitals', '🏥', 'Hospitals', 'hospitals'], ['meds', '💊', 'Medicines', 'meds'], ['reports', '📄', 'Reports', 'reports'], ['cover', '🛡️', 'Cover', 'cover']].map(([k, ic, label, cls]) => (
          <button key={k} className={`q q-${cls}`} onClick={() => go(k)}><span className="qi" aria-hidden="true">{ic}</span><span>{t(label)}</span></button>
        ))}
      </div>
      <div className="grid">
        <div className="card"><h3>Upcoming consults</h3>
          {!appts.length ? <p className="muted small">None booked. <a href="#care" onClick={(e) => { e.preventDefault(); go('care'); }}>Book a doctor</a></p> : <ul className="list">{appts.map((a) => <li key={a.id}><b>{a.doctor_name}</b> <span className="muted small">{when(a.at)}</span></li>)}</ul>}
        </div>
        <div className="card"><h3>Recent activity</h3>
          {!recs.length ? <p className="muted small">Nothing yet.</p> : <ul className="list">{recs.map((r) => <li key={r.id}><b className="small">{r.title}</b><div className="small muted">{when(r.at)}</div></li>)}</ul>}
        </div>
      </div>
    </>
  );
}
