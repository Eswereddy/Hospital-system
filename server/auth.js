'use strict';
const jwt = require('jsonwebtoken');
const config = require('./config');

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

const sign = (u) => jwt.sign({ sub: u.id, role: u.role }, config.jwtSecret, { expiresIn: '7d' });

function authRequired(db) {
  return (req, _res, next) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token; // query token only for EventSource
    if (!token) return next(new HttpError(401, 'Sign in required'));
    try {
      const p = jwt.verify(token, config.jwtSecret);
      const user = db.prepare('SELECT id,role,name,phone,village,lang,specialty,location FROM users WHERE id=?').get(p.sub);
      if (!user) throw new Error('gone');
      req.user = user;
      next();
    } catch { next(new HttpError(401, 'Session expired. Sign in again.')); }
  };
}

const requireRole = (...roles) => (req, _res, next) =>
  roles.includes(req.user.role) ? next() : next(new HttpError(403, 'Not allowed for your role'));

module.exports = { HttpError, sign, authRequired, requireRole };
