'use strict';
/**
 * AI features. Every feature is grounded in structured data computed by the rules engine and has a deterministic fallback,
 * so the system keeps working with no API key or no internet.
 * Safety rules that never depend on the model:
 *  - red-flag symptoms in a chat message always get the emergency reply first
 *  - the model never diagnoses, never gives drug doses, and every note it drafts is edited by a doctor before saving
 */
const { generate, AIUnavailable } = require('./provider');
const { LABEL, ACTIONS, reasons } = require('../services/risk');

const LANG_NAME = { en: 'English', te: 'Telugu (use Telugu script)' };

const SAFETY = `You are the Jeevan Kavach health assistant for rural families in Andhra Pradesh, India.
Rules: you give screening guidance, not a diagnosis. Never prescribe medicines or doses. Never say a condition is ruled out.
If anything sounds serious (chest pain, trouble breathing, face droop, sudden weakness, heavy bleeding, fainting, very high BP or sugar) tell the person to call 108 now.
Encourage seeing a doctor for any high or urgent result. Use short, simple sentences a village family can follow. Do not use markdown.`;

/* ---------- red flag guard (deterministic) ---------- */
const RED = [
  /chest (pain|pressure|tight)/i, /pain in (my )?chest/i, /(can'?t|cannot|unable to|difficulty|trouble) breath/i, /short(ness)? of breath/i, /breathless/i,
  /face (droop|drooping)|slurred|speech (problem|trouble)|one side.*(weak|numb)|sudden(ly)? weak/i, /faint(ed|ing)?|unconscious|collaps/i,
  /heavy bleeding|vomiting blood|blood in (stool|vomit)/i, /heart attack|stroke/i, /suicid|end my life|kill myself/i,
  /ఛాతీ|గుండె నొప్పి|ఊపిరి|స్పృహ|పక్షవాతం|మాట తడబ|రక్తస్రావం/
];
const detectRedFlag = (msg) => RED.some((r) => r.test(msg || ''));

const EMERGENCY = {
  en: 'This sounds serious. Call 108 now or go to the nearest hospital. Do not wait. Ask someone to stay with you. You can press the SOS tab to alert your family and the nearest hospital.',
  te: 'ఇది తీవ్రమైన సమస్యలా ఉంది. వెంటనే 108కి కాల్ చేయండి లేదా దగ్గరి ఆసుపత్రికి వెళ్లండి. ఆలస్యం చేయవద్దు. ఎవరినైనా మీ దగ్గర ఉండమని అడగండి. SOS ట్యాబ్ నొక్కి కుటుంబానికి, ఆసుపత్రికి సమాచారం ఇవ్వవచ్చు.'
};
const SELF_HARM = /suicid|end my life|kill myself/i;
const SELF_HARM_REPLY = 'I am sorry you are going through this. You do not have to handle it alone. Please call a trusted person now. In India you can call Tele-MANAS at 14416 or 1-800-891-4416 (free, 24 hours), or 112 in an emergency.';

/* ---------- 1. explain a screening ---------- */
const TE_LEVEL = { normal: 'తక్కువ ప్రమాదం', moderate: 'మధ్యస్థ ప్రమాదం', high: 'అధిక ప్రమాదం', urgent: 'అత్యవసరం' };
const TE_ACTION = {
  urgent: 'వెంటనే 108కి కాల్ చేయండి లేదా దగ్గరి ఆసుపత్రికి వెళ్లండి.',
  high: 'వారం లోపల టెలి కన్సల్ట్ బుక్ చేయండి. ఉప్పు తగ్గించండి, పొగాకు మానండి, రోజూ 30 నిమిషాలు నడవండి.',
  moderate: 'జీవనశైలి మార్చుకుని 6 నెలల్లో మళ్లీ పరీక్ష చేయించుకోండి.',
  normal: 'చురుకుగా ఉండండి, సమతుల్య ఆహారం తీసుకోండి, ఏడాదికి ఒకసారి పరీక్ష చేయించుకోండి.'
};

function explainFallback(screening, lang) {
  const { input, result } = screening;
  if (lang === 'te') {
    const bits = [];
    if (input.sys) bits.push(`రక్తపోటు ${input.sys}/${input.dia}`);
    if (input.glu) bits.push(`చక్కెర ${input.glu} mg/dL`);
    return `మీ ఫలితం: ${TE_LEVEL[result.level]}. ${bits.join(', ')}${bits.length ? '. ' : ''}${TE_ACTION[result.level]} ఇది పరీక్ష సూచన మాత్రమే, రోగ నిర్ధారణ కాదు. డాక్టర్ ప్రతి ఫలితాన్ని సమీక్షిస్తారు.`;
  }
  const top = reasons(input, result).filter((r) => r.level !== 'normal').slice(0, 2).map((r) => r.text).join(' ');
  return `Your result is ${LABEL[result.level].toLowerCase()}. ${top} ${ACTIONS[result.level][0]} This is a screening aid, not a diagnosis. A doctor reviews every high or urgent result.`.replace(/\s+/g, ' ').trim();
}

async function explainScreening({ patient, screening, lang = 'en' }) {
  const facts = { age: patient.age, sex: patient.sex, level: screening.result.level, input: screening.input, reasons: reasons(screening.input, screening.result), next_steps: ACTIONS[screening.result.level] };
  try {
    const r = await generate({
      kind: 'explain', maxTokens: 350, system: SAFETY,
      messages: [{ role: 'user', content: `Explain this screening result to the patient in ${LANG_NAME[lang] || 'English'}, in under 110 words. Say what the numbers mean, what to do next, and that a doctor will review it. Use only these facts.\n${JSON.stringify(facts)}` }]
    });
    return { text: r.text.trim(), source: 'ai', provider: r.provider };
  } catch (e) {
    if (!(e instanceof AIUnavailable)) throw e;
    return { text: explainFallback(screening, lang), source: 'rules', provider: null };
  }
}

/* ---------- 2. assistant chat ---------- */
function assistantFallback(message, lang, latest) {
  const m = (message || '').toLowerCase();
  const lvl = latest && latest.result.level;
  if (/bp|pressure|రక్తపోటు/.test(m)) return lang === 'te' ? 'రక్తపోటు 140/90 లేదా అంతకంటే ఎక్కువ ఉంటే అధికంగా పరిగణిస్తారు. ఉప్పు తగ్గించండి, రోజూ నడవండి, ఖచ్చితమైన కొలత కోసం ఆరోగ్య కార్యకర్తను కలవండి.' : 'A blood pressure of 140/90 or above is considered high. Cut down salt, walk daily, and get it measured again by your health volunteer. If it stays high, book a teleconsult.';
  if (/sugar|diabet|చక్కెర|మధుమేహం/.test(m)) return lang === 'te' ? 'ఖాళీ కడుపుతో చక్కెర 126 mg/dL లేదా ఎక్కువైతే డయాబెటిస్ పరిధి. పరీక్ష చేయించుకుని డాక్టర్‌ను సంప్రదించండి.' : 'A fasting sugar of 126 mg/dL or more is in the diabetes range. Get a test and talk to a doctor. Walk after meals and cut sweets and sweet drinks.';
  if (/appoint|doctor|consult|డాక్టర్/.test(m)) return lang === 'te' ? 'Teleconsult ట్యాబ్‌లో డాక్టర్‌ను, సమయాన్ని ఎంచుకుని బుక్ చేయండి.' : 'Open the Teleconsult tab, pick a doctor and a time, and book. It is free.';
  if (/insur|cover|claim|బీమా/.test(m)) return lang === 'te' ? 'Cover ట్యాబ్‌లో మీ అర్హతను చూడండి. క్లెయిమ్ ఆసుపత్రిలో క్యాష్‌లెస్‌గా జరుగుతుంది.' : 'Open the Cover tab to check your schemes. Treatment at network hospitals is cashless.';
  const tail = lvl && lvl !== 'normal' ? (lang === 'te' ? ` మీ తాజా పరీక్ష: ${TE_LEVEL[lvl]}.` : ` Your latest check shows ${LABEL[lvl].toLowerCase()}.`) : '';
  return (lang === 'te' ? 'నేను సాధారణ ఆరోగ్య సలహా ఇవ్వగలను, రోగ నిర్ధారణ చేయలేను. రక్తపోటు, చక్కెర, అపాయింట్‌మెంట్ లేదా బీమా గురించి అడగండి.' : 'I can give general health guidance, not a diagnosis. Ask me about blood pressure, sugar, booking a doctor or your cover.') + tail;
}

async function assistantReply({ patient, latest, history, message, lang = 'en' }) {
  if (SELF_HARM.test(message)) return { reply: SELF_HARM_REPLY, source: 'safety', red_flag: true, actions: [] };
  if (detectRedFlag(message)) return { reply: EMERGENCY[lang] || EMERGENCY.en, source: 'safety', red_flag: true, actions: ['sos'] };
  const ctx = latest ? { latest_level: latest.result.level, bp: `${latest.input.sys}/${latest.input.dia}`, sugar: latest.input.glu || null, age: patient.age, sex: patient.sex } : { age: patient.age, sex: patient.sex, note: 'no screening yet' };
  try {
    const r = await generate({
      kind: 'assistant', maxTokens: 300,
      system: `${SAFETY}\nPatient context (do not repeat it back unless useful): ${JSON.stringify(ctx)}\nReply in ${LANG_NAME[lang] || 'English'}. Under 90 words. If useful, point to an app tab: Risk check, Teleconsult, Cover, SOS, Rehab, Wearable.`,
      messages: [...history.slice(-8).map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: h.body })), { role: 'user', content: message }]
    });
    return { reply: r.text.trim(), source: 'ai', provider: r.provider, red_flag: false, actions: suggest(message) };
  } catch (e) {
    if (!(e instanceof AIUnavailable)) throw e;
    return { reply: assistantFallback(message, lang, latest), source: 'rules', red_flag: false, actions: suggest(message) };
  }
}
function suggest(msg) {
  const m = (msg || '').toLowerCase(), a = [];
  if (/doctor|appoint|consult/.test(m)) a.push('care');
  if (/insur|cover|claim/.test(m)) a.push('cover');
  if (/bp|pressure|sugar|diabet|check/.test(m)) a.push('risk');
  return a;
}

