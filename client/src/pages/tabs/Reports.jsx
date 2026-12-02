import React, { useEffect, useRef, useState } from 'react';
import { api, getToken } from '../../api.js';
import { useApp } from '../../App.jsx';
import { Err, useAsync, when } from '../ui.jsx';
import { supported, speak, stopSpeaking } from '../../voice.js';

const ST = { critical: ['b-urgent', 'Dangerous'], high: ['b-high', 'High'], low: ['b-moderate', 'Low'], borderline: ['b-moderate', 'Borderline'], normal: ['b-normal', 'Normal'], unknown: ['b-info', 'Not compared'] };
const COMMON = ['Fasting blood sugar', 'Blood sugar after meal', 'HbA1c', 'Total cholesterol', 'LDL cholesterol', 'HDL cholesterol', 'Triglycerides', 'Creatinine', 'Haemoglobin', 'TSH', 'SGPT (ALT)', 'Uric acid'];

/* Shrink the photo on the phone before upload: faster on slow networks and well under the server limit. */
function shrink(file, max = 1500) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not open that photo')); };
    img.src = url;
  });
}

function AuthImg({ id, alt }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let url; let gone = false;
    fetch(`/api/reports/${id}/image`, { headers: { authorization: `Bearer ${getToken()}` } }).then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b && !gone) { url = URL.createObjectURL(b); setSrc(url); } }).catch(() => {});
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [id]);
  return src ? <img src={src} alt={alt} style={{ maxHeight: 240, borderRadius: 10, border: '1px solid var(--line)' }} /> : null;
}

export default function Reports({ pid }) {
  const { lang, say } = useApp();
  const [list, setList] = useState([]); const [open, setOpen] = useState(null);
  const [kind, setKind] = useState('lab'); const [preview, setPreview] = useState(null); const file = useRef(null);
  const up = useAsync();
  const load = () => api(`/patients/${pid}/reports`).then(setList).catch(() => {});
  useEffect(() => { load(); setOpen(null); }, [pid]);

  const pick = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    up.run(async () => setPreview(await shrink(f)));
  };
  const send = () => up.run(async () => {
    if (!navigator.onLine) throw new Error('You are offline. Connect to the internet to upload a photo.');
    const r = await api(`/patients/${pid}/reports`, { method: 'POST', body: { kind, image: preview, lang } });
    setPreview(null); if (file.current) file.current.value = ''; await load(); setOpen(r);
    say(r.status === 'done' ? 'Report read' : 'Photo saved');
  });

  return (
    <div className="grid">
      <div>
        <div className="card">
          <h2>Add a report or prescription</h2>
          <p className="small muted">Take a clear photo in good light. AI reads it and explains it in simple words. A doctor should always confirm.</p>
          <div className="field"><label htmlFor="rk">What is it?</label><select id="rk" value={kind} onChange={(e) => setKind(e.target.value)}><option value="lab">Lab report (blood test)</option><option value="prescription">Doctor's prescription</option></select></div>
          <div className="field"><label htmlFor="rf">Photo</label><input id="rf" ref={file} type="file" accept="image/*" capture="environment" onChange={pick} /></div>
          {preview && <p><img src={preview} alt="Selected photo" style={{ maxHeight: 200, borderRadius: 10, border: '1px solid var(--line)' }} /></p>}
          <Err e={up.err} />
          <button className="btn" onClick={send} disabled={!preview || up.busy}>{up.busy ? 'Reading…' : 'Read and explain'}</button>
        </div>
        <div className="card"><h3>My reports</h3>
          {!list.length ? <p className="muted small">None yet.</p> : <ul className="list">{list.map((r) => <li key={r.id} className="row between"><span><b>{r.kind === 'lab' ? 'Lab report' : 'Prescription'}</b><div className="small muted">{when(r.at)} · {r.status === 'done' ? (r.data && r.data.overall && r.data.overall !== 'normal' && r.kind === 'lab' ? `needs attention (${r.data.overall})` : 'read') : 'needs your input'}</div></span><button className="btn ghost sm" onClick={() => setOpen(r)}>Open</button></li>)}</ul>}
        </div>
      </div>
      <div>{open ? <ReportView key={open.id} report={open} pid={pid} onChange={(r) => { setOpen(r); load(); }} onDelete={() => { setOpen(null); load(); }} /> : <div className="card muted">Open a report to see the explanation.</div>}</div>
    </div>
  );
}

