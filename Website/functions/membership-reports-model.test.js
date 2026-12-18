const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('./membership-reports-model'),
  F = require('./membership-report-files');
const TODAY = '2026-12-17';
const person = (first, last, extra = {}) => ({
  firstName: first,
  lastName: last,
  email: first.toLowerCase() + '@example.org',
  mobile: '0412345678',
  ...extra
});
function fixture() {
  const members = new Map([
      [
        'm1',
        {
          personId: 'p1',
          membershipNumber: 'MWA-0001',
          status: 'active',
          category: 'ordinary',
          joinedAt: '2026-08-02'
        }
      ],
      [
        'm2',
        {
          personId: 'p2',
          membershipNumber: 'MWA-0002',
          status: 'suspended',
          category: 'ordinary',
          joinedAt: '2019-03-10'
        }
      ],
      [
        'm3',
        {
          personId: 'p3',
          membershipNumber: 'MWA-0003',
          status: 'active',
          category: 'honorary',
          joinedAt: '2026-09-15'
        }
      ],
      [
        'm4',
        {
          personId: 'p4',
          membershipNumber: 'MWA-0004',
          status: 'ceased',
          category: 'ordinary',
          joinedAt: '2018-01-01'
        }
      ],
      [
        'm5',
        {
          personId: 'p5',
          membershipNumber: 'MWA-0005',
          status: 'active',
          category: 'ordinary',
          joinedAt: '2026-10-01',
          syntheticTestActivation: { by: 'x' }
        }
      ]
    ]),
    people = new Map([
      ['p1', person('Amina', 'Khan')],
      ['p2', person('Bilal', 'Ahmed')],
      ['p3', person('Sara', 'Ali')],
      ['p4', person('Omar', 'Raza')],
      ['p5', person('Test', 'Member')]
    ]);
  return { members, people };
}
test('membership years, date ranges and the EC year default', () => {
  assert.deepEqual(R.yearOf(TODAY), { startYear: 2026, from: '2026-07-01', to: '2027-06-30' });
  assert.deepEqual(R.range({}, TODAY), { from: '2026-07-01', to: '2027-06-30' });
  assert.deepEqual(R.range({ from: '2022-07-01', to: '2027-06-30' }, TODAY), {
    from: '2022-07-01',
    to: '2027-06-30'
  });
  assert.throws(() => R.range({ from: '2021-07-01', to: '2026-07-01' }, TODAY), /5 years/);
  assert.throws(() => R.range({ from: '2026-08-01', to: '2026-07-01' }, TODAY), /on or before/);
  assert.throws(() => R.range({ from: '2026-02-30' }, TODAY), /valid/);
  const last = R.year({}, TODAY);
  assert.equal(last.startYear, 2025);
  assert.equal(last.finished, true);
  assert.equal(R.year({ year: '2026' }, TODAY).finished, false);
  assert.throws(() => R.year({ year: '2027' }, TODAY), /started/);
  assert.throws(() => R.clean({ report: 'payroll' }, TODAY), /Choose a report/);
  assert.throws(() => R.clean({ report: 'arrears', standing: 'ceased' }, TODAY), /Active/);
});
test('arrears lists Ordinary Active or Suspended members who owe, longest overdue first', () => {
  const { members, people } = fixture();
  const periods = [
    {
      membershipId: 'm1',
      paymentStatus: 'part-paid',
      startDate: '2026-07-01',
      expectedCents: 14000,
      verifiedPaidCents: 4000
    },
    {
      membershipId: 'm2',
      paymentStatus: 'awaiting-payment',
      startDate: '2025-07-01',
      expectedCents: 14000,
      verifiedPaidCents: 0,
      assessedLateFeeCents: 2000,
      waivedLateFeeCents: 500
    },
    {
      membershipId: 'm2',
      paymentStatus: 'awaiting-payment',
      startDate: '2026-07-01',
      expectedCents: 14000,
      verifiedPaidCents: 0
    },
    {
      membershipId: 'm3',
      paymentStatus: 'awaiting-payment',
      startDate: '2026-07-01',
      expectedCents: 14000,
      verifiedPaidCents: 0
    },
    {
      membershipId: 'm4',
      paymentStatus: 'awaiting-payment',
      startDate: '2025-07-01',
      expectedCents: 14000,
      verifiedPaidCents: 0
    },
    {
      membershipId: 'm5',
      paymentStatus: 'awaiting-payment',
      startDate: '2026-07-01',
      expectedCents: 14000,
      verifiedPaidCents: 0
    },
    {
      membershipId: 'm1',
      paymentStatus: 'awaiting-payment',
      startDate: '2027-07-01',
      expectedCents: 14000,
      verifiedPaidCents: 0
    }
  ];
  const calls = [
      { membershipId: 'm2', calledOn: '2026-08-01', result: 'no-answer' },
      { membershipId: 'm2', calledOn: '2026-09-01', result: 'will-pay' }
    ],
    reminders = [
      { membershipId: 'm1', sentAt: '2026-11-03T01:00:00.000Z', state: 'sent' },
      { membershipId: 'm1', sentAt: '2026-12-01T01:00:00.000Z', state: 'failed' }
    ];
  const out = R.arrears({ members, people, periods, calls, reminders, today: TODAY });
  assert.deepEqual(
    out.rows.map((r) => [r.membershipNumber, r.feeOwedCents, r.lateFeeOwedCents, r.dueSince]),
    [
      ['MWA-0002', 28000, 1500, '2025-07-01'],
      ['MWA-0001', 10000, 0, '2026-07-01']
    ]
  );
  assert.equal(out.rows[0].lastCall, '2026-09-01 will pay');
  assert.equal(out.rows[1].reminderEmailed, '2026-11-03');
  assert.equal(out.rows[0].daysOverdue, 534);
  const suspended = R.arrears({
    members,
    people,
    periods,
    calls,
    reminders,
    today: TODAY,
    standing: 'suspended'
  });
  assert.deepEqual(
    suspended.rows.map((r) => r.membershipNumber),
    ['MWA-0002']
  );
  const checking = R.arrears({
    members,
    people,
    periods: [
      {
        membershipId: 'm1',
        paymentStatus: 'awaiting-payment',
        startDate: '2026-07-01',
        expectedCents: -5,
        verifiedPaidCents: 0
      }
    ],
    calls: [],
    reminders: [],
    today: TODAY
  });
  assert.equal(checking.rows[0].feeOwedCents, null);
  assert.equal(checking.rows[0].needsChecking, 'Yes');
});
test('money and contact columns are removed without access', () => {
  const { members, people } = fixture();
  const out = R.arrears({
    members,
    people,
    periods: [
      {
        membershipId: 'm1',
        paymentStatus: 'awaiting-payment',
        startDate: '2026-07-01',
        expectedCents: 14000,
        verifiedPaidCents: 0
      }
    ],
    calls: [],
    reminders: [],
    today: TODAY
  });
  const plain = R.restrict(out, { finance: false, contact: false });
  const keys = plain.columns.map((c) => c.key);
  for (const k of ['feeOwedCents', 'lateFeeOwedCents', 'email', 'mobile'])
    assert.ok(!keys.includes(k), k);
  assert.ok(!('email' in plain.rows[0]) && !('feeOwedCents' in plain.rows[0]));
  assert.ok(plain.summary.every((s) => s.kind !== 'money'));
  const full = R.restrict(out, { finance: true, contact: true });
  assert.equal(full.rows[0].email, 'amina@example.org');
  assert.equal(full.rows[0].feeOwedCents, 14000);
});
test('application progress shows open ones always and finished ones within the dates', () => {
  const apps = [
    {
      state: 'pending_referral_verification',
      submittedAt: '2026-11-17T01:00:00Z',
      profileSnapshot: person('Open', 'One')
    },
    {
      state: 'approved',
      submittedAt: '2026-08-01T01:00:00Z',
      decision: { ecResolution: { date: '2026-09-01' } },
      profileSnapshot: person('Yes', 'Two')
    },
    {
      state: 'rejected',
      submittedAt: '2025-08-01T01:00:00Z',
      decision: { ecResolution: { date: '2025-10-01' } },
      profileSnapshot: person('Old', 'Three')
    },
    {
      state: 'withdrawn',
      submittedAt: '2026-07-10T01:00:00Z',
      withdrawal: { at: '2026-07-20T01:00:00Z' },
      profileSnapshot: person('Gone', 'Four')
    }
  ];
  const out = R.applications({ apps, today: TODAY, from: '2026-07-01', to: '2027-06-30' });
  assert.deepEqual(
    out.rows.map((r) => [r.name, r.stage, r.daysWaiting]),
    [
      ['Open One', 'pending referral verification', 30],
      ['Yes Two', 'Approved', 31],
      ['Gone Four', 'Withdrawn', 10]
    ]
  );
  assert.deepEqual(out.summary[0], ['Applications received in these dates', 3]);
});
test('new members by month, without synthetic members', () => {
  const { members, people } = fixture();
  const out = R.newMembers({ members, people, from: '2026-07-01', to: '2027-06-30' });
  assert.deepEqual(
    out.rows.map((r) => [r.membershipNumber, r.category]),
    [
      ['MWA-0001', 'Ordinary'],
      ['MWA-0003', 'Honorary']
    ]
  );
  assert.deepEqual(out.summary, [
    ['New members', 2],
    ['Joined Aug 2026', 1],
    ['Joined Sep 2026', 1]
  ]);
});
test('receipt register totals leave out cancelled and test receipts', () => {
  const { members, people } = fixture();
  const list = [
    {
      number: 'R-1',
      paidOn: '2026-08-02',
      membershipId: 'm1',
      kind: 'joining',
      amountCents: 16000
    },
    {
      number: 'R-2',
      paidOn: '2026-09-02',
      membershipId: 'm2',
      kind: 'renewal',
      amountCents: 14000,
      voidedAt: '2026-09-03'
    },
    {
      number: 'R-3',
      paidOn: '2026-09-04',
      membershipId: 'm2',
      kind: 'renewal',
      amountCents: 14000,
      test: true
    },
    {
      number: 'R-4',
      paidOn: '2026-09-05',
      membershipId: 'm5',
      kind: 'renewal',
      amountCents: 14000
    },
    { paidOn: '2026-09-06', membershipId: 'm1', kind: 'renewal', amountCents: 14000 }
  ];
  const out = R.receipts({ receipts: list, members, people, from: '2026-07-01', to: '2027-06-30' });
  assert.deepEqual(
    out.rows.map((r) => [r.number, r.cancelled]),
    [
      ['R-1', 'No'],
      ['R-2', 'Yes']
    ]
  );
  assert.deepEqual(out.summary.slice(0, 4), [
    ['Receipts', 1],
    ['Total received', 16000, 'money'],
    ['Cancelled receipts', 1],
    ['Cancelled amount', 14000, 'money']
  ]);
});
test('EC summary counts members, movements, fees and applications for one year', () => {
  const { members } = fixture();
  members.set('m6', {
    personId: 'p6',
    status: 'active',
    category: 'ordinary',
    joinedAt: '2017-05-05'
  });
  const decisions = [
    { membershipId: 'm4', state: 'ceased', effectiveDate: '2025-10-01' },
    { membershipId: 'm2', state: 'suspended', effectiveDate: '2025-08-01' },
    { membershipId: 'm6', state: 'ceased', effectiveDate: '2024-10-01' },
    {
      membershipId: 'm6',
      state: 'approved',
      admissionType: 'ordinary-reinstatement',
      createdAt: '2026-02-02T01:00:00Z'
    }
  ];
  const y = R.year({ year: '2025' }, TODAY);
  const out = R.ecSummary({
    members,
    decisions,
    receipts: [
      { number: 'R-9', paidOn: '2026-02-02', membershipId: 'm6', amountCents: 20000 },
      { number: 'R-10', paidOn: '2026-03-02', membershipId: 'm6', amountCents: 500, voidedAt: 'x' }
    ],
    apps: [
      {
        state: 'approved',
        submittedAt: '2025-09-01T01:00:00Z',
        decision: { ecResolution: { date: '2025-11-01' } }
      },
      {
        state: 'rejected',
        submittedAt: '2026-01-01T01:00:00Z',
        decision: { ecResolution: { date: '2026-02-01' } }
      }
    ],
    year: y,
    today: TODAY
  });
  const v = Object.fromEntries(
    out.rows.map((r) => [r.measure.replace(/ \(.*\)$/, ''), r.value ?? r.valueCents])
  );
  assert.equal(v['Members at the start of the year'], 2); // m2 and m4; m6 had ended
  assert.equal(v['Members at the end of the year'], 2); // m2 and m6; m4 ended
  assert.equal(v.Returned, 1);
  assert.equal(v.Suspended, 1);
  assert.equal(v['Membership ended'], 1);
  assert.equal(v['Fees collected'], 20000);
  assert.equal(v['Applications received'], 2);
  assert.equal(v['Applications approved'], 1);
  assert.equal(v['Applications not approved'], 1);
  const noFinance = R.restrict(out, { finance: false, contact: false });
  assert.ok(noFinance.rows.every((r) => !r.measure.startsWith('Fees')));
  assert.ok(!noFinance.columns.some((c) => c.key === 'valueCents'));
});
test('downloads: CSV is guarded against formulas, Excel and PDF open', async () => {
  assert.equal(F.guard('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(F.guard('+61412'), "'+61412");
  assert.equal(F.guard('Amina'), 'Amina');
  const report = {
    report: 'receipts',
    title: 'Receipt register',
    asOf: '2026-12-17T00:00:00.000Z',
    today: TODAY,
    from: '2026-07-01',
    to: '2027-06-30',
    columns: [
      { key: 'number', label: 'Receipt number' },
      { key: 'name', label: 'Member' },
      { key: 'amountCents', label: 'Amount', kind: 'money' }
    ],
    rows: [
      { number: 'R-1', name: '=cmd|"x"', amountCents: 16000 },
      { number: 'R-2', name: 'Zoë, "Z"', amountCents: 500 }
    ],
    summary: [{ label: 'Total received', value: 16500, kind: 'money' }]
  };
  const text = F.csv(report).toString('utf8');
  assert.ok(text.startsWith('﻿Receipt number,Member,Amount\r\n'));
  assert.ok(text.includes('R-1,"\'=cmd|""x""",160.00'));
  assert.ok(text.includes('"Zoë, ""Z""",5.00'));
  const Excel = require('exceljs'),
    book = new Excel.Workbook();
  await book.xlsx.load(await F.xlsx(report));
  const sheet = book.getWorksheet('Receipt register');
  assert.equal(sheet.getCell('B2').value, '=cmd|"x"');
  assert.equal(sheet.getCell('C2').value, 160);
  assert.equal(book.getWorksheet('Summary').getCell('B2').value, 'From 2026-07-01 to 2027-06-30');
  const pdf = await F.pdf({
    ...report,
    rows: Array.from({ length: 80 }, (_, i) => ({
      number: 'R-' + i,
      name: 'Member ' + i,
      amountCents: 100
    }))
  });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const { PDFDocument } = require('pdf-lib');
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 2);
});
