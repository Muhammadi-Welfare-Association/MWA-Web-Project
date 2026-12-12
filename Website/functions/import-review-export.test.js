const test = require('node:test'),
  assert = require('node:assert/strict'),
  ExcelJS = require('exceljs'),
  R = require('./import-review-export');
test('review workbook preserves actual worksheet rows and literal text, excludes raw source values and rejects inaccurate row mappings', async () => {
  const preview = {
      items: [
        {
          worksheetRow: 7,
          status: 'invalid',
          proposedAction: 'review',
          issues: [
            'Choose a valid email.',
            '=HYPERLINK("https://example.invalid")',
            '+61-unchanged',
            '@formula-looking'
          ],
          candidates: [],
          input: {
            firstName: 'PRIVATE SOURCE NAME',
            email: 'PRIVATE@example.invalid',
            notes: 'PRIVATE NOTE'
          }
        },
        {
          worksheetRow: 12,
          status: 'proposed-match',
          proposedAction: 'skip-existing',
          issues: [],
          candidates: []
        }
      ]
    },
    rows = R.rows(preview);
  assert.equal(rows[0].worksheetRow, 7);
  assert.equal(rows[0].field, 'email');
  assert.equal(rows.at(-1).worksheetRow, 12);
  const bytes = await R.workbook({
      jobId: 'job',
      templateVersion: 'membership-historical-v2',
      mode: 'create',
      sourceRows: 2,
      rows,
      generatedAt: '2027-01-01T01:00:00Z',
      expiresAt: '2027-01-08T01:00:00Z'
    }),
    book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  const sheet = book.getWorksheet('Row Issues');
  assert.equal(sheet.getCell('A2').value, 7);
  assert.equal(sheet.getCell('E3').value, '=HYPERLINK("https://example.invalid")');
  assert.equal(sheet.getCell('E4').value, '+61-unchanged');
  for (const ws of book.worksheets)
    ws.eachRow((row) =>
      row.eachCell((cell) => assert.notEqual(cell.type, ExcelJS.ValueType.Formula))
    );
  assert.doesNotMatch(JSON.stringify(book.model), /PRIVATE SOURCE|PRIVATE@example|PRIVATE NOTE/);
  assert.throws(
    () => R.rows({ items: [{ worksheetRow: undefined, status: 'invalid', issues: ['error'] }] }),
    { status: 409 }
  );
  assert.throws(() => R.input({ jobId: '../private', confirmed: true, purpose: 'review' }), {
    status: 400
  });
});

test('correction group diagnostics retain every physical row without raw reference or values', () => {
  const rows = R.rows({
    items: [
      {
        worksheetRow: 2,
        worksheetRows: [2, 7],
        status: 'review-required',
        proposedAction: 'review',
        issues: ['Expected revision changed.'],
        candidates: [],
        correctionReference: 'PRIVATE REFERENCE',
        changes: [{ field: 'email', value: 'PRIVATE@example.invalid' }]
      }
    ]
  });
  assert.deepEqual(
    rows.map((r) => r.worksheetRow),
    [2, 7]
  );
  assert.ok(rows.every((r) => r.field === 'expectedRevision'));
  assert.equal(JSON.stringify(rows).includes('PRIVATE'), false);
});
