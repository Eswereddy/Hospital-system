import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api, setToken, getToken, connectEvents, closeEvents, on } from './api.js';
import { t as tr } from './i18n.js';
import Login from './pages/Login.jsx';
import Citizen from './pages/Citizen.jsx';
import Volunteer from './pages/Volunteer.jsx';
import Doctor from './pages/Doctor.jsx';
import Admin from './pages/Admin.jsx';
import Bell from './pages/Bell.jsx';
import { pending, flush } from './offline.js';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

export default function App() {
  const [user, setUser] = useState(null);
  const [patient, setPatient] = useState(null);
  const [booting, setBooting] = useState(!!getToken());
  const [lang, setLangState] = useState('en');
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('jk_theme') || ''; } catch { return ''; } });
  const [toast, setToast] = useState('');

  const [online, setOnline] = useState(navigator.onLine); const [queued, setQueued] = useState(pending());
  const say = useCallback((m) => { setToast(m); setTimeout(() => setToast(''), 3500); }, []);
  const t = useCallback((s) => tr(lang, s), [lang]);

  const load = useCallback(async () => {
    try {
      const me = await api('/auth/me');
      setUser(me.user); setPatient(me.patient); setLangState(me.user.lang || 'en'); connectEvents();
    } catch { setUser(null); } finally { setBooting(false); }
  }, []);
  useEffect(() => { if (getToken()) load(); }, [load]);
  useEffect(() => { const f = () => { setUser(null); closeEvents(); }; window.addEventListener('jk-logout', f); return () => window.removeEventListener('jk-logout', f); }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme || ''; if (!theme) delete document.documentElement.dataset.theme; try { theme ? localStorage.setItem('jk_theme', theme) : localStorage.removeItem('jk_theme'); } catch { /* ignore */ } }, [theme]);
  useEffect(() => on('notification', (n) => say(n.title)), [say]);
  useEffect(() => {
    const up = () => { setOnline(true); sync(); }, down = () => setOnline(false), q = () => setQueued(pending());
    const sync = async () => { const r = await flush(); if (r.sent) say(`${r.sent} saved item(s) uploaded`); setQueued(pending()); };
    window.addEventListener('online', up); window.addEventListener('offline', down); window.addEventListener('jk-queue', q);
    const t = setInterval(() => { if (navigator.onLine && pending()) sync(); }, 20000); if (navigator.onLine && pending()) sync();
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); window.removeEventListener('jk-queue', q); clearInterval(t); };
  }, [say]);

  const setLang = async (l) => { setLangState(l); try { await api('/auth/me', { method: 'PATCH', body: { lang: l } }); } catch { /* not critical */ } };
  const login = (token) => { setToken(token); setBooting(true); load(); };
  const logout = () => { setToken(null); closeEvents(); setUser(null); setPatient(null); };

  if (booting) return <main><div className="card" aria-busy="true"><div className="skel" style={{ width: '60%' }} /><div className="skel" style={{ width: '85%' }} /><div className="skel" style={{ width: '40%' }} /></div></main>;
  if (!user) return <Ctx.Provider value={{ lang, setLang, t, say }}><Login onLogin={login} /><Toast m={toast} /></Ctx.Provider>;

  const Page = { citizen: Citizen, volunteer: Volunteer, doctor: Doctor, admin: Admin }[user.role];
  return (
    <Ctx.Provider value={{ user, patient, lang, setLang, t, say, reload: load }}>
      <header className="top">
        <div className="brand"><span className="logo" aria-hidden="true">❤</span><span>Jeevan Kavach</span> <small className="role">{user.role}</small></div>
        <Bell />
        <button className="btn ghost sm" onClick={() => setLang(lang === 'en' ? 'te' : 'en')} aria-label="Switch language">{lang === 'en' ? 'తెలుగు' : 'English'}</button>
        <button className="btn ghost sm" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="Toggle dark mode">{theme === 'dark' ? '☀️' : '🌙'}</button>
        <span className="avatar" title={user.name}>{(user.name || '?').trim().charAt(0).toUpperCase()}</span>
        <button className="btn ghost sm" onClick={logout}>{t('Sign out')}</button>
      </header>
      {(!online || queued > 0) && <div className={`alert ${online ? 'info' : 'urgent'}`} role="status" style={{ margin: 0, borderRadius: 0, textAlign: 'center' }}>{online ? `Uploading ${queued} saved item(s)…` : `You are offline. ${queued ? `${queued} item(s) saved on this phone.` : 'Checks and visits you record are saved on this phone and uploaded later.'}`}</div>}
      <Page />
      <Toast m={toast} />
    </Ctx.Provider>
  );
}
const Toast = ({ m }) => (m ? <div className="toast" role="status">{m}</div> : null);
