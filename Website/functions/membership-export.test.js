const test = require('node:test'),
  assert = require('node:assert/strict'),
  X = require('./membership-export');
test('export rejects silent complete filtering and protects formula prefixes and leading zeros', () => {
  for (const value of ['=1+1', '+SUM(1)', '-1+2', '@cmd', '  =cmd'])
    assert.equal(X.scalar(value), value);
  assert.equal(X.scalar('00042'), '00042');
  assert.equal(X.scalar('normal'), 'normal');
  assert.throws(() =>
    X.input({ scope: 'complete', confirmed: true, purpose: 'Audit', status: 'active' })
  );
  assert.throws(() => X.input({ scope: 'complete', confirmed: false, purpose: 'Audit' }));
  assert.throws(() =>
    X.input({ scope: 'register', confirmed: true, purpose: 'Audit', columns: ['passwordHash'] })
  );
  assert.ok(X.permissions('complete').includes('donations'));
});
test('versioned complete workbook preserves ceased/pending membership, history, referrers, guest donations and text IDs without secrets', async () => {
  const Excel = require('exceljs'),
    result = {};
  for (const [name, , fields] of X.tables) result[name] = { fields, rows: [] };
  result['Community People'].rows = [
    {
      id: 'p',
      data: {
        profile: {
          firstName: '=cmd',
          lastName: 'Example',
          mobile: '+61400000000',
          password: 'SECRET'
        }
      }
    }
  ];
  result.Memberships.rows = [
    { id: 'm', data: { personId: 'p', membershipNumber: '00007', status: 'ceased' } },
    { id: 'pending', data: { status: 'approved' } }
  ];
  result['Membership Periods'].rows = [
    {
      id: 'old',
      data: {
        membershipId: 'm',
        expectedCents: 14000,
        historicalLateFeeDecisionId: '00017-historical-decision',
        principalPaidOn: '2027-08-03'
      }
    }
  ];
  result.Applications.rows = [
    {
      id: 'app',
      data: {
        applicantPersonId: 'p',
        referrals: [
          { referrerMembershipId: 'one', verificationStatus: 'verified' },
          { referrerMembershipId: 'two', verificationStatus: 'verified' }
        ],
        privateToken: 'SECRET'
      }
    }
  ];
  result.Donations.rows = [
    { id: 'guest', data: { name: 'Guest', amount: 5000, manageToken: 'SECRET' } }
  ];
  result['Membership Payments'].rows = [
    {
      id: 'historical-allocation',
      data: {
        allocationId: 'historical-allocation',
        membershipId: 'm',
        amountCents: 300,
        currency: 'AUD',
        method: 'cash',
        historicalLateFeeDecisionId: '00017-historical-decision'
      }
    }
  ];
  result['Standing History'].rows = [
    {
      id: '00017-historical-decision',
      data: {
        membershipId: 'm',
        state: 'historical-renewal-dues-cleared',
        financialOnly: true,
        verifiedBy: 'treasurer',
        notes: 'SECRET'
      }
    }
  ];
  result['Receipts Metadata'].rows = [
    {
      id: 'native-source',
      data: {
        method: 'stripe',
        mode: 'test',
        sourceTotalCents: 14000,
        allocatedCents: 0,
        returnedExcessCents: 14000,
        providerExcessRecordId: '00007-native-case'
      }
    }
  ];
  result['Excess Returns'].rows = ['re_native1', 're_native2'].map((id) => ({
    id,
    data: {
      returnId: id,
      referenceId: 'native-source',
      method: 'stripe',
      mode: 'test',
      currency: 'AUD',
      amountCents: 7000,
      providerCaseId: '00007-native-case',
      providerRefundId: id,
      status: 'provider-verified-return-recorded',
      notes: 'SECRET',
      cardDetails: 'SECRET'
    }
  }));
  const snapshot = {
      result,
      counts: Object.fromEntries(Object.entries(result).map(([k, v]) => [k, v.rows.length])),
      asOf: '2027-01-01T00:00:00Z'
    },
    out = await X.workbook(
      snapshot,
      X.input({ scope: 'complete', confirmed: true, purpose: 'Audit' })
    ),
    book = new Excel.Workbook();
  await book.xlsx.load(out.bytes);
  assert.equal(book.getWorksheet('Memberships').rowCount, 3);
  assert.equal(book.getWorksheet('Memberships').getRow(2).getCell(3).value, '00007');
  assert.equal(book.getWorksheet('Referrals').rowCount, 3);
  assert.equal(book.getWorksheet('Membership Periods').rowCount, 2);
  assert.equal(book.getWorksheet('Donations').rowCount, 2);
  let serialized = '';
  book.eachSheet((s) =>
    s.eachRow((row) => {
      serialized += JSON.stringify(row.values);
      row.eachCell((cell) => assert.notEqual(cell.type, Excel.ValueType.Formula));
    })
  );
  assert.doesNotMatch(serialized, /SECRET|manageToken|privateToken|password/);
  assert.match(serialized, /ceased/);
  assert.match(serialized, /approved/);
  assert.match(serialized, /=cmd/);
  assert.match(serialized, /00007/);
  assert.match(serialized, /00017-historical-decision/);
  assert.match(serialized, /historical-renewal-dues-cleared/);
  assert.equal(out.counts.Referrals, 2);
  const returns = book.getWorksheet('Excess Returns');
  assert.equal(returns.rowCount, 3);
  const amountColumn = returns.getRow(1).values.indexOf('amountCents');
  assert.equal(
    returns.getRow(2).getCell(amountColumn).value + returns.getRow(3).getCell(amountColumn).value,
    14000
  );
  assert.match(serialized, /00007-native-case/);
  assert.match(serialized, /re_native1/);
  assert.match(serialized, /provider-verified-return-recorded/);
});
