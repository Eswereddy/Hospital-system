'use strict';
// What treatment is usually covered, and the documents to carry. Indicative: package lists and rules change,
// and the hospital's Aarogya Mitra / Ayushman Mitra has the final word.
const L = (en, te) => ({ en, te });

const GENERAL = [
  L('Only treatment that needs admission to hospital is covered. Clinic visits (OPD), pharmacy tablets and routine tests are not.', 'ఆసుపత్రిలో చేరాల్సిన చికిత్సలు మాత్రమే కవర్ అవుతాయి. OPD, మందుల షాపు మందులు, సాధారణ పరీక్షలు కవర్ కావు.'),
  L('Existing illnesses such as sugar or BP are covered from day one under PM-JAY.', 'షుగర్, BP లాంటి ముందున్న జబ్బులు PM-JAY లో మొదటి రోజు నుండే కవర్ అవుతాయి.'),
  L('PM-JAY also covers some tests and medicines up to 3 days before admission and 15 days after discharge.', 'PM-JAY లో చేరడానికి 3 రోజుల ముందు నుండి, డిశ్చార్జ్ అయ్యాక 15 రోజుల వరకు కొన్ని పరీక్షలు, మందులు కూడా కవర్ అవుతాయి.'),
  L('Usually not covered: cosmetic surgery, fertility treatment, drug rehabilitation.', 'సాధారణంగా కవర్ కానివి: సౌందర్య శస్త్రచికిత్స, సంతాన చికిత్స, మత్తుమందు పునరావాసం.'),
  L('Treatment is paid by fixed packages. The scheme approves the package (pre-authorisation) before planned surgery.', 'చికిత్సలకు నిర్ణీత ప్యాకేజీలు ఉంటాయి. ప్లాన్ చేసిన ఆపరేషన్‌కు ముందు పథకం ప్యాకేజీని ఆమోదిస్తుంది (ప్రీ-ఆథరైజేషన్).'),
  L('In an emergency go to the nearest hospital and call 108 first. The paperwork follows.', 'అత్యవసరంలో ముందు దగ్గరలోని ఆసుపత్రికి వెళ్లి 108 కు కాల్ చేయండి. పత్రాలు తర్వాత.'),
  L('You should not pay for covered treatment. If a network hospital asks for money, raise a grievance here.', 'కవర్ అయ్యే చికిత్సకు మీరు డబ్బు కట్టనవసరం లేదు. నెట్‌వర్క్ ఆసుపత్రి డబ్బు అడిగితే ఇక్కడ ఫిర్యాదు చేయండి.')
];

// keys match the hospital specialties in geo.js
const TREATMENTS = [
  { key: 'general', name: L('General medicine', 'సాధారణ వైద్యం'), note: L('Admission for fever, infections, breathing or stomach problems.', 'జ్వరం, ఇన్ఫెక్షన్లు, శ్వాస లేదా కడుపు సమస్యలకు చేరిక.') },
  { key: 'maternity', name: L('Maternity', 'ప్రసూతి'), note: L('Normal and caesarean delivery and complications.', 'సాధారణ, సిజేరియన్ కాన్పు, సమస్యలు.') },
  { key: 'surgery', name: L('Surgery', 'శస్త్రచికిత్స'), note: L('Common operations such as hernia, appendix, gall bladder.', 'హెర్నియా, అపెండిక్స్, పిత్తాశయం లాంటి సాధారణ ఆపరేషన్లు.') },
  { key: 'ortho', name: L('Bones and joints', 'ఎముకలు, కీళ్లు'), note: L('Fracture care and joint replacement packages.', 'ఎముక విరుగుడు చికిత్స, కీళ్ల మార్పిడి ప్యాకేజీలు.') },
  { key: 'cardiac', name: L('Heart', 'గుండె'), note: L('Angiography, angioplasty and stents, bypass, valve surgery. Pre-authorisation is needed.', 'ఆంజియోగ్రఫీ, ఆంజియోప్లాస్టీ, స్టెంట్లు, బైపాస్, వాల్వ్ ఆపరేషన్. ప్రీ-ఆథరైజేషన్ కావాలి.') },
  { key: 'neuro', name: L('Brain and nerves', 'మెదడు, నరాలు'), note: L('Stroke care and brain or spine surgery.', 'పక్షవాతం చికిత్స, మెదడు, వెన్నెముక ఆపరేషన్లు.') },
  { key: 'cancer', name: L('Cancer', 'క్యాన్సర్'), note: L('Surgery, chemotherapy and radiotherapy packages.', 'శస్త్రచికిత్స, కీమోథెరపీ, రేడియోథెరపీ ప్యాకేజీలు.') },
  { key: 'dialysis', name: L('Dialysis', 'డయాలసిస్'), note: L('Haemodialysis sessions at network hospitals.', 'నెట్‌వర్క్ ఆసుపత్రుల్లో హీమోడయాలసిస్.') },
  { key: 'diabetes', name: L('Diabetes and foot care', 'మధుమేహం, పాదాల సంరక్షణ'), note: L('Admission for foot ulcers or sugar emergencies is covered. Routine sugar checks and tablets are not.', 'పాదాల పుండ్లు, షుగర్ ఎమర్జెన్సీకి చేరిక కవర్ అవుతుంది. సాధారణ షుగర్ పరీక్షలు, మాత్రలు కవర్ కావు.') }
];
const COVERAGE = { general: GENERAL, treatments: TREATMENTS };

