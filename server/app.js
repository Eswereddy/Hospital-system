'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { HttpError, authRequired } = require('./auth');
const ai = require('./ai/provider');

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'], fontSrc: ["'self'", 'https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:', 'blob:', 'https://*.tile.openstreetmap.org'], connectSrc: ["'self'"], frameSrc: ["'self'", 'https://meet.jit.si'] } }, crossOriginEmbedderPolicy: false }));
  app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true }));
  app.use('/api/patients/:id/reports', express.json({ limit: '4mb' })); // photo uploads; everything else stays small
  app.use(express.json({ limit: '200kb' }));

  ai.setLogger((e) => { try { db.prepare('INSERT INTO ai_log(at,kind,provider,ok,ms,error) VALUES(?,?,?,?,?,?)').run(Date.now(), e.kind, e.provider, e.ok, e.ms, e.error || null); } catch { /* logging must never break a request */ } });

  const limit = (max) => rateLimit({ windowMs: 60e3, max, standardHeaders: true, legacyHeaders: false, skip: () => process.env.NODE_ENV === 'test', message: { error: 'Too many requests. Wait a minute and try again.' } });
  const api = express.Router();
  api.get('/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
  api.use('/auth/login', limit(20));
  api.use('/auth/register', limit(20));
  api.use('/auth/otp', limit(15));
  api.use('/ingest', limit(120));
  api.use('/ambulance/respond', limit(60));
  api.use(require('./routes/safety').ingestRoute(db));
  api.use(require('./routes/hospitals').ingestRoute(db));
  api.use(require('./routes/transport').ingestRoute(db));
  api.use(require('./routes/district').ingestRoute(db));

  const people = require('./routes/people')(db);
  // public routes (login/register) live in the people router; guard everything else
  const guard = authRequired(db);
  api.use((req, res, next) => (['/auth/login', '/auth/register', '/auth/otp/request', '/auth/otp/verify'].includes(req.path) ? next() : guard(req, res, next)));
  api.use(require('./services/audit').middleware(db));
  api.use('/ai', limit(60));
  api.use('/patients/:id/assistant', limit(30));
  api.use('/patients/:id/family/explain', limit(20));
  api.use('/blood', limit(60));
  api.use('/patients/:id/transport', limit(10));
  api.use(people);
  api.use(require('./routes/clinical')(db));
  api.use(require('./routes/family')(db));
  api.use(require('./routes/care')(db));
  api.use(require('./routes/cover')(db));
  api.use(require('./routes/safety')(db));
  api.use(require('./routes/reports')(db));
  api.use(require('./routes/followups')(db));
  api.use(require('./routes/timeline')(db));
  api.use(require('./routes/mch')(db));
  api.use(require('./routes/blood')(db));
  api.use(require('./routes/hospitals')(db));
  api.use(require('./routes/transport')(db));
  api.use(require('./routes/district')(db));
  api.use(require('./routes/ops')(db));
  api.use(require('./routes/oversight')(db));
  api.use((req, _res, next) => next(new HttpError(404, `No such endpoint: ${req.method} ${req.path}`)));
  app.use('/api', api);

  if (fs.existsSync(path.join(config.clientDist, 'index.html'))) {
    app.use(express.static(config.clientDist, { maxAge: '1h', index: false }));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(config.clientDist, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That upload is too large' });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side' });
  });
  return app;
}
module.exports = { createApp };
