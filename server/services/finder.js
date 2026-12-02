'use strict';
/**
 * Scheme finder: transparent rules, no AI. Every result carries its reasons so the person (and the ASHA) can see why.
 * Rules are indicative and change; each result tells the user to confirm at the village/ward secretariat, PHC or an
 * Ayushman Mitra desk. Text is bilingual: { en, te }.
 *
 * Inputs: card ('white'|'pink'|'none'), income (₹ per year or null), size, eldest_age (or null), has70 (legacy flag),
 *         pmjay ('yes'|'no'|'unknown'), staff ('none'|'cghs'|'esic'|'echs_capf')
 */
const INCOME_LIMIT = 500000;   // Dr. NTR Vaidya Seva: family income up to ₹5 lakh a year
const SENIOR_AGE = 70;         // Ayushman Vay Vandana: 70 or above (Aadhaar age), no income limit

const L = (en, te) => ({ en, te });
const inr = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
const ORDER = { likely: 0, maybe: 1, unlikely: 2 };

function ntr(i) {
  const white = i.card === 'white';
  const known = i.income != null;
  const over = known && i.income > INCOME_LIMIT;
  const reasons = [];
  let status;
  if (over) {
    status = 'unlikely';
    reasons.push(L(`Family income ${inr(i.income)} is above the ₹5 lakh a year limit.`, `కుటుంబ ఆదాయం ${inr(i.income)} — ఏడాదికి ₹5 లక్షల పరిమితి కంటే ఎక్కువ.`));
  } else if (white) {
    status = 'likely';
    reasons.push(L('White ration card families are the core group of this scheme.', 'తెల్ల రేషన్ కార్డు కుటుంబాలు ఈ పథకానికి ప్రధాన లబ్ధిదారులు.'));
    if (known) reasons.push(L(`Income ${inr(i.income)} is within the ₹5 lakh limit.`, `ఆదాయం ${inr(i.income)} — ₹5 లక్షల పరిమితిలోనే ఉంది.`));
  } else {
    status = 'maybe';
    reasons.push(L(`No white ration card, but families with income up to ₹5 lakh a year can qualify${known ? ` (yours: ${inr(i.income)})` : ' — add your income to check'}.`,
      `తెల్ల రేషన్ కార్డు లేదు, కానీ ఏడాదికి ₹5 లక్షల లోపు ఆదాయం ఉన్న కుటుంబాలు అర్హులు కావచ్చు${known ? ` (మీది: ${inr(i.income)})` : ' — ఆదాయం ఇచ్చి సరిచూడండి'}.`));
  }
  return {
    key: 'ntr',
    name: L('Dr. NTR Vaidya Seva (Aarogyasri)', 'డా. ఎన్‌టీఆర్ వైద్య సేవ (ఆరోగ్యశ్రీ)'),
    status, reasons,
    cover: L('Cashless treatment at network hospitals. Headline cover is up to ₹25 lakh per family per year (insurer pays the first ₹2.5 lakh, the Trust pays above that). Confirm the current limit at your Aarogya Mitra desk.',
      'నెట్‌వర్క్ ఆసుపత్రుల్లో నగదు రహిత చికిత్స. కుటుంబానికి ఏడాదికి ₹25 లక్షల వరకు (మొదటి ₹2.5 లక్షలు బీమా సంస్థ, ఆపైన ట్రస్ట్). ప్రస్తుత పరిమితిని ఆరోగ్య మిత్ర వద్ద నిర్ధారించుకోండి.'),
    steps: [
      L('Take Aadhaar and the ration card to your village or ward secretariat, or to the Aarogya Mitra desk at a network hospital.', 'ఆధార్, రేషన్ కార్డుతో గ్రామ/వార్డు సచివాలయానికి లేదా నెట్‌వర్క్ ఆసుపత్రిలోని ఆరోగ్య మిత్ర వద్దకు వెళ్లండి.'),
      L('Ask for your health card to be checked or issued.', 'మీ హెల్త్ కార్డు సరిచూసి ఇవ్వమని అడగండి.'),
      L('At the hospital, the Aarogya Mitra sends the pre-authorisation request. You can also start it here.', 'ఆసుపత్రిలో ఆరోగ్య మిత్ర ప్రీ-ఆథరైజేషన్ పంపుతారు. ఇక్కడ కూడా మొదలుపెట్టవచ్చు.')
    ],
    docs: [L('Aadhaar card', 'ఆధార్ కార్డు'), L(white ? 'White ration card' : 'Income certificate', white ? 'తెల్ల రేషన్ కార్డు' : 'ఆదాయ ధృవీకరణ పత్రం')]
  };
}

