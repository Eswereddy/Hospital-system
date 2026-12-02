'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

// Point every provider at local mock servers before the config module loads.
const mocks = {};
function mock(name, handler) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { mocks[name].hits.push({ url: req.url, headers: req.headers, body: JSON.parse(b || '{}') }); handler(req, res, mocks[name]); });
    });
    mocks[name] = { hits: [], server: s, mode: 'ok' };
    s.listen(0, () => resolve(`http://localhost:${s.address().port}`));
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
let provider, features;

test.before(async () => {
  const g = await mock('groq', (req, res, m) => (m.mode === 'ok' ? json(res, 200, { choices: [{ message: { content: 'groq says hello' } }] }) : json(res, 500, { error: 'boom' })));
  const o = await mock('openai', (req, res, m) => (m.mode === 'ok' ? json(res, 200, { choices: [{ message: { content: '{"impression":"From openai","advice":"Rest","followUpDays":7}' } }] }) : json(res, 429, { error: 'rate' })));
  const a = await mock('anthropic', (req, res) => json(res, 200, { content: [{ type: 'text', text: 'claude says hello' }] }));
  Object.assign(process.env, { GROQ_API_KEY: 'g', OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a', GROQ_BASE_URL: g, OPENAI_BASE_URL: o, ANTHROPIC_BASE_URL: a, AI_TIMEOUT_MS: '1500' });
  provider = require('../ai/provider'); features = require('../ai/features');
});
test.after(() => Object.values(mocks).forEach((m) => m.server.close()));
test.beforeEach(() => { provider.resetBreakers(); for (const m of Object.values(mocks)) { m.hits.length = 0; m.mode = 'ok'; } });

const ask = () => provider.generate({ kind: 't', system: 'sys', messages: [{ role: 'user', content: 'hi' }] });

test('uses the first provider when healthy and sends the key', async () => {
  const r = await ask();
  assert.strictEqual(r.provider, 'groq'); assert.strictEqual(r.text, 'groq says hello');
  assert.strictEqual(mocks.groq.hits[0].headers.authorization, 'Bearer g');
  assert.strictEqual(mocks.groq.hits[0].url, '/chat/completions');
});
test('fails over groq -> openai -> anthropic', async () => {
  mocks.groq.mode = 'fail'; mocks.openai.mode = 'fail';
  const r = await ask();
  assert.strictEqual(r.provider, 'anthropic'); assert.strictEqual(r.text, 'claude says hello');
  assert.strictEqual(mocks.anthropic.hits[0].url, '/v1/messages');
  assert.strictEqual(mocks.anthropic.hits[0].headers['x-api-key'], 'a');
  assert.strictEqual(mocks.anthropic.hits[0].body.system, 'sys');
});
test('circuit breaker skips a provider after 3 failures', async () => {
  mocks.groq.mode = 'fail';
  for (let i = 0; i < 3; i++) await ask();
  mocks.groq.hits.length = 0;
  await ask();
  assert.strictEqual(mocks.groq.hits.length, 0);
});
test('all providers down -> AIUnavailable, and features fall back to rules', async () => {
  const saved = { ...process.env };
  const cfg = require('../config');
  const keys = { groq: cfg.ai.groq.key, openai: cfg.ai.openai.key, anthropic: cfg.ai.anthropic.key };
  cfg.ai.groq.key = cfg.ai.openai.key = cfg.ai.anthropic.key = undefined;
  await assert.rejects(ask(), provider.AIUnavailable);
  const screening = { input: { age: 50, sex: 'M', sys: 160, dia: 100, glu: 140, gtype: 'fasting', act: 'some', fam: 'none', tob: false, sym: {} }, result: require('../services/risk').scoreRisk({ age: 50, sex: 'M', sys: 160, dia: 100, glu: 140, gtype: 'fasting', act: 'some', fam: 'none', tob: false, sym: {} }) };
  const out = await features.explainScreening({ patient: { age: 50, sex: 'M' }, screening, lang: 'te' });
  assert.strictEqual(out.source, 'rules'); assert.match(out.text, /[ఀ-౿]/);
  Object.assign(cfg.ai.groq, { key: keys.groq }); cfg.ai.openai.key = keys.openai; cfg.ai.anthropic.key = keys.anthropic; void saved;
});
test('draftNote parses model JSON and clamps values', async () => {
  mocks.groq.mode = 'fail';
  const out = await features.draftNote({ patient: { age: 50, sex: 'M' }, screening: null, messages: [] });
  assert.strictEqual(out.source, 'ai'); assert.strictEqual(out.impression, 'From openai'); assert.strictEqual(out.followUpDays, 7);
});
test('red flag detection runs before any model call', async () => {
  const before = mocks.groq.hits.length;
  const r = await features.assistantReply({ patient: { age: 40, sex: 'F' }, latest: null, history: [], message: 'my father has face drooping and slurred speech', lang: 'en' });
  assert.strictEqual(r.red_flag, true); assert.match(r.reply, /108/);
  assert.strictEqual(mocks.groq.hits.length, before);
  const sh = await features.assistantReply({ patient: { age: 40, sex: 'F' }, latest: null, history: [], message: 'I want to end my life', lang: 'en' });
  assert.match(sh.reply, /14416/);
});
