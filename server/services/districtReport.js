'use strict';
/** Monthly district health report: JSON, CSV and PDF. Aggregate only, same small-number hiding as the dashboards. */
const PDFDocument = require('pdfkit');
const D = require('./district');
const fu = require('./followup');
const { parse } = require('../db');

const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return Math.round((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) * 10) / 10; };

function monthly(db, month, { sample = false, now = Date.now() } = {}) {
  const { from, to, month: m } = fu.monthRange(month);
  const ctx = D.context(db, { sample, now }), ids = ctx.ids, inMonth = (t) => t >= from && t < to;
  const rows = ctx.villages.map((v) => ({ village: v, registered: 0, new_registrations: 0, people_screened: 0, flagged: 0, fever_cases: 0, anc_visits: 0, vaccines_given: 0, visits: 0 }));
  const row = new Map(rows.map((r) => [r.village, r])), vil = new Map(ctx.patients.map((p) => [p.id, p.village]));
  for (const p of ctx.patients) { const r = row.get(p.village); r.registered++; if (inMonth(p.created_at)) r.new_registrations++; }
  const scr = new Map();
  for (const s of db.prepare('SELECT patient_id, level, at FROM screenings WHERE at>=? AND at<? ORDER BY at').all(from, to)) if (ids.has(s.patient_id)) scr.set(s.patient_id, s);
  for (const [pid, s] of scr) { const r = row.get(vil.get(pid)); r.people_screened++; if (s.level === 'high' || s.level === 'urgent') r.flagged++; }
  const feverTotal = { n: 0 };
  for (const c of db.prepare('SELECT village FROM fever_cases WHERE at>=? AND at<?').all(from, to)) { const r = row.get(c.village); if (r) r.fever_cases++; feverTotal.n++; }
  for (const a of db.prepare('SELECT patient_id FROM anc_visits WHERE at>=? AND at<?').all(from, to)) if (ids.has(a.patient_id)) row.get(vil.get(a.patient_id)).anc_visits++;
  for (const v of db.prepare('SELECT c.guardian_id g FROM child_vaccines cv JOIN children c ON c.id=cv.child_id WHERE cv.given_at>=? AND cv.given_at<?').all(from, to)) if (ids.has(v.g)) row.get(vil.get(v.g)).vaccines_given++;
  for (const v of db.prepare('SELECT patient_id FROM visits WHERE at>=? AND at<?').all(from, to)) if (ids.has(v.patient_id)) row.get(vil.get(v.patient_id)).visits++;
  const cnt = ['registered', 'new_registrations', 'people_screened', 'flagged', 'fever_cases', 'anc_visits', 'vaccines_given', 'visits'];
  const district = D.totals(rows, cnt);
  D.protect(rows, cnt);

  const one = (sql, ...a) => db.prepare(sql).get(...a).c;
  const levels = Object.fromEntries(['normal', 'moderate', 'high', 'urgent'].map((l) => [l, 0])); for (const s of scr.values()) levels[s.level]++;
  const deliveries = db.prepare("SELECT patient_id FROM pregnancies WHERE status='delivered' AND ended_at>=? AND ended_at<?").all(from, to).filter((x) => ids.has(x.patient_id)).length;
  const danger = db.prepare('SELECT patient_id, danger FROM anc_visits WHERE at>=? AND at<?').all(from, to).filter((x) => ids.has(x.patient_id) && parse(x.danger, []).length).length;
  const sosPeople = db.prepare('SELECT patient_id FROM sos_events WHERE at>=? AND at<?').all(from, to).filter((x) => ids.has(x.patient_id)).length;
  const tr = db.prepare('SELECT status, urgency, history, created_at, patient_id FROM transport_requests WHERE created_at>=? AND created_at<?').all(from, to).filter((x) => ids.has(x.patient_id));
  const mins = [];
  for (const r of tr) { const acc = parse(r.history, []).find((e) => e.status === 'accepted'); if (acc) mins.push((acc.at - r.created_at) / 60000); }
  const refs = db.prepare('SELECT urgency, status, patient_id FROM referrals WHERE created_at>=? AND created_at<?').all(from, to).filter((x) => ids.has(x.patient_id));
  const alerts = db.prepare("SELECT DISTINCT target, action FROM audit_log WHERE action IN('outbreak_watch','outbreak_alert') AND at>=? AND at<?").all(from, to);
  const stock = D.facilityStock(db, now);
  const h = (n) => D.hide(n);
  const alloc = D.allocation(ctx);
  return {
    month: m, from, to, generated_at: now, includes_sample: sample, min_cell: D.K(),
    district: { ...district, screening_levels: Object.fromEntries(Object.entries(levels).map(([k, v]) => [k, h(v)])), flagged_pct: district.people_screened && district.flagged !== null ? D.pct(Object.values(levels).slice(2).reduce((a, b) => a + b, 0), scr.size) : null,
      deliveries: h(deliveries), anc_visits_with_danger_signs: h(danger), sos_alerts: h(sosPeople), ambulance_requests: h(tr.length), ambulance_accepted: h(tr.filter((x) => parse(x.history, []).some((e) => e.status === 'accepted')).length),
      ambulance_no_provider: h(tr.filter((x) => x.status === 'no_provider').length), ambulance_median_minutes_to_accept: tr.length >= D.K() ? med(mins) : null, referrals: h(refs.length), referrals_emergency: h(refs.filter((x) => x.urgency === 'emergency').length),
      consultations_completed: h(one("SELECT COUNT(*) c FROM appointments WHERE status='completed' AND at>=? AND at<?", from, to)), fever_cases_all_villages: h(feverTotal.n) },
    outbreak_signals: { alert_villages: [...new Set(alerts.filter((a) => a.action === 'outbreak_alert').map((a) => a.target))], watch_villages: [...new Set(alerts.filter((a) => a.action === 'outbreak_watch').map((a) => a.target))] },
    villages: rows,
    medicines_now: { hospitals: stock.hospitals.map((x) => ({ name: x.name, out: x.items.filter((i) => i.status === 'out').map((i) => i.label), low: x.items.filter((i) => i.status === 'low').map((i) => i.label), unknown: x.summary.unknown })), as_of: now },
    priority_now: alloc.villages.slice(0, 5).map((v) => ({ rank: v.rank, village: v.village, score: v.score, band: v.band, low_data: v.low_data, drivers: v.drivers.map((d) => d.text), actions: v.actions.map((a) => a.text) })),
    notes: ['Counts of 1 to ' + (D.K() - 1) + ' people are hidden. A hidden cell may also stand in for a larger cell that had to be hidden with it.', 'Medicine stock and priority villages are as at the time the report was made, not at month end.', 'Figures come from what health workers recorded. A visit that was not recorded is not counted.']
  };
}

