const test = require('node:test'),
  assert = require('node:assert/strict'),
  ExcelJS = require('exceljs'),
  W = require('./import-workbook');
async function workbook(change) {
  const book = new ExcelJS.Workbook(),
    info = book.addWorksheet('Instructions'),
    sheet = book.addWorksheet('Membership Import');
  info.addRow(['Foundation preview schema', 'membership-preview-v1']);
  sheet.addRow(W.HEADERS);
  sheet.addRow([
    '',
    '0007',
    'Synthetic',
    'Person',
    '',
    'synthetic@example.invalid',
    '0412345001',
    '',
    'legacy-7'
  ]);
  if (change) await change(book, sheet);
  return Buffer.from(await book.xlsx.writeBuffer());
}
test('server workbook parser preserves text identifiers, values and worksheet row numbers', async () => {
  const bytes = await workbook(),
    result = await W.parse(W.decode(bytes.toString('base64')));
  assert.equal(result.rows[0].membershipNumber, '0007');
  assert.equal(result.rows[0].mobile, '0412345001');
  assert.equal(result.rows[0].worksheetRow, 2);
  assert.equal(result.fileHash, W.digest(bytes));
});
test('server rejects formulas, typed numbers/dates, foreign schemas, unknown sheets and excessive rows', async () => {
  for (const change of [
    (_, s) => {
      s.getCell('B2').value = 7;
    },
    (_, s) => {
      s.getCell('B2').value = { formula: '1+1', result: 2 };
    },
    (_, s) => {
      s.getCell('B2').value = new Date();
    },
    (b) => {
      b.getWorksheet('Instructions').getCell('B1').value = 'unknown';
    },
    (b) => {
      b.addWorksheet('Private notes');
    },
    (_, s) => {
      s.getCell('A502').value = 'too-many';
    }
  ])
    await assert.rejects(W.parse(await workbook(change)), { status: 400 });
});
test('server rejects invalid/noncanonical base64, oversized and invalid archives', async () => {
  for (const value of ['', '!!!=', 'YWJj\n', 'x'.repeat(3 * 1024 * 1024)])
    assert.throws(() => W.decode(value), { status: 400 });
  await assert.rejects(W.parse(Buffer.from('not an XLSX')), { status: 400 });
});
test('archive preflight rejects resource expansion, excessive cells and macros before workbook parsing', async () => {
  const JSZip = require('jszip');
  for (const kind of ['expansion', 'cells', 'macro', 'namespaced-cells', 'strings', 'styles']) {
    const z = new JSZip();
    z.file('[Content_Types].xml', '<Types/>');
    z.file('xl/workbook.xml', '<workbook/>');
    if (kind === 'expansion') z.file('xl/worksheets/sheet1.xml', 'x'.repeat(9 * 1024 * 1024));
    if (kind === 'cells') z.file('xl/worksheets/sheet1.xml', '<c/>'.repeat(12000));
    if (kind === 'macro') z.file('xl/vbaProject.bin', 'macro');
    if (kind === 'namespaced-cells') z.file('xl/worksheets/sheet1.xml', '<a:c/>'.repeat(12000));
    if (kind === 'strings') z.file('xl/sharedStrings.xml', '<si/>'.repeat(10001));
    if (kind === 'styles') z.file('xl/styles.xml', '<xf/>'.repeat(5001));
    await assert.rejects(
      W.inspectZip(await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })),
      { status: 400 }
    );
  }
});
module.exports = { workbook };

test('historical-v2 carries full mapped source claims as text without converting them into payments', async () => {
  const Schema = require('./membership-import-schema.json'),
    b = new ExcelJS.Workbook(),
    i = b.addWorksheet('Instructions'),
    s = b.addWorksheet('Membership Import');
  i.addRow(['Historical import schema', Schema.version]);
  s.addRow(Schema.headers);
  const values = {
    membershipNumber: '0007',
    migrationReference: 'legacy-0007',
    firstName: 'Synthetic',
    lastName: 'Person',
    joinDate: '2001-03-12',
    paymentStatus: 'paid',
    notes: 'N'.repeat(1100),
    postcode: '0123'
  };
  s.addRow(Schema.headers.map((k) => values[k] || ''));
  const parsed = await W.parse(Buffer.from(await b.xlsx.writeBuffer()));
  assert.equal(parsed.templateVersion, Schema.version);
  assert.equal(parsed.rows[0].postcode, '0123');
  assert.equal(parsed.rows[0].notes.length, 1100);
  assert.equal(parsed.rows[0].paymentStatus, 'paid');
  assert.equal(parsed.rows[0].verifiedPaidCents, undefined);
});
