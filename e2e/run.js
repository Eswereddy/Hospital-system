'use strict';
// Full-stack browser test: starts the real server (fresh DB), drives the built React app with Chromium across four roles.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

const PORT = 4017, URL = `http://localhost:${PORT}`;
const DB = path.join(require('node:os').tmpdir(), `jk-e2e-${Date.now()}.db`);
const SHOTS = process.env.SHOTS_DIR;
let failed = 0;
// Stand-in for the AI provider so the run is deterministic and needs no API key.
const LAB = { type: 'lab', date: '12/11/2026', values: [{ name: 'Fasting Blood Sugar', value: '182', unit: 'mg/dL' }, { name: 'Haemoglobin', value: '9.1', unit: 'g/dL' }, { name: 'Total Cholesterol', value: '4.9', unit: 'mmol/L' }] };
const RX = { type: 'prescription', medicines: [{ name: 'Tab Metformin', dose: '500 mg', frequency: '1-0-1', duration: '30 days' }] };
const mockAI = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const body = JSON.parse(b || '{}'); const all = JSON.stringify(body.messages); const sys = body.messages[0].content;
    let content = 'Mock assistant answer.';
    if (all.includes('image_url')) content = JSON.stringify(all.includes('prescription') && /This is a prescription/.test(all) ? RX : LAB);
    else if (/lab results to a rural family/.test(sys)) content = JSON.stringify({ summary: /Telugu script/.test(sys) ? 'మీ ఫలితాలు వివరించబడ్డాయి. డాక్టర్‌ను కలవండి.' : 'Your sugar is high and haemoglobin is low. See a doctor.', questions: ['Why is my sugar high?'] });
    else if (/consult note/.test(sys)) content = JSON.stringify({ impression: 'Raised BP on screening.', advice: 'Reduce salt and recheck.', followUpDays: 14 });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});

const ok = (c, m) => { if (c) console.log('  ok  ', m); else { failed++; console.log('  FAIL', m); } };

