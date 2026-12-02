'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Minimal .env loader (no dependency). Real environment variables win.
function loadEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env file is fine */ }
}
loadEnv(path.join(__dirname, '..', '.env'));

process.env.TZ = process.env.TZ || 'Asia/Kolkata';

const prod = process.env.NODE_ENV === 'production';
if (prod && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set when NODE_ENV=production');
}

module.exports = {
  prod,
  port: Number(process.env.PORT || 4000),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-me',
  dbPath: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'jeevan-kavach.db'),
  seedDemo: process.env.SEED_DEMO ? process.env.SEED_DEMO !== '0' : !prod,
  clientDist: path.join(__dirname, '..', 'client', 'dist'),
  ai: {
    order: (process.env.AI_PROVIDERS || 'groq,gemini,openai,anthropic').split(',').map((s) => s.trim()).filter(Boolean),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS || 12000),
    groq: { key: process.env.GROQ_API_KEY, base: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1', model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile', visionModel: process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct' },
    gemini: { key: process.env.GEMINI_API_KEY, base: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai', model: process.env.GEMINI_MODEL || 'gemini-2.5-flash' },
    openai: { key: process.env.OPENAI_API_KEY, base: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1', model: process.env.OPENAI_MODEL || 'gpt-4o-mini' },
    anthropic: { key: process.env.ANTHROPIC_API_KEY, base: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com', model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5' }
  }
};
