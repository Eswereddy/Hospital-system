'use strict';
const express = require('express');
const { requireRole } = require('../auth');
const { patientFor } = require('../access');
const { wrap } = require('../util');
const { build } = require('../services/timeline');
const ai = require('../ai/timeline');

module.exports = function timelineRoutes(db) {
  const r = express.Router();
  // citizen, volunteer, or a doctor the patient allowed; admin is refused by patientFor('records')
  r.get('/patients/:id/timeline', wrap((req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    res.json(build(db, p));
  }));
  r.post('/patients/:id/timeline/summary', requireRole('doctor'), wrap(async (req, res) => {
    const p = patientFor(db, req.user, req.params.id, 'records');
    res.json(await ai.summarize(build(db, p)));
  }));
  return r;
};
