import React, { useCallback, useEffect, useState } from 'react';
import { api, on } from '../api.js';
import { useApp } from '../App.jsx';
import { Err, Tabs, useAsync, when } from './ui.jsx';

const CLS = { requested: 'b-moderate', accepted: 'b-normal', en_route: 'b-normal', at_pickup: 'b-normal', onboard: 'b-normal', delivered: 'b-info', cancelled: 'b-info', no_provider: 'b-urgent', expired: 'b-info' };
const ACT = [['accept', 'Accepted'], ['en_route', 'On the way'], ['at_pickup', 'Arrived at pickup'], ['onboard', 'Patient on board'], ['delivered', 'Reached hospital'], ['decline', 'Said no / cannot come']];
const VEHICLE = { basic: 'Basic', als: 'ALS', neonatal: 'Newborn' };

export default function AmbulanceDesk() {
  const { user } = useApp();
  const [sub, setSub] = useState('requests');
  return (
    <div className="grid">
      {user.role === 'admin' && <Tabs tabs={[['requests', 'Requests'], ['providers', 'Providers']]} value={sub} onChange={setSub} />}
      {sub === 'requests' ? <Requests /> : <Providers />}
    </div>
  );
}

function Requests() {
  const { say } = useApp();
  const [rows, setRows] = useState(null); const [provs, setProvs] = useState([]);
  const load = useCallback(() => api('/transport').then(setRows).catch(() => setRows([])), []);
  useEffect(() => { load(); api('/transport/providers').then((r) => setProvs(r.providers)).catch(() => {}); const a = on('sos', load), b = on('notification', load), timer = setInterval(load, 10000); return () => { a(); b(); clearInterval(timer); }; }, [load]);
  if (!rows) return <p className="muted">Loading…</p>;
  const open = rows.filter((r) => r.open), past = rows.filter((r) => !r.open);
  return (
    <>
      <div className="card"><h2>Ambulance requests</h2>
        <p className="small muted">Asks the providers on the Providers list. Not connected to 108. A phone answer you record here is labelled "by phone" and is not confirmed by the provider's own system.</p>
        {!open.length && <p className="muted">No open requests.</p>}
      </div>
      {open.map((r) => <Req key={r.id} r={r} provs={provs} reload={load} say={say} />)}
      {past.length > 0 && <div className="card"><h3>Earlier</h3><div className="scroll"><table><thead><tr><th>When</th><th>Person</th><th>Urgency</th><th>Provider</th><th>Result</th></tr></thead><tbody>
        {past.map((r) => <tr key={r.id}><td>{when(r.created_at)}</td><td>{r.person.name}, {r.person.village}</td><td>{r.urgency}</td><td>{r.provider ? r.provider.name : '—'}</td><td><span className={`badge ${CLS[r.status]}`}>{r.status_text}</span></td></tr>)}</tbody></table></div></div>}
    </>
  );
}

