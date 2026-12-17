const test = require('node:test'),
  assert = require('node:assert/strict'),
  zlib = require('node:zlib'),
  { PDFDocument } = require('pdf-lib'),
  R = require('./membership-receipts'),
  Pdf = require('./membership-receipt-pdf');
// The words drawn on the page: pdf-lib writes each line as a hex string in a compressed stream.
function words(buffer) {
  const raw = buffer.toString('latin1'),
    out = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let body;
    try {
      body = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    } catch {
      body = m[1];
    }
    for (const h of body.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g))
      out.push(Buffer.from(h[1], 'hex').toString('latin1'));
  }
  return out.join('\n');
}
const receipt = {
    number: 'MWA-M-2027-000123',
    paidOn: '2027-05-14',
    period: { startDate: '2027-07-01', endDate: '2028-06-30' },
    amountCents: 14500,
    kind: 'renewal',
    items: [
      { label: 'Annual membership fee', cents: 14000 },
      { label: 'Late fee', cents: 500 }
    ],
    fullyPaid: true,
    payer: { name: 'Zahra Khan', email: 'zahra@example.invalid' },
    cardLast4: '4242',
    test: false
  },
  person = { profile: { firstName: 'Ali', lastName: 'Hussain' } },
  member = { membershipNumber: 'MWA-0042' },
  render = async (copy, r = receipt, p = person) =>
    Pdf.render(R.details(r, p, member, ['stripe'], copy), { now: new Date('2027-05-15') });
test('the PDF is one A4 page holding the same details as the emailed copy', async () => {
  const pdf = await render('member'),
    doc = await PDFDocument.load(pdf);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(doc.getPageCount(), 1);
  assert.deepEqual(Object.values(doc.getPage(0).getSize()).map(Math.round), [595, 842]);
  assert.equal(doc.getTitle(), 'MWA membership fee receipt MWA-M-2027-000123');
  const text = words(pdf);
  for (const expected of [
    'MUHAMMADI WELFARE ASSOCIATION',
    'Membership fee receipt',
    'Member\u2019s copy'.replace('\u2019', "'"),
    'MWA-M-2027-000123',
    '14 May 2027',
    'Ali Hussain',
    'ending 042',
    'Late fee',
    '$145.00',
    '81-89 Clifton Avenue, Kemps Creek NSW 2178'
  ])
    assert.ok(text.includes(expected), expected);
  // The member's copy masks the other person who paid.
  assert.ok(text.includes('Zahra K.'));
  assert.doesNotMatch(text, /Zahra Khan|4242|TEST RECEIPT|tax/i);
});
test('the payer copy keeps the member private, and test receipts say so', async () => {
  const payer = words(await render('payer'));
  assert.ok(payer.includes('Ali H.'));
  assert.ok(payer.includes('Zahra Khan'));
  assert.doesNotMatch(payer, /Ali Hussain|Late fee/);
  const testCopy = words(await render('member', { ...receipt, test: true }));
  assert.ok(testCopy.includes('TEST RECEIPT - no real money was paid.'));
});
test('letters the PDF font cannot print are left out, never breaking the file', async () => {
  const text = words(
    await render('member', receipt, {
      profile: { firstName: 'Zo\u00eb \u0639\u0644\u064a', lastName: 'Rizvi' }
    })
  );
  assert.ok(text.includes('Zo\u00eb Rizvi'));
  assert.equal(Pdf.plain('a\u2013b \u201cc\u201d\u2026'), 'a-b "c"...');
  assert.equal(Pdf.filename('MWA-M-2027-000123'), 'MWA-receipt-MWA-M-2027-000123.pdf');
  assert.equal(Pdf.filename('../x'), 'MWA-receipt-x.pdf');
});
