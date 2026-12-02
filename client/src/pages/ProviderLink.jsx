import React, { useCallback, useEffect, useState, lazy, Suspense } from 'react';
import './../styles.css';
const MapView = lazy(() => import('./MapView.jsx'));

/* Public page a provider opens from the SMS/WhatsApp message or webhook. No account: the long link is the credential. */
const LABEL = { accept: 'Accept this request', decline: 'Decline', en_route: 'We are on the way', at_pickup: 'We reached the pickup', onboard: 'Patient is on board', delivered: 'Reached the hospital' };
const getPos = () => new Promise((ok) => {
  if (!navigator.geolocation) return ok(null);
  navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), () => ok(null), { timeout: 3000, maximumAge: 30000 });
});

export default function ProviderLink({ token }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ vehicle_no: '', driver_name: '', driver_phone: '', eta_min: '' });
  const load = useCallback(async () => {
    try { const r = await fetch(`/api/ambulance/respond/${token}`); const j = await r.json(); if (!r.ok) throw new Error(j.error); setD(j); setErr(''); } catch (e) { setErr(e.message || 'Could not load'); }
  }, [token]);
  useEffect(() => { load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);

  const act = async (action) => {
    setBusy(true); setErr('');
    try {
      const pos = action === 'decline' ? null : await getPos();
      const body = { action, ...(pos || {}) };
      if (action === 'accept') for (const k of ['vehicle_no', 'driver_name', 'driver_phone']) if (f[k]) body[k] = f[k];
      if (action === 'accept' && f.eta_min) body.eta_min = Number(f.eta_min);
      const r = await fetch(`/api/ambulance/respond/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Failed'); setD(j);
    } catch (e) { setErr(e.message); await load(); } finally { setBusy(false); }
  };

  return (
    <main style={{ maxWidth: 640 }}>
      <h1 style={{ color: 'var(--brand)' }}>❤ Jeevan Kavach</h1>
      {err && <div className="alert err" role="alert">{err}</div>}
      {d && <>
        <div className={`alert ${d.you_hold_it ? 'info' : d.status === 'requested' ? 'urgent' : 'info'}`} aria-live="polite">
          <b>{d.urgency === 'emergency' ? 'EMERGENCY ambulance request' : 'Ambulance request'}{d.need !== 'any' ? ` · ${d.need.toUpperCase()} vehicle` : ''}</b>
          <p>For <b>{d.patient.first_name}</b>, age {d.patient.age}. About {d.km} km from your base (straight line). Status: <b>{d.status_text}</b>.</p>
          {d.your_offer === 'declined' && <p>You declined this one.</p>}
          {d.your_offer === 'taken' && <p>Another provider took this request. No action needed.</p>}
          {d.your_offer === 'no_answer' && d.status !== 'requested' && <p>This request has moved on.</p>}
        </div>
        <Suspense fallback={<p className="muted">Loading map…</p>}><MapView height={240} markers={[{ lat: d.pickup.lat, lng: d.pickup.lng, color: '#b91c1c', r: 11, label: 'Pickup', short: 'Pickup' }, ...(d.destination ? [{ lat: d.destination.lat, lng: d.destination.lng, color: '#15803d', r: 9, label: d.destination.name, short: 'Hospital' }] : [])]} /></Suspense>
        <p className="small">Pickup{d.pickup.village ? ` near ${d.pickup.village}` : ''} ({d.pickup.source === 'gps' ? 'from the patient\'s phone GPS' : 'approximate'}): <a href={`https://maps.google.com/?q=${d.pickup.lat},${d.pickup.lng}`} target="_blank" rel="noreferrer">open in Maps</a>{d.destination && <> · Hospital: <b>{d.destination.name}</b></>}</p>
        {d.you_hold_it && <div className="card"><p><b>You hold this request.</b></p>{d.reason && <p className="small">Reason: {d.reason}</p>}{d.contact_phone && <p>Contact: <a className="btn" href={`tel:${d.contact_phone}`}>{d.contact_phone}</a></p>}</div>}
        {d.actions.includes('accept') && (
          <div className="card"><h3>If you can go</h3>
            <div className="grid2">
              <div className="field"><label htmlFor="pv">Vehicle number</label><input id="pv" value={f.vehicle_no} onChange={(e) => setF({ ...f, vehicle_no: e.target.value })} maxLength={20} /></div>
              <div className="field"><label htmlFor="pe">Minutes to reach</label><input id="pe" type="number" min="1" max="600" value={f.eta_min} onChange={(e) => setF({ ...f, eta_min: e.target.value })} /></div>
              <div className="field"><label htmlFor="pd">Driver name</label><input id="pd" value={f.driver_name} onChange={(e) => setF({ ...f, driver_name: e.target.value })} maxLength={60} /></div>
              <div className="field"><label htmlFor="pph">Driver phone</label><input id="pph" inputMode="tel" value={f.driver_phone} onChange={(e) => setF({ ...f, driver_phone: e.target.value })} /></div>
            </div>
            <p className="small muted">Accepting shares your phone's location with the family and the health team while you are on this request.</p>
          </div>
        )}
        <p className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {d.actions.map((a) => <button key={a} className={`btn ${a === 'decline' ? 'ghost' : a === 'accept' ? 'danger' : ''}`} disabled={busy} onClick={() => act(a)}>{LABEL[a]}</button>)}
        </p>
        <p className="small muted">Please also phone 108 if the patient is critical. This page updates by itself every few seconds.</p>
      </>}
    </main>
  );
}
