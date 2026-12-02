'use strict';
process.env.NODE_ENV = 'test';

async function boot() {
  // required lazily so a test can set environment variables (AI keys, mock URLs) before config is read
  const { createDb } = require('../db'); const { seed } = require('../seed'); const { createApp } = require('../app');
  const db = createDb(':memory:');
  const ids = seed(db);
  const server = await new Promise((r) => { const s = createApp(db).listen(0, () => r(s)); });
  const base = `http://localhost:${server.address().port}/api`;
  const call = async (path, { method = 'GET', body, token, headers } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  const login = async (phone) => (await call('/auth/login', { method: 'POST', body: { phone, password: 'demo1234' } })).data;
  return { db, ids, server, call, login, close: () => new Promise((r) => server.close(r)) };
}
module.exports = { boot };