/* ---------- 3. consult note draft for the doctor ---------- */
function draftFallback(screening) {
  const lv = screening ? screening.result.level : 'normal';
  const bp = screening ? `${screening.input.sys}/${screening.input.dia}` : 'not measured';
  return {
    impression: screening ? `Screening shows ${LABEL[lv].toLowerCase()} (BP ${bp}${screening.input.glu ? `, sugar ${screening.input.glu} mg/dL` : ''}).` : 'No screening on file.',
    advice: lv === 'urgent' ? 'Needs same-day hospital assessment.' : lv === 'high' ? 'Reduce salt, stop tobacco, walk 30 minutes daily. Repeat BP in 1 week. Further tests as the doctor decides.' : 'Lifestyle advice and routine recheck.',
    followUpDays: lv === 'urgent' ? 1 : lv === 'high' ? 14 : lv === 'moderate' ? 90 : 365
  };
}
async function draftNote({ patient, screening, messages }) {
  const base = draftFallback(screening);
  try {
    const r = await generate({
      kind: 'draft', json: true, maxTokens: 450,
      system: 'You help a doctor write a short consult note. Return only JSON with keys impression (string), advice (string), followUpDays (integer). Use only the facts given. Do not invent measurements. Do not give drug names or doses. The doctor will edit before saving.',
      messages: [{ role: 'user', content: JSON.stringify({ patient: { age: patient.age, sex: patient.sex }, screening: screening ? { level: screening.result.level, input: screening.input, reasons: reasons(screening.input, screening.result) } : null, chat: messages.map((m) => `${m.sender_role}: ${m.body}`) }) }]
    });
    const j = JSON.parse(r.text.replace(/^```json\s*|```$/g, '').trim());
    return { impression: String(j.impression || base.impression).slice(0, 300), advice: String(j.advice || base.advice).slice(0, 400), followUpDays: Number.isInteger(j.followUpDays) ? Math.max(0, Math.min(365, j.followUpDays)) : base.followUpDays, source: 'ai', provider: r.provider };
  } catch (e) {
    if (!(e instanceof AIUnavailable) && !(e instanceof SyntaxError)) throw e;
    return { ...base, source: 'rules', provider: null };
  }
}


