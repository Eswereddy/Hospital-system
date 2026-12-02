/* Telugu (and English) voice using the browser's own speech engines. No audio leaves the app except through the browser's recogniser. */
const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
const tag = (lang) => (lang === 'te' ? 'te-IN' : 'en-IN');

export const supported = () => ({ input: !!SR, output: typeof window !== 'undefined' && 'speechSynthesis' in window });

export function listen(lang, { onText, onEnd, onError }) {
  const r = new SR();
  r.lang = tag(lang); r.interimResults = false; r.maxAlternatives = 1; r.continuous = false;
  r.onresult = (e) => onText(e.results[0][0].transcript);
  r.onerror = (e) => onError && onError(e.error === 'not-allowed' ? 'Microphone permission is blocked. Allow it in the browser settings.' : e.error === 'no-speech' ? 'I did not hear anything. Try again.' : e.error === 'language-not-supported' ? 'This browser cannot recognise this language.' : 'Voice input stopped. Try typing.');
  r.onend = () => onEnd && onEnd();
  try { r.start(); } catch { onEnd && onEnd(); }
  return r;
}

export function speak(text, lang, onDone) {
  if (!supported().output) { if (onDone) setTimeout(onDone, 0); return { voice: false }; }
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = tag(lang); u.rate = 0.92;
  if (onDone) { u.onend = onDone; u.onerror = onDone; }
  const v = synth.getVoices().find((x) => x.lang.toLowerCase().replace('_', '-').startsWith(lang === 'te' ? 'te' : 'en'));
  if (v) u.voice = v;
  else if (lang === 'te' && onDone) { setTimeout(onDone, 0); return { voice: false }; } // no Telugu voice on this phone: the question stays on screen, go straight to listening
  synth.speak(u);
  return { voice: !!v || lang !== 'te' };
}
export const stopSpeaking = () => { if (supported().output) window.speechSynthesis.cancel(); };