function pmjay(i) {
  const reasons = [];
  let status;
  if (i.pmjay === 'yes') {
    status = 'likely';
    reasons.push(L('You said your family is on the PM-JAY list.', 'మీ కుటుంబం PM-JAY జాబితాలో ఉందని చెప్పారు.'));
  } else if (i.pmjay === 'no') {
    status = 'unlikely';
    reasons.push(L('You said the family is not on the PM-JAY list. Lists are updated, so you can ask again.', 'కుటుంబం PM-JAY జాబితాలో లేదని చెప్పారు. జాబితాలు మారుతుంటాయి, మళ్ళీ అడగవచ్చు.'));
  } else {
    status = 'maybe';
    reasons.push(L('Not checked yet. PM-JAY uses a government list, not your income, so only the list can tell.', 'ఇంకా సరిచూడలేదు. PM-JAY ప్రభుత్వ జాబితా ఆధారంగా ఉంటుంది, ఆదాయం ఆధారంగా కాదు — జాబితాలో పేరు చూడాలి.'));
  }
  return {
    key: 'pmjay',
    name: L('Ayushman Bharat PM-JAY', 'ఆయుష్మాన్ భారత్ PM-JAY'),
    status, reasons,
    cover: L(`Up to ₹5 lakh per family per year, cashless, at empanelled hospitals${i.size > 1 ? `, shared by all ${i.size} family members` : ''}.`,
      `కుటుంబానికి ఏడాదికి ₹5 లక్షల వరకు, ఎంపానెల్ ఆసుపత్రుల్లో నగదు రహితం${i.size > 1 ? `, ${i.size} మంది కుటుంబ సభ్యులు పంచుకుంటారు` : ''}.`),
    steps: [
      L('Check your name at mera.pmjay.gov.in, call 14555, or ask at the Ayushman Mitra desk of any empanelled hospital.', 'mera.pmjay.gov.in లో పేరు చూడండి, 14555 కు కాల్ చేయండి, లేదా ఎంపానెల్ ఆసుపత్రిలోని ఆయుష్మాన్ మిత్ర వద్ద అడగండి.'),
      L('If listed, get your Ayushman card made with Aadhaar e-KYC.', 'జాబితాలో ఉంటే ఆధార్ e-KYC తో ఆయుష్మాన్ కార్డు తీసుకోండి.')
    ],
    docs: [L('Aadhaar card', 'ఆధార్ కార్డు'), L('Ration card', 'రేషన్ కార్డు')]
  };
}

