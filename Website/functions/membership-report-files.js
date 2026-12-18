'use strict';
// Report downloads (#265): Excel and CSV for every report, PDF for the EC summary and the receipt
// register. Files are made in memory from the report the officer may see; nothing is stored.
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib'),
  { plain } = require('./membership-receipt-pdf'),
  { hasControl } = require('./community-identity');
const dollars = (cents) => (Number.isSafeInteger(cents) ? (cents / 100).toFixed(2) : '');
function scopeText(report) {
  if (report.year)
    return `Membership year 1 July ${report.year.startYear} to 30 June ${report.year.startYear + 1}${report.year.finished ? '' : ' (year not finished)'}`;
  if (report.from) return `From ${report.from} to ${report.to}`;
  return `As of ${report.today}${report.standing ? ', ' + report.standing + ' only' : ''}`;
}
const cell = (col, value) =>
  col.kind === 'money' ? dollars(value) : value == null ? '' : String(value);
/** A spreadsheet program could run a value that starts like a formula, so CSV text is guarded. */
function guard(text) {
  return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
}
function csv(report) {
  const quote = (v) => {
    // Control characters other than tabs and line breaks are dropped, as in the Excel export.
    const s = guard([...String(v)].filter((c) => !hasControl(c) || '\t\r\n'.includes(c)).join(''));
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [
    report.columns.map((c) => quote(c.label)).join(','),
    ...report.rows.map((r) => report.columns.map((c) => quote(cell(c, r[c.key]))).join(','))
  ];
  // The byte-order mark lets Excel read names with accents correctly.
  return Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
}
async function xlsx(report) {
  const Excel = require('exceljs'),
    book = new Excel.Workbook();
  book.creator = 'MWA';
  book.created = new Date(report.asOf);
  const sheet = book.addWorksheet(report.title.slice(0, 31));
  sheet.addRow(report.columns.map((c) => c.label));
  for (const r of report.rows)
    sheet.addRow(
      report.columns.map((c) =>
        c.kind === 'money'
          ? Number.isSafeInteger(r[c.key])
            ? r[c.key] / 100
            : null
          : typeof r[c.key] === 'number'
            ? r[c.key]
            : r[c.key] == null
              ? ''
              : String(r[c.key])
      )
    );
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach((col, i) => {
    const c = report.columns[i];
    col.width = Math.min(40, Math.max(14, c.label.length + 4));
    // ExcelJS writes text as text: a value is never read as a formula.
    col.numFmt =
      c.kind === 'money' ? '$#,##0.00' : typeof report.rows[0]?.[c.key] === 'number' ? '0' : '@';
  });
  const about = book.addWorksheet('Summary');
  about.addRow(['Report', report.title]);
  about.addRow(['Covers', scopeText(report)]);
  about.addRow(['Made', report.asOf]);
  about.addRow([]);
  for (const s of report.summary) {
    const row = about.addRow([s.label, s.kind === 'money' ? (s.value || 0) / 100 : s.value]);
    if (s.kind === 'money') row.getCell(2).numFmt = '$#,##0.00';
  }
  about.getColumn(1).width = 44;
  about.getColumn(2).width = 40;
  return Buffer.from(await book.xlsx.writeBuffer());
}
const INK = rgb(0.094, 0.216, 0.173),
  MUTED = rgb(0.314, 0.408, 0.365),
  LINE = rgb(0.835, 0.89, 0.855),
  PRIMARY = rgb(0.09, 0.392, 0.275);
/** A plain A4 table. Wide tables are printed landscape; long text is shortened to fit. */
async function pdf(report) {
  const doc = await PDFDocument.create(),
    regular = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold),
    wide = report.columns.length > 4,
    [W, H] = wide ? [841.89, 595.28] : [595.28, 841.89],
    margin = 40,
    size = 9,
    rowH = 15;
  let page, y;
  const fit = (text, font, width) => {
    const full = plain(text);
    let t = full;
    while (t && font.widthOfTextAtSize(t === full ? t : t + '...', size) > width - 6)
      t = t.slice(0, -1);
    return t === full ? t : t + '...';
  };
  const draw = (text, x, at, font = regular, colour = INK, s = size) =>
    page.drawText(plain(text), { x, y: at, size: s, font, color: colour });
  function newPage() {
    page = doc.addPage([W, H]);
    y = H - margin;
    draw('Muhammadi Welfare Association', margin, y, bold, PRIMARY, 11);
    y -= 18;
    draw(report.title, margin, y, bold, INK, 15);
    y -= 16;
    draw(scopeText(report) + '. Made ' + report.asOf.slice(0, 10) + '.', margin, y, regular, MUTED);
    y -= 22;
  }
  newPage();
  for (const s of report.summary) {
    if (y < margin + rowH) newPage();
    draw(s.label, margin, y);
    draw(s.kind === 'money' ? '$' + dollars(s.value || 0) : String(s.value), margin + 260, y, bold);
    y -= rowH;
  }
  y -= 10;
  const widths = report.columns.map((c) =>
      c.kind === 'money' ? 1 : ['name', 'measure'].includes(c.key) ? 2.4 : 1.2
    ),
    unit = (W - 2 * margin) / widths.reduce((a, b) => a + b, 0),
    xs = widths.reduce((out, w, i) => [...out, out[i] + w * unit], [margin]);
  function header() {
    report.columns.forEach((c, i) =>
      draw(fit(c.label, bold, widths[i] * unit), xs[i] + 3, y, bold)
    );
    y -= 6;
    page.drawLine({
      start: { x: margin, y },
      end: { x: W - margin, y },
      thickness: 0.8,
      color: LINE
    });
    y -= rowH - 4;
  }
  header();
  for (const r of report.rows) {
    if (y < margin + rowH) {
      newPage();
      header();
    }
    report.columns.forEach((c, i) => {
      const v =
        c.kind === 'money'
          ? Number.isSafeInteger(r[c.key])
            ? '$' + dollars(r[c.key])
            : ''
          : cell(c, r[c.key]);
      draw(fit(v, regular, widths[i] * unit), xs[i] + 3, y);
    });
    y -= rowH;
  }
  if (!report.rows.length) draw('Nothing to show for these dates.', margin, y, regular, MUTED);
  const pages = doc.getPages();
  pages.forEach((p, i) =>
    p.drawText(`Page ${i + 1} of ${pages.length}`, {
      x: margin,
      y: 20,
      size: 8,
      font: regular,
      color: MUTED
    })
  );
  return Buffer.from(await doc.save());
}
const TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  pdf: 'application/pdf'
};
async function encode(report, format) {
  const bytes =
      format === 'csv' ? csv(report) : format === 'pdf' ? await pdf(report) : await xlsx(report),
    covers = report.year
      ? String(report.year.startYear)
      : report.from
        ? report.from + '-to-' + report.to
        : report.today;
  if (bytes.length > 12000000)
    // Too large to send in one reply: say so rather than send part of it.
    require('./community-identity').fail(422, 'This file is too large. Choose shorter dates.');
  return {
    bytes,
    mimeType: TYPES[format],
    fileName: `MWA-${report.report}-${covers}.${format}`
  };
}
module.exports = { encode, csv, xlsx, pdf, guard, scopeText };
