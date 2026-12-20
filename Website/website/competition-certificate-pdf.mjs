import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import { pdfLogo, resolvePdfTheme } from '@calendar/services/pdfBranding.js';

const label = (kind) =>
  ({
    appreciation: 'Certificate of Appreciation',
    participation: 'Certificate of Participation',
    achievement: 'Certificate of Achievement',
    winner: 'Winner Certificate',
    judge: 'Judge Certificate',
    volunteer: 'Volunteer Certificate'
  })[kind] || 'MWA Certificate';
const clean = (value) =>
  String(value || '')
    // eslint-disable-next-line no-control-regex -- Strip control bytes before embedding text in the certificate PDF.
    .replace(/[\u0000-\u001f]/g, ' ')
    .trim();
const colour = (value) => {
  const parts = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value || '');
  return parts ? parts.slice(1).map((part) => parseInt(part, 16)) : [22, 79, 61];
};

export async function downloadCompetitionCertificate(certificate) {
  if (
    !certificate ||
    certificate.status !== 'valid' ||
    !/^MWA-C-[A-F0-9]{24}$/.test(certificate.reference)
  )
    throw Error('This certificate is not active.');
  const theme = resolvePdfTheme(),
    pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' }),
    [w, h] = [297, 210],
    primary = colour(theme.primary),
    ink = colour(theme.ink),
    muted = colour(theme.muted);
  const verificationUrl = new URL(
    '/competitions/certificate/' + encodeURIComponent(certificate.reference),
    location.origin
  ).href;
  const qr = await QRCode.toDataURL(verificationUrl, {
    margin: 1,
    width: 280,
    errorCorrectionLevel: 'M',
    color: { dark: theme.ink, light: '#FFFFFF' }
  });
  pdf.setFillColor(...primary);
  pdf.rect(0, 0, w, 9, 'F');
  pdf.setDrawColor(...primary);
  pdf.setLineWidth(0.8);
  pdf.roundedRect(11, 19, w - 22, h - 31, 6, 6, 'S');
  try {
    pdf.addImage(await pdfLogo(), 'PNG', 24, 27, 24, 24);
  } catch {
    /* Text header remains available if the logo cannot load. */
  }
  pdf.setTextColor(...ink);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(16);
  pdf.text('Muhammadi Welfare Association', 55, 36);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9);
  pdf.text('FAITH · KNOWLEDGE · COMMUNITY', 55, 44);
  pdf.setDrawColor(...primary);
  pdf.line(24, 59, w - 24, 59);
  pdf.setTextColor(...primary);
  pdf.setFont('times', 'bold');
  pdf.setFontSize(26);
  pdf.text(label(certificate.kind), w / 2, 79, { align: 'center' });
  pdf.setTextColor(...muted);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(11);
  pdf.text('Presented to', w / 2, 93, { align: 'center' });
  const template = certificate.certificateTemplate || {};
  const name = clean(certificate.recipientName);
  pdf.setTextColor(...ink);
  pdf.setFont('times', 'bold');
  pdf.setFontSize(name.length > 40 ? 20 : 27);
  pdf.text(name, w / 2, 111, { align: 'center', maxWidth: 230 });
  pdf.setDrawColor(...primary);
  pdf.line(65, 119, w - 65, 119);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(12);
  pdf.text(clean(template.message) || 'For participation in', w / 2, 132, {
    align: 'center',
    maxWidth: 230
  });
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(15);
  pdf.text(clean(certificate.competitionName), w / 2, 145, { align: 'center', maxWidth: 222 });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9);
  pdf.text(
    'Issued ' +
      new Date(certificate.issuedAt).toLocaleDateString('en-AU', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      }),
    25,
    166
  );
  pdf.text('Reference ' + certificate.reference, 25, 174);
  pdf.text('Verify the reference and recipient name at the QR link.', 25, 182);
  if (template.signatoryName) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10);
    pdf.text(clean(template.signatoryName), w / 2, 163, { align: 'center', maxWidth: 90 });
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.text(clean(template.signatoryTitle), w / 2, 169, { align: 'center', maxWidth: 90 });
  }
  if (template.footer) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.text(clean(template.footer), w / 2, 190, { align: 'center', maxWidth: 220 });
  }
  pdf.addImage(qr, 'PNG', 244, 151, 31, 31);
  pdf.setProperties({
    title: label(certificate.kind) + ' | ' + clean(certificate.competitionName),
    author: 'Muhammadi Welfare Association',
    subject: 'Competition certificate',
    creator: 'MWA community website'
  });
  pdf.save(certificate.reference + '.pdf');
}
