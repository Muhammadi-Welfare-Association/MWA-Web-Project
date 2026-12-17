'use strict';
// Membership fee receipts as A4 PDFs (#258, D23). Made fresh from the receipt record on each
// download, with the same wording and privacy rules as the emailed copy; nothing is stored.
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const COLOURS = {
  primary: rgb(0.09, 0.392, 0.275), // #176446, as in the emailed receipt
  ink: rgb(0.094, 0.216, 0.173),
  muted: rgb(0.314, 0.408, 0.365),
  line: rgb(0.835, 0.89, 0.855),
  soft: rgb(0.961, 0.98, 0.969),
  white: rgb(1, 1, 1),
  warn: rgb(0.541, 0.353, 0)
};
const ADDRESS = '81-89 Clifton Avenue, Kemps Creek NSW 2178',
  CONTACT = 'info@muhammadiwelfare.org.au',
  TEST = 'TEST RECEIPT - no real money was paid.';
/**
 * The standard PDF fonts print Western European letters only. Other characters are left out
 * rather than shown as boxes; a name left empty reads "Member".
 */
function plain(value) {
  return String(value ?? '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201a]/g, "'")
    .replace(/[\u201c\u201d\u201e]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[\u00a0\t\r\n]/g, ' ')
    .replace(/[^\x20-\x7e\xa1-\xff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function lines(text, font, size, width) {
  const out = [];
  let line = '';
  for (const word of plain(text).split(' ')) {
    const next = line ? line + ' ' + word : word;
    if (line && font.widthOfTextAtSize(next, size) > width) {
      out.push(line);
      line = word;
    } else line = next;
  }
  if (line) out.push(line);
  return out;
}
let logo;
function logoBytes() {
  if (logo === undefined)
    logo = require('node:fs').readFileSync(
      require('node:path').join(__dirname, 'assets/mwa-logo.png')
    );
  return logo;
}
/** `view` is the receipt as `details()` in membership-receipts.js makes it for one copy. */
async function render(view, { now = new Date() } = {}) {
  const pdf = await PDFDocument.create(),
    regular = await pdf.embedFont(StandardFonts.Helvetica),
    bold = await pdf.embedFont(StandardFonts.HelveticaBold),
    image = await pdf.embedPng(logoBytes()),
    W = 595.28,
    H = 841.89,
    X = 48,
    WIDTH = W - X * 2,
    page = pdf.addPage([W, H]);
  pdf.setTitle('MWA membership fee receipt ' + plain(view.number));
  pdf.setAuthor('Muhammadi Welfare Association');
  pdf.setSubject('Membership fee receipt');
  pdf.setCreator('MWA Membership Management');
  pdf.setProducer('MWA Membership Management');
  pdf.setCreationDate(now);
  pdf.setModificationDate(now);
  const text = (value, x, y, { font = regular, size = 11, color = COLOURS.ink } = {}) =>
    page.drawText(plain(value), { x, y, font, size, color });
  // Header band, as in the email.
  page.drawRectangle({ x: 0, y: H - 96, width: W, height: 96, color: COLOURS.primary });
  page.drawRectangle({ x: X, y: H - 82, width: 60, height: 60, color: COLOURS.white });
  page.drawImage(image, { x: X + 4, y: H - 78, width: 52, height: 52 });
  text('MUHAMMADI WELFARE ASSOCIATION', X + 76, H - 48, {
    font: bold,
    size: 16,
    color: COLOURS.white
  });
  text('Faith \u00b7 Knowledge \u00b7 Community', X + 76, H - 66, {
    size: 10,
    color: COLOURS.white
  });
  let y = H - 132;
  if (view.test) {
    page.drawRectangle({
      x: X,
      y: y - 8,
      width: WIDTH,
      height: 26,
      borderColor: COLOURS.warn,
      borderWidth: 1
    });
    text(TEST, X + 10, y, { font: bold, color: COLOURS.warn });
    y -= 38;
  }
  text('Membership fee receipt', X, y, { font: bold, size: 21, color: COLOURS.primary });
  y -= 20;
  text(view.label, X, y, { font: bold, size: 11 });
  y -= 26;
  for (const line of lines(view.greeting, regular, 12, WIDTH)) {
    text(line, X, y, { size: 12 });
    y -= 16;
  }
  y -= 8;
  const keyWidth = WIDTH * 0.44;
  for (const [key, value] of view.rows) {
    const values = lines(value, bold, 11, WIDTH - keyWidth);
    text(key, X, y, { color: COLOURS.muted });
    values.forEach((line, i) => text(line, X + keyWidth, y - i * 14, { font: bold }));
    y -= 14 * Math.max(values.length, 1) + 8;
    page.drawLine({
      start: { x: X, y: y + 12 },
      end: { x: X + WIDTH, y: y + 12 },
      thickness: 0.8,
      color: COLOURS.line
    });
  }
  y -= 14;
  page.drawRectangle({
    x: X,
    y: y - 34,
    width: WIDTH,
    height: 56,
    color: COLOURS.soft,
    borderColor: COLOURS.line,
    borderWidth: 1
  });
  text('Amount paid', X + 14, y + 2, { font: bold, size: 12 });
  text(view.totalNote, X + 14, y - 16, { color: COLOURS.muted });
  const total = plain(view.total);
  text(total, X + WIDTH - 14 - bold.widthOfTextAtSize(total, 24), y - 12, {
    font: bold,
    size: 24
  });
  y -= 64;
  for (const line of lines(view.note, regular, 10, WIDTH)) {
    text(line, X, y, { size: 10, color: COLOURS.muted });
    y -= 13;
  }
  page.drawLine({
    start: { x: X, y: 92 },
    end: { x: X + WIDTH, y: 92 },
    thickness: 2,
    color: COLOURS.primary
  });
  text('Muhammadi Welfare Association', X, 74, { size: 9, color: COLOURS.muted });
  text(ADDRESS, X, 61, { size: 9, color: COLOURS.muted });
  text(`Questions? ${CONTACT}, quoting the receipt number.`, X, 48, {
    size: 9,
    color: COLOURS.muted
  });
  return Buffer.from(await pdf.save());
}
const filename = (number) =>
  'MWA-receipt-' + String(number || 'copy').replace(/[^A-Za-z0-9-]/g, '') + '.pdf';
module.exports = { render, plain, filename };
