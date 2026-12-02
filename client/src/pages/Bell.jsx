import React, { useEffect, useState, useCallback } from 'react';
import { api, on } from '../api.js';
import { useApp } from '../App.jsx';

export default function Bell() {
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ unread: 0, items: [] });
  const load = useCallback(() => api('/notifications').then(setData).catch(() => {}), []);
  useEffect(() => { load(); return on('notification', load); }, [load]);
  const toggle = async () => {
    const next = !open; setOpen(next);
    if (next && data.unread) { await api('/notifications/read', { method: 'POST' }).catch(() => {}); setTimeout(load, 1200); }
  };
  return (
    <div className="bell">
      <button className="btn ghost sm" onClick={toggle} aria-label={`${t('Notifications')} (${data.unread})`}>🔔</button>
      {data.unread > 0 && <span className="dot">{data.unread}</span>}
      {open && (
        <div className="pop" role="dialog" aria-label={t('Notifications')}>
          {!data.items.length && <p className="muted small" style={{ padding: '.6rem' }}>Nothing yet.</p>}
          {data.items.map((n) => (
            <div key={n.id} className={`n ${n.read ? '' : 'unread'}`}>
              <b className="small">{n.title}</b>
              {n.body && <div className="small muted">{n.body}</div>}
              <div className="small muted">{new Date(n.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
