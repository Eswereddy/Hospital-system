import React, { useCallback, useEffect, useState, lazy, Suspense } from 'react';
import { api, on } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, Steps, useAsync, when } from '../ui.jsx';
const MapView = lazy(() => import('../MapView.jsx'));

const FLOW = ['requested', 'accepted', 'en_route', 'at_pickup', 'onboard', 'delivered'];
const FLOW_LABEL = ['Asking providers', 'Accepted', 'On the way', 'Arrived', 'To hospital', 'Reached'];
const OFFER_TEXT = { sent: 'asked', accepted: 'accepted', declined: 'said no', taken: 'not needed', no_answer: 'no answer' };
const OFFER_CLS = { sent: 'b-moderate', accepted: 'b-normal', declined: 'b-high', taken: 'b-info', no_answer: 'b-high' };
const VEHICLE = { basic: 'Basic', als: 'Advanced (ALS)', neonatal: 'Newborn' };
const FINAL_BAD = ['cancelled', 'no_provider', 'expired'];

const getPos = () => new Promise((ok) => {
  if (!navigator.geolocation) return ok(null);
  navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), () => ok(null), { timeout: 4000, maximumAge: 60000 });
});
const mins = (ms) => Math.max(0, Math.round(ms / 60000));

export default function Ambulance({ pid, go }) {
  const { t, say } = useApp();
  const [cur, setCur] = useState(null); const [loaded, setLoaded] = useState(false);
  const [providers, setProviders] = useState(null); const [hospitals, setHospitals] = useState([]); const [meta, setMeta] = useState(null);
  const [links, setLinks] = useState([]);
  const [f, setF] = useState({ urgency: 'emergency', need: 'any', reason: '', dest: '', phone: '', useGps: true });
  const ask = useAsync(), cancel = useAsync();

  const load = useCallback(() => api(`/patients/${pid}/transport`).then((r) => { setCur(r.current); setLoaded(true); }).catch(() => setLoaded(true)), [pid]);
  useEffect(() => { load(); api('/transport/meta').then(setMeta).catch(() => {}); api('/hospitals').then((r) => setHospitals(r.hospitals || [])).catch(() => {}); }, [load]);
  useEffect(() => { const off = on('notification', load); const timer = setInterval(load, 8000); return () => { off(); clearInterval(timer); }; }, [load]);
  const open = cur && cur.open;
  useEffect(() => { if (!open) api('/transport/providers').then(setProviders).catch(() => {}); }, [open]);

  const send = (e) => {
    e.preventDefault();
    ask.run(async () => {
      const pos = f.useGps ? await getPos() : null;
      const body = { urgency: f.urgency, need: f.need, reason: f.reason, ...(f.dest ? { dest_hospital_id: Number(f.dest) } : {}), ...(f.phone ? { contact_phone: f.phone } : {}), ...(pos || {}) };
      const r = await api(`/patients/${pid}/transport`, { method: 'POST', body });
      setCur(r.request); setLinks(r.demoLinks || []); setF({ ...f, reason: '' }); say(r.request.status === 'no_provider' ? 'No provider could be asked. Call 108.' : 'Ambulance requested');
    });
  };
  const doCancel = () => cancel.run(async () => { setCur(await api(`/transport/${cur.id}/cancel`, { method: 'POST', body: {} })); setLinks([]); say('Request cancelled'); });

  const step = cur ? FLOW.indexOf(cur.status) : -1;
  const markers = cur ? [
    { lat: cur.pickup.lat, lng: cur.pickup.lng, color: '#b91c1c', r: 11, label: 'Pickup', short: 'Pickup' },
    ...(cur.destination ? [{ lat: cur.destination.lat, lng: cur.destination.lng, color: '#15803d', r: 9, label: cur.destination.name, short: 'Hospital' }] : []),
    ...(cur.ambulance ? [{ lat: cur.ambulance.lat, lng: cur.ambulance.lng, color: '#1d4ed8', r: 9, label: 'Ambulance (last position shared)', short: 'Ambulance' }] : [])
  ] : [];
  const track = cur && cur.track_token ? `${location.origin}/track/${cur.track_token}` : '';

  return (
    <div className="grid">
      <div className="card">
        <h2>{t('Ambulance')}</h2>
        <p className="muted small">{(meta && meta.note) || 'Asks the ambulance providers listed here. For a real emergency call 108 first.'}</p>
        <p><a className="btn danger" href="tel:108">{t('Call 108 now')}</a></p>
      </div>

      {loaded && cur && (open || cur.status === 'no_provider' || (Date.now() - (cur.closed_at || cur.updated_at)) < 30 * 60e3) && (
        <div className="card" aria-live="polite">
          <div className="row between"><h3>{cur.urgency === 'emergency' ? 'Emergency request' : 'Urgent request'} #{cur.id}</h3><span className={`badge ${FINAL_BAD.includes(cur.status) ? 'b-urgent' : cur.status === 'delivered' ? 'b-normal' : 'b-moderate'}`}>{cur.status_text}</span></div>
          {!FINAL_BAD.includes(cur.status) && <Steps steps={FLOW_LABEL} step={step} />}
          {cur.status === 'no_provider' && <div className="alert urgent"><b>No provider accepted.</b> Call <a href="tel:108">108</a> now. You can also phone a provider below.</div>}
          {cur.status === 'requested' && <p>Asking the nearest providers (round {cur.round} of {cur.rounds_max}). The first to accept gets it.{cur.next_round_at ? ` If nobody answers, the next ones are asked in about ${Math.max(1, mins(cur.next_round_at - Date.now()))} min.` : ''}</p>}
          {cur.provider && !FINAL_BAD.includes(cur.status) && (
            <div className="alert info">
              <p><b>{cur.provider.name}</b> ({VEHICLE[cur.provider.vehicle]}){cur.vehicle_no ? ` · ${cur.vehicle_no}` : ''}{cur.provider.listing === 'sample' ? ' · sample listing' : ''}</p>
              {cur.status === 'accepted' || cur.status === 'en_route' ? <p>About <b>{cur.ambulance ? cur.ambulance.eta_min : cur.eta_min} min</b> away (estimate, not live traffic).</p> : null}
              {cur.driver_name && <p className="small">Driver: {cur.driver_name} {cur.driver_phone && <a href={`tel:${cur.driver_phone}`}>{cur.driver_phone}</a>}</p>}
              {cur.provider.phone && <p className="small"><a className="btn ghost sm" href={`tel:${cur.provider.phone}`}>Call the provider</a></p>}
              {cur.confirmed_by === 'phone' && <p className="small"><span className="badge b-moderate">Reported by phone</span> A staff member recorded this call. The provider's own system has not confirmed it.</p>}
            </div>
          )}
          {cur.destination && <p className="small">To: <b>{cur.destination.name}</b>{cur.destination.phone && <> · <a href={`tel:${cur.destination.phone}`}>{cur.destination.phone}</a></>}{cur.referral_id ? ' · the hospital has been sent a referral' : ''}</p>}
          <Suspense fallback={<p className="muted">Loading map…</p>}><MapView markers={markers} height={260} /></Suspense>
          <p className="small muted">Pickup position is {cur.pickup.source === 'gps' ? 'from your phone GPS' : cur.pickup.source === 'last_known' ? 'your last known position' : 'approximate (village centre)'}.</p>

          {cur.offers.length > 0 && (
            <details open={cur.status === 'requested' || cur.status === 'no_provider'}><summary>Providers asked ({cur.offers.length})</summary>
              <ul className="list">{cur.offers.map((o) => {
                const reached = o.channels.some((c) => c.status === 'sent');
                return (<li key={o.provider_id} className="row between"><span>{o.name} <span className="small muted">{o.km} km · round {o.round}</span>
                  {!reached && o.status === 'sent' && o.phone && <span className="small"> · message not sent, <a href={`tel:${o.phone}`}>phone {o.phone}</a></span>}</span>
                  <span className={`badge ${OFFER_CLS[o.status]}`}>{OFFER_TEXT[o.status]}</span></li>);
              })}</ul>
            </details>
          )}
          {links.length > 0 && cur.status === 'requested' && (
            <div className="alert info"><b>Demo mode.</b> Messaging is not set up on this server, so these are the links the providers would have received. Open one to answer as that provider.
              <ul className="list">{links.map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noreferrer">{l.provider}</a></li>)}</ul></div>
          )}
          {open && track && <p className="small">Live link for family: <code>{track}</code></p>}
          <details><summary>History</summary><ul className="list">{cur.history.map((h, i) => <li key={i} className="small">{when(h.at)} · {h.status}{h.via === 'phone' ? ' (by phone)' : ''} · {h.by}{h.note ? ` · ${h.note}` : ''}</li>)}</ul></details>
          <Err e={cancel.err} />
          {open && cur.status !== 'onboard' && <button className="btn ghost" onClick={doCancel} disabled={cancel.busy}>{cancel.busy ? 'Cancelling…' : 'Cancel the request'}</button>}
        </div>
      )}

      {loaded && !open && (
        <form className="card" onSubmit={send}>
          <h3>Ask for an ambulance</h3>
          <div className="grid2">
            <div className="field"><label htmlFor="au">How urgent</label><select id="au" value={f.urgency} onChange={(e) => setF({ ...f, urgency: e.target.value })}><option value="emergency">Emergency (heart, stroke, accident, breathing, labour)</option><option value="urgent">Urgent (hospital transfer, needs to go soon)</option></select></div>
            <div className="field"><label htmlFor="an">Vehicle</label><select id="an" value={f.need} onChange={(e) => setF({ ...f, need: e.target.value })}><option value="any">Nearest available</option><option value="als">Advanced life support</option><option value="neonatal">Newborn</option></select></div>
          </div>
          <div className="field"><label htmlFor="ar">What happened (short)</label><textarea id="ar" rows={2} maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={3} placeholder="Chest pain and sweating for 20 minutes" /></div>
          <div className="grid2">
            <div className="field"><label htmlFor="ad">Take to</label><select id="ad" value={f.dest} onChange={(e) => setF({ ...f, dest: e.target.value })}><option value="">Nearest emergency hospital (automatic)</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></div>
            <div className="field"><label htmlFor="ap">Phone for the driver (optional)</label><input id="ap" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="Defaults to this person's number" /></div>
          </div>
          <label className="small"><input type="checkbox" checked={f.useGps} onChange={(e) => setF({ ...f, useGps: e.target.checked })} /> Use this phone's location as the pickup point (otherwise the village centre)</label>
          <Err e={ask.err} />
          <p><button className="btn danger" disabled={ask.busy}>{ask.busy ? 'Asking providers…' : 'Request ambulance'}</button> {go && <button type="button" className="btn ghost" onClick={() => go('sos')}>Go to SOS</button>}</p>
          <p className="small muted">The nearest providers are asked at the same time. The first to accept gets it. Emergency contacts are messaged if messaging is set up. This is not the 108 service.</p>
        </form>
      )}

      {!open && providers && (
        <div className="card"><h3>Providers near you</h3>
          <ul className="list">{providers.providers.slice(0, 8).map((p) => (
            <li key={p.id} className="row between"><span><b>{p.name}</b> <span className="small muted">{VEHICLE[p.vehicle]} · {p.km} km · about {p.eta_min} min{p.open_24x7 ? ' · 24x7' : ''}</span>
              {p.listing === 'sample' && <span className="badge b-info" style={{ marginLeft: 6 }}>sample</span>}
              {p.availability === 'unavailable' && <span className="badge b-high" style={{ marginLeft: 6 }}>said unavailable</span>}</span>
              {p.phone ? <a className="btn ghost sm" href={`tel:${p.phone}`}>Call</a> : <span className="small muted">no phone</span>}</li>))}</ul>
          <p className="small muted">{providers.note}</p>
        </div>
      )}
    </div>
  );
}
