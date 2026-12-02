import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';
import { Err, useAsync, when } from './ui.jsx';

const GROUPS = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];
const METHOD = { lab_report: 'Lab report seen', donor_card: 'Donor card seen', blood_bank: 'Blood bank record', in_person: 'Checked in person' };

/* One page for doctors, village volunteers and the district officer. */
export default function BloodDesk() {
  const { user } = useApp();
  const canStock = user.role === 'doctor' || user.role === 'admin';
  return (
    <div className="grid">
      {canStock && <Summary />}
      <OpenRequests />
      <Verify />
      {canStock && <Stock />}
    </div>
  );
}

function Summary() {
  const [s, setS] = useState(null);
  useEffect(() => { const l = () => api('/blood/summary').then(setS).catch(() => {}); l(); const i = setInterval(l, 30000); return () => clearInterval(i); }, []);
  if (!s) return <div className="card"><p className="muted">Loading…</p></div>;
  const kp = (label, v) => <div className="kpi"><b>{v ?? '–'}</b><span className="small muted">{label}</span></div>;
  return (
    <div className="card" style={{ gridColumn: '1 / -1' }}>
      <h2>Blood donor network</h2>
      <div className="row">{kp('Donors ready now', s.donors.ready)}{kp('Registered', s.donors.total)}{kp('Verified', s.donors.verified)}{kp('Waiting for verification', s.donors.awaitingVerification)}{kp('Open requests', s.requests.open)}{kp('Emergency', s.requests.emergency)}{kp('Fulfilled, last 30 days', s.requests.fulfilledLast30d)}</div>
      <div className="scroll" style={{ marginTop: '.6rem' }}>
        <table>
          <thead><tr><th>Group</th>{s.byGroup.map((g) => <th key={g.group}>{g.group}</th>)}</tr></thead>
          <tbody>
            <tr><td>Ready</td>{s.byGroup.map((g) => <td key={g.group}>{g.ready}</td>)}</tr>
            <tr><td>Registered</td>{s.byGroup.map((g) => <td key={g.group}>{g.donors}</td>)}</tr>
          </tbody>
        </table>
      </div>
      {s.lowStock.length > 0 && (
        <div className="alert info"><b>Low blood bank stock (2 units or fewer)</b>
          <p className="small" style={{ margin: '.3rem 0 0' }}>{s.lowStock.slice(0, 12).map((x) => `${x.hospital}: ${x.group} ${x.units}${x.stale ? ' (old figure)' : ''}`).join(' · ')}</p>
        </div>
      )}
    </div>
  );
}

