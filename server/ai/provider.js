'use strict';
/**
 * LLM provider chain with failover: Groq -> Gemini -> OpenAI -> Anthropic (order set by AI_PROVIDERS).
 * Providers without an API key are skipped. A provider that fails 3 times in a row is skipped for 60 seconds.
 * If every provider fails, generate() throws AIUnavailable and callers use their rules-based fallback.
 */
const config = require('../config');

class AIUnavailable extends Error { constructor(msg) { super(msg); this.name = 'AIUnavailable'; } }

const breaker = {}; // provider -> { fails, until }
let logger = null;
const setLogger = (fn) => { logger = fn; };

async function post(url, headers, body, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 160)}`);
    return JSON.parse(text);
  } finally { clearTimeout(t); }
}

const mapContent = (m, style) => {
  if (!m.images || !m.images.length) return m.content;
  if (style === 'anthropic') return [...m.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.b64 } })), { type: 'text', text: m.content }];
  return [{ type: 'text', text: m.content }, ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.b64}` } }))];
};

const adapters = {
  async groq(cfg, req) { return openaiStyle(cfg, req); },
  async gemini(cfg, req) { return openaiStyle(cfg, req); }, // Google's OpenAI-compatible endpoint
  async openai(cfg, req) { return openaiStyle(cfg, req); },
  async anthropic(cfg, { system, messages, maxTokens, timeoutMs }) {
    const data = await post(`${cfg.base}/v1/messages`, { 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' },
      { model: cfg.model, max_tokens: maxTokens, system, messages: messages.map((m) => ({ role: m.role, content: mapContent(m, 'anthropic') })) }, timeoutMs);
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (!text) throw new Error('empty response');
    return text;
  }
};
async function openaiStyle(cfg, { system, messages, maxTokens, timeoutMs, json, vision }) {
  const body = { model: (vision && cfg.visionModel) || cfg.model, max_tokens: maxTokens, temperature: 0.2, messages: [{ role: 'system', content: system }, ...messages.map((m) => ({ role: m.role, content: mapContent(m, 'openai') }))] };
  if (json) body.response_format = { type: 'json_object' };
  const data = await post(`${cfg.base}/chat/completions`, { authorization: `Bearer ${cfg.key}` }, body, timeoutMs);
  const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) throw new Error('empty response');
  return text;
}

function configured() { return config.ai.order.filter((n) => adapters[n] && config.ai[n] && config.ai[n].key); }

async function generate({ kind = 'generic', system, messages, maxTokens = 600, json = false, vision = false }) {
  const names = configured();
  if (!names.length) throw new AIUnavailable('no AI provider configured');
  const errors = [];
  for (const name of names) {
    const b = breaker[name] || (breaker[name] = { fails: 0, until: 0 });
    if (b.until > Date.now()) { errors.push(`${name}: cooling down`); continue; }
    const started = Date.now();
    try {
      const text = await adapters[name](config.ai[name], { system, messages, maxTokens, json, vision, timeoutMs: vision ? config.ai.timeoutMs * 2 : config.ai.timeoutMs });
      b.fails = 0;
      if (logger) logger({ kind, provider: name, ok: 1, ms: Date.now() - started });
      return { text, provider: name, ms: Date.now() - started };
    } catch (e) {
      b.fails++; if (b.fails >= 3) { b.until = Date.now() + 60000; b.fails = 0; }
      errors.push(`${name}: ${e.message}`);
      if (logger) logger({ kind, provider: name, ok: 0, ms: Date.now() - started, error: e.message });
    }
  }
  throw new AIUnavailable(errors.join(' | '));
}

const status = () => ({ order: config.ai.order, configured: configured(), models: Object.fromEntries(config.ai.order.map((n) => [n, config.ai[n] && config.ai[n].model])) });
const resetBreakers = () => { for (const k of Object.keys(breaker)) delete breaker[k]; };

module.exports = { generate, AIUnavailable, status, setLogger, resetBreakers };