function ReportView({ report: r, pid, onChange, onDelete }) {
  const { lang, say } = useApp();
  const [exLang, setExLang] = useState(lang);
  const [rows, setRows] = useState([{ name: 'Fasting blood sugar', value: '', unit: 'mg/dL' }]);
  const [meds, setMeds] = useState([{ name: '', dose: '', frequency: '', duration: '' }]);
  const [pick, setPick] = useState({});
  const a = useAsync(); const V = supported();
  useEffect(() => () => stopSpeaking(), []);
  const d = r.data;

  const submitManual = (e) => {
    e.preventDefault();
    a.run(async () => onChange(await api(`/reports/${r.id}/values`, { method: 'POST', body: { lang, values: r.kind === 'lab' ? rows.filter((x) => x.value !== '') : [], medicines: r.kind === 'prescription' ? meds.filter((m) => m.name.trim().length > 1) : [] } })));
  };
  const reExplain = (l) => a.run(async () => { setExLang(l); const x = await api(`/reports/${r.id}/explain`, { method: 'POST', body: { lang: l } }); onChange({ ...r, explain: x }); });
  const addMeds = () => a.run(async () => {
    const items = Object.entries(pick).filter(([, v]) => v).map(([i]) => ({ index: Number(i) }));
    const res = await api(`/reports/${r.id}/add-medicines`, { method: 'POST', body: { items } });
    say(res.added.length ? `Reminders set for ${res.added.join(', ')}` : 'Already in your medicines'); setPick({});
  });
  const del = () => a.run(async () => { await api(`/reports/${r.id}`, { method: 'DELETE' }); onDelete(); });

  return (
    <div className="card">
      <div className="row between"><h2>{r.kind === 'lab' ? 'Lab report' : 'Prescription'}</h2><button className="btn ghost sm" onClick={del}>Delete</button></div>
      <p className="small muted">{when(r.at)}{d && d.date ? ` · dated ${d.date}` : ''}</p>
      {r.hasImage && <AuthImg id={r.id} alt="Your uploaded photo" />}
      <Err e={a.err} />

      {r.status === 'needs_entry' && (
        <form onSubmit={submitManual} style={{ marginTop: '.8rem' }}>
          <div className="alert info">I could not read this photo automatically. Type what the paper says, looking at the photo above.</div>
          {r.kind === 'lab' ? <>
            <datalist id="tests">{COMMON.map((c) => <option key={c} value={c} />)}</datalist>
            {rows.map((x, i) => <div className="grid2" key={i}>
              <div className="field"><label htmlFor={`tn${i}`}>Test</label><input id={`tn${i}`} list="tests" value={x.name} onChange={(e) => setRows(rows.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} required /></div>
              <div className="field"><label htmlFor={`tv${i}`}>Value</label><input id={`tv${i}`} type="number" step="any" value={x.value} onChange={(e) => setRows(rows.map((y, j) => (j === i ? { ...y, value: e.target.value } : y)))} /></div>
              <div className="field"><label htmlFor={`tu${i}`}>Unit</label><input id={`tu${i}`} value={x.unit} onChange={(e) => setRows(rows.map((y, j) => (j === i ? { ...y, unit: e.target.value } : y)))} /></div>
            </div>)}
            <button type="button" className="btn ghost sm" onClick={() => setRows([...rows, { name: '', value: '', unit: 'mg/dL' }])}>Add another test</button>
          </> : <>
            {meds.map((m, i) => <div className="grid2" key={i}>
              {['name', 'dose', 'frequency', 'duration'].map((k) => <div className="field" key={k}><label htmlFor={`m${k}${i}`}>{{ name: 'Medicine', dose: 'Strength', frequency: 'How often (1-0-1, BD...)', duration: 'Days' }[k]}</label><input id={`m${k}${i}`} value={m[k]} onChange={(e) => setMeds(meds.map((y, j) => (j === i ? { ...y, [k]: e.target.value } : y)))} /></div>)}
            </div>)}
            <button type="button" className="btn ghost sm" onClick={() => setMeds([...meds, { name: '', dose: '', frequency: '', duration: '' }])}>Add another medicine</button>
          </>}
          <div><button className="btn" disabled={a.busy} style={{ marginTop: '.7rem' }}>{a.busy ? '…' : 'Explain'}</button></div>
        </form>
      )}

      {d && d.values && d.values.length > 0 && (
        <div className="scroll" style={{ marginTop: '.8rem' }}><table><thead><tr><th>Test</th><th>Value</th><th>Status</th></tr></thead><tbody>
          {d.values.map((v, i) => <tr key={i}><td>{v.label}{v.note && <div className="small muted">{v.note}</div>}</td><td>{v.value ?? '–'} {v.unit}</td><td><span className={`badge ${ST[v.status][0]}`}>{ST[v.status][1]}</span></td></tr>)}</tbody></table>
          <p className="small muted">Status comes from fixed reference ranges, not from the AI. Ranges differ by lab, so your doctor decides what it means for you.</p></div>
      )}
      {d && d.overall === 'critical' && <div className="alert urgent">Some values are at a dangerous level. See a doctor today or call 108.</div>}

      {r.explain && (
        <div className="alert info" aria-live="polite" style={{ marginTop: '.8rem' }}>
          <p style={{ whiteSpace: 'pre-wrap' }}>{r.explain.text}</p>
          {r.explain.questions.length > 0 && <><b className="small">Ask your doctor</b><ul>{r.explain.questions.map((q, i) => <li key={i} className="small">{q}</li>)}</ul></>}
          <div className="row">
            <button className="btn ghost sm" onClick={() => reExplain(exLang === 'te' ? 'en' : 'te')} disabled={a.busy}>{exLang === 'te' ? 'Show in English' : 'తెలుగులో చూడండి'}</button>
            {V.output && <button className="btn ghost sm" onClick={() => speak(r.explain.text, r.explain.lang)}>🔊 Read aloud</button>}
          </div>
          <p className="small muted">Written by {r.explain.source === 'ai' ? `AI (${r.explain.provider})` : 'built-in rules'}. Not a diagnosis.</p>
        </div>
      )}

      {d && d.medicines && d.medicines.length > 0 && (
        <div style={{ marginTop: '.8rem' }}><h3>Medicines on this prescription</h3>
          <p className="small muted">Check each line against your paper before setting reminders.</p>
          <ul className="list">{d.medicines.map((m, i) => <li key={i}><label style={{ fontWeight: 400 }}><input type="checkbox" checked={!!pick[i]} onChange={(e) => setPick({ ...pick, [i]: e.target.checked })} /> <b>{m.name}</b> {m.dose} <span className="muted small">{m.frequency}{m.duration ? ` · ${m.duration}` : ''}</span></label></li>)}</ul>
          <button className="btn" onClick={addMeds} disabled={a.busy || !Object.values(pick).some(Boolean)}>Set reminders for selected</button>
        </div>
      )}
    </div>
  );
}