function Req({ r, provs, reload, say }) {
  const [form, setForm] = useState(false); const [f, setF] = useState({ provider_id: '', action: 'accept', vehicle_no: '', eta_min: '', note: '' });
  const rec = useAsync(), more = useAsync(), can = useAsync();
  const phoneUpdate = (e) => { e.preventDefault(); rec.run(async () => { await api(`/transport/${r.id}/phone-update`, { method: 'POST', body: { provider_id: Number(f.provider_id), action: f.action, ...(f.vehicle_no ? { vehicle_no: f.vehicle_no } : {}), ...(f.eta_min ? { eta_min: Number(f.eta_min) } : {}), ...(f.note ? { note: f.note } : {}) } }); say('Recorded as a phone answer'); setForm(false); reload(); }); };
  const askMore = () => more.run(async () => { const o = await api(`/transport/${r.id}/more-providers`, { method: 'POST', body: {} }); say(o.gaveUp ? 'No more providers to ask. Call 108.' : `Asked ${o.contacted} more`); reload(); });
  const cancel = () => can.run(async () => { await api(`/transport/${r.id}/cancel`, { method: 'POST', body: {} }); say('Cancelled'); reload(); });
  const choices = [...r.offers.map((o) => ({ id: o.provider_id, name: o.name })), ...provs.filter((p) => !r.offers.some((o) => o.provider_id === p.id)).map((p) => ({ id: p.id, name: `${p.name} (not asked)` }))];
  return (
    <div className="card">
      <div className="row between"><h3>{r.urgency === 'emergency' ? 'EMERGENCY' : 'Urgent'}: {r.person.name}, {r.person.age}{r.person.sex} · {r.person.village}</h3><span className={`badge ${CLS[r.status]}`}>{r.status_text}</span></div>
      <p className="small">{when(r.created_at)} · by {r.by}{r.contact_phone && <> · <a href={`tel:${r.contact_phone}`}>{r.contact_phone}</a></>} · {r.reason}</p>
      <p className="small">To {r.destination ? r.destination.name : '—'}{r.destination && r.destination.phone && <> · <a href={`tel:${r.destination.phone}`}>{r.destination.phone}</a></>} · pickup {r.pickup.source === 'gps' ? 'GPS' : r.pickup.source === 'last_known' ? 'last known' : 'village centre'} · <a href={`https://maps.google.com/?q=${r.pickup.lat},${r.pickup.lng}`} target="_blank" rel="noreferrer">map</a></p>
      {r.provider && <div className="alert info"><b>{r.provider.name}</b> {r.vehicle_no || ''} {r.driver_name || ''} {r.driver_phone && <a href={`tel:${r.driver_phone}`}>{r.driver_phone}</a>} · ETA {r.ambulance ? r.ambulance.eta_min : r.eta_min} min (estimate) {r.confirmed_by === 'phone' ? <span className="badge b-moderate">by phone</span> : <span className="badge b-normal">provider confirmed</span>}</div>}
      <ul className="list">{r.offers.map((o) => {
        const reached = o.channels.some((c) => c.status === 'sent');
        return <li key={o.provider_id} className="row between small"><span>{o.name} · {VEHICLE[o.vehicle]} · {o.km} km · round {o.round}{!reached && o.status === 'sent' && (o.phone ? <> · message not sent, <b>phone <a href={`tel:${o.phone}`}>{o.phone}</a></b></> : ' · no phone on file')}</span><span className="badge b-info">{o.status === 'sent' ? 'waiting' : o.status.replace('_', ' ')}</span></li>;
      })}</ul>
      <Err e={rec.err || more.err || can.err} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {r.status === 'requested' && <button className="btn sm" onClick={askMore} disabled={more.busy}>Ask the next providers now</button>}
        <button className="btn ghost sm" onClick={() => setForm(!form)}>{form ? 'Close' : 'Record a phone answer'}</button>
        {r.status !== 'onboard' && <button className="btn ghost sm" onClick={cancel} disabled={can.busy}>Cancel request</button>}
      </div>
      {form && (
        <form onSubmit={phoneUpdate} style={{ marginTop: 10 }}>
          <div className="grid2">
            <div className="field"><label htmlFor={`p${r.id}`}>Provider you spoke to</label><select id={`p${r.id}`} value={f.provider_id} onChange={(e) => setF({ ...f, provider_id: e.target.value })} required><option value="">Choose…</option>{choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div className="field"><label htmlFor={`a${r.id}`}>They said</label><select id={`a${r.id}`} value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })}>{ACT.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div className="field"><label htmlFor={`v${r.id}`}>Vehicle number (optional)</label><input id={`v${r.id}`} value={f.vehicle_no} onChange={(e) => setF({ ...f, vehicle_no: e.target.value })} /></div>
            <div className="field"><label htmlFor={`e${r.id}`}>Minutes to reach (optional)</label><input id={`e${r.id}`} type="number" min="1" max="600" value={f.eta_min} onChange={(e) => setF({ ...f, eta_min: e.target.value })} /></div>
          </div>
          <div className="field"><label htmlFor={`n${r.id}`}>Note</label><input id={`n${r.id}`} maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Spoke to the dispatcher" /></div>
          <button className="btn" disabled={rec.busy}>Save</button>
        </form>
      )}
    </div>
  );
}

