import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../App.jsx';
import { supported, listen, speak, stopSpeaking } from '../../voice.js';
import { parseSpeech, parseAnswer, describe, STEPS } from '../../voiceParse.js';

/** Fills the risk form from speech or typed text. It only fills: the person reads the values, fixes any, and taps the button. */
export default function VoiceFill({ setF }) {
  const { t, lang } = useApp();
  const V = supported();
  const [text, setText] = useState(''); const [heard, setHeard] = useState(null); const [note, setNote] = useState('');
  const [mode, setMode] = useState('idle'); // idle | listening | guided
  const [step, setStep] = useState(-1);
  const live = useRef(false); const rec = useRef(null); const tries = useRef(0); const acc = useRef({});

  useEffect(() => () => { live.current = false; if (rec.current) rec.current.abort?.(); stopSpeaking(); }, []);

  const apply = (fields) => setF((prev) => {
    const next = { ...prev };
    for (const [k, v] of Object.entries(fields)) { if (k === 'sym') next.sym = { ...prev.sym, ...v }; else next[k] = typeof v === 'number' ? String(v) : v; }
    return next;
  });
  const merge = (a, b) => ({ ...a, ...b, ...(a.sym || b.sym ? { sym: { ...(a.sym || {}), ...(b.sym || {}) } } : {}) });

  /* ---- say everything at once, or type it ---- */
  const fromText = (raw) => {
    const r = parseSpeech(raw);
    if (!Object.keys(r.fields).length) { setHeard(null); setNote(lang === 'te' ? 'అర్థం కాలేదు. ఉదాహరణ: బీపీ 150 పై 95, షుగర్ 180, బరువు 70' : 'I could not pick out any values. Example: BP 150/95, sugar 180, weight 70 kg.'); return; }
    setNote(''); apply(r.fields); acc.current = r.fields;
    setHeard({ items: describe(r.fields, lang), rejected: r.rejected, missing: r.fields.sys == null });
    speakBack(r.fields);
  };
  const speakBack = (fields) => {
    const items = describe(fields, lang);
    if (items.length) speak(items.map((i) => `${i.label} ${i.value}`).join(', '), lang);
  };
  const mic = () => {
    if (mode === 'listening') { rec.current?.stop(); return; }
    stopSpeaking(); setNote(''); setMode('listening');
    rec.current = listen(lang, { onText: (tx) => { setText(tx); fromText(tx); }, onEnd: () => setMode('idle'), onError: (m) => { setNote(m); setMode('idle'); } });
  };

  /* ---- one question at a time ---- */
  const stopGuided = (msg) => { live.current = false; rec.current?.abort?.(); stopSpeaking(); setMode('idle'); setStep(-1); if (msg) setNote(msg); };
  const finish = () => { live.current = false; setMode('idle'); setStep(-1); setHeard({ items: describe(acc.current, lang), rejected: [], missing: acc.current.sys == null }); speakBack(acc.current); };
  const ask = (i) => {
    if (!live.current) return;
    if (i >= STEPS.length) { finish(); return; }
    setStep(i); tries.current = 0; prompt(i);
  };
  const prompt = (i) => {
    const q = STEPS[i][lang === 'te' ? 'te' : 'en'];
    speak(q, lang, () => {
      if (!live.current) return;
      rec.current = listen(lang, {
        onText: (tx) => {
          const r = parseAnswer(STEPS[i].k, tx); setText(tx);
          if (r.ok) { if (!r.skipped) { acc.current = merge(acc.current, r.fields); apply(r.fields); } ask(i + 1); }
          else if (++tries.current < 2) { setNote(lang === 'te' ? 'అర్థం కాలేదు, మళ్ళీ చెప్పండి.' : 'I did not understand. Say it again.'); prompt(i); }
          else { setNote(''); ask(i + 1); } // two misses: move on, the field stays empty for typing
        },
        onEnd: () => {},
        onError: (m) => { if (!live.current) return; if (/permission|blocked|language/i.test(m)) stopGuided(m); else if (++tries.current < 2) prompt(i); else ask(i + 1); }
      });
    });
  };
  const startGuided = () => { if (mode === 'guided') { stopGuided(); return; } acc.current = {}; setHeard(null); setNote(''); live.current = true; setMode('guided'); ask(0); };

  const cur = step >= 0 ? STEPS[step] : null;
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '.7rem', margin: '.4rem 0 .8rem' }}>
      <div className="small" style={{ fontWeight: 600, marginBottom: '.4rem' }}>{t('Say or type your details')}</div>
      <div className="row" style={{ gap: '.5rem', flexWrap: 'wrap' }}>
        {V.input && <button type="button" className="btn sm" onClick={mic} disabled={mode === 'guided'}>{mode === 'listening' ? `⏹ ${t('Listening…')}` : `🎤 ${t('Speak your details')}`}</button>}
        {V.input && <button type="button" className="btn ghost sm" onClick={startGuided}>{mode === 'guided' ? `⏹ ${t('Stop')}` : `🗣 ${t('Ask me step by step')}`}</button>}
      </div>
      {!V.input && <p className="small muted" style={{ margin: '.4rem 0 0' }}>{lang === 'te' ? 'ఈ బ్రౌజర్‌లో వాయిస్ పనిచేయదు. Chrome (Android) వాడండి, లేదా కింద టైప్ చేయండి.' : 'Voice input is not available in this browser. Use Chrome on Android, or type below.'}</p>}
      {cur && <div className="alert info" role="status" aria-live="polite" style={{ marginTop: '.6rem' }}><b>{step + 1}/{STEPS.length}</b> {cur[lang === 'te' ? 'te' : 'en']}<div className="small muted">{t('Listening…')}</div></div>}
      <div className="row" style={{ gap: '.4rem', marginTop: '.6rem' }}>
        <input aria-label={t('Say or type your details')} style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={lang === 'te' ? 'బీపీ 150 పై 95, షుగర్ 180, బరువు 70' : 'BP 150/95, sugar 180, weight 70 kg'}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); fromText(text); } }} />
        <button type="button" className="btn ghost sm" onClick={() => fromText(text)} disabled={!text.trim()}>{t('Fill from text')}</button>
      </div>
      {note && <div className="alert err" role="status" style={{ marginTop: '.5rem' }}>{note}</div>}
      {heard && (
        <div className="alert info" role="status" aria-live="polite" style={{ marginTop: '.5rem' }}>
          <b>{t('I understood')}:</b> {heard.items.length ? heard.items.map((i) => `${i.label} ${i.value}`).join(' · ') : '–'}
          {heard.rejected && heard.rejected.length > 0 && <div className="small">{lang === 'te' ? 'ఈ విలువలు స్పష్టంగా లేవు, టైప్ చేయండి: ' : 'Not clear, please type: '}{heard.rejected.join(', ')}</div>}
          {heard.missing && <div className="small"><b>{t('Still needed')}:</b> {lang === 'te' ? 'బీపీ (పై, కింది సంఖ్య)' : 'blood pressure (top and bottom number)'}</div>}
          <div className="small muted">{t('Check the boxes below, then tap Check my risk.')}</div>
        </div>
      )}
    </div>
  );
}
