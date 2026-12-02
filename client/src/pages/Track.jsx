import React, { useEffect, useState, lazy, Suspense } from 'react';
import './../styles.css';
const MapView = lazy(() => import('./MapView.jsx'));

/* Public page opened from the SOS message. No sign-in; the long link is the credential. */
export default function Track({ token }) {
  const [d, setD] = useState(null); const [err, setErr] = useState('');
  useEffect(() => {
    let stop = false;
    const load = async () => {
      try { const r = await fetch(`/api/track/${token}`); if (!r.ok) throw new Error((await r.json()).error); const j = await r.json(); if (!stop) { setD(j); setErr(''); } } catch (e) { if (!stop) setErr(e.message || 'Could not load'); }
    };
    load(); const t = setInterval(load, 8000); return () => { stop = true; clearInterval(t); };
  }, [token]);
  const ago = d ? Math.max(0, Math.round((Date.now() - d.updated) / 1000)) : 0;
  return (
    <main style={{ maxWidth: 640 }}>
      <h1 style={{ color: 'var(--brand)' }}>❤ Jeevan Kavach</h1>
      {err && <div className="alert err" role="alert">{err}</div>}
      {d && <>
        <div className={`alert ${d.status === 'closed' ? 'info' : 'urgent'}`} aria-live="polite">
          <b>{d.name} {d.status === 'closed' ? 'has marked this emergency as finished.' : 'needs urgent help.'}</b>
          <p className="small">Position {d.source === 'gps' ? 'from the phone GPS' : 'is approximate (village)'}, updated {ago < 60 ? `${ago} s` : `${Math.round(ago / 60)} min`} ago.</p>
        </div>
        {d.ambulance && (
          <div className="alert info" aria-live="polite">
            <b>Ambulance: {d.ambulance.status_text}</b>
            {d.ambulance.provider && <p className="small">{d.ambulance.provider.name}{d.ambulance.vehicle_no ? ` · ${d.ambulance.vehicle_no}` : ''}{['accepted', 'en_route'].includes(d.ambulance.status) && d.ambulance.eta_min ? ` · about ${d.ambulance.eta_min} min away (estimate)` : ''}</p>}
            {d.ambulance.status === 'requested' && <p className="small">The nearest providers are being asked. Call 108 if you can.</p>}
            {d.ambulance.status === 'no_provider' && <p className="small"><b>No provider accepted. Please call 108.</b></p>}
            {d.ambulance.lat != null && <p className="small">Ambulance position shared {Math.max(0, Math.round((Date.now() - d.ambulance.at) / 60000))} min ago (blue dot).</p>}
          </div>
        )}
        <Suspense fallback={<p className="muted">Loading map…</p>}><MapView markers={[{ lat: d.lat, lng: d.lng, color: '#b91c1c', r: 12, label: d.name, short: d.name }, ...(d.ambulance && d.ambulance.lat != null ? [{ lat: d.ambulance.lat, lng: d.ambulance.lng, color: '#1d4ed8', r: 9, label: 'Ambulance', short: 'Ambulance' }] : [])]} fit={!!(d.ambulance && d.ambulance.lat != null)} /></Suspense>
        <p><a className="btn" href={`https://maps.google.com/?q=${d.lat},${d.lng}`} target="_blank" rel="noreferrer">Open in Google Maps</a> <a className="btn danger" href="tel:108">Call 108</a></p>
        <p className="small muted">Nearest hospital: {d.hospital}, about {d.eta_min} min. Call 108 first if you can. This link expires after 12 hours.</p>
      </>}
    </main>
  );
}