function OpenRequests() {
  const { say } = useApp();
  const [rows, setRows] = useState(null); const { busy, err, run } = useAsync();
  const load = useCallback(() => api('/blood/requests?scope=open').then(setRows).catch(() => setRows([])), []);
  useEffect(() => { load(); const i = setInterval(load, 20000); return () => clearInterval(i); }, [load]);
  const close = (r, what) => run(async () => {
    if (what === 'fulfil') await api(`/blood/requests/${r.id}/fulfil`, { method: 'POST', body: { donor_ids: r.donors.filter((d) => d.status === 'accepted').map((d) => d.donor_id) } });
    else await api(`/blood/requests/${r.id}/cancel`, { method: 'POST' });
    say(what === 'fulfil' ? 'Marked fulfilled' : 'Cancelled'); load();
  });
  return (
    <div className="card">
      <h3>Open blood requests</h3>
      <Err e={err} />
      {rows === null ? <p className="muted">Loading…</p> : !rows.length ? <p className="muted small">No open requests.</p> : (
        <ul className="list">
          {rows.map((r) => (
            <li key={r.id}>
              <div className="row between"><b>{r.blood_group} · {r.units} unit{r.units > 1 ? 's' : ''}{r.hospital ? ` · ${r.hospital}` : r.village ? ` · ${r.village}` : ''}</b><span className={`badge ${r.urgency === 'emergency' ? 'b-urgent' : r.urgency === 'urgent' ? 'b-high' : 'b-info'}`}>{r.urgency}</span></div>
              <div className="small muted">{r.requester_name}{r.patient_name ? ` for ${r.patient_name}` : ''} · {when(r.created_at)} · {r.counts.notified} alerted, {r.counts.accepted} said yes</div>
              {r.contact && <div className="small">Requester: <a href={`tel:${r.contact.phone}`}>{r.contact.phone}</a></div>}
              {r.donors.filter((d) => d.status === 'accepted').map((d) => <div key={d.donor_id} className="small">✓ {d.name} ({d.blood_group}, {d.village}{d.km != null ? `, ${d.km} km` : ''}) <a href={`tel:${d.phone}`}>{d.phone}</a></div>)}
              <div className="row" style={{ marginTop: '.4rem' }}><button className="btn sm" disabled={busy} onClick={() => close(r, 'fulfil')}>Fulfilled</button><button className="btn ghost sm" disabled={busy} onClick={() => close(r, 'cancel')}>Cancel</button></div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Verify() {
  const { say } = useApp();
  const [rows, setRows] = useState(null); const [m, setM] = useState({}); const { busy, err, run } = useAsync();
  const load = useCallback(() => api('/blood/donors/pending').then(setRows).catch(() => setRows([])), []);
  useEffect(() => { load(); }, [load]);
  const verify = (d) => run(async () => { await api(`/blood/donors/${d.id}/verify`, { method: 'POST', body: { method: m[d.id] || 'lab_report' } }); say(`${d.name}: blood group ${d.blood_group} verified`); load(); });
  return (
    <div className="card">
      <h3>Donors waiting for verification</h3>
      <p className="small muted">Confirm the blood group from a lab report, donor card or blood bank record. You cannot verify your own profile.</p>
      <Err e={err} />
      {rows === null ? <p className="muted">Loading…</p> : !rows.length ? <p className="muted small">Everyone is verified.</p> : (
        <ul className="list">
          {rows.map((d) => (
            <li key={d.id}>
              <div className="row between"><span><b>{d.name}</b> <span className="muted small">{d.age}{d.sex}, {d.village} · {d.phone}</span></span><span className="badge b-info">{d.blood_group}</span></div>
              <div className="row" style={{ marginTop: '.3rem' }}>
                <select aria-label={`How you checked ${d.name}`} value={m[d.id] || 'lab_report'} onChange={(e) => setM({ ...m, [d.id]: e.target.value })}>{Object.entries(METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                <button className="btn sm" disabled={busy} onClick={() => verify(d)}>Verify {d.blood_group}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Stock() {
  const { user, say } = useApp();
  const [banks, setBanks] = useState([]); const [hid, setHid] = useState(''); const [vals, setVals] = useState({}); const { busy, err, run } = useAsync();
  const load = useCallback(() => api('/blood/banks').then((x) => {
    setBanks(x.banks);
    setHid((cur) => cur || String((x.banks.find((b) => b.name === user.location) || x.banks[0] || {}).id || ''));
  }).catch(() => {}), [user.location]);
  useEffect(() => { load(); }, [load]);
  const bank = banks.find((b) => String(b.id) === hid);
  useEffect(() => { setVals(bank ? Object.fromEntries(GROUPS.map((g) => [g, bank.stock[g] ?? ''])) : {}); }, [hid, banks]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (e) => {
    e.preventDefault();
    run(async () => {
      const stock = Object.fromEntries(GROUPS.filter((g) => vals[g] !== '' && vals[g] != null).map((g) => [g, Number(vals[g])]));
      await api(`/blood/banks/${hid}/stock`, { method: 'PUT', body: { stock } }); say('Stock saved'); load();
    });
  };
  return (
    <div className="card">
      <h3>Blood bank stock</h3>
      <p className="small muted">Units in stock, by group. Keep this current: donors and families use it to decide where to go.{user.role === 'doctor' ? ' You can update your own hospital.' : ''}</p>
      <form onSubmit={save}>
        <div className="field"><label htmlFor="sh">Hospital</label><select id="sh" value={hid} onChange={(e) => setHid(e.target.value)}>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
        <div className="grid2">{GROUPS.map((g) => <div className="field" key={g}><label htmlFor={`st${g}`}>{g}</label><input id={`st${g}`} type="number" min="0" max="999" value={vals[g] ?? ''} onChange={(e) => setVals({ ...vals, [g]: e.target.value })} /></div>)}</div>
        {bank && <p className="small muted">Last updated: {bank.updated_at ? when(bank.updated_at) : 'never'}{bank.stale && bank.tracked ? ' (old)' : ''}</p>}
        <Err e={err} />
        <button className="btn" disabled={busy || !hid}>Save stock</button>
      </form>
    </div>
  );
}
