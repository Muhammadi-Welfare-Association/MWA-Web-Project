import {
  REPORT_SCOPE,
  allocation,
  filterDescription,
  totals,
  date,
  time,
  money,
  status
} from './donation-export-model.mjs';
const defaultColour = '176446';
export function exportColour() {
  if (typeof document === 'undefined') return defaultColour;
  const c = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
  return /^#[\da-f]{6}$/i.test(c) ? c.slice(1) : defaultColour;
}
export async function excelReport(rows, filters, asOf, colour = defaultColour) {
  const ExcelJS = (await import('exceljs')).default,
    wb = new ExcelJS.Workbook();
  wb.creator = 'Muhammadi Welfare Association';
  wb.created = new Date(asOf);
  wb.calcProperties.fullCalcOnLoad = true;
  const summary = wb.addWorksheet('Report summary', { views: [{ showGridLines: false }] }),
    sheet = wb.addWorksheet('Donation records', {
      views: [{ state: 'frozen', xSplit: 3, ySplit: 1, showGridLines: false }]
    });
  const cols = [
    ['Donation reference', 44],
    ['Received date (Sydney)', 20],
    ['Received time (Sydney)', 20],
    ['Donor name', 28],
    ['Email', 34],
    ['Mobile', 21],
    ['Fund', 28],
    ['Allocation', 48],
    ['One-off amount AUD', 22],
    ['One-off status', 22],
    ['Recurring amount AUD', 24],
    ['Frequency', 18],
    ['First recurring date', 22],
    ['Recurring status', 22],
    ['Notes', 90],
    ['Stripe Checkout ID', 45],
    ['Stripe Customer ID', 28],
    ['Stripe Schedule ID', 32],
    ['Original submitted email', 34]
  ];
  sheet.columns = cols.map(([header, width]) => ({ header, width }));
  rows.forEach((d) => {
    const r = sheet.addRow([
      String(d.reference || d.id),
      date(d.createdAt) ? new Date(date(d.createdAt) + 'T00:00:00Z') : null,
      time(d.createdAt),
      String(d.name || ''),
      String(d.email || ''),
      String(d.mobile || ''),
      String(d.fund || ''),
      allocation(d),
      d.donationMode === 'recurring_only' ? null : d.amount / 100,
      d.donationMode === 'recurring_only' ? 'No one-off / ' + status(d.status) : status(d.status),
      d.recurring ? d.recurring.amount / 100 : null,
      d.recurring?.frequency || '',
      d.recurring?.firstDate ? new Date(d.recurring.firstDate + 'T00:00:00Z') : null,
      d.recurring ? status(d.recurringStatus) : '',
      String(d.notes || ''),
      String(d.sessionId || ''),
      String(d.customerId || ''),
      String(d.scheduleId || ''),
      String(d.originalEmail || '')
    ]);
    r.height = Math.min(409, Math.max(32, Math.ceil((d.notes || '').length / 80) * 14));
    r.eachCell((c) => {
      c.font = { name: 'Calibri', size: 11, color: { argb: 'FF24372F' } };
      c.alignment = { vertical: 'top', wrapText: true };
      if (r.number % 2 === 0)
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F5F2' } };
    });
  });
  sheet.getRow(1).height = 34;
  sheet.getRow(1).eachCell((c) => {
    c.font = { name: 'Calibri', bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + colour } };
    c.alignment = { vertical: 'middle', wrapText: true };
  });
  sheet.autoFilter = { from: 'A1', to: 'S' + Math.max(1, rows.length + 1) };
  for (const i of [9, 11]) sheet.getColumn(i).numFmt = '"$"#,##0.00;[Red]("$"#,##0.00);"$"0.00';
  for (const i of [2, 13]) sheet.getColumn(i).numFmt = 'dd mmm yyyy';
  sheet.getColumn(6).numFmt = '@';
  sheet.pageSetup = { orientation: 'landscape', paperSize: 9, printTitlesRow: '1:1' };
  summary.columns = [{ width: 35 }, { width: 88 }];
  const t = totals(rows);
  summary.addRow(['Muhammadi Welfare Association']);
  summary.addRow(['Donation report - SANDBOX']);
  summary.addRow(['Generated (Sydney)', date(asOf) + ' ' + time(asOf)]);
  summary.addRow(['Currency', 'AUD']);
  summary.addRow(['Records', t.count]);
  summary.addRow(['Confirmed one-off gross', t.paid / 100]);
  summary.addRow(['Unpaid / expired requested', t.unpaid / 100]);
  summary.addRow(['Recurring arrangements', t.recurringCount]);
  summary.addRow(['Report scope', REPORT_SCOPE]);
  summary.getRow(9).height = 54;
  summary.addRow([]);
  summary.addRow(['Applied filters', 'All matching pages included']);
  filterDescription(filters).forEach((r) => summary.addRow(r));
  summary.addRow([]);
  summary.addRow([
    'Data timing',
    'New submissions after export start are excluded. Existing records can change while the report is prepared.'
  ]);
  summary.addRow(['Privacy', 'Contains donor information. Share only with authorised MWA staff.']);
  summary.addRow([
    'Missing data',
    'Blank contact or Stripe fields were not recorded; do not infer missing values.'
  ]);
  summary.eachRow((r, n) => {
    r.eachCell((c) => {
      c.font = { name: 'Calibri', size: 11, color: { argb: 'FF24372F' } };
      c.alignment = { vertical: 'top', wrapText: true };
    });
    if (!r.height) r.height = 30;
    if ([1, 2, 11].includes(n)) {
      r.height = 32;
      r.eachCell((c) => {
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + colour } };
        c.font = {
          name: 'Calibri',
          size: n === 1 ? 16 : 12,
          bold: true,
          color: { argb: 'FFFFFFFF' }
        };
      });
    }
  });
  summary.mergeCells('A1:B1');
  summary.mergeCells('A2:B2');
  summary.getCell('B6').numFmt = summary.getCell('B7').numFmt = '"$"#,##0.00';
  if (rows.length) {
    const end = rows.length + 1;
    summary.getCell('B6').value = {
      formula: `SUMIF('Donation records'!J2:J${end},"paid",'Donation records'!I2:I${end})`,
      result: t.paid / 100
    };
    summary.getCell('B7').value = {
      formula: `SUM('Donation records'!I2:I${end})-B6`,
      result: t.unpaid / 100
    };
  }
  return new Blob([await wb.xlsx.writeBuffer()], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
}
export async function pdfReport(rows, filters, asOf, colour = defaultColour, options = {}) {
  const [{ jsPDF }, brand] = await Promise.all([
    import('jspdf'),
    import('@calendar/services/pdfBranding.js')
  ]);
  const {
    W,
    H,
    MARGIN,
    BODY_BOTTOM,
    resolvePdfTheme,
    pdfLogo,
    makeCanvas,
    ensureFonts,
    font,
    wrap,
    startPage,
    drawHeader,
    drawFooter,
    tableHead
  } = brand;
  await ensureFonts();
  const logo = await pdfLogo(),
    theme = resolvePdfTheme(),
    measure = makeCanvas();
  const width = W - 2 * MARGIN - 190;
  const wrapped = (text, w = width) => {
    font(measure.ctx, 11);
    return String(text || '')
      .split('\n')
      .flatMap((p) => (wrap(measure.ctx, p, w).length ? wrap(measure.ctx, p, w) : ['']));
  };
  const t = totals(rows),
    summary = [
      t.count + ' records | Confirmed one-off gross: ' + money(t.paid),
      t.recurringCount + ' recurring arrangements (scheduled amounts are not receipts)',
      ...filterDescription(filters).map(([k, v]) => k + ': ' + v),
      REPORT_SCOPE
    ].flatMap((text) => wrapped(text, W - 2 * MARGIN - 24));
  const firstTop = 247 + summary.length * 15 + 26,
    pages = [{ top: firstTop, items: [] }];
  let y = firstTop;
  for (const d of rows) {
    const left = wrapped(
      (d.reference || d.id) + '\n' + date(d.createdAt) + '\n' + time(d.createdAt) + ' Sydney',
      142
    );
    const detail = [
      d.name || 'Name not recorded',
      [d.email, d.mobile].filter(Boolean).join(' | '),
      d.fund,
      allocation(d),
      d.donationMode === 'recurring_only'
        ? 'No one-off payment requested | ' + status(d.status)
        : 'One-off: ' + money(d.amount) + ' | ' + status(d.status),
      d.recurring
        ? 'Recurring: ' +
          money(d.recurring.amount) +
          ' ' +
          d.recurring.frequency +
          ' | From ' +
          d.recurring.firstDate +
          ' | ' +
          status(d.recurringStatus)
        : 'One-off only',
      'Notes: ' + (d.notes || 'No note provided'),
      d.sessionId ? 'Stripe Checkout: ' + d.sessionId : ''
    ]
      .filter(Boolean)
      .flatMap((text) => wrapped(text));
    const total = Math.max(left.length, detail.length);
    let offset = 0;
    while (offset < total) {
      if (BODY_BOTTOM - y < 60) {
        pages.push({ top: 247, items: [] });
        y = 247;
      }
      const count = Math.min(total - offset, Math.floor((BODY_BOTTOM - y - 22) / 15));
      const height = count * 15 + 22;
      pages.at(-1).items.push({
        left: offset ? left.slice(0, count) : left.slice(offset, offset + count),
        detail: detail.slice(offset, offset + count),
        continued: offset > 0,
        y,
        height
      });
      y += height;
      offset += count;
      if (offset < total) {
        pages.push({ top: 247, items: [] });
        y = 247;
      }
    }
  }
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  for (let i = 0; i < pages.length; i++) {
    if (options.cancelled?.()) throw Error('Export cancelled.');
    const { canvas, ctx } = makeCanvas();
    startPage(ctx, theme);
    drawHeader(ctx, logo, theme, {
      kicker: 'Donation administration · Sandbox',
      title: 'Donation report',
      subtitle: 'AUD · ' + rows.length + ' records',
      detail:
        'Generated ' +
        date(asOf) +
        ' ' +
        time(asOf) +
        ' Sydney · Applied filters · Confidential MWA accounts report'
    });
    if (i === 0) {
      let sy = 224;
      font(ctx, 11);
      ctx.fillStyle = theme.muted;
      for (const line of summary) {
        ctx.fillText(line, MARGIN + 12, sy);
        sy += 15;
      }
    }
    tableHead(
      ctx,
      theme,
      pages[i].top - 36,
      false,
      'Reference / received',
      'Donor / allocation / payment details'
    );
    for (const item of pages[i].items) {
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(MARGIN, item.y + item.height - 4);
      ctx.lineTo(W - MARGIN, item.y + item.height - 4);
      ctx.stroke();
      ctx.fillStyle = theme.muted;
      font(ctx, 9.5);
      item.left.forEach((line, j) => ctx.fillText(line, MARGIN + 12, item.y + 18 + j * 15));
      ctx.fillStyle = theme.ink;
      font(ctx, 11);
      item.detail.forEach((line, j) => ctx.fillText(line, MARGIN + 168, item.y + 18 + j * 15));
    }
    if (!rows.length) {
      font(ctx, 12);
      ctx.fillStyle = theme.ink;
      ctx.fillText('No donations match the applied filters.', MARGIN + 12, pages[i].top + 25);
    }
    drawFooter(ctx, theme, i + 1, pages.length, new Date(asOf));
    ctx.fillStyle = '#fff';
    ctx.fillRect(MARGIN, 1197, W - 2 * MARGIN, 22);
    ctx.fillStyle = theme.muted;
    font(ctx, 8.2);
    ctx.fillText(
      'Sandbox only. Gross one-off amounts; excludes recurring collections, refunds, fees and payouts.',
      MARGIN,
      1206
    );
    if (i) pdf.addPage();
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, 297);
    options.progress?.(i + 1, pages.length);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  pdf.setProperties({
    title: 'MWA Donation Report - Sandbox',
    author: 'Muhammadi Welfare Association',
    subject: 'Filtered donation arrangements and confirmed one-off gross amounts'
  });
  return pdf.output('blob');
}
export function downloadReport(blob, format, asOf) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = 'MWA-Donations-' + date(asOf) + '.' + format;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
