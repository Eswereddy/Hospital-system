'use strict';
const PDFDocument = require('pdfkit');

const istStamp = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const COLOR = { normal: '#0b7a4b', watch: '#b7791f', alert: '#c0392b' };
const LABEL = { normal: 'Normal', watch: 'Watch', alert: 'ALERT' };

/** One-page-per-need fever surveillance report for the district officer. Built-in fonts (Latin text only). */
function buildOutbreakPdf({ villages, thresholds, by, at = Date.now() }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: 'Fever surveillance report', Author: by || 'Jeevan Kavach', Producer: 'Jeevan Kavach' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    const W = doc.page.width - 96;
    const rule = () => { doc.moveTo(48, doc.y).lineTo(48 + W, doc.y).strokeColor('#c9d3cc').lineWidth(0.7).stroke(); doc.moveDown(0.5); };
    const need = (h) => { if (doc.y + h > doc.page.height - 60) doc.addPage(); };

    doc.font('Helvetica-Bold').fontSize(18).fillColor('#0b5d3b').text('Jeevan Kavach');
    doc.font('Helvetica').fontSize(11).fillColor('#444').text('Fever surveillance report');
    doc.fontSize(9).text(`Generated ${istStamp(at)}${by ? ` by ${by}` : ''}`);
    doc.moveDown(0.4); rule();

    const alerts = villages.filter((v) => v.level === 'alert'), watches = villages.filter((v) => v.level === 'watch');
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text('Summary');
    doc.font('Helvetica').fontSize(10.5).text(alerts.length || watches.length
      ? `${alerts.length} village${alerts.length === 1 ? '' : 's'} on ALERT${alerts.length ? ` (${alerts.map((v) => v.village).join(', ')})` : ''}, ${watches.length} on watch${watches.length ? ` (${watches.map((v) => v.village).join(', ')})` : ''}.`
      : 'No village shows an unusual rise in fever cases.');
    doc.fontSize(9).fillColor('#555').text(`Rule: cases in the last ${thresholds.windowDays} days against the village's average over the ${thresholds.baselineDays} days before. Watch at ${thresholds.watchMin}+ cases and ${thresholds.watchRatio}x normal. Alert at ${thresholds.alertMin}+ cases and ${thresholds.alertRatio}x normal.`);
    doc.moveDown(0.6);

    // table
    const cols = [{ t: 'Village', w: 120 }, { t: 'Status', w: 60 }, { t: 'Last 3 days', w: 70 }, { t: 'Normal / 3 days', w: 85 }, { t: 'Times normal', w: 75 }, { t: '14-day total', w: W - 410 }];
    const row = (cells, head, color) => {
      need(22); const y = doc.y; let x = 48;
      doc.font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(head ? '#0b5d3b' : '#111');
      cells.forEach((c, i) => { doc.fillColor(i === 1 && color ? color : head ? '#0b5d3b' : '#111').text(String(c), x, y, { width: cols[i].w - 6 }); x += cols[i].w; });
      doc.y = y + 18; doc.moveTo(48, doc.y - 3).lineTo(48 + W, doc.y - 3).strokeColor('#e3e9e5').lineWidth(0.5).stroke();
    };
    row(cols.map((c) => c.t), true);
    for (const v of villages) row([v.village, LABEL[v.level], v.recent, v.baseline, v.level === 'normal' && !v.recent ? '-' : `${v.ratio}x`, v.total14], false, COLOR[v.level]);
    doc.x = 48; doc.moveDown(0.8);

    // per village detail
    for (const v of villages.filter((x) => x.total14 > 0 || x.level !== 'normal')) {
      need(130);
      doc.font('Helvetica-Bold').fontSize(11.5).fillColor('#111').text(`${v.village}  `, 48, doc.y, { continued: true }).fillColor(COLOR[v.level]).text(LABEL[v.level]);
      doc.font('Helvetica').fontSize(9.5).fillColor('#333').text(v.advice, 48, doc.y, { width: W });
      if (v.topSymptoms.length) doc.fillColor('#555').text(`Symptoms in the last 3 days: ${v.topSymptoms.map((s) => `${s.label} (${s.n})`).join(', ')}`, { width: W });
      // 14-day bar chart
      const top = doc.y + 6, h = 44, bw = Math.floor(W / 14) - 4, max = Math.max(1, ...v.perDay.map((d) => d.n));
      v.perDay.forEach((d, i) => {
        const bh = Math.round((d.n / max) * h), x = 48 + i * (bw + 4), recentDay = i >= 11;
        doc.rect(x, top + h - bh, bw, bh).fill(recentDay ? COLOR[v.level] : '#9fb8a9');
        doc.font('Helvetica').fontSize(7).fillColor('#444').text(String(d.n || ''), x, top + h - bh - 9, { width: bw, align: 'center' });
        doc.text(d.day.slice(8), x, top + h + 2, { width: bw, align: 'center' });
      });
      doc.y = top + h + 16; doc.x = 48; doc.moveDown(0.5);
    }

    need(60); rule();
    doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#666').text('This report counts fever cases reported by health workers. It is an early warning signal, not a diagnosis. Confirm with a field visit and laboratory tests before declaring an outbreak. Individual names are never included.', 48, doc.y, { width: W });
    doc.end();
  });
}
module.exports = { buildOutbreakPdf };
