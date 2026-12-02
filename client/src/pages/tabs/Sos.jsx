import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, useAsync, when } from '../ui.jsx';

export default function Sos({ pid, go }) {
  const { t, say } = useApp();
  const [res, setRes] = useState(null); const [contacts, setContacts] = useState([]); const [nc, setNc] = useState({ name: '', phone: '' });
  const [armed, setArmed] = useState(false);
  const sos = useAsync(), con = useAsync(); const watch = useRef(null); const lastPost = useRef(0);
  const stopWatch = () => { if (watch.current != null && navigator.geolocation) navigator.geolocation.clearWatch(watch.current); watch.current = null; };
  useEffect(() => stopWatch, []);
  useEffect(() => { api(`/patients/${pid}/contacts`).then(setContacts).catch(() => {}); }, [pid]);

  const send = () => sos.run(async () => {
    const pos = await new Promise((ok) => {
      if (!navigator.geolocation) return ok(null);
      navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), () => ok(null), { timeout: 4000, maximumAge: 60000 });
    });
    const r = await api(`/patients/${pid}/sos`, { method: 'POST', body: pos || {} });
    setRes(r); setArmed(false); say('SOS sent');
    // keep sharing the live position so family and officers can follow (every 15 s, for up to 30 minutes)
    if (pos && navigator.geolocation) {
      const until = Date.now() + 30 * 60e3; lastPost.current = Date.now();
      watch.current = navigator.geolocation.watchPosition((p) => {
        if (Date.now() > until) return stopWatch();
        if (Date.now() - lastPost.current < 15000) return;
        lastPost.current = Date.now();
        api(`/sos/${r.id}/location`, { method: 'POST', body: { lat: p.coords.latitude, lng: p.coords.longitude } }).catch(() => {});
      }, () => {}, { enableHighAccuracy: true, maximumAge: 5000 });
    }
  });
  const add = (e) => { e.preventDefault(); con.run(async () => { setContacts(await api(`/patients/${pid}/contacts`, { method: 'POST', body: nc })); setNc({ name: '', phone: '' }); }); };
  const del = (id) => api(`/patients/${pid}/contacts/${id}`, { method: 'DELETE' }).then(setContacts);

  return (
    <div className="grid">
      <div className="card" style={{ textAlign: 'center' }}>
        <h2>{t('SOS')}</h2>
        <p className="muted small">Alerts your village volunteer and the district officer, and finds the nearest hospital. For a real emergency, call 108 first.</p>
        <p><a className="btn danger" href="tel:108">{t('Call 108 now')}</a> {go && <button className="btn ghost" onClick={() => go('ambulance')}>{t('Ambulance')}</button>}</p>
        {!armed ? <button className="sosbtn" onClick={() => setArmed(true)}>SOS</button> : (
          <div className="alert urgent"><p>Send SOS now?</p><div className="row" style={{ justifyContent: 'center' }}><button className="btn danger" onClick={send} disabled={sos.busy}>{sos.busy ? 'Sending…' : t('Send SOS')}</button><button className="btn ghost" onClick={() => setArmed(false)}>Cancel</button></div></div>
        )}
        <Err e={sos.err} />
        {res && <div className="alert info" style={{ textAlign: 'left' }} aria-live="assertive">
          <b>SOS #{res.id} sent</b>
          <p>Nearest: <b>{res.hospital}</b>, {res.km} km, about {res.eta_min} min ({res.location_source === 'gps' ? 'from your GPS' : 'from your village'}).</p>
          {res.contacts.length > 0 && <p className="small">Contacts to call: {res.contacts.map((c) => `${c.name} ${c.phone}`).join(', ')}</p>}
          {res.notified && res.notified.length > 0 && <p className="small">Family messages: {res.notified.map((n, i) => <span key={i} className={`badge ${n.status === 'sent' ? 'b-normal' : 'b-moderate'}`} style={{ marginRight: 4 }}>{n.to ? `${n.to.slice(-4)} ` : ''}{n.channel}: {n.status === 'not_configured' ? 'not set up on server' : n.status}</span>)}</p>}
          <p className="small">Live link for family: <code>{res.trackUrl}</code></p>
          <p className="small muted">{res.note}</p>
          {go && <p><button className="btn danger" onClick={() => go('ambulance')}>Ask nearby ambulance providers</button></p>}
          <button className="btn ghost sm" onClick={async () => { stopWatch(); await api(`/sos/${res.id}/close`, { method: 'POST' }).catch(() => {}); setRes(null); say('SOS closed'); }}>I am safe, close SOS</button></div>}
      </div>
      <div className="card">
        <h3>Emergency contacts</h3>
        <ul className="list">{contacts.map((c) => <li key={c.id} className="row between"><span>{c.name} <span className="muted small">{c.phone}</span></span><button className="btn ghost sm" onClick={() => del(c.id)} aria-label={`Remove ${c.name}`}>Remove</button></li>)}{!contacts.length && <li className="muted small">No contacts yet.</li>}</ul>
        <form onSubmit={add}><div className="grid2"><div className="field"><label htmlFor="cn">Name</label><input id="cn" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} required /></div><div className="field"><label htmlFor="cph">Mobile</label><input id="cph" inputMode="numeric" value={nc.phone} onChange={(e) => setNc({ ...nc, phone: e.target.value })} required /></div></div><Err e={con.err} /><button className="btn ghost" disabled={con.busy}>Add contact</button></form>
      </div>
    </div>
  );
}
