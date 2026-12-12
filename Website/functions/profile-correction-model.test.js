const test = require('node:test'),
  assert = require('node:assert/strict'),
  Model = require('./profile-correction-model'),
  Parser = require('./import-workbook'),
  Profile = require('./community-profile'),
  Schema = require('./membership-correction-schema.json'),
  { row, workbook } = require('./profile-correction-test.fixture');
test('correction groups preserve physical rows, explicit clears, fixed profile-only fields and stable revisions', () => {
  const rows = [row(), row({ field: 'postcode', action: 'clear', value: '', worksheetRow: 7 })],
    groups = Model.groups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].correctionReference, '0007');
  assert.deepEqual(groups[0].worksheetRows, [2, 7]);
  assert.equal(groups[0].changes[1].value, '');
  assert.deepEqual(Profile.fields, Schema.fields);
  const result = Model.preview(rows, {
    people: [
      {
        id: 'person',
        revision: 1,
        profile: {
          firstName: 'Synthetic',
          lastName: 'Person',
          preferredName: 'Old',
          postcode: '2000'
        }
      }
    ],
    memberships: [],
    generation: 0
  });
  assert.equal(result.counts['proposed-correction'], 1);
  assert.equal(result.sourceRows, 2);
  assert.equal(result.items[0].differences.length, 2);
  for (const override of [
    { field: 'membershipNumber' },
    { field: 'annualFeeCents' },
    { field: 'uid' },
    { field: 'password' },
    { field: 'status' },
    { field: 'firstName', action: 'clear', value: '' },
    { action: 'set', value: '' },
    { action: ' clear ', value: 'must not be ignored' },
    { expectedRevision: '01' },
    { sourceReference: '' }
  ])
    assert.ok(Model.groups([row(override)])[0].issues.length, JSON.stringify(override));
  assert.ok(Model.groups([row(), row({ worksheetRow: 3 })])[0].issues.length);
  assert.ok(
    Model.groups([row(), row({ correctionReference: 'other', worksheetRow: 3 })]).every(
      (g) => g.issues.length
    )
  );
  assert.throws(() => Model.select(rows, ['0007', '0007']), { status: 400 });
  assert.throws(() => Model.select(rows, ['unknown']), { status: 409 });
  assert.equal(
    Model.preview([row({ field: 'annualFeeCents' })], {
      people: [{ id: 'person', revision: 1, profile: {} }],
      memberships: [],
      generation: 0
    }).items[0].status,
    'invalid'
  );
});
test('correction XLSX remains text-only and cannot masquerade as historical import or carry other worksheets', async () => {
  const bytes = await workbook([
    row({ value: '=1+1', sourceReference: '=SOURCE', correctionReference: '0007' })
  ]);
  const parsed = await Parser.parse(bytes, { purpose: 'profile-corrections' });
  assert.equal(parsed.templateVersion, Schema.version);
  assert.equal(parsed.rows[0].value, '=1+1');
  assert.equal(parsed.rows[0].correctionReference, '0007');
  await assert.rejects(Parser.parse(bytes), { status: 400 });
  for (const mutate of [
    (_b, s) => (s.getCell('C2').value = 1),
    (_b, s) => (s.getCell('F2').value = { formula: '1+1', result: 2 }),
    (_b, s) => (s.getCell('F2').value = new Date()),
    (b) => b.addWorksheet('Private Financials')
  ])
    await assert.rejects(
      Parser.parse(await workbook([row()], mutate), { purpose: 'profile-corrections' }),
      { status: 400 }
    );
  assert.equal(
    (
      await Parser.parse(
        await workbook([
          row({
            field: 'address',
            value: 'x'.repeat(300),
            reason: 'r'.repeat(1000),
            sourceReference: 's'.repeat(500)
          })
        ]),
        { purpose: 'profile-corrections' }
      )
    ).rows[0].value.length,
    300
  );
});
