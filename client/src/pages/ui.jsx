import React from 'react';
import { LEVEL } from '../i18n.js';
import { useApp } from '../App.jsx';

export function Badge({ level }) {
  const { t } = useApp();
  return <span className={`badge b-${level}`}>{t(LEVEL[level] || level)}</span>;
}
const ICON = { home: '🏠', risk: '🩺', family: '👪', care: '👨‍⚕️', cover: '🛡️', sos: '🚨', ambulance: '🚑', blood: '🩸', hospitals: '🏥', trends: '📈', reports: '📄', meds: '💊', mch: '🤰', rehab: '🏃', wear: '⌚', id: '🪪', dash: '📊', district: '🗺️', map: '📍', claims: '🧾', grv: '💬', queue: '📋', consults: '📹', patients: '👥', referrals: '🔁', visits: '🏡', people: '👥', work: '✅', fever: '🌡️' };
export const Tabs = ({ tabs, value, onChange }) => (
  <nav className="tabs" role="tablist">
    {tabs.map(([k, label]) => <button key={k} role="tab" className="tab" aria-selected={value === k} onClick={() => onChange(k)}>{ICON[k] && <span className="ti" aria-hidden="true">{ICON[k]}</span>}{label}</button>)}
  </nav>
);
export const Loading = ({ rows = 3 }) => (
  <div className="card" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i} className="skel" style={{ width: `${90 - i * 15}%` }} />)}</div>
);
export const Steps = ({ steps, step }) => (
  <div className="steps">{steps.map((s, i) => <span key={s} className={`step ${i <= step ? 'done' : ''}`}>{i + 1}. {s}</span>)}</div>
);
export const Err = ({ e }) => (e ? <div className="alert err" role="alert">{e}</div> : null);
export const when = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
export const day = (ms) => new Date(ms).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
export const useAsync = () => {
  const [busy, setBusy] = React.useState(false); const [err, setErr] = React.useState('');
  const run = async (fn) => { setBusy(true); setErr(''); try { return await fn(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return { busy, err, run, setErr };
};
