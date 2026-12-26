import {
  displayAnswer,
  receivedAt,
  responseName,
  responseSections
} from './registration-response-model.mjs';
import { money } from '../functions/registration-model.mjs';
/* #446: every response is its own filled-in A4 form. Text is real text, so the file stays small and
   can be searched. The built-in PDF fonts only hold Latin letters, so a line in any other script
   (Urdu or Arabic) is drawn by the browser and placed as a picture. */
const WIDTH = 210,
  LEFT = 14,
  RIGHT = WIDTH - 14,
  FULL = RIGHT - LEFT,
  GAP = 5,
  HALF = (FULL - GAP) / 2,
  BOTTOM = 281,
  PT = 0.352778; // millimetres in one point
const GREEN = '#0f5c3a',
  INK = '#16302a',
  MUTED = '#5a6b64',
  LINE = '#cbd9d1',
  SOFT = '#eef6f1';
const plain = (value) =>
  String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[•‣]/g, '·')
    .replace(/[\t\u2000-\u200a\u202f\u00a0]/g, ' ');
export const isLatin = (value) => /^[\x20-\x7e\xa1-\xff]*$/.test(value);
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
/** Draws one line of any script in the browser. Returned sizes are in millimetres. */
export function browserText(value, size, bold, color) {
  const scale = 4,
    canvas = document.createElement('canvas'),
    font = `${bold ? 700 : 400} ${size * scale}px 'Segoe UI',Tahoma,Arial,sans-serif`;
  let ctx = canvas.getContext('2d');
  ctx.font = font;
  const width = ctx.measureText(value).width;
  if (!color) return { width: (width / scale) * PT };
  canvas.width = Math.ceil(width) + 4 * scale;
  canvas.height = Math.ceil(size * scale * 1.9);
  ctx = canvas.getContext('2d');
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.direction = RTL.test(value.match(/\p{L}/u)?.[0] || '') ? 'rtl' : 'ltr';
  ctx.fillText(value, 0, size * scale * 1.25);
  return {
    data: canvas.toDataURL('image/png'),
    width: (canvas.width / scale) * PT,
    height: (canvas.height / scale) * PT,
    baseline: size * 1.25 * PT
  };
}
export function createFormWriter(pdf, { logo = null, textImage = browserText } = {}) {
  const style = (size, bold, color = INK) => {
    pdf.setFont('helvetica', bold ? 'bold' : 'normal');
    pdf.setFontSize(size);
    pdf.setTextColor(color);
  };
  const measure = (value, size, bold) => {
    if (!isLatin(value)) return textImage(value, size, bold).width;
    style(size, bold);
    return pdf.getTextWidth(value);
  };
  function wrap(value, size, bold, width) {
    const lines = [];
    for (const paragraph of plain(value).split('\n')) {
      let line = '';
      for (let word of paragraph.split(/ +/).filter(Boolean)) {
        const joined = line ? line + ' ' + word : word;
        if (measure(joined, size, bold) <= width) {
          line = joined;
          continue;
        }
        if (line) lines.push(line);
        // A long web address or reference is broken only when it cannot fit on a line.
        while (measure(word, size, bold) > width) {
          let cut = word.length - 1;
          while (cut > 1 && measure(word.slice(0, cut), size, bold) > width) cut--;
          lines.push(word.slice(0, cut));
          word = word.slice(cut);
        }
        line = word;
      }
      lines.push(line);
    }
    while (lines.length > 1 && !lines.at(-1)) lines.pop();
    return lines;
  }
  function draw(value, x, y, size, { bold = false, color = INK, align = 'left' } = {}) {
    if (!value) return;
    if (isLatin(value)) {
      style(size, bold, color);
      pdf.text(value, x, y, { align });
      return;
    }
    const image = textImage(value, size, bold, color),
      left = align === 'right' ? x - measure(value, size, bold) : x;
    pdf.addImage(image.data, 'PNG', left, y - image.baseline, image.width, image.height);
  }
  const short = (value, size, bold, width) => {
    const lines = wrap(value, size, bold, width);
    return lines.length > 1 ? lines[0].replace(/[ .,]+$/, '') + '...' : lines[0];
  };
  const rule = (y, color = LINE, thickness = 0.25) => {
    pdf.setDrawColor(color);
    pdf.setLineWidth(thickness);
    pdf.line(LEFT, y, RIGHT, y);
  };
  function form(title, response, first) {
    if (!first) pdf.addPage('a4', 'portrait');
    const start = pdf.getNumberOfPages(),
      name = responseName(response),
      heading = plain(response.formTitle || title);
    let y;
    // Letterhead
    if (logo) {
      const ratio = Math.min(20 / logo.width, 17 / logo.height);
      pdf.addImage(
        logo.data,
        'PNG',
        LEFT,
        9,
        logo.width * ratio,
        logo.height * ratio,
        'mwa-logo',
        'FAST'
      );
    }
    const beside = logo ? LEFT + 23 : LEFT;
    draw('Muhammadi Welfare Association', beside, 16, 14, { bold: true, color: GREEN });
    draw('FAITH · KNOWLEDGE · COMMUNITY', beside, 21.5, 7.5, { color: MUTED });
    draw('CONFIDENTIAL', RIGHT, 16, 8, { bold: true, color: MUTED, align: 'right' });
    rule(29.5, GREEN, 0.7);
    y = 38;
    for (const line of wrap(heading, 16, true, FULL)) {
      draw(line, LEFT, y, 16, { bold: true });
      y += 7;
    }
    // Who this form is for
    const facts = [
      ['Response reference', response.reference],
      ['Received', receivedAt(response.createdAt)]
    ];
    if (response.family) {
      facts.push(
        ['Family reference', response.family.reference],
        ['Child', `${response.family.child} of ${response.family.children}`]
      );
      if (response.family.fee > 0)
        facts.push([
          'Fee',
          `${money(response.family.fee)}${response.family.feeNote ? ', ' + response.family.feeNote : ''}`
        ]);
    }
    if (response.editedAt) facts.push(['Corrected by MWA', receivedAt(response.editedAt)]);
    const cells = facts.map(([label, value]) => ({
        label,
        lines: wrap(value, 9.5, true, HALF - 8)
      })),
      names = wrap(name, 14, true, FULL - 10);
    const rows = [];
    for (let i = 0; i < cells.length; i += 2) rows.push(cells.slice(i, i + 2));
    const rowHeight = (row) => 5 + Math.max(...row.map((cell) => cell.lines.length)) * 4.4;
    const panel = 8 + names.length * 6.2 + rows.reduce((sum, row) => sum + rowHeight(row) + 1.5, 0);
    y -= 2;
    pdf.setFillColor(SOFT);
    pdf.setDrawColor(LINE);
    pdf.setLineWidth(0.25);
    pdf.roundedRect(LEFT, y, FULL, panel, 2.5, 2.5, 'FD');
    let inner = y + 8;
    for (const line of names) {
      draw(line, LEFT + 5, inner, 14, { bold: true, color: GREEN });
      inner += 6.2;
    }
    for (const row of rows) {
      row.forEach((cell, i) => {
        const x = LEFT + 5 + i * (HALF + GAP - 2);
        draw(cell.label, x, inner, 7.5, { color: MUTED });
        cell.lines.forEach((line, n) => draw(line, x, inner + 4.4 + n * 4.4, 9.5, { bold: true }));
      });
      inner += rowHeight(row) + 1.5;
    }
    y += panel + 8;
    const nextPage = () => {
      pdf.addPage('a4', 'portrait');
      draw(short(name, 9.5, true, 100), LEFT, 14, 9.5, { bold: true, color: GREEN });
      draw(response.reference, RIGHT, 14, 8.5, { color: MUTED, align: 'right' });
      rule(17.5, GREEN, 0.5);
      y = 25;
    };
    const room = (height) => {
      if (y + height > BOTTOM) nextPage();
    };
    const box = (x, top, width, height) => {
      pdf.setDrawColor(LINE);
      pdf.setLineWidth(0.3);
      pdf.roundedRect(x, top, width, height, 1.5, 1.5, 'S');
    };
    const LABEL = 4,
      ANSWER = 4.9;
    /** A labelled box. Long answers run on to the next page in a new box. */
    function wide(label, lines, faint) {
      const labels = wrap(label, 8.5, true, FULL);
      room(labels.length * LABEL + 5 + Math.min(lines.length, 3) * ANSWER);
      for (const line of labels) {
        draw(line, LEFT, y, 8.5, { bold: true });
        y += LABEL;
      }
      y -= 1.6;
      let left = lines;
      while (left.length) {
        const fits = Math.max(1, Math.floor((BOTTOM - y - 4) / ANSWER)),
          part = left.slice(0, fits);
        left = left.slice(fits);
        box(LEFT, y, FULL, part.length * ANSWER + 3.4);
        part.forEach((line, n) =>
          draw(line, LEFT + 3, y + 5 + n * ANSWER, 10, { color: faint ? MUTED : INK })
        );
        y += part.length * ANSWER + 3.4;
        if (left.length) {
          nextPage();
          draw(short(label, 8.5, true, FULL - 25) + ' (continued)', LEFT, y, 8.5, { bold: true });
          y += LABEL - 1.6;
        }
      }
      y += 4.2;
    }
    function pair(cells) {
      const top = Math.max(...cells.map((cell) => cell.labels.length)) * LABEL,
        height = Math.max(...cells.map((cell) => cell.lines.length)) * ANSWER + 3.4;
      room(top + height);
      cells.forEach((cell, i) => {
        const x = LEFT + i * (HALF + GAP);
        cell.labels.forEach((line, n) =>
          draw(line, x, y + top - LABEL * (cell.labels.length - n), 8.5, { bold: true })
        );
        box(x, y + top - 1.6 - LABEL * 0.25, HALF, height);
        cell.lines.forEach((line, n) =>
          draw(line, x + 3, y + top + 2.4 + n * ANSWER, 10, { color: cell.faint ? MUTED : INK })
        );
      });
      y += top + height + 2.4;
    }
    function agreement(field) {
      const agreed = response.answers[field.id] === true,
        terms = field.terms ? wrap(field.terms, 8.5, false, FULL - 9) : [],
        labels = wrap(field.label, 10, true, FULL - 9);
      room(labels.length * 4.8 + 6 + Math.min(terms.length, 3) * 4);
      pdf.setDrawColor(agreed ? GREEN : MUTED);
      pdf.setLineWidth(0.4);
      if (agreed) pdf.setFillColor(GREEN);
      pdf.roundedRect(LEFT, y - 3.6, 4.6, 4.6, 0.8, 0.8, agreed ? 'FD' : 'S');
      if (agreed) {
        pdf.setDrawColor('#ffffff');
        pdf.setLineWidth(0.7);
        pdf.line(LEFT + 1, y - 1.3, LEFT + 2, y - 0.2);
        pdf.line(LEFT + 2, y - 0.2, LEFT + 3.7, y - 2.5);
      }
      for (const line of labels) {
        draw(line, LEFT + 8, y, 10, { bold: true });
        y += 4.8;
      }
      draw(
        fieldAnswer(field) === 'Not applicable'
          ? 'Not applicable'
          : agreed
            ? 'Agreed'
            : 'Not agreed',
        LEFT + 8,
        y,
        9,
        { bold: true, color: agreed ? GREEN : MUTED }
      );
      y += 4.8;
      for (const line of terms) {
        room(1);
        draw(line, LEFT + 8, y, 8.5, { color: MUTED });
        y += 4;
      }
      y += 4;
    }
    const fieldAnswer = (field) => displayAnswer(field, response);
    for (const section of responseSections(response)) {
      room(28);
      draw(plain(section.title), LEFT, y, 12, { bold: true, color: GREEN });
      rule(y + 2.2);
      y += 9;
      let waiting = null;
      const flush = () => {
        if (waiting) pair([waiting]);
        waiting = null;
      };
      for (const field of section.fields) {
        if (field.type === 'consent') {
          agreement(field);
          continue;
        }
        const answer = fieldAnswer(field),
          faint = answer === 'Not answered' || answer === 'Not applicable',
          labels = wrap(field.label, 8.5, true, HALF),
          lines = wrap(answer, 10, false, HALF - 6);
        if (field.type === 'textarea' || labels.length > 2 || lines.length > 2) {
          flush();
          wide(field.label, wrap(answer, 10, false, FULL - 6), faint);
        } else {
          const cell = { labels, lines, faint };
          if (waiting) {
            pair([waiting, cell]);
            waiting = null;
          } else waiting = cell;
        }
      }
      flush();
      y += 3;
    }
    // Page numbers count this form only, so a printed form can be kept on its own.
    const pages = pdf.getNumberOfPages() - start + 1;
    for (let page = 1; page <= pages; page++) {
      pdf.setPage(start + page - 1);
      rule(284);
      draw('Confidential - for authorised MWA use only', LEFT, 289, 8, { color: MUTED });
      draw(`Page ${page} of ${pages}`, RIGHT, 289, 8, { color: MUTED, align: 'right' });
    }
    return pages;
  }
  return { form };
}
/** `rows` in the order they are shown. Returns a PDF file with one form for each. */
export async function responseFormsPdf(
  form,
  rows,
  { cancelled = () => false, progress = () => {}, logo, textImage } = {}
) {
  if (!rows.length) throw Error('There are no responses to put in the PDF.');
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true }),
    writer = createFormWriter(pdf, { logo, textImage });
  for (let i = 0; i < rows.length; i++) {
    if (cancelled()) throw Error('Export cancelled.');
    writer.form(form.title, rows[i], i === 0);
    if (i % 20 === 19) {
      progress(i + 1);
      await new Promise((resolve) => setTimeout(resolve));
    }
  }
  pdf.setProperties({ title: plain(form.title), author: 'Muhammadi Welfare Association' });
  return pdf.output('blob');
}
/** The MWA logo at a size that suits print, as the picture data the PDF needs. */
export async function formLogo() {
  const { pdfLogo } = await import('@calendar/services/pdfBranding.js'),
    image = await pdfLogo({}),
    ratio = Math.min(1, 320 / Math.max(image.width, image.height)),
    canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * ratio);
  canvas.height = Math.round(image.height * ratio);
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return { data: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
}
