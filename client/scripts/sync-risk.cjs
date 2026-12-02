// Single source of truth for risk scoring: the server file is converted to an ES module for the browser,
// so the offline result on a volunteer's phone is computed by exactly the same rules as the server.
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'services', 'risk.js'), 'utf8');
if (/require\(/.test(src)) throw new Error('risk.js must stay dependency free');
const out = src.replace(/'use strict';\s*/, '').replace(/module\.exports\s*=\s*(\{[^}]*\});?/, 'export $1;');
if (!/export \{/.test(out)) throw new Error('could not convert exports');
fs.writeFileSync(path.join(__dirname, '..', 'src', 'risk.js'), `// GENERATED from server/services/risk.js by scripts/sync-risk.js. Do not edit.\n${out}`);