function vayVandana(i) {
  const age = i.eldest_age != null ? i.eldest_age : (i.has70 ? SENIOR_AGE : null);
  const reasons = [];
  let status;
  if (age != null && age >= SENIOR_AGE) {
    status = 'likely';
    reasons.push(L(`A family member is ${age}: aged 70 or above, no income limit.`, `కుటుంబ సభ్యులకు ${age} సంవత్సరాలు: 70 పైబడినవారికి ఆదాయ పరిమితి లేదు.`));
    if (i.staff === 'cghs') reasons.push(L('You have CGHS. You must choose one scheme once, and it cannot be reversed. Ask your CGHS office before choosing.', 'మీకు CGHS ఉంది. ఒక పథకాన్ని ఒకసారి ఎంచుకోవాలి, తర్వాత మార్చలేరు. ఎంచుకునే ముందు CGHS కార్యాలయంలో అడగండి.'));
    else if (i.staff === 'echs_capf') reasons.push(L('You have ECHS or CAPF cover. Ask that scheme\'s office whether you can also use Vay Vandana.', 'మీకు ECHS/CAPF కవర్ ఉంది. Vay Vandana కూడా వాడవచ్చో ఆ కార్యాలయంలో అడగండి.'));
    else if (i.staff === 'esic') reasons.push(L('ESIC cover does not stop you from enrolling.', 'ESIC కవర్ ఉన్నా నమోదు చేసుకోవచ్చు.'));
    reasons.push(L('Private insurance does not stop you from enrolling either.', 'ప్రైవేట్ బీమా ఉన్నా నమోదు చేసుకోవచ్చు.'));
  } else if (age != null && age >= 65) {
    status = 'unlikely';
    reasons.push(L(`Eldest member is ${age}. This cover starts at 70 (age as printed on Aadhaar).`, `పెద్దవారికి ${age} సంవత్సరాలు. ఈ కవర్ 70 నుండి (ఆధార్‌లో ఉన్న వయస్సు ప్రకారం).`));
  } else {
    status = 'unlikely';
    reasons.push(L('No family member aged 70 or above.', '70 ఏళ్లు పైబడిన కుటుంబ సభ్యులు లేరు.'));
  }
  return {
    key: 'vay_vandana',
    name: L('Ayushman Vay Vandana (70+)', 'ఆయుష్మాన్ వయ వందన (70+)'),
    status, reasons,
    cover: L('₹5 lakh per family per year for members aged 70+, shared if two or more seniors are in the family. A senior already in PM-JAY gets this as a top-up (the rest of the family keeps their existing cover). Each senior gets a separate card.',
      '70+ వయస్సు వారికి కుటుంబానికి ఏడాదికి ₹5 లక్షలు; ఇద్దరు అంతకంటే ఎక్కువ పెద్దవారుంటే పంచుకుంటారు. ఇప్పటికే PM-JAY ఉన్నవారికి ఇది అదనపు కవర్ (మిగతా కుటుంబానికి ఉన్న కవర్ అలాగే ఉంటుంది). ప్రతి పెద్దవారికి వేరే కార్డు.'),
    steps: [
      L('Take the senior\'s Aadhaar to the PHC, an Ayushman Mitra desk, or enrol on the Ayushman app. Aadhaar e-KYC is required.', 'పెద్దవారి ఆధార్‌తో PHC లేదా ఆయుష్మాన్ మిత్ర వద్దకు వెళ్లండి, లేదా ఆయుష్మాన్ యాప్‌లో నమోదు చేయండి. ఆధార్ e-KYC తప్పనిసరి.'),
      L('Other seniors in the family can be added afterwards.', 'కుటుంబంలోని ఇతర పెద్దవారిని తర్వాత చేర్చవచ్చు.')
    ],
    docs: [L('Aadhaar card (age on Aadhaar is used)', 'ఆధార్ కార్డు (ఆధార్‌లోని వయస్సు వాడతారు)')]
  };
}

function apUniversal() {
  return {
    key: 'ap_universal',
    name: L('AP universal health policy', 'ఏపీ యూనివర్సల్ హెల్త్ పాలసీ'),
    status: 'maybe',
    reasons: [L('Approved by the AP Cabinet in 2025 for all families. Enrolment and rollout details were not confirmed when this app was written.', '2025లో ఏపీ కేబినెట్ అన్ని కుటుంబాలకు ఆమోదించింది. ఈ యాప్ రాసే సమయానికి నమోదు, అమలు వివరాలు ధృవీకరణ కాలేదు.')],
    cover: L('Headline cover up to ₹25 lakh per family per year (insurer up to ₹2.5 lakh, Dr. NTR Vaidya Seva Trust above that).', 'కుటుంబానికి ఏడాదికి ₹25 లక్షల వరకు (₹2.5 లక్షల వరకు బీమా సంస్థ, ఆపైన డా. ఎన్‌టీఆర్ వైద్య సేవ ట్రస్ట్).'),
    steps: [L('Ask at your village or ward secretariat whether it has started in your area and what is needed to enrol.', 'మీ ప్రాంతంలో ప్రారంభమైందా, నమోదుకు ఏమి కావాలో గ్రామ/వార్డు సచివాలయంలో అడగండి.')],
    docs: []
  };
}

