/**
 * Turns what a person says (Telugu or English, digits or number words) into risk-form values.
 * Pure functions, no browser APIs, so they are unit tested in client/test. The form is only filled, never submitted:
 * the person checks the values and taps the button themselves.
 */

/* ---------- number words ---------- */
const UNITS = { ఒకటి: 1, ఒక్కటి: 1, ఒక్క: 1, రెండు: 2, రెండూ: 2, మూడు: 3, నాలుగు: 4, నాల్గు: 4, ఐదు: 5, అయిదు: 5, ఆరు: 6, ఏడు: 7, ఎనిమిది: 8, ఎనమిది: 8, తొమ్మిది: 9,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS = { పది: 10, పదకొండు: 11, పన్నెండు: 12, పదమూడు: 13, పద్నాలుగు: 14, పధ్నాలుగు: 14, పదిహేను: 15, పదహారు: 16, పదిహేడు: 17, పద్దెనిమిది: 18, పద్ధెనిమిది: 18, పంతొమ్మిది: 19, పందొమ్మిది: 19,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { ఇరవై: 20, ఇరవయ్యి: 20, ముప్పై: 30, ముప్పయ్యి: 30, నలభై: 40, నలబై: 40, నలభయ్యి: 40, యాభై: 50, ఏభై: 50, యాభయ్యి: 50, అరవై: 60, అరవయ్యి: 60, డెబ్బై: 70, డెబ్భై: 70, డెబ్బయ్యి: 70, ఎనభై: 80, ఎనబై: 80, ఎనభయ్యి: 80, తొంభై: 90, తొంబై: 90, తొంభయ్యి: 90,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const HUNDRED = new Set(['వంద', 'వందలు', 'వందల', 'నూరు', 'నూట', 'hundred']);
const kind = (w) => (w in UNITS ? 'u' : w in TEENS ? 't' : w in TENS ? 'x' : HUNDRED.has(w) ? 'h' : w === 'and' ? 'and' : null);

/** "నూట యాభై పై తొంభై ఐదు" -> "150 పై 95". Digits are left alone; separate numbers stay separate. */
export function foldNumbers(text) {
  const out = []; let h = 0, r = 0, rt = '', open = false;
  const flush = () => { if (open) out.push(String(h + r)); h = 0; r = 0; rt = ''; open = false; };
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const k = kind(w);
    if (k === 'and') { if (!open) out.push(w); continue; }
    if (!k) { flush(); out.push(w); continue; }
    if (k === 'h') {
      if (open && h === 0 && rt === 'u') { h = r * 100; r = 0; rt = ''; }
      else if (open && h === 0 && rt === '') h = 100;
      else { flush(); h = 100; }
      open = true; continue;
    }
    const v = UNITS[w] ?? TEENS[w] ?? TENS[w];
    if (k === 'u' && open && rt === 'x') { r += v; rt = 'xu'; continue; }
    if (open && rt !== '') flush(); // a second number starts here
    if (open && h > 0 && rt === '') { r = v; rt = k; continue; }
    open = true; r = v; rt = k;
  }
  flush();
  return out.join(' ');
}

const TE_DIGITS = '౦౧౨౩౪౫౬౭౮౯';
export function normalize(raw) {
  let s = String(raw || '').normalize('NFC').toLowerCase().replace(/[\u200b-\u200d\ufeff]/g, '');
  s = s.replace(/[౦-౯]/g, (c) => String(TE_DIGITS.indexOf(c)));
  s = s.replace(/[,;:!?()"“”]/g, ' ').replace(/(?<!\d)\.|\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();
  return foldNumbers(s);
}

/* ---------- fields ---------- */
const RANGE = { sys: [70, 260], dia: [40, 150], glu: [40, 600], ht: [100, 220], wt: [20, 250], waist: [50, 200] };
const inRange = (k, v) => v >= RANGE[k][0] && v <= RANGE[k][1];
const KEYWORDS = {
  bp: /బీపీ|బిపి|బి\.పి|రక్తపోటు|రక్త పోటు|బ్లడ్ ప్రెషర్|ప్రెషర్|blood pressure|pressure|\bbp\b/g,
  glu: /షుగర్|సుగర్|చక్కెర|గ్లూకోజ్|sugar|glucose/g,
  ht: /ఎత్తు|హైట్|పొడవు|height|\bettu\b/g,
  wt: /బరువు|వెయిట్|weight|\bbaruvu\b/g,
  waist: /నడుము|వెయిస్ట్|waist|\bnadumu\b/g
};
const NUM = /\d+(?:\.\d+)?/g;
const nums = (s) => (s.match(NUM) || []).map(Number);
const NEG = /లేదు|లేవు|లేదండి|కాదు|లేకుండా|\bno\b|\bnot\b|don'?t|without|never/;

/** Every keyword hit with the stretch of speech after it (until the next keyword) and the stretch before it. */
function hits(s) {
  const all = [];
  for (const [field, re] of Object.entries(KEYWORDS)) for (const m of s.matchAll(re)) all.push({ field, start: m.index, end: m.index + m[0].length });
  all.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = []; // drop hits that sit inside a longer one ("blood pressure" also contains "pressure")
  for (const h of all) if (!kept.length || h.start >= kept[kept.length - 1].end) kept.push(h);
  return kept.map((h, i) => ({ ...h, after: s.slice(h.end, Math.min(kept[i + 1] ? kept[i + 1].start : s.length, h.end + 45)), before: s.slice(i ? kept[i - 1].end : 0, h.start).slice(-14) }));
}
const pick = (h, count) => { const a = nums(h.after); if (a.length) return a.slice(0, count); const b = nums(h.before); return b.length ? b.slice(-count) : []; };

const FEET = /(\d)\s*(?:feet|foot|ft|అడుగు\S*)\s*(\d{1,2})?\s*(?:inch\S*|అంగుళ\S*)?/;
const cmFromFeet = (m) => Math.round(((+m[1]) * 12 + (+m[2] || 0)) * 2.54);
const cmFromInches = (v) => Math.round(v * 2.54);

const SYMPTOMS = {
  chest: /ఛాతీ|ఛాతి|చాతీ|చాతి|గుండె నొప్పి|గుండెల్లో|గుండెలో|chest/,
  breath: /ఊపిరి|శ్వాస|ఆయాసం|దమ్ము|breath/,
  stroke: /ముఖం వంకర|మొహం వంకర|ముఖం ఒక వైపు|చేయి బలహీనం|చెయ్యి బలహీనం|మాట ముద్ద|మాట తడబ|పక్షవాతం|slurred|face droop|arm weak|paralysis|stroke/,
  thirst: /దాహం|తరచుగా మూత్ర|ఎక్కువ మూత్ర|మూత్రం ఎక్కువ|thirst|frequent urination|urinat/,
  vision: /మసక|చూపు తగ్గ|blurred|blurry|vision/
};
const NEG_BEFORE = /\b(?:no|not|without|never|don'?t|dont|nil)\b/; // English puts the "no" in front, Telugu puts it after
const NEG_AFTER = /లేదు|లేవు|లేదండి|కాదు|లేకుండా/;
const positive = (s, re) => { const m = re.exec(s); return !!m && !NEG_AFTER.test(s.slice(m.index + m[0].length, m.index + m[0].length + 16)) && !NEG_BEFORE.test(s.slice(Math.max(0, m.index - 14), m.index)); };

/** Free speech, e.g. "బీపీ నూట యాభై పై తొంభై ఐదు షుగర్ 180 పరగడుపున బరువు డెబ్బై కిలోలు ఛాతీలో నొప్పి". */
export function parseSpeech(raw) {
  const s = normalize(raw);
  const f = {}, sym = {}, rejected = [];
  const set = (k, v) => { if (v == null || Number.isNaN(v)) return; if (inRange(k, v)) f[k] = v; else rejected.push(k); };

  for (const h of hits(s)) {
    if (h.field === 'bp' && f.sys == null) {
      const [a, b] = pick(h, 2);
      if (a != null && b != null && a > b) { set('sys', a); set('dia', b); if (f.sys == null || f.dia == null) { delete f.sys; delete f.dia; } }
      else if (a != null) rejected.push('bp');
    } else if (h.field === 'glu' && f.glu == null) set('glu', pick(h, 1)[0]);
    else if (h.field === 'ht' && f.ht == null) { const m = FEET.exec(h.after); set('ht', m ? cmFromFeet(m) : pick(h, 1)[0]); }
    else if (h.field === 'wt' && f.wt == null) set('wt', pick(h, 1)[0]);
    else if (h.field === 'waist' && f.waist == null) { const v = pick(h, 1)[0]; set('waist', v != null && v <= 60 ? cmFromInches(v) : v); }
  }
  // no keyword said: a clear "150/95" or "150 by 95", "70 kg", "5 feet 6 inches"
  if (f.sys == null) { const m = /(\d{2,3})\s*(?:\/|by|over|బై|పై|మీద)\s*(\d{2,3})/.exec(s); if (m && +m[1] > +m[2] && inRange('sys', +m[1]) && inRange('dia', +m[2])) { f.sys = +m[1]; f.dia = +m[2]; } }
  if (f.wt == null) { const m = /(\d{2,3}(?:\.\d)?)\s*(?:kgs?|kilos?|కిలో\S*|కేజీ\S*)/.exec(s); if (m) set('wt', +m[1]); }
  if (f.ht == null) { const m = FEET.exec(s); if (m) set('ht', cmFromFeet(m)); }

  if (f.glu != null) {
    if (/fasting|పరగడుపు|పరగడుపున|ఖాళీ కడుపు|ఉపవాస|ఫాస్టింగ్/.test(s)) f.gtype = 'fasting';
    else if (/random|రాండమ్|తిన్న తర్వాత|తిన్నాక|భోజనం తర్వాత|భోజనం చేశాక|after (?:food|meal|eating)/.test(s)) f.gtype = 'random';
  }
  if (/వ్యాయామం చేయను|నడవను|కూర్చొని|కూర్చుని|ఎక్సర్సైజ్ లేదు|no exercise|mostly sitting|sedentary|శారీరక శ్రమ లేదు/.test(s)) f.act = 'none';
  else if (/రోజూ వ్యాయామం|రోజు వ్యాయామం|జిమ్|regular exercise|exercise daily|రోజూ పరుగు|రోజూ ఎక్సర్సైజ్/.test(s)) f.act = 'active';
  else if (/కొంచెం నడక|నడుస్తాను|నడక|walking|some walking|walk/.test(s)) f.act = 'some';

  const dia = '(?:షుగర్|సుగర్|మధుమేహం|డయాబెటిస్|sugar|diabetes)', par = '(?:అమ్మ|నాన్న|తల్లి|తండ్రి|అమ్మా|నాన్నా|mother|father|parents?)';
  if (new RegExp(`(?:ఇద్దరి|both|ఇద్దరూ)[^]{0,25}${dia}|${dia}[^]{0,25}(?:ఇద్దరి|both)`).test(s) && new RegExp(par).test(s)) f.fam = 'both';
  else if (new RegExp(`${par}[^]{0,22}${dia}|${dia}[^]{0,22}${par}`).test(s) && !NEG.test(s.slice(s.search(new RegExp(par)), s.search(new RegExp(par)) + 30))) f.fam = 'one';

  const tob = /పొగ తాగ|పొగాకు|సిగరెట్|సిగరేట్|బీడీ|గుట్కా|జర్దా|tobacco|smok|cigarette|beedi|gutka|ఖైనీ/;
  if (tob.test(s)) f.tob = positive(s, tob);

  for (const [k, re] of Object.entries(SYMPTOMS)) if (positive(s, re)) sym[k] = true;
  if (Object.keys(sym).length) f.sym = sym;
  return { fields: f, rejected: [...new Set(rejected)], text: s };
}

/* ---------- step by step ---------- */
export const STEPS = [
  { k: 'bp', en: 'What is your blood pressure? Say the top number and the bottom number.', te: 'మీ బీపీ ఎంత? పై సంఖ్య, కింది సంఖ్య చెప్పండి.' },
  { k: 'glu', en: 'What is your blood sugar? Say the number. Say skip if you do not know.', te: 'మీ షుగర్ ఎంత? సంఖ్య చెప్పండి. తెలియకపోతే "తరువాత" అనండి.' },
  { k: 'chest', en: 'Do you have chest pain or pressure right now?', te: 'ఇప్పుడు ఛాతీలో నొప్పి లేదా బిగుతు ఉందా?' },
  { k: 'breath', en: 'Are you having trouble breathing?', te: 'ఊపిరి తీసుకోవడంలో ఇబ్బంది ఉందా?' },
  { k: 'stroke', en: 'Face drooping, arm weakness or slurred speech?', te: 'ముఖం వంకర, చేయి బలహీనం లేదా మాట తడబాటు ఉందా?' },
  { k: 'ht', en: 'How tall are you? Say in centimetres, or feet and inches.', te: 'మీ ఎత్తు ఎంత? సెంటీమీటర్లలో, లేదా అడుగులు అంగుళాలలో చెప్పండి.' },
  { k: 'wt', en: 'What is your weight in kilograms?', te: 'మీ బరువు ఎన్ని కిలోలు?' },
  { k: 'waist', en: 'What is your waist size? Centimetres or inches.', te: 'మీ నడుము కొలత ఎంత? సెంటీమీటర్లు లేదా అంగుళాలు.' },
  { k: 'tob', en: 'Do you use tobacco, bidi or cigarettes?', te: 'మీరు పొగాకు, బీడీ లేదా సిగరెట్ వాడతారా?' },
  { k: 'thirst', en: 'Unusual thirst or passing urine very often?', te: 'విపరీతమైన దాహం లేదా తరచుగా మూత్రం వస్తోందా?' },
  { k: 'vision', en: 'Is your vision blurred?', te: 'చూపు మసకగా ఉందా?' },
  { k: 'act', en: 'Do you exercise regularly, walk a little, or mostly sit?', te: 'మీరు రోజూ వ్యాయామం చేస్తారా, కొంచెం నడుస్తారా, లేక ఎక్కువగా కూర్చుంటారా?' },
  { k: 'fam', en: 'Do your parents have diabetes? None, one, or both?', te: 'అమ్మ నాన్నలకు షుగర్ ఉందా? ఎవరికీ లేదు, ఒకరికి, లేక ఇద్దరికీ?' }
];
const YES = /అవును|అవునండి|ఔను|ఉంది|ఉన్నాయి|ఉందండి|ఉన్నది|\byes\b|\byeah\b|\bhave\b/, NO = /లేదు|లేవు|లేదండి|కాదు|వద్దు|\bno\b|\bnone\b|\bnot\b/;
const SKIP = /తరువాత|తర్వాత|తెలియదు|తెలియదండి|స్కిప్|వదిలేయండి|\bskip\b|don'?t know|not sure|next/;

/** Parse one spoken answer. Returns { skipped } , { ok:true, fields } or { ok:false } to ask again. */
export function parseAnswer(step, raw) {
  const s = normalize(raw);
  if (!s) return { ok: false };
  if (SKIP.test(s) && !/\d/.test(s)) return { ok: true, skipped: true, fields: {} };
  const one = (k, v) => (v != null && inRange(k, v) ? { ok: true, fields: { [k]: v } } : { ok: false });
  switch (step) {
    case 'bp': { const r = parseSpeech(`bp ${s}`).fields; if (r.sys != null) return { ok: true, fields: { sys: r.sys, dia: r.dia } }; const n = nums(s); return n.length >= 2 && n[0] > n[1] && inRange('sys', n[0]) && inRange('dia', n[1]) ? { ok: true, fields: { sys: n[0], dia: n[1] } } : { ok: false }; }
    case 'glu': { const f = parseSpeech(`sugar ${s}`).fields; return f.glu != null ? { ok: true, fields: { glu: f.glu, ...(f.gtype ? { gtype: f.gtype } : {}) } } : { ok: false }; }
    case 'ht': { const m = FEET.exec(s); if (m) return one('ht', cmFromFeet(m)); const n = nums(s)[0]; return one('ht', n != null && n < 10 ? Math.round(n * 30.48) : n); }
    case 'wt': return one('wt', nums(s)[0]);
    case 'waist': { const n = nums(s)[0]; return one('waist', n != null && n <= 60 ? cmFromInches(n) : n); }
    case 'act': return /వ్యాయామం చేయను|కూర్చొ|sitting|mostly sit|no exercise/.test(s) ? { ok: true, fields: { act: 'none' } } : /రోజూ|regular|daily|gym|జిమ్/.test(s) ? { ok: true, fields: { act: 'active' } } : /కొంచెం|నడ|walk|little|some/.test(s) ? { ok: true, fields: { act: 'some' } } : { ok: false };
    case 'fam': return /ఇద్దరి|both|రెండు/.test(s) ? { ok: true, fields: { fam: 'both' } } : /ఒకరి|ఒక్కరి|\bone\b|అమ్మకు|నాన్నకు|తల్లికి|తండ్రికి/.test(s) ? { ok: true, fields: { fam: 'one' } } : /ఎవరికీ|లేదు|\bnone\b|\bno\b|నో/.test(s) ? { ok: true, fields: { fam: 'none' } } : { ok: false };
    default: {
      const yes = YES.test(s), no = NO.test(s);
      if (yes === no) return { ok: false }; // neither or both: ask again rather than guess about a symptom
      return { ok: true, fields: step === 'tob' ? { tob: yes } : { sym: { [step]: yes } } };
    }
  }
}

/* ---------- read-back ---------- */
const LABEL = {
  en: { bp: 'Blood pressure', glu: 'Sugar', ht: 'Height', wt: 'Weight', waist: 'Waist', act: 'Activity', fam: 'Parents with diabetes', tob: 'Tobacco', chest: 'Chest pain', breath: 'Trouble breathing', stroke: 'Stroke signs', thirst: 'Thirst or frequent urine', vision: 'Blurred vision', yes: 'yes', no: 'no', fasting: 'fasting', random: 'random', active: 'regular exercise', some: 'some walking', none: 'none', one: 'one', both: 'both' },
  te: { bp: 'బీపీ', glu: 'షుగర్', ht: 'ఎత్తు', wt: 'బరువు', waist: 'నడుము', act: 'కార్యకలాపం', fam: 'తల్లిదండ్రులకు షుగర్', tob: 'పొగాకు', chest: 'ఛాతీ నొప్పి', breath: 'ఊపిరి ఇబ్బంది', stroke: 'స్ట్రోక్ సంకేతాలు', thirst: 'దాహం లేదా తరచు మూత్రం', vision: 'చూపు మసక', yes: 'ఉంది', no: 'లేదు', fasting: 'పరగడుపు', random: 'రాండమ్', active: 'రోజూ వ్యాయామం', some: 'కొంచెం నడక', none: 'ఎవరికీ లేదు', one: 'ఒకరికి', both: 'ఇద్దరికీ' }
};
/** [{ key, label, value }] for the "I understood" list. */
export function describe(fields, lang = 'en') {
  const L = LABEL[lang === 'te' ? 'te' : 'en'], out = [];
  if (fields.sys != null && fields.dia != null) out.push({ key: 'bp', label: L.bp, value: `${fields.sys}/${fields.dia}` });
  if (fields.glu != null) out.push({ key: 'glu', label: L.glu, value: `${fields.glu}${fields.gtype ? ` (${L[fields.gtype]})` : ''}` });
  if (fields.ht != null) out.push({ key: 'ht', label: L.ht, value: `${fields.ht} cm` });
  if (fields.wt != null) out.push({ key: 'wt', label: L.wt, value: `${fields.wt} kg` });
  if (fields.waist != null) out.push({ key: 'waist', label: L.waist, value: `${fields.waist} cm` });
  if (fields.act) out.push({ key: 'act', label: L.act, value: L[fields.act] });
  if (fields.fam) out.push({ key: 'fam', label: L.fam, value: L[fields.fam] });
  if (fields.tob != null) out.push({ key: 'tob', label: L.tob, value: fields.tob ? L.yes : L.no });
  for (const k of Object.keys(fields.sym || {})) out.push({ key: k, label: L[k], value: fields.sym[k] ? L.yes : L.no });
  return out;
}
