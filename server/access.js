'use strict';
const { HttpError } = require('./auth');

/**
 * Who may see which patient.
 *  citizen   : own patient, everything
 *  volunteer : patients in their village or that they registered, everything (they run screening and follow-up)
 *  doctor    : basic identity and risk level for any patient; full records only if the patient consents to doctor access
 *  admin     : basic identity only (aggregate operations), never clinical records
 * level 'basic' < 'records' < 'write'
 */
function patientFor(db, user, id, level = 'records') {
  const p = db.prepare('SELECT * FROM patients WHERE id=?').get(Number(id));
  if (!p) throw new HttpError(404, 'Person not found');
  const c = db.prepare('SELECT * FROM consents WHERE patient_id=?').get(p.id) || {};
  let ok = false;
  if (user.role === 'citizen') ok = p.user_id === user.id;
  else if (user.role === 'volunteer') ok = p.village === user.village || p.created_by === user.id;
  else if (user.role === 'doctor') ok = level === 'basic' || (level === 'records' && !!c.doctor);
  else if (user.role === 'admin') ok = level === 'basic';
  if (!ok) {
    if (user.role === 'doctor' && level === 'records') throw new HttpError(403, 'The patient has not allowed doctor access', { code: 'consent_required' });
    throw new HttpError(403, 'No access to this person');
  }
  return { ...p, consents: c };
}

module.exports = { patientFor };
