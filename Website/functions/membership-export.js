'use strict';
const M = require('./community-identity'),
  Store = require('./community-store'),
  E = require('./membership-payment-evidence'),
  Dates = require('./membership-eligibility-model'),
  { randomUUID } = require('node:crypto');
const schema = 'mwa-membership-export-v1';
const RECEIPTS = 'Issued Receipts';
const tables = [
  [
    'Community People',
    'communityPeople',
    [
      'personId',
      'profile.firstName',
      'profile.lastName',
      'profile.preferredName',
      'profile.email',
      'profile.mobile',
      'profile.alternatePhone',
      'profile.address',
      'profile.suburb',
      'profile.state',
      'profile.postcode',
      'mergedInto',
      'createdAt'
    ]
  ],
  [
    'Memberships',
    'memberships',
    [
      'membershipId',
      'personId',
      'membershipNumber',
      'category',
      'status',
      'joinedAt',
      'reinstatedAt',
      'currentPeriodId',
      'admissionDecisionId',
      'duplicateOfMembershipId',
      'createdAt'
    ]
  ],
  [
    'Membership Periods',
    'membershipPeriods',
    [
      'periodId',
      'membershipId',
      'personId',
      'startDate',
      'endDate',
      'dueDate',
      'paymentStatus',
      'expectedCents',
      'verifiedPaidCents',
      'assessedLateFeeCents',
      'waivedLateFeeCents',
      'verifiedLateFeePaidCents',
      'financialReviewRequired',
      'billingDecisionId',
      'paymentDecisionId',
      'historicalLateFeeDecisionId',
      'principalPaidOn',
      'reinstatementStatementId',
      'createdAt'
    ]
  ],
  [
    RECEIPTS,
    '_membershipReceipts',
    [
      'receiptNumber',
      'memberName',
      'membershipNumber',
      'membershipId',
      'membershipYear',
      'amountCents',
      'paidOn',
      'cancelled',
      'test'
    ]
  ],
  [
    'Applications',
    'membershipApplications',
    [
      'applicationId',
      'applicantPersonId',
      'membershipId',
      'state',
      'revision',
      'submittedAt',
      'createdAt',
      'updatedAt'
    ]
  ],
  [
    'Engagement Sources',
    '_communitySourceLinks',
    [
      'sourceLinkId',
      'personId',
      'module',
      'sourceType',
      'role',
      'status',
      'revision',
      'reviewedAt',
      'sourceVersion',
      'sourceId',
      'formId',
      'responseId',
      'respondentId',
      'linkedAt'
    ]
  ],
  [
    'Membership Payments',
    '_membershipPaymentAllocations',
    [
      'allocationId',
      'referenceId',
      'applicationId',
      'membershipId',
      'personId',
      'periodId',
      'amountCents',
      'currency',
      'method',
      'mode',
      'verifiedAt',
      'financialReviewRequired',
      'historicalLateFeeDecisionId'
    ]
  ],
  [
    'Period Allocations',
    '_membershipPaymentPeriodAllocations',
    [
      'periodAllocationId',
      'allocationId',
      'requestId',
      'membershipId',
      'personId',
      'periodId',
      'component',
      'amountCents',
      'receivedDate'
    ]
  ],
  [
    'Donations',
    '_stripeSandboxDonations',
    [
      'donationId',
      'personId',
      'name',
      'email',
      'mobile',
      'fund',
      'amount',
      'currency',
      'status',
      'recurringMode',
      'createdAt',
      'paidAt'
    ]
  ],
  [
    'Campaigns',
    'membershipRecruitment',
    [
      'personId',
      'revision',
      'consentStatus',
      'consentOn',
      'stage',
      'followUpOn',
      'startedAsNonMember',
      'everConsented',
      'createdAt',
      'updatedAt'
    ]
  ],
  [
    'Receipts Metadata',
    '_membershipPaymentReferences',
    [
      'referenceId',
      'method',
      'mode',
      'sourceTotalCents',
      'allocatedCents',
      'returnedExcessCents',
      'excessReturnRevision',
      'providerExcessRecordId',
      'duplicateCertificationId',
      'duplicateOfReferenceId',
      'receivedDate',
      'verifiedAt',
      'refunded',
      'financialReviewRequired'
    ]
  ],
  [
    'Excess Returns',
    '_membershipExcessReturns',
    [
      'mode',
      'providerCaseId',
      'providerRefundId',
      'returnId',
      'referenceId',
      'method',
      'currency',
      'amountCents',
      'reason',
      'returnedOn',
      'returnReference',
      'authorityReference',
      'sourceReference',
      'recordedBy',
      'recordedAt',
      'status'
    ]
  ],
  [
    'Standing History',
    '_membershipDecisions',
    [
      'decisionId',
      'membershipId',
      'personId',
      'category',
      'state',
      'admissionType',
      'reason',
      'effectiveDate',
      'createdAt',
      'periodId',
      'overduePeriodId',
      'previousAdmissionDecisionId',
      'liftedSuspensionDecisionId',
      'financialOnly',
      'waiverDecisionId',
      'verifiedBy'
    ]
  ]
];
const registerHeaders = [
  'membershipId',
  'personId',
  'membershipNumber',
  'firstName',
  'lastName',
  'preferredName',
  'email',
  'mobile',
  'suburb',
  'category',
  'status',
  'joinedAt',
  'reinstatedAt'
];
function scalar(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) M.fail(422, 'An invalid number requires source review.');
    return v;
  }
  if (typeof v === 'boolean') return v;
  if (v?.toDate) v = v.toDate().toISOString();
  if (typeof v !== 'string') M.fail(422, 'A structured export field requires source review.');
  if (v.length > 32000)
    M.fail(
      422,
      'An oversized field requires a dedicated export job; no truncated workbook was returned.'
    );
  const s = [...v]
    .filter((c) => !M.hasControl(c) || c === '\n' || c === '\t' || c === '\r')
    .join('');
  // ExcelJS writes string cells as literal XLSX text, never formula nodes.
  // Do not prepend apostrophes: that corrupts phone/identifier round trips.
  return s;
}
function pick(d, fields, id) {
  return fields.map((f, i) =>
    scalar(i === 0 ? (d[f] ?? id) : f.split('.').reduce((v, k) => v?.[k], d))
  );
}
function input(v) {
  if (
    !['complete', 'register', 'directory', 'outreach'].includes(v?.scope) ||
    v.confirmed !== true ||
    typeof v.purpose !== 'string' ||
    !v.purpose.trim() ||
    v.purpose.length > 300
  )
    M.fail(400, 'Choose the export scope, purpose and sensitive-data confirmation.');
  if (v.scope === 'complete' && (v.status || v.from || v.to || v.columns))
    M.fail(400, 'Complete export cannot silently filter records.');
  if (
    v.status &&
    !['active', 'approved', 'suspended', 'ceased', 'former', 'review-required'].includes(v.status)
  )
    M.fail(400, 'Choose a known membership status.');
  for (const k of ['from', 'to'])
    if (v[k] && !Dates.validDate(v[k])) M.fail(400, 'Use valid joining dates.');
  if (v.from && v.to && v.from > v.to) M.fail(400, 'Choose an ordered date range.');
  if (
    v.columns &&
    (!Array.isArray(v.columns) ||
      !v.columns.length ||
      new Set(v.columns).size !== v.columns.length ||
      v.columns.some((k) => !registerHeaders.includes(k)) ||
      v.scope !== 'register')
  )
    M.fail(400, 'Choose recognised register columns.');
  return {
    scope: v.scope,
    status: v.status || '',
    from: v.from || '',
    to: v.to || '',
    columns: v.columns || registerHeaders,
    purpose: v.purpose.trim()
  };
}
/** Issued receipts as a plain list: no addresses, payer details or PDF copies. */
function receiptRows(rows, people, memberships) {
  return rows
    .filter((r) => r.data.number)
    .map(({ id, data: r }) => {
      const p = people.get(r.personId)?.profile,
        start = Number(String(r.period?.startDate || '').slice(0, 4));
      return {
        id,
        data: {
          receiptNumber: r.number,
          memberName: [p?.firstName, p?.lastName].filter(Boolean).join(' '),
          membershipNumber: memberships.get(r.membershipId)?.membershipNumber || '',
          membershipId: r.membershipId,
          membershipYear: start ? `${start}-${start + 1}` : '',
          amountCents: r.amountCents,
          paidOn: r.paidOn,
          cancelled: r.voidedAt ? 'Yes' : 'No',
          test: r.test ? 'Yes' : 'No'
        }
      };
    });
}
function permissions(scope) {
  if (scope === 'outreach') return ['membership-export', 'membership-drive'];
  return [
    'membership-export',
    'membership-community',
    ...(scope === 'complete'
      ? [
          'membership-admin',
          'membership-approval',
          'membership-finance',
          'membership-drive',
          'donations'
        ]
      : scope === 'register'
        ? ['membership-admin']
        : [])
  ];
}
async function collect(db, actor, v, { now = Date.now() } = {}) {
  if (v.scope === 'outreach') {
    const data = await require('./membership-drive').outreach(db, actor, { now });
    return {
      result: {
        Outreach: {
          fields: [
            'personId',
            'firstName',
            'lastName',
            'email',
            'mobile',
            'consentOn',
            'stage',
            'followUpOn'
          ],
          rows: data.items
        }
      },
      counts: { Outreach: data.items.length },
      asOf: data.asOf
    };
  }
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, permissions(v.scope), tx);
    const result = {},
      counts = {};
    let asOf = null,
      total = 0;
    const specs =
      v.scope === 'complete' ? tables : tables.slice(0, v.scope === 'directory' ? 1 : 2);
    for (const [name, collection, fields] of specs) {
      let q = db.collection(collection).orderBy('__name__'),
        rows = [];
      while (true) {
        const page = await tx.get(q.limit(500));
        asOf ||= page.readTime?.toDate?.().toISOString() || new Date(now).toISOString();
        rows.push(...page.docs.map((d) => ({ id: d.id, data: d.data() })));
        total += page.size;
        if (total > 15000 || rows.length > 5000)
          M.fail(
            422,
            'This synchronous export exceeds its verified limits. Use a paginated export job; no partial workbook was returned.'
          );
        if (page.size < 500) break;
        q = q.startAfter(page.docs.at(-1));
      }
      if (name === RECEIPTS) {
        const byId = (sheet) => new Map(result[sheet].rows.map((r) => [r.id, r.data]));
        rows = receiptRows(rows, byId('Community People'), byId('Memberships'));
      }
      result[name] = { fields, rows };
      counts[name] = rows.length;
    }
    return { result, counts, asOf };
  });
}
async function workbook(snapshot, v, { now = Date.now(), exportId = randomUUID() } = {}) {
  const Excel = require('exceljs'),
    book = new Excel.Workbook();
  book.creator = 'MWA';
  book.created = new Date(now);
  function sheet(name, headers, rows) {
    const s = book.addWorksheet(name);
    s.addRow(headers);
    for (const row of rows) s.addRow(row);
    s.views = [{ state: 'frozen', ySplit: 1 }];
    s.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, s.rowCount), column: headers.length }
    };
    s.columns.forEach((c, i) => {
      c.width = Math.min(40, Math.max(16, headers[i].length + 2));
      if (!headers[i].endsWith('Cents')) c.numFmt = '@';
    });
    s.getRow(1).font = { bold: true };
    return s;
  }
  const manifest = [
    ['Schema', schema],
    ['Scope', v.scope],
    ['As of (UTC)', snapshot.asOf],
    ['Export ID', exportId],
    ['All statuses', v.scope === 'complete' ? 'Yes' : 'Filtered operational export'],
    [
      'Exclusions',
      'Firebase Auth, secrets/tokens, security metadata, binary files, unrelated module content and donation provider credentials are excluded.'
    ],
    [
      'Retention',
      'Generated in memory; no server file or reusable download URL is retained. Authenticated response only.'
    ],
    [
      'Backup warning',
      'This workbook is a structured data export, not a disaster-recovery backup.'
    ],
    [
      'Text escaping',
      'All strings, including formula prefixes, are literal XLSX text cells, never formulas. IDs and phone numbers retain their exact text.'
    ],
    [
      'Donation scope',
      'Existing Stripe sandbox donation records only; no live donation ledger is implied.'
    ],
    [
      'Issued receipts',
      'One row per issued membership fee receipt. No email addresses or PDF copies.'
    ],
    ['Pricing', 'Stored benefit rules do not apply venue prices.']
  ];
  sheet(
    'Instructions Manifest',
    ['Key', 'Value'],
    manifest.map((r) => r.map(scalar))
  );
  const people = snapshot.result['Community People']?.rows || [],
    person = new Map(people.map((p) => [p.id, p.data]));
  if (v.scope === 'complete') {
    for (const [name, { fields, rows }] of Object.entries(snapshot.result))
      sheet(
        name,
        fields,
        rows.map((r) => pick(r.data, fields, r.id))
      );
    const apps = snapshot.result.Applications.rows,
      refs = [];
    for (const app of apps)
      for (const [i, ref] of (app.data.referrals || []).entries())
        refs.push(
          [
            app.id + ':' + i,
            app.id,
            app.data.applicantPersonId,
            ref.referrerMembershipId || ref.membershipId,
            ref.referrerPersonId || ref.personId,
            ref.verificationStatus,
            ref.verifiedAt
          ].map(scalar)
        );
    sheet(
      'Referrals',
      [
        'referralId',
        'applicationId',
        'applicantPersonId',
        'referrerMembershipId',
        'referrerPersonId',
        'verificationStatus',
        'verifiedAt'
      ],
      refs
    );
    snapshot.counts.Referrals = refs.length;
  } else if (v.scope === 'outreach') {
    const data = snapshot.result.Outreach;
    sheet(
      'Consenting Outreach',
      data.fields,
      data.rows.map((r) => pick(r.data, data.fields, r.id))
    );
  } else if (v.scope === 'directory') {
    const fields = [
      'personId',
      'firstName',
      'lastName',
      'preferredName',
      'email',
      'mobile',
      'suburb'
    ];
    sheet(
      'Community Directory',
      fields,
      people
        .filter((p) => !p.data.mergedInto)
        .map((p) => pick({ ...p.data.profile, personId: p.id }, fields, p.id))
    );
  } else {
    const rows = snapshot.result.Memberships.rows.filter(
      (r) =>
        r.data.status !== 'duplicate' &&
        (!v.status || r.data.status === v.status) &&
        (!v.from || String(r.data.joinedAt || '').slice(0, 10) >= v.from) &&
        (!v.to || String(r.data.joinedAt || '').slice(0, 10) <= v.to)
    );
    sheet(
      'Membership Register',
      v.columns,
      rows.map((r) =>
        pick(
          { ...person.get(r.data.personId)?.profile, ...r.data, membershipId: r.id },
          v.columns,
          r.id
        )
      )
    );
    snapshot.counts['Exported Memberships'] = rows.length;
  }
  sheet('Export Audit Summary', ['Entity', 'Count'], Object.entries(snapshot.counts));
  const buffer = await book.xlsx.writeBuffer();
  if (buffer.length > 12000000)
    M.fail(
      422,
      'The generated workbook needs a paginated export job; no truncated download was returned.'
    );
  return { bytes: Buffer.from(buffer), exportId, counts: snapshot.counts, asOf: snapshot.asOf };
}
async function generate(
  db,
  actor,
  value,
  {
    now = Date.now(),
    enabled = process.env.MWA_MEMBERSHIP_EXPORT_ENABLED === 'true',
    encode = workbook
  } = {}
) {
  const v = input(value);
  await Store.requireAccess(db, actor, permissions(v.scope));
  if (!enabled) M.fail(503, 'Membership export is not enabled.');
  const snap = await collect(db, actor, v, { now }),
    output = await encode(snap, v, { now });
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, permissions(v.scope), tx);
    if (v.scope === 'outreach') {
      const current = await require('./membership-drive').outreachInTransaction(db, tx, actor, {
        now
      });
      if (E.hash(current.items) !== E.hash(snap.result.Outreach.rows))
        M.fail(
          409,
          'Recruitment consent, identity or contacts changed during export. Generate a fresh private workbook.'
        );
    }
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.export_generated',
      userId: actor.uid,
      exportId: output.exportId,
      scope: v.scope,
      purpose: v.purpose,
      counts: output.counts,
      asOf: output.asOf,
      schema,
      timestamp: new Date(now).toISOString()
    });
  });
  return {
    fileName: 'MWA-membership-' + v.scope + '-' + output.exportId + '.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    base64: output.bytes.toString('base64'),
    schema,
    asOf: output.asOf,
    counts: output.counts
  };
}
module.exports = {
  schema,
  tables,
  registerHeaders,
  scalar,
  pick,
  input,
  permissions,
  collect,
  workbook,
  generate
};