function Providers() {
  const { say } = useApp();
  const [rows, setRows] = useState([]); const [key, setKey] = useState(null); const blank = { name: '', kind: 'private', phone: '', lat: '', lng: '', vehicle: 'basic', open_24x7: true, webhook_url: '', webhook_secret: '' };
  const [f, setF] = useState(blank); const add = useAsync(), act = useAsync();
  const load = () => api('/transport/admin/providers').then(setRows).catch(() => {});
  useEffect(() => { load(); }, []);
  const create = (e) => { e.preventDefault(); add.run(async () => { const b = { ...f, lat: Number(f.lat), lng: Number(f.lng) }; for (const k of ['phone', 'webhook_url', 'webhook_secret']) if (!b[k]) delete b[k]; await api('/transport/admin/providers', { method: 'POST', body: b }); setF(blank); say('Provider added'); load(); }); };
  const patch = (id, body) => act.run(async () => { await api(`/transport/admin/providers/${id}`, { method: 'PUT', body }); load(); });
  const newKey = (p) => act.run(async () => { const k = await api(`/transport/admin/providers/${p.id}/key`, { method: 'POST' }); setKey(k); load(); });
  return (
    <>
      <div className="card"><h2>Providers</h2>
        <p className="small muted">Only providers with a phone number or a webhook can be asked by the app. "Sample" entries are placeholders from the demo data: replace them with real operators whose details you have checked, then tick "Verified". A provider's own system can answer with its key (<code>POST /api/ingest/ambulance</code>).</p>
        <Err e={act.err} />
        {key && <div className="alert info"><b>Key for {key.provider}</b> (shown once): <code>{key.key}</code><br /><span className="small">{key.note}</span> <button className="btn ghost sm" onClick={() => setKey(null)}>Done</button></div>}
        <div className="scroll"><table><thead><tr><th>Name</th><th>Vehicle</th><th>Phone</th><th>Status</th><th>Integration</th><th /></tr></thead><tbody>
          {rows.map((p) => <tr key={p.id} style={p.active ? undefined : { opacity: 0.55 }}><td>{p.name} <span className="small muted">({p.kind}){p.area ? `, ${p.area}` : ''}</span></td><td>{VEHICLE[p.vehicle]}</td><td>{p.phone || <span className="muted">none</span>}</td>
            <td><span className={`badge ${p.listing === 'sample' ? 'b-info' : 'b-normal'}`}>{p.listing === 'sample' ? 'sample' : 'verified'}</span> {p.availability !== 'unknown' && <span className="small">{p.availability === 'available' ? 'said available' : 'said unavailable'} {when(p.availability_at)}</span>}</td>
            <td className="small">{p.webhook ? 'webhook ' : ''}{p.connected ? `key${p.last_seen ? `, seen ${when(p.last_seen)}` : ''}` : !p.webhook ? 'link/SMS only' : ''}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{p.listing === 'sample' && <button className="btn ghost sm" onClick={() => patch(p.id, { listing_confirmed: true })}>Mark verified</button>} <button className="btn ghost sm" onClick={() => newKey(p)}>New key</button> <button className="btn ghost sm" onClick={() => patch(p.id, { active: !p.active })}>{p.active ? 'Turn off' : 'Turn on'}</button></td></tr>)}</tbody></table></div>
      </div>
      <form className="card" onSubmit={create}><h3>Add a provider</h3>
        <div className="grid2">
          <div className="field"><label htmlFor="pn">Name</label><input id="pn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} /></div>
          <div className="field"><label htmlFor="pk">Type</label><select id="pk" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{['government', 'private', 'ngo', 'hospital', 'community'].map((k) => <option key={k}>{k}</option>)}</select></div>
          <div className="field"><label htmlFor="pp">Dispatch phone</label><input id="pp" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
          <div className="field"><label htmlFor="pv">Vehicle</label><select id="pv" value={f.vehicle} onChange={(e) => setF({ ...f, vehicle: e.target.value })}><option value="basic">Basic</option><option value="als">Advanced (ALS)</option><option value="neonatal">Newborn</option></select></div>
          <div className="field"><label htmlFor="pla">Base latitude</label><input id="pla" type="number" step="any" value={f.lat} onChange={(e) => setF({ ...f, lat: e.target.value })} required /></div>
          <div className="field"><label htmlFor="plo">Base longitude</label><input id="plo" type="number" step="any" value={f.lng} onChange={(e) => setF({ ...f, lng: e.target.value })} required /></div>
          <div className="field"><label htmlFor="pw">Webhook address (optional, https)</label><input id="pw" value={f.webhook_url} onChange={(e) => setF({ ...f, webhook_url: e.target.value })} /></div>
          <div className="field"><label htmlFor="ps">Webhook secret (16+ characters)</label><input id="ps" value={f.webhook_secret} onChange={(e) => setF({ ...f, webhook_secret: e.target.value })} minLength={f.webhook_secret ? 16 : undefined} /></div>
        </div>
        <label className="small"><input type="checkbox" checked={f.open_24x7} onChange={(e) => setF({ ...f, open_24x7: e.target.checked })} /> Open 24x7</label>
        <Err e={add.err} /><p><button className="btn" disabled={add.busy}>Add provider</button></p>
      </form>
    </>
  );
}