function pilot(i) {
  return {
    key: 'pilot',
    name: L('Jeevan Kavach pilot model (proposed)', 'జీవన్ కవచ్ పైలట్ మోడల్ (ప్రతిపాదన)'),
    status: 'maybe', proposed: true,
    reasons: [i.card === 'white'
      ? L('Proposed: premium fully paid by the government for vulnerable families.', 'ప్రతిపాదన: బలహీన కుటుంబాలకు ప్రీమియం పూర్తిగా ప్రభుత్వమే చెల్లిస్తుంది.')
      : L('Proposed: graded premium subsidy, level to be set by the pilot.', 'ప్రతిపాదన: దశలవారీ ప్రీమియం సబ్సిడీ, స్థాయిని పైలట్ నిర్ణయిస్తుంది.')],
    cover: L('Not available yet. Shown only so the pilot idea is visible.', 'ఇంకా అందుబాటులో లేదు. పైలట్ ఆలోచన చూపడానికి మాత్రమే.'),
    steps: [], docs: []
  };
}

/** Returns { schemes, best }. `best` is the key of the first scheme worth acting on (likely, else maybe), or null. */
function findSchemes(input) {
  const i = { card: 'none', income: null, size: 1, eldest_age: null, has70: false, pmjay: 'unknown', staff: 'none', ...input };
  const real = [ntr(i), pmjay(i), vayVandana(i), apUniversal()].map((s, n) => ({ ...s, n }));
  real.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.n - b.n);
  const out = [...real.map(({ n, ...s }) => s), pilot(i)];
  const best = (out.find((s) => s.status === 'likely') || out.find((s) => s.status === 'maybe' && !s.proposed && s.key !== 'ap_universal') || {}).key || null;
  return { schemes: out, best };
}

/** What the family result means for one family member. `fam` is the result of findSchemes for the whole family. */
function memberView(m, fam) {
  const ntrStatus = (fam.schemes.find((s) => s.key === 'ntr') || {}).status || 'maybe';
  const notes = [];
  if (m.age >= SENIOR_AGE) notes.push({ scheme: 'vay_vandana', status: 'likely', text: L(`Aged ${m.age}: can get a separate Vay Vandana card with Aadhaar e-KYC.`, `${m.age} ఏళ్లు: ఆధార్ e-KYC తో వేరే వయ వందన కార్డు పొందవచ్చు.`) });
  else if (m.age >= 65) notes.push({ scheme: 'vay_vandana', status: 'unlikely', text: L('Vay Vandana starts at age 70.', 'వయ వందన 70 ఏళ్ల నుండి.') });
  notes.push({ scheme: 'ntr', status: ntrStatus, text: L('Covered under the family health card if the family qualifies.', 'కుటుంబం అర్హమైతే కుటుంబ హెల్త్ కార్డు కింద కవర్ అవుతారు.') });
  notes.push({ scheme: 'pmjay', status: m.pmjay === 'yes' ? 'likely' : m.pmjay === 'no' ? 'unlikely' : 'maybe',
    text: m.pmjay === 'yes' ? L('Name is on the PM-JAY list.', 'పేరు PM-JAY జాబితాలో ఉంది.') : m.pmjay === 'no' ? L('Name is not on the PM-JAY list.', 'పేరు PM-JAY జాబితాలో లేదు.') : L('PM-JAY list not checked for this person.', 'ఈ వ్యక్తికి PM-JAY జాబితా సరిచూడలేదు.') });
  return { ...m, notes };
}

module.exports = { findSchemes, memberView, INCOME_LIMIT, SENIOR_AGE };
