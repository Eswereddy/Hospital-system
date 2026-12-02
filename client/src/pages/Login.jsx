import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../App.jsx';

const DEMOS = [['Citizen', '9000000001'], ['Volunteer', '9000000010'], ['Doctor', '9000000020'], ['Admin', '9000000099']];

export default function Login({ onLogin }) {
  const { t, lang, setLang } = useApp();
  const [mode, setMode] = useState('login');
  const [f, setF] = useState({ phone: '', password: '', name: '', age: '', sex: 'M', village: 'Banaganapalle' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  // phone OTP sign-in: step 'phone' -> step 'code'
  const [step, setStep] = useState('phone'); const [code, setCode] = useState(''); const [wait, setWait] = useState(0); const [devCode, setDevCode] = useState('');
  useEffect(() => { if (wait <= 0) return undefined; const id = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(id); }, [wait]);
  const sendCode = async (e) => {
    e?.preventDefault(); setErr(''); setBusy(true);
    try { const r = await api('/auth/otp/request', { method: 'POST', body: { phone: f.phone } }); setStep('code'); setCode(''); setWait(r.resendAfterSec || 30); setDevCode(r.devCode || ''); }
    catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };
  const verifyCode = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { const r = await api('/auth/otp/verify', { method: 'POST', body: { phone: f.phone, code } }); onLogin(r.token); }
    catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };
  const goMode = (m) => { setMode(m); setErr(''); setStep('phone'); setCode(''); setDevCode(''); };
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const body = mode === 'login' ? { phone: f.phone, password: f.password } : { ...f, age: Number(f.age), lang };
      const r = await api(mode === 'login' ? '/auth/login' : '/auth/register', { method: 'POST', body });
      onLogin(r.token);
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };
  return (
    <div className="login-wrap">
    <aside className="login-hero" aria-hidden="true">
      <div className="lh-logo">❤</div>
      <h2>Health protection for every family</h2>
      <ul>
        <li>🩺 Free risk screening in minutes</li>
        <li>📹 Teleconsult with a doctor</li>
        <li>🚨 One-tap SOS with live location</li>
        <li>🩸 Blood donors &amp; hospitals nearby</li>
        <li>🗣️ Works in Telugu and English, even offline</li>
      </ul>
    </aside>
    <div className="login">
      <div className="row between"><h1 style={{ color: 'var(--brand)' }}>❤ Jeevan Kavach</h1><button className="btn ghost sm" onClick={() => setLang(lang === 'en' ? 'te' : 'en')}>{lang === 'en' ? 'తెలుగు' : 'English'}</button></div>
      <p className="muted">Screening, teleconsult, cover and emergency help for every family.</p>
      <form className="card" onSubmit={mode === 'otp' ? (step === 'phone' ? sendCode : verifyCode) : submit}>
        <div className="row" role="tablist">
          <button type="button" className="tab" aria-selected={mode === 'login'} onClick={() => goMode('login')}>{t('Sign in')}</button>
          <button type="button" className="tab" aria-selected={mode === 'otp'} onClick={() => goMode('otp')}>{t('OTP login')}</button>
          <button type="button" className="tab" aria-selected={mode === 'register'} onClick={() => goMode('register')}>{t('Register')}</button>
        </div>
        {mode === 'register' && <>
          <div className="field"><label htmlFor="name">{t('Name')}</label><input id="name" value={f.name} onChange={set('name')} required minLength={2} /></div>
          <div className="grid2">
            <div className="field"><label htmlFor="age">{t('Age')}</label><input id="age" type="number" min="1" max="110" value={f.age} onChange={set('age')} required /></div>
            <div className="field"><label htmlFor="sex">{t('Sex')}</label><select id="sex" value={f.sex} onChange={set('sex')}><option value="M">Male</option><option value="F">Female</option></select></div>
            <div className="field"><label htmlFor="vil">{t('Village')}</label><select id="vil" value={f.village} onChange={set('village')}><option>Banaganapalle</option><option>Koilkuntla</option><option>Nandyal</option></select></div>
          </div>
        </>}
        <div className="field"><label htmlFor="phone">{t('Mobile number')}</label><input id="phone" inputMode="numeric" value={f.phone} onChange={set('phone')} required autoComplete="username" /></div>
        {mode !== 'otp' && <div className="field"><label htmlFor="pw">{t('Password')}</label><input id="pw" type="password" value={f.password} onChange={set('password')} required minLength={mode === 'register' ? 6 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></div>}
        {mode === 'otp' && step === 'code' && <>
          <p className="muted small">{t('We sent a 6 digit code to')} {f.phone}</p>
          <div className="field"><label htmlFor="otp">{t('Code')}</label><input id="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus /></div>
          {devCode && <div className="alert">Demo mode (SMS not set up): your code is <b>{devCode}</b></div>}
        </>}
        {err && <div className="alert err" role="alert">{err}</div>}
        <button className="btn" disabled={busy || (mode === 'otp' && step === 'code' && code.length !== 6)} style={{ width: '100%' }}>
          {mode === 'otp' ? (step === 'phone' ? t('Send code') : t('Verify and sign in')) : mode === 'login' ? t('Sign in') : t('Register')}
        </button>
        {mode === 'otp' && step === 'code' && <div className="row between" style={{ marginTop: 8 }}>
          <button type="button" className="btn ghost sm" onClick={() => { setStep('phone'); setErr(''); setDevCode(''); }}>{t('Change number')}</button>
          <button type="button" className="btn ghost sm" disabled={busy || wait > 0} onClick={sendCode}>{wait > 0 ? `${t('Resend code')} (${wait}s)` : t('Resend code')}</button>
        </div>}
      </form>
      <div className="card small"><b>Demo accounts</b> (password <code>demo1234</code>)
        <div className="demo">{DEMOS.map(([n, p]) => <button key={p} className="btn ghost sm" type="button" onClick={() => { goMode('login'); setF({ ...f, phone: p, password: 'demo1234' }); }}>{n}</button>)}</div>
      </div>
    </div>
    </div>
  );
}
