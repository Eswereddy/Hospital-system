'use strict';
const { HttpError } = require('./auth');
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
function check(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join('.') || 'input'}: ${i.message}`);
  }
  return r.data;
}
const IST = '+05:30';
const istToMs = (date, hm) => new Date(`${date}T${hm}:00${IST}`).getTime();
module.exports = { wrap, check, istToMs };