const rowsCsv = (rep) => {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`, out = [['section', 'village', 'metric', 'value'].join(',')];
  const val = (v) => (v === null ? 'hidden' : v);
  for (const [k, v] of Object.entries(rep.district)) if (v === null || typeof v !== 'object') out.push(['district', 'all', k, val(v)].map(esc).join(','));
  for (const [k, v] of Object.entries(rep.district.screening_levels)) out.push(['district', 'all', `screening_${k}`, val(v)].map(esc).join(','));
  for (const r of rep.villages) for (const [k, v] of Object.entries(r)) if (k !== 'village') out.push(['village', r.village, k, val(v)].map(esc).join(','));
  for (const p of rep.priority_now) out.push(['priority', p.village, `rank_${p.rank}_score`, p.score].map(esc).join(','));
  return out.join('\n');
};

const COLOR = { high: '#c0392b', medium: '#b7791f', low: '#0b7a4b' };
const shown = (v) => (v === null || v === undefined ? 'hidden' : v);
const few = (v) => (v === null || v === undefined ? 'a few' : v);
const monthName = (m) => new Date(`${m}-01T12:00:00+05:30`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

function buildPdf(rep, { by } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `District health report ${rep.month}`, Author: by || 'Jeevan Kavach', Producer: 'Jeevan Kavach' } });
    const chunks = []; doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    const W = doc.page.width - 96, need = (h) => { if (doc.y + h > doc.page.height - 60) doc.addPage(); };
    const rule = () => { doc.moveTo(48, doc.y).lineTo(48 + W, doc.y).strokeColor('#c9d3cc').lineWidth(0.7).stroke(); doc.moveDown(0.5); };
    const h2 = (t) => { need(40); doc.moveDown(0.4); doc.font('Helvetica-Bold').fontSize(12).fillColor('#0b5d3b').text(t, 48, doc.y); doc.moveDown(0.2); doc.font('Helvetica').fontSize(10).fillColor('#111'); };
    const line = (t) => { need(16); doc.font('Helvetica').fontSize(10).fillColor('#111').text(t, 48, doc.y, { width: W }); };
    const d = rep.district;

    doc.font('Helvetica-Bold').fontSize(18).fillColor('#0b5d3b').text('Jeevan Kavach');
    doc.font('Helvetica').fontSize(11).fillColor('#444').text(`District health report, ${monthName(rep.month)}`);
    doc.fontSize(9).text(`Generated ${new Date(rep.generated_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}${by ? ` by ${by}` : ''}${rep.includes_sample ? ' . INCLUDES DEMO PEOPLE' : ''}`);
    doc.moveDown(0.3); rule();

    h2('Summary');
    line(`Screened this month: ${few(d.people_screened)} people, of whom ${few(d.flagged)} at high or urgent risk${d.flagged_pct === null ? '' : ` (${d.flagged_pct}%)`}. New people registered: ${few(d.new_registrations)}. ASHA visits recorded: ${few(d.visits)}.`);
    line(`Fever cases reported: ${few(d.fever_cases_all_villages)}. Alert villages this month: ${rep.outbreak_signals.alert_villages.join(', ') || 'none'}. Watch: ${rep.outbreak_signals.watch_villages.join(', ') || 'none'}.`);
    line(`Mother and child: antenatal visits ${few(d.anc_visits)} (with a danger sign: ${few(d.anc_visits_with_danger_signs)}), deliveries recorded ${few(d.deliveries)}, vaccine doses given ${few(d.vaccines_given)}.`);
    line(`Emergencies: SOS alerts ${few(d.sos_alerts)}; ambulance requests ${few(d.ambulance_requests)} (accepted ${few(d.ambulance_accepted)}, no provider ${few(d.ambulance_no_provider)})${d.ambulance_median_minutes_to_accept === null ? '' : `, median ${d.ambulance_median_minutes_to_accept} min to accept`}; hospital referrals ${few(d.referrals)}.`);
    doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#666').text(`"a few" means fewer than ${rep.min_cell} people, so the number is not shown.`, 48, doc.y, { width: W });

    h2('By village');
    const cols = [['Village', 100], ['Registered', 62], ['Screened', 56], ['High/urgent', 62], ['Fever cases', 58], ['ANC visits', 56], ['Vaccines', 50], ['ASHA visits', W - 444]];
    const trow = (cells, head) => { need(20); const y = doc.y; let x = 48; doc.font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(head ? '#0b5d3b' : '#111'); cells.forEach((c, i) => { doc.text(String(c), x, y, { width: cols[i][1] - 4 }); x += cols[i][1]; }); doc.y = y + 16; doc.moveTo(48, doc.y - 3).lineTo(48 + W, doc.y - 3).strokeColor('#e3e9e5').lineWidth(0.5).stroke(); };
    trow(cols.map((c) => c[0]), true);
    for (const r of rep.villages) trow([r.village, shown(r.registered), shown(r.people_screened), shown(r.flagged), shown(r.fever_cases), shown(r.anc_visits), shown(r.vaccines_given), shown(r.visits)]);
    doc.x = 48; doc.moveDown(0.3);
    doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#666').text(`"hidden": fewer than ${rep.min_cell} people, or hidden with a smaller cell so it cannot be worked out from the totals.`, 48, doc.y, { width: W });

    h2('Medicine availability now');
    for (const x of rep.medicines_now.hospitals) line(`${x.name}: ${x.out.length ? `OUT: ${x.out.join(', ')}. ` : ''}${x.low.length ? `Low: ${x.low.join(', ')}. ` : ''}${!x.out.length && !x.low.length ? 'No shortage reported. ' : ''}${x.unknown ? `${x.unknown} entries out of date.` : ''}`);

    h2('Where to act first');
    for (const p of rep.priority_now) {
      need(60); doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#111').text(`${p.rank}. ${p.village}  `, 48, doc.y, { continued: true }).fillColor(COLOR[p.band]).text(`score ${p.score}, ${p.band}${p.low_data ? ', low data' : ''}`);
      doc.font('Helvetica').fontSize(9.5).fillColor('#333');
      for (const t of p.drivers) doc.text(`Why: ${t}`, 60, doc.y, { width: W - 12 });
      for (const t of p.actions) doc.text(`Do: ${t}`, 60, doc.y, { width: W - 12 });
      doc.moveDown(0.3);
    }
    need(70); rule();
    doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#666').text(rep.notes.join(' ') + ' Priority scores are decision support; they do not size staff or budgets. No individual is named in this report.', 48, doc.y, { width: W });
    doc.end();
  });
}

module.exports = { monthly, buildPdf, rowsCsv };