/* ---------- 4. family health summary ---------- */
const DIAGNOSIS_WORDS = /\b(you|he|she|they)\s+(have|has|are|is)\s+(diabet|hypertens|high blood pressure)|\b(is|are)\s+diabetic|\bdiagnosed with\b|suffering from/i;
function familyFallback(family, lang) {
  const s = family.summary; const names = s.attention.slice(0, 4).map((a) => a.name).join(', ');
  if (lang === 'te') {
    return `కుటుంబంలో ${s.total} మందిలో ${s.checked} మందికి పరీక్ష జరిగింది. ${names ? `శ్రద్ధ అవసరమైనవారు: ${names}. ` : 'ప్రస్తుతం ప్రత్యేక హెచ్చరికలు లేవు. '}${s.overdue.length ? `${s.overdue.length} మందికి పరీక్ష ఆలస్యమైంది లేదా ఇంకా జరగలేదు. ` : ''}ఇవి పరీక్ష సూచనలు మాత్రమే, రోగ నిర్ధారణ కాదు. ఈ రీడింగ్‌లను డాక్టర్‌కు చూపించి వారి నిర్ధారణ తీసుకోండి.`;
  }
  return `${s.checked} of ${s.total} family members have a check on record. ${names ? `These people need attention: ${names}. ` : 'No special flags right now. '}${s.overdue.length ? `${s.overdue.length} adult(s) are overdue for a checkup or have never been checked. ` : ''}These are screening flags, not a diagnosis. Please show these readings to a doctor, who will confirm what they mean.`;
}
async function explainFamily({ family, lang = 'en' }) {
  const facts = { summary: { total: family.summary.total, checked: family.summary.checked, counts: family.summary.counts, notes: family.summary.notes, overdue: family.summary.overdue },
    members: family.members.map((m) => ({ name: m.name, relation: m.relation, age: m.age, level: m.latest && m.latest.label, doctor_reviewed: m.validated, flags: m.flags.map((f) => f.text), checkup: m.checkup.status, suggestions: m.recommendations.map((x) => x.text) })) };
  try {
    const r = await generate({
      kind: 'explain', maxTokens: 450, system: SAFETY,
      messages: [{ role: 'user', content: `Summarise this family's health screening in ${LANG_NAME[lang] || 'English'}, in under 140 words. Name who needs attention and why, mention missed checkups, and give 2 simple next steps. Every finding is a screening flag, never a diagnosis: do not say anyone has a disease. Say a doctor must confirm. Use only these facts.\n${JSON.stringify(facts)}` }]
    });
    const text = r.text.trim();
    if (DIAGNOSIS_WORDS.test(text)) return { text: familyFallback(family, lang), source: 'rules', provider: null };
    return { text, source: 'ai', provider: r.provider };
  } catch (e) {
    if (!(e instanceof AIUnavailable)) throw e;
    return { text: familyFallback(family, lang), source: 'rules', provider: null };
  }
}

module.exports = { explainFamily, familyFallback, explainScreening, assistantReply, draftNote, detectRedFlag, explainFallback, draftFallback };
