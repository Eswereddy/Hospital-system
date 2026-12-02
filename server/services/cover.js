'use strict';
// Indicative scheme matching. Scheme rules change, so every result tells the user to confirm at the PHC.
const { findSchemes } = require('./finder');
const CLAIM_STEPS = ['Pre-authorisation requested', 'Approved', 'Admitted, cashless', 'Discharged', 'Claim settled'];
const GRIEVANCE_STEPS = ['Open', 'Assigned', 'Resolved'];
const CLAIM_SCHEMES = ['ntr', 'pmjay', 'vay_vandana', 'other'];
const SCHEME_LABEL = { ntr: 'Dr. NTR Vaidya Seva', pmjay: 'Ayushman Bharat PM-JAY', vay_vandana: 'Ayushman Vay Vandana', other: 'Other' };

/** { schemes, best }. Keeps the older `eligible` and `detail` fields so existing clients keep working. */
function schemes(i) {
  const r = findSchemes(i);
  return { best: r.best, schemes: r.schemes.map((s) => ({ ...s, eligible: s.status === 'likely', detail: s.reasons[0].en })) };
}

/** Warning text when the hospital may not take the chosen scheme, else null. `hospitals` are rows from the hospitals table. */
function claimWarning(hospitals, hospitalName, scheme) {
  if (!scheme || scheme === 'other') return null;
  const key = scheme === 'vay_vandana' ? 'pmjay' : scheme;
  const h = hospitals.find((x) => x.name.toLowerCase() === hospitalName.trim().toLowerCase());
  if (!h) return 'This hospital is not in our sample list. Ask its Ayushman Mitra desk to confirm it is empanelled for this scheme before admission.';
  let s = []; try { s = JSON.parse(h.schemes || '[]'); } catch { /* none */ }
  if (!s.includes(key)) return `${h.name} is not listed as taking ${SCHEME_LABEL[scheme]} in our sample list. Confirm with the hospital before admission.`;
  return null;
}
module.exports = { CLAIM_STEPS, GRIEVANCE_STEPS, CLAIM_SCHEMES, SCHEME_LABEL, schemes, claimWarning };
