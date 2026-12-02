import React, { useEffect, useState, useCallback } from 'react';
import { api, on } from '../api.js';
import { useApp } from '../App.jsx';

/* Shown on every tab while an automatic SOS countdown is running, so the person can say "I am OK" from wherever they are. */
export default function AutoSosBanner({ pid }) {
  const { say } = useApp();
  const [s, setS] = useState(null); const [left, setLeft] = useState(0); const [busy, setBusy] = useState(false);
  const load = useCallback(() => api(`/patients/${pid}/auto-sos`).then((d) => { setS(d); if (d.pending) setLeft(Math.max(0, Math.ceil((d.pending.fire_at - d.serverTime) / 1000))); }).catch(() => {}), [pid]);
  useEffect(() => { load(); const t = setInterval(load, 6000); const o = on('notification', load); return () => { clearInterval(t); o(); }; }, [load]);
  useEffect(() => { if (!s || !s.pending) return undefined; const t = setInterval(() => setLeft((x) => Math.max(0, x - 1)), 1000); return () => clearInterval(t); }, [s && s.pending && s.pending.id]);
  if (!s || !s.pending) return null;
  const ok = async () => { setBusy(true); try { await api(`/patients/${pid}/auto-sos/cancel`, { method: 'POST' }); say('Cancelled. Glad you are OK.'); await load(); } catch (e) { say(e.message); } finally { setBusy(false); } };
  return (
    <div className="alert err" role="alert" style={{ margin: '0 0 1rem' }}>
      <b>Automatic SOS in {left} second{left === 1 ? '' : 's'}</b>
      <p className="small">{s.pending.reason}. Help will be sent to your ASHA, the district officer and your family unless you cancel.</p>
      <button className="btn" onClick={ok} disabled={busy}>I am OK, cancel</button>
    </div>
  );
}