(async () => {
  await new Promise((r) => mockAI.listen(4018, r));
  const srv = spawn('node', ['server/index.js'], { env: { ...process.env, GROQ_API_KEY: 'mock', GROQ_BASE_URL: 'http://localhost:4018', AI_PROVIDERS: 'groq', PORT, DB_PATH: DB, NODE_ENV: 'development', SEED_DEMO: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => srv.stdout.on('data', (d) => /Jeevan Kavach on/.test(String(d)) && r()));
  const browser = await chromium.launch();
  const errors = [];
  const mk = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
    await ctx.addInitScript(() => {
      window.__spoken = []; window.__recLang = [];
      window.SpeechRecognition = class { start() { window.__recLang.push(this.lang); setTimeout(() => { this.onresult && this.onresult({ results: [[{ transcript: 'what is a normal blood pressure' }]] }); this.onend && this.onend(); }, 60); } stop() {} };
      window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
      Object.defineProperty(window, 'speechSynthesis', { value: { speak: (u) => window.__spoken.push({ text: u.text, lang: u.lang }), cancel() {}, getVoices: () => [] }, configurable: true });
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
    await page.goto(URL);
    return page;
  };
  const login = async (page, phone) => { await page.fill('#phone', phone); await page.fill('#pw', 'demo1234'); await page.getByRole('button', { name: 'Sign in' }).last().click(); await page.waitForSelector('.top .brand'); };
  const shot = async (page, n) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${n}.png`), fullPage: true }); };

  try {
    console.log('citizen');
    const c = await mk('citizen'); await shot(c, '01-login');
    await login(c, '9000000001');
    ok(await c.getByText('Sample Citizen, 52').isVisible(), 'home shows the citizen');
    await c.getByRole('tab', { name: 'Risk check' }).click();
    await c.fill('#sys', '176'); await c.fill('#dia', '108'); await c.fill('#glu', '148');
    await c.getByRole('button', { name: 'Check my risk' }).click();
    await c.waitForSelector('text=Next steps');
    ok(await c.locator('.card .badge.b-high').first().isVisible(), 'high-risk result shown');
    await c.getByRole('button', { name: 'Explain in simple words' }).click();
    await c.waitForSelector('text=Written by');
    ok(true, 'explanation shown');
    await c.fill('[aria-label="Your question"]', 'I have chest pain'); await c.getByRole('button', { name: 'Send' }).click();
    await c.waitForSelector('text=Call 108 now, text=108', { timeout: 5000 }).catch(() => {});
    ok(await c.getByText('Call 108 now or go to the nearest hospital').first().isVisible(), 'assistant escalates chest pain to 108');
    await shot(c, '02-risk');

    console.log('doctor sees the screening, then consult');
    const d = await mk('doctor'); await login(d, '9000000020');
    ok(await d.getByText('Sample Citizen').first().isVisible(), 'review queue lists the new high-risk screening');
    await d.getByText('Sample Citizen').first().locator('xpath=ancestor::li').getByRole('button', { name: 'Review' }).click();
    await d.selectOption('select[id^=d]', 'refer'); await d.fill('textarea[id^=n]', 'Please book a consult this week.');
    await d.getByRole('button', { name: 'Save review' }).click(); await d.waitForSelector('text=Queue is clear, text=Review saved', { timeout: 4000 }).catch(() => {});
    await shot(d, '03-doctor-queue');

    await c.getByRole('tab', { name: 'Teleconsult' }).click();
    await c.waitForSelector('.slot:not([disabled])');
    await c.locator('.slot:not([disabled])').nth(2).click();
    await c.fill('#rs', 'High BP reading'); await c.getByRole('button', { name: 'Book', exact: true }).click();
    await c.waitForSelector('text=No messages yet');
    await c.fill('[aria-label="Message"]', 'Hello doctor, my BP is 176/108'); await c.getByRole('button', { name: 'Send', exact: true }).click();

    await d.getByRole('tab', { name: 'Consults' }).click();
    await d.getByText('Sample Citizen').first().locator('xpath=ancestor::li').getByRole('button', { name: 'Open' }).first().click();
    await d.waitForSelector('text=Hello doctor, my BP is 176/108');
    ok(true, 'doctor receives the patient message');
    await d.getByRole('button', { name: 'Start consult' }).click();
    await d.fill('[aria-label="Message"]', 'I have your readings. Any headache?'); await d.getByRole('button', { name: 'Send', exact: true }).click();
    await c.waitForSelector('text=Any headache?', { timeout: 8000 });
    ok(true, 'patient receives the doctor reply live');
    await d.getByRole('button', { name: 'Draft with AI' }).click();
    await d.waitForFunction(() => document.querySelector('#imp') && document.querySelector('#imp').value.length > 5);
    ok(true, 'note draft filled in');
    await d.getByRole('button', { name: 'Save note and close' }).click();
    await c.getByRole('button', { name: 'Open' }).first().click().catch(() => {});
    await c.waitForSelector('text=Consult note', { timeout: 8000 });
    ok(true, 'patient sees the saved consult note');
    await shot(c, '04-consult'); await shot(d, '05-doctor-consult');


    console.log('medicines, voice');
    await c.getByRole('tab', { name: 'Medicines' }).click();
    await c.waitForSelector('text=6 tablets left'); ok(true, 'seeded medicine shows stock and refill warning');
    await c.fill('#mn', 'Vitamin D'); await c.fill('#ms', '40'); await c.getByRole('button', { name: 'Set reminder' }).click();
    await c.waitForSelector('text=Vitamin D');
    await c.getByRole('button', { name: /BP tablet \(example\) 09:00 mark as taken/ }).click();
    await c.waitForSelector('text=5 tablets left');
    ok(true, 'taking a dose lowers the stock');
    await c.getByRole('tab', { name: 'Risk check' }).click();
    await c.getByRole('button', { name: 'Switch language' }).click();
    await c.getByRole('button', { name: 'Speak your question' }).click();
    await c.waitForFunction(() => window.__spoken.length > 0, null, { timeout: 8000 });
    const sp = await c.evaluate(() => ({ rec: window.__recLang, spoken: window.__spoken }));
    ok(sp.rec.includes('te-IN') && sp.spoken[0].lang === 'te-IN' && sp.spoken[0].text.length > 10, 'Telugu mic uses te-IN and the answer is read aloud in te-IN');
    await c.getByRole('button', { name: 'Switch language' }).click();

    console.log('lab report and prescription');
    const jpeg = async (txt) => Buffer.from(await c.evaluate((t) => { const cv = document.createElement('canvas'); cv.width = 240; cv.height = 320; const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 240, 320); x.fillStyle = '#000'; x.fillText(t, 20, 30); return cv.toDataURL('image/jpeg').split(',')[1]; }, txt), 'base64');
    await c.getByRole('tab', { name: 'Reports' }).click();
    await c.setInputFiles('#rf', { name: 'lab.jpg', mimeType: 'image/jpeg', buffer: await jpeg('LAB') });
    await c.getByRole('button', { name: 'Read and explain' }).click();
    await c.waitForSelector('td:has-text("Fasting blood sugar")');
    ok(await c.locator('tr:has-text("Fasting blood sugar") .badge:has-text("High")').isVisible(), 'sugar 182 is flagged High by the rules');
    ok(await c.locator('tr:has-text("Haemoglobin") .badge:has-text("Low")').isVisible(), 'haemoglobin 9.1 is flagged Low');
    ok(await c.locator('tr:has-text("Total cholesterol") .badge:has-text("Normal")').isVisible(), 'cholesterol 4.9 mmol/L is converted and Normal');
    await c.getByRole('button', { name: 'తెలుగులో చూడండి' }).click();
    await c.waitForSelector('text=మీ ఫలితాలు వివరించబడ్డాయి');
    ok(true, 'explanation switches to Telugu');
    await c.getByRole('button', { name: /Read aloud/ }).click();
    ok(await c.evaluate(() => window.__spoken.some((s) => s.lang === 'te-IN' && /ఫలితాలు/.test(s.text))), 'Telugu explanation is read aloud');
    await shot(c, '09-report');
    await c.selectOption('#rk', 'prescription');
    await c.setInputFiles('#rf', { name: 'rx.jpg', mimeType: 'image/jpeg', buffer: await jpeg('RX') });
    await c.getByRole('button', { name: 'Read and explain' }).click();
    await c.waitForSelector('text=Tab Metformin');
    await c.getByRole('checkbox').first().check(); await c.getByRole('button', { name: 'Set reminders for selected' }).click();
    await c.getByRole('tab', { name: 'Medicines' }).click();
    await c.waitForSelector('text=Tab Metformin'); await c.waitForSelector('text=60 tablets left');
    ok(true, 'prescription medicine became a reminder (1-0-1 for 30 days = 60 tablets)');

    console.log('doctor timeline');
    await d.getByRole('tab', { name: 'Patients' }).click();
    await d.fill('[aria-label="Search patients"]', 'Rajeswari');
    await d.getByText('Rajeswari').first().locator('xpath=ancestor::li').getByRole('button', { name: 'Open' }).click();
    await d.waitForSelector('svg[aria-label^="Blood pressure"]');
    ok(await d.getByText(/sugar has risen from 160 to 210/).isVisible(), 'timeline flags the rising sugar');
    ok((await d.locator('svg[aria-label*="HbA1c"]').count()) === 1, 'HbA1c lab trend chart is drawn');
    await d.getByRole('button', { name: 'Summarise with AI' }).click(); await d.waitForSelector('text=Written from the data on this page');
    ok(true, 'AI summary appears');
    await shot(d, '10-timeline');
    await c.getByRole('tab', { name: 'Trends' }).click(); await c.waitForSelector('svg[aria-label^="Blood pressure"]');
    ok(true, 'the patient sees their own trends');

    console.log('SOS, claim, admin');
    await c.getByRole('tab', { name: 'SOS' }).click();
    await c.locator('.sosbtn').click(); await c.getByRole('button', { name: 'Send SOS' }).click();
    await c.waitForSelector('text=sent');
    ok(await c.getByText('Nearest:').isVisible(), 'SOS returns nearest hospital and ETA');
    const link = await c.locator('code', { hasText: '/track/' }).innerText();
    const tp = await mk('family'); await tp.goto(link);
    await tp.waitForSelector('text=needs urgent help');
    ok(await tp.locator('.leaflet-container').isVisible(), 'family opens the live link without signing in and sees the map');
    await c.getByRole('tab', { name: 'Cover' }).click();
    await c.fill('#cp', 'Angiography'); await c.fill('#ce', '42000'); await c.getByRole('button', { name: 'Request pre-authorisation' }).click();
    await c.waitForSelector('text=Angiography');
    // scheme finder: white card + income within the limit gives Vaidya Seva; a hospital card starts the claim form
    await c.fill('#in', '180000'); await c.getByRole('button', { name: 'Check', exact: true }).click();
    await c.waitForSelector('text=Dr. NTR Vaidya Seva (Aarogyasri)');
    ok(await c.getByText('Likely eligible').first().isVisible(), 'scheme finder shows a likely scheme for a white card family');
    await c.fill('#fn', 'Subbamma'); await c.fill('#fa', '73'); await c.getByRole('button', { name: 'Add member' }).click();
    await c.waitForSelector('text=Subbamma');
    ok(await c.getByText('required documents ready').isVisible(), 'documents checklist is shown');
    await c.getByRole('button', { name: 'Start claim here' }).first().click();
    ok((await c.inputValue('#ch')).length > 3, 'Start claim here fills the hospital in the claim form');

    const a = await mk('admin'); await login(a, '9000000099');
    ok(await a.getByText('Funnel').isVisible(), 'admin dashboard loads KPIs');
    await shot(a, '06-admin');
    await a.getByRole('tab', { name: 'SOS' }).click();
    await a.waitForSelector('td:has-text("Sample Citizen")', { timeout: 8000 }); ok(true, 'admin sees the live SOS');
    await a.getByRole('tab', { name: 'Risk map' }).click();
    await a.waitForSelector('.leaflet-container path.leaflet-interactive');
    ok((await a.locator('path.leaflet-interactive').count()) >= 2, 'heatmap draws a circle per village'); await shot(a, '06c-map');
    await a.getByRole('tab', { name: 'Claims' }).click();
    await a.waitForSelector('button:has-text("Advance to: Approved")', { timeout: 8000 }); await shot(a, '06b-claims'); await a.locator('div:has(> div > span > b:text-is("Sample Citizen")) button:has-text("Advance to: Approved")').first().click({ timeout: 5000 });
    await c.getByRole('button', { name: /Notifications/ }).click();
    await c.waitForSelector('text=Claim update: Approved', { timeout: 6000 });
    ok(true, 'citizen is notified when the officer advances the claim');

    console.log('volunteer and wearable');
    const v = await mk('volunteer'); await login(v, '9000000010'); await shot(v, '07a-volunteer'); ok(await v.getByText('లాగౌట్').isVisible(), 'Telugu UI for the Telugu-speaking volunteer'); await v.getByRole('button', { name: 'Switch language' }).click();
    await v.waitForSelector('text=Visit list, most urgent first');
    ok(await v.getByText('Narasimha').first().isVisible(), 'visit list shows the overdue urgent person');
    const first = v.locator('ul.list > li').first();
    await first.getByRole('button', { name: 'Log visit' }).click();
    await first.locator('select').selectOption('not_home'); await first.locator('input[type=number]').fill('2'); await first.getByRole('button', { name: 'Save visit' }).click();
    await v.waitForSelector('text=Visit saved');
    ok(true, 'ASHA logs a visit and the person moves down the list');
    await v.getByRole('tab', { name: 'My work' }).click(); await v.waitForSelector('text=Home visits logged');
    ok(await v.locator('.kpi:has-text("Home visits logged") b').innerText() === '1', 'monthly report counts the visit');
    await v.getByRole('tab', { name: 'People' }).click();
    await v.getByText('Venkata Ramana').first().locator('xpath=ancestor::li').getByRole('button', { name: 'Open' }).click();
    await shot(v, '07b-person'); await v.getByRole('tab', { name: 'Wearable' }).click({ timeout: 5000 });
    await shot(v, '07c'); await v.getByRole('button', { name: 'Fast resting pulse' }).click({ timeout: 5000 });
    await v.waitForSelector('text=Resting heart rate above 110');
    ok(true, 'volunteer simulator triggers a server-side wearable alert');
    await shot(v, '07-volunteer-wearable');


    console.log('offline');
    const octx = await browser.newContext({ viewport: { width: 420, height: 900 } }); const o = await octx.newPage(); await o.goto(URL); await login(o, '9000000010');
    await o.waitForSelector('text=Visit list'); await o.getByRole('tab', { name: 'People' }).click();
    await o.waitForSelector('text=Venkata Ramana');
    await o.getByText('Venkata Ramana').first().locator('xpath=ancestor::li').getByRole('button', { name: 'Open' }).click();
    await o.getByRole('tab', { name: 'Home' }).waitFor();
    await o.evaluate(() => navigator.serviceWorker.ready); await o.waitForTimeout(500);
    await octx.setOffline(true);
    await o.getByRole('tab', { name: 'Risk check' }).click();
    await o.fill('#sys', '152'); await o.fill('#dia', '96'); await o.getByRole('button', { name: /Check my risk|నా ప్రమాదం/ }).click();
    await o.waitForSelector('text=Saved on this phone');
    ok(await o.getByText('You are offline').isVisible(), 'offline banner and local result');
    const before = await fetch(`${URL}/api/health`).then((r) => r.ok);
    await octx.setOffline(false);
    await o.waitForSelector('text=saved item(s) uploaded', { timeout: 30000 });
    ok(before, 'queued check uploaded after reconnecting');
    const tok = await o.evaluate(() => localStorage.getItem('jk_token'));
    const hist = await fetch(`${URL}/api/patients/${await o.evaluate(() => Object.keys(localStorage).find((k) => /^jk_c:\/patients\/\d+$/.test(k)).split('/').pop())}/screenings`, { headers: { authorization: `Bearer ${tok}` } }).then((r) => r.json());
    ok(hist[0].input.sys === 152, 'server has the screening exactly once'); ok(hist.filter((h) => h.input.sys === 152 && h.input.dia === 96).length === 1, 'no duplicate after sync');

    // a visit logged with no signal is kept and uploaded later
    await o.getByRole('tab', { name: "Today's visits" }).click(); await o.waitForSelector('text=Visit list');
    await octx.setOffline(true);
    const row = o.locator('ul.list > li').first();
    await row.getByRole('button', { name: 'Log visit' }).click(); await row.locator('input[type=text], input:not([type])').last().fill('offline visit note'); await row.getByRole('button', { name: 'Save visit' }).click();
    await o.waitForSelector('text=Saved on this phone');
    await octx.setOffline(false);
    await o.waitForSelector('text=saved item(s) uploaded', { timeout: 30000 });
    const vis = await fetch(`${URL}/api/followups`, { headers: { authorization: `Bearer ${tok}` } }).then((r) => r.json());
    ok(vis.items.some((x) => x.lastVisit && x.lastVisit.note === 'offline visit note'), 'visit logged offline reached the server after reconnecting');

    await octx.setOffline(true); await o.reload();
    await o.waitForSelector('.top .brand, .login', { timeout: 10000 });
    ok(true, 'app shell opens offline from the service worker');
    await octx.setOffline(false);

    console.log('mobile');
    const mctx = await browser.newContext({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 2 }); const m = await mctx.newPage(); await m.goto(URL); await login(m, '9000000001');
    const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflow, 'no horizontal scroll at 390px'); await shot(m, '08-mobile');
  } catch (e) { failed++; console.log('  FAIL', e.message.split('\n')[0]); }
  ok(!errors.length, `no browser errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  await browser.close(); srv.kill(); mockAI.close();
  for (const f of ['', '-wal', '-shm']) fs.rmSync(DB + f, { force: true });
  console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED'); process.exit(failed ? 1 : 0);
})();