const DOCS = [
  { key: 'aadhaar', label: L('Aadhaar card of every family member', 'కుటుంబ సభ్యులందరి ఆధార్ కార్డు'), why: L('Needed for every scheme.', 'అన్ని పథకాలకు కావాలి.') },
  { key: 'ration', label: L('Ration card', 'రేషన్ కార్డు'), why: L('Shows the card type (white) for Vaidya Seva.', 'వైద్య సేవకు కార్డు రకం (తెల్ల) చూపిస్తుంది.') },
  { key: 'income', label: L('Income certificate', 'ఆదాయ ధృవీకరణ పత్రం'), why: L('Needed when there is no white ration card.', 'తెల్ల రేషన్ కార్డు లేకపోతే కావాలి.') },
  { key: 'ekyc', label: L('Mobile number linked to Aadhaar (for OTP e-KYC)', 'ఆధార్‌కు లింక్ అయిన మొబైల్ నంబర్ (OTP e-KYC కోసం)'), why: L('Ayushman cards are made with Aadhaar e-KYC.', 'ఆయుష్మాన్ కార్డులు ఆధార్ e-KYC తో తయారవుతాయి.') },
  { key: 'age_proof', label: L('Aadhaar showing the correct age (70+)', 'సరైన వయస్సు (70+) ఉన్న ఆధార్'), why: L('The age printed on Aadhaar decides Vay Vandana.', 'ఆధార్‌లో ఉన్న వయస్సు వయ వందనను నిర్ణయిస్తుంది.') },
  { key: 'photo', label: L('Passport-size photo', 'పాస్‌పోర్ట్ సైజు ఫోటో'), why: L('Asked for when a health card is issued.', 'హెల్త్ కార్డు జారీ సమయంలో అడుగుతారు.') },
  { key: 'card', label: L('Existing Aarogyasri or Ayushman card, if you have one', 'ఇప్పటికే ఉన్న ఆరోగ్యశ్రీ / ఆయుష్మాన్ కార్డు (ఉంటే)'), why: L('Show it at the hospital desk.', 'ఆసుపత్రి డెస్క్ వద్ద చూపించండి.') },
  { key: 'referral', label: L('Doctor\'s note or referral for admission', 'చేరిక కోసం డాక్టర్ నోట్ / రెఫరల్'), why: L('Used for pre-authorisation. A teleconsult note or referral from this app works.', 'ప్రీ-ఆథరైజేషన్‌కు వాడతారు. ఈ యాప్‌లోని టెలికన్సల్ట్ నోట్ లేదా రెఫరల్ సరిపోతుంది.') }
];
const DOC_KEYS = DOCS.map((d) => d.key);

/** Checklist for the schemes that apply. `have` is { key: true }. Required documents come first. */
function buildChecklist(schemes, input, have = {}) {
  const st = (k) => (schemes.find((s) => s.key === k) || {}).status || 'unlikely';
  const ntr = st('ntr'), pm = st('pmjay'), vv = st('vay_vandana');
  const needed = {
    aadhaar: true,
    ration: ntr !== 'unlikely' && input && input.card !== 'none',
    income: ntr !== 'unlikely' && !(input && input.card === 'white'),
    ekyc: pm !== 'unlikely' || vv !== 'unlikely',
    age_proof: vv === 'likely',
    photo: ntr !== 'unlikely',
    card: false, referral: false
  };
  const items = DOCS.map((d) => ({ ...d, required: !!needed[d.key], have: !!have[d.key] }));
  items.sort((a, b) => Number(b.required) - Number(a.required));
  const req = items.filter((i) => i.required);
  return { items, ready: req.filter((i) => i.have).length, total: req.length };
}

const APP_STEPS = ['Started', 'Applied at secretariat or Ayushman Mitra desk', 'Verified', 'Card issued'];
const APP_SCHEMES = ['ntr', 'pmjay', 'vay_vandana'];

module.exports = { COVERAGE, DOCS, DOC_KEYS, buildChecklist, APP_STEPS, APP_SCHEMES };
