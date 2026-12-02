'use strict';
const PDFDocument = require('pdfkit');

const FACILITY = { phc: 'Primary Health Centre (PHC)', chc: 'Community Health Centre (CHC)', district: 'District hospital', specialist: 'Specialist' };
const URGENCY = { routine: 'Routine (within 2 weeks)', soon: 'Soon (within 2 to 3 days)', urgent: 'Urgent (same day)' };

const istDate = (ms) => new Date(ms).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
const istTime = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });

/** Looks like a printed prescription. Built-in fonts only (Latin text), so the doctor's note is written in English. */
function buildPrescriptionPdf({ appt, patient, doctor, notes }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Prescription ${appt.id}`, Author: doctor.name, Producer: 'Jeevan Kavach' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - 96;
    const rule = () => { doc.moveTo(48, doc.y).lineTo(48 + W, doc.y).strokeColor('#c9d3cc').lineWidth(0.7).stroke(); doc.moveDown(0.5); };
    const heading = (t) => { doc.moveDown(0.6).font('Helvetica-Bold').fontSize(11).fillColor('#0b5d3b').text(t.toUpperCase()); doc.moveDown(0.2); doc.fillColor('#111'); };

    // header
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#0b5d3b').text('Jeevan Kavach', { continued: true }).font('Helvetica').fontSize(10).fillColor('#555').text('   Teleconsult prescription', { baseline: 'alphabetic' });
    doc.moveDown(0.3); rule();
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text(doctor.name);
    doc.font('Helvetica').fontSize(10).fillColor('#444').text([doctor.specialty, doctor.location].filter(Boolean).join(' · ') || 'Teleconsult doctor');
    doc.text(`Consult on ${istDate(appt.at)}, ${istTime(appt.at)} · Prescription no. JK-${String(appt.id).padStart(6, '0')}`);
    doc.moveDown(0.5); rule();

    // patient
    heading('Patient');
    doc.font('Helvetica').fontSize(11).fillColor('#111').text(`${patient.name}, ${patient.age} years, ${patient.sex === 'F' ? 'Female' : 'Male'}`);
    doc.fontSize(10).fillColor('#444').text(`Village: ${patient.village}${patient.phone ? ` · Phone: ${patient.phone}` : ''}`);
    doc.text(`Health ID (demo): ${patient.abha}`);

    heading('Impression');
    doc.font('Helvetica').fontSize(11).fillColor('#111').text(notes.impression);

    // medicines
    const meds = notes.medicines || [];
    heading('Medicines');
    if (!meds.length) doc.font('Helvetica-Oblique').fontSize(10).fillColor('#555').text('No medicines prescribed.');
    else {
      const cols = [{ t: '#', w: 22 }, { t: 'Medicine', w: 160 }, { t: 'Dose', w: 70 }, { t: 'How often', w: 90 }, { t: 'For', w: 55 }, { t: 'Instructions', w: W - 22 - 160 - 70 - 90 - 55 }];
      const row = (cells, bold) => {
        const y = doc.y;
        let x = 48; let h = 0;
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(bold ? '#0b5d3b' : '#111');
        cells.forEach((c, i) => { h = Math.max(h, doc.heightOfString(String(c), { width: cols[i].w - 6 })); });
        if (y + h + 8 > doc.page.height - 90) { doc.addPage(); }
        const yy = doc.y;
        cells.forEach((c, i) => { doc.text(String(c), x, yy, { width: cols[i].w - 6 }); x += cols[i].w; });
        doc.x = 48; doc.y = yy + h + 5;
      };
      row(cols.map((c) => c.t), true); rule();
      meds.forEach((m, i) => row([i + 1, m.name, m.dose || '-', m.frequency || '-', m.days ? `${m.days} days` : '-', m.instructions || '-']));
    }

    heading('Advice');
    doc.font('Helvetica').fontSize(11).fillColor('#111').text(notes.advice);
    if (notes.followUpDays) doc.moveDown(0.3).font('Helvetica-Bold').text(`Follow up in ${notes.followUpDays} days.`);

    // referral
    if (notes.referral) {
      const r = notes.referral;
      if (doc.y > doc.page.height - 230) doc.addPage();
      doc.moveDown(0.8);
      const top = doc.y;
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#8a3b00').text('REFERRAL', 58, top + 8);
      doc.font('Helvetica').fontSize(11).fillColor('#111');
      doc.text(`Refer to: ${FACILITY[r.to] || r.to}${r.specialty ? ` (${r.specialty})` : ''}`, 58, doc.y + 2, { width: W - 20 });
      if (r.facility) doc.text(`Facility: ${r.facility}`, 58, doc.y, { width: W - 20 });
      doc.text(`Urgency: ${URGENCY[r.urgency] || r.urgency}`, 58, doc.y, { width: W - 20 });
      doc.text(`Reason: ${r.reason}`, 58, doc.y, { width: W - 20 });
      doc.fontSize(9).fillColor('#555').text('Please carry this page and your Health ID when you go.', 58, doc.y + 2, { width: W - 20 });
      const bottom = doc.y + 8;
      doc.roundedRect(48, top, W, bottom - top, 4).strokeColor('#c05a00').lineWidth(1).stroke();
      doc.x = 48; doc.y = bottom + 6;
    }

    // signature and disclaimer
    doc.moveDown(1.2);
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#111').text(doctor.name, { align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#555').text(`Digitally issued ${istDate(notes.at)} after teleconsultation`, { align: 'right' });
    doc.moveDown(1);
    doc.fontSize(8).fillColor('#777').text('Issued through the Jeevan Kavach demo platform. Medicines should be taken as advised; do not share this prescription. In an emergency call 108.', 48, doc.page.height - 70, { width: W });
    doc.end();
  });
}

module.exports = { buildPrescriptionPdf, FACILITY, URGENCY };
