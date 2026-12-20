// Local UI fixture only; never included in production entry points. No Firebase calls.
// Run `npm run build` first, then `node website/membership-ui-browser-fixture.mjs` from Website/.
// Pages: /admin (Membership Management, all grants), /signin (My MWA signed out), /member (My MWA signed in).
import { build } from 'esbuild';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const requireHere = createRequire(path.resolve('package.json'));

const people = [
  ['Synthetic', 'Applicant-A', 'synthetic.a@example.invalid', '+61400000001', 'Kemps Creek'],
  ['Synthetic', 'Applicant-B', '', '+61400000002', 'Austral'],
  ['Synthetic', 'Referee-One', 'referee.one@example.invalid', '', 'Liverpool']
].map(([firstName, lastName, email, mobile, suburb], index) => ({
  personId: index + '0000000-aaaa-4bbb-8ccc-' + String(index).repeat(12),
  revision: index + 1,
  profile: { firstName, lastName, email, mobile, suburb },
  membership: ['applicant', 'never', 'financial'][index],
  engagement: [
    ['form-respondent', 'website-user'],
    ['niaz-sponsor'],
    ['niaz-sponsor', 'event-contact', 'website-user']
  ][index],
  firstActivity: ['2025-02-10', '2024-05-01', '2019-07-01'][index],
  lastActivity: ['2026-12-01', '2024-05-01', '2026-11-20'][index]
}));
// Community Database tags and counts (#277), as the server returns them for an officer with every grant.
const review = {
  open: 2,
  canAct: true,
  recordingEnabled: true,
  sources: [
    { kind: 'niaz-eoi', label: 'Niaz application', mode: 'auto' },
    { kind: 'enquiry', label: 'Enquiry', mode: 'queue' }
  ],
  dismissReasons: [
    { id: 'not-community', label: 'Not a community member' },
    { id: 'spam', label: 'Spam or nonsense' }
  ],
  items: [
    {
      id: 'a'.repeat(64),
      kind: 'enquiry',
      label: 'Enquiry',
      reason: 'needs-confirmation',
      reasonText: 'Confirm whether this person is part of the community.',
      status: 'open',
      contact: {
        name: 'Synthetic Enquirer',
        email: 'enquirer@example.invalid',
        mobile: '',
        suburb: ''
      },
      topic: 'Volunteering',
      sourceDate: '2026-12-02T00:00:00.000Z',
      candidates: [],
      personId: null,
      suggestion: null,
      revision: 1,
      people: []
    },
    {
      id: 'b'.repeat(64),
      kind: 'niaz-sponsor',
      label: 'Niaz sponsor',
      reason: 'possible-duplicate',
      reasonText: 'A new person was created who has the same name as someone else.',
      status: 'open',
      contact: {
        name: 'Synthetic Sponsor',
        email: 'sponsor.two@example.invalid',
        mobile: '',
        suburb: 'Austral'
      },
      topic: null,
      sourceDate: '2026-12-03T00:00:00.000Z',
      candidates: ['p1'],
      personId: 'p9',
      suggestion: null,
      revision: 1,
      people: [
        {
          personId: 'p1',
          name: 'Synthetic Sponsor',
          email: 'sponsor@example.invalid',
          mobile: '',
          suburb: 'Austral'
        },
        {
          personId: 'p9',
          name: 'Synthetic Sponsor',
          email: 'sponsor.two@example.invalid',
          mobile: '',
          suburb: 'Austral'
        }
      ]
    }
  ]
};
const mergeRecord = (personId, name, extra) => ({
  personId,
  name,
  email: personId + '@example.invalid',
  mobile: '',
  suburb: 'Austral',
  activity: 2,
  account: null,
  membership: null,
  ...extra
});
const mergeAccount = (email, kept) => ({
  email,
  mobile: '+61400000000',
  google: false,
  lastSignIn: '2026-12-10T02:00:00.000Z',
  kept
});
const mergeRecords = [
  mergeRecord('p-synthetic-record-one-0001', 'Synthetic Person', {
    stays: true,
    account: mergeAccount('old.sign.in@example.invalid', false),
    membership: { number: 'SYN-0042', standing: 'active', joinedOn: '2020-03-01' }
  }),
  mergeRecord('p-synthetic-record-two-0002', 'Synthetic Person', {
    stays: false,
    account: mergeAccount('new.sign.in@example.invalid', true)
  })
];
const mergeView = {
  both: true,
  survivorId: mergeRecords[0].personId,
  otherId: mergeRecords[1].personId,
  keepPersonId: mergeRecords[1].personId,
  records: mergeRecords,
  activityMoving: 2
};
const mergeItem = (requestId, status, extra) => ({
  requestId,
  revision: 1,
  status,
  view: mergeView,
  reason: 'Same person, seen face to face with identification.',
  method: 'in-person',
  requestedBy: 'secretary@example.invalid',
  requestedAt: '2026-12-17T02:00:00.000Z',
  expiresAt: '2026-12-31T02:00:00.000Z',
  decidedBy: null,
  decidedAt: null,
  decisionReason: null,
  accountPending: false,
  canUndo: false,
  undoUntil: null,
  undo: null,
  ...extra
});
const accountMerges = [
  mergeItem('r1', 'waiting'),
  mergeItem('r2', 'approved', {
    decidedBy: 'owner@example.invalid',
    decidedAt: '2026-12-17T05:00:00.000Z',
    canUndo: true,
    undoUntil: '2027-01-16T05:00:00.000Z'
  })
];
const mergedMemberships = {
  rule: 'earlier',
  keptNumber: 'SYN-0042',
  duplicateNumber: 'SYN-0107',
  closedBills: ['2027–2028'],
  lines: [
    {
      periodId: 'pd1',
      year: '2025–2026',
      paidCents: 12000,
      receipts: [],
      outcome: 'recorded',
      countedCents: 0,
      extraCents: 0
    },
    {
      periodId: 'pd2',
      year: '2026–2027',
      paidCents: 14000,
      receipts: ['MR-2026-000123'],
      outcome: 'counted',
      countedCents: 12000,
      extraCents: 2000
    }
  ]
};
accountMerges.unshift(
  mergeItem('r3', 'waiting', {
    fees: { status: 'waiting', by: null, note: '', choices: {} },
    view: {
      ...mergeView,
      both: false,
      keepPersonId: null,
      memberships: mergedMemberships,
      records: mergeRecords.map((r, i) => ({
        ...r,
        account: null,
        membership: {
          number: i ? 'SYN-0107' : 'SYN-0042',
          standing: 'active',
          joinedOn: i ? '2026-09-01' : '2015-03-01',
          kept: !i
        }
      }))
    }
  })
);
const mergeFee = (requestId, status, extra) => ({
  requestId,
  revision: 1,
  status,
  feesStatus: 'waiting',
  names: ['Synthetic Person'],
  memberships: mergedMemberships,
  reason: 'Same person.',
  requestedBy: 'secretary@example.invalid',
  requestedAt: '2026-12-17T02:00:00.000Z',
  expiresAt: '2026-12-31T02:00:00.000Z',
  choices: {},
  note: '',
  confirmedBy: null,
  returnDue: false,
  returned: null,
  ...extra
});
const mergeFees = {
  canAct: true,
  enabled: true,
  items: [
    mergeFee('r3', 'waiting'),
    mergeFee('r4', 'approved', {
      feesStatus: 'confirmed',
      choices: { pd2: 'return' },
      note: 'The joining fee was not needed.',
      returnDue: true
    })
  ]
};
const directory = {
  asOf: '2026-12-18T01:00:00.000Z',
  summary: {
    total: 3,
    membership: { financial: 1, member: 0, former: 0, applicant: 1, never: 1 },
    engagement: {
      'niaz-sponsor': 2,
      'niaz-applicant': 0,
      'event-contact': 1,
      'form-respondent': 1,
      'website-user': 2
    }
  },
  options: {
    suburbs: ['Austral', 'Kemps Creek', 'Liverpool'],
    engagement: [
      ['niaz-sponsor', 'Niaz Sponsor'],
      ['niaz-applicant', 'Niaz Applicant'],
      ['event-contact', 'Event Contact'],
      ['form-respondent', 'Form Respondent'],
      ['website-user', 'Registered Website User']
    ].map(([id, label]) => ({ id, label })),
    membership: [
      ['financial', 'Financial Member'],
      ['member', 'Member (not financial)'],
      ['former', 'Lapsed or Former Member'],
      ['applicant', 'Membership Applicant'],
      ['never', 'Never Member']
    ].map(([id, label]) => ({ id, label }))
  }
};
const fee = (id, name, values) => ({
  periodId: id,
  membershipNumber: 'SYN-' + id,
  name,
  period: '2027-2028',
  totalCents: 14000,
  status: 'active',
  hasAccount: false,
  emailState: 'ok',
  remindersDeclined: false,
  lastReminder: null,
  paymentOpen: null,
  reviewRequired: false,
  onPhoneList: false,
  mobile: null,
  callState: 'grace',
  calls: [],
  ...values
});
const dashboard = {
  asOf: '2027-08-10T01:00:00.000Z',
  actions: [
    ['needs-referees', 'applications', 3],
    ['secretary-checks', 'applications', 2],
    ['ec-decision', 'applications', 0],
    ['approved-unpaid', 'applications', 1],
    ['unpaid-fees', 'follow-up', 12],
    ['standing-calls', 'follow-up', 1],
    ['payments-on-hold', 'holds', 2],
    ['identity-requests', 'claims', 0],
    ['merges-treasurer', 'merge-fees', 1],
    ['merges-admin', 'duplicates', 0]
  ]
    .map(([id, page, count]) => ({ id, page, count }))
    .concat({ id: 'community-review', page: 'review', unavailable: true }),
  membership: {
    value: {
      total: 248,
      paid: 201,
      notPaid: 34,
      suspended: 9,
      noFee: 4,
      ended: 31,
      needsChecking: 2
    }
  },
  fees: {
    value: {
      since: '2027-07-01',
      receivedCents: 2814000,
      paymentsNotIncluded: 2,
      owingCents: 602000,
      feesNotIncluded: 0
    }
  }
};
const followUp = {
  standing: [
    {
      noticeId: 's1',
      kind: 'suspended',
      name: 'Synthetic No-Email',
      membershipNumber: 'SYN-002',
      mobile: '0491570156',
      effectiveDate: '2027-08-01',
      period: '2027-2028',
      totalCents: 14000,
      asOf: '2027-08-01',
      reason: 'no-email'
    }
  ],
  canUpdate: true,
  today: '2027-07-05',
  returnsEnabled: true,
  returns: [
    {
      requestId: 'q1',
      name: 'Synthetic Returning',
      membershipNumber: 'SYN-010',
      state: 'awaiting_payment',
      assisted: { how: 'phone', receivedOn: '2027-07-01' },
      totalCents: 24000,
      link: { state: 'not-sent', reason: 'no-email' },
      mobile: '0491570158'
    }
  ],
  items: [
    fee('001', 'Synthetic Called', {
      onPhoneList: true,
      emailState: 'undeliverable',
      mobile: '0491570157',
      callState: 'done',
      calls: [{ calledOn: '2027-07-02', result: 'will-pay' }]
    }),
    fee('002', 'Synthetic No-Email', {
      onPhoneList: true,
      emailState: 'no-email',
      mobile: '0491570156'
    }),
    fee('003', 'Synthetic Account', {
      hasAccount: true,
      lastReminder: { on: '2027-06-23', state: 'sent' },
      paymentOpen: 'open'
    })
  ],
  receipts: [
    {
      receiptId: 'r1',
      number: 'MWA-TEST-2027-000003',
      paidOn: '2027-07-01',
      amountCents: 14000,
      test: true,
      name: 'Synthetic Shared',
      copies: [{ copy: 'member', state: 'not-sent', reason: 'shared-email' }]
    }
  ]
};
const invitee = (n, extra) => ({
  membershipId: 'i' + n,
  membershipNumber: 'SYN-1' + String(n).padStart(2, '0'),
  name: 'Synthetic Member ' + n,
  state: 'ready',
  emailIssue: null,
  mobileIssue: null,
  mobile: null,
  sameName: false,
  uncertain: false,
  calls: [],
  ...extra
});
const campaigns = {
  sendingEnabled: true,
  canPrepare: true,
  canSend: true,
  max: 400,
  reasons: { 'no-consent': 'No email consent', 'sent-recently': 'Invited in the last 90 days' },
  options: {
    suburbs: ['Austral', 'Kemps Creek'],
    engagement: [{ id: 'niaz-applicant', label: 'Niaz Applicant' }],
    membership: [{ id: 'never', label: 'Never Member' }]
  },
  items: [
    {
      id: 'c2',
      name: 'Synthetic Muharram invitations',
      filters: { suburb: 'austral', tags: ['niaz-applicant'], membership: 'never', activity: '' },
      createdAt: '2026-12-18T01:00:00.000Z',
      invite: {
        state: 'prepared',
        matched: 14,
        leftOut: { 'no-consent': 9, 'sent-recently': 2 },
        willReceive: 3,
        preparedAt: '2026-12-18T01:00:00.000Z',
        confirmedAt: null,
        expired: false,
        names: ['Synthetic One', 'Synthetic Two', 'Synthetic Three']
      },
      reminder: null
    },
    {
      id: 'c1',
      name: 'Synthetic earlier campaign',
      filters: { suburb: '', tags: [], membership: '', activity: '' },
      createdAt: '2026-11-18T01:00:00.000Z',
      invite: {
        state: 'confirmed',
        matched: 20,
        leftOut: { 'no-consent': 8 },
        willReceive: 12,
        preparedAt: '2026-11-18T01:00:00.000Z',
        confirmedAt: '2026-11-18T02:00:00.000Z',
        expired: false
      },
      reminder: null
    }
  ]
};
const driveReport = {
  scope: 'drive',
  asOf: '2026-12-18T01:00:00.000Z',
  consentedProspects: 20,
  converted: 2,
  contactAllowedCount: 15,
  reviewRequired: 1,
  conversionRate: 0.1,
  stages: { 'not-contacted': 5, 'invitation-sent': 10, joined: 2 },
  consentSources: {
    'niaz-eoi': { consented: 12, joined: 2 },
    officer: { consented: 8, joined: 0 }
  },
  campaigns: [
    {
      id: 'c1',
      name: 'Synthetic earlier campaign',
      sent: 12,
      failed: 1,
      uncertain: 0,
      skipped: 1,
      waiting: 0,
      reminders: 4,
      unsubscribed: 1,
      applied: 3,
      admitted: 2,
      unsubscribeRate: 1 / 12,
      appliedRate: 0.25,
      admittedRate: 2 / 12
    }
  ],
  notFromCampaign: { applied: 6, admitted: 5 }
};
const invitations = {
  enabled: true,
  canSend: true,
  canCall: true,
  pilotDone: false,
  pilotLimit: 15,
  sendLimit: 300,
  today: '2027-03-01',
  items: [
    ...Array.from({ length: 18 }, (_, n) => invitee(n + 1)),
    invitee(19, { state: 'reminder-due', mobileIssue: 'shared-mobile' }),
    invitee(20, {
      state: 'cannot-email',
      emailIssue: 'no-email',
      phone: true,
      mobile: '+61 400 000 001',
      calls: [{ calledOn: '2027-02-20', result: 'no-answer' }]
    }),
    invitee(21, { state: 'joined' })
  ]
};
const registerItems = Array.from({ length: 12 }, (_, n) => ({
  membershipId: 'r' + n,
  membershipNumber: '00' + (101 + n),
  firstName: 'Synthetic',
  lastName: 'Member ' + (n + 1),
  category: n === 11 ? 'honorary' : 'ordinary',
  status: n === 10 ? 'suspended' : 'active',
  hasAccount: n % 2 === 0
}));
// Reports (#265): an arrears report with every column, to check wide tables on a phone.
const reportView = {
  report: 'arrears',
  title: 'Renewal arrears',
  today: '2026-12-17',
  standing: '',
  formats: ['xlsx', 'csv'],
  columns: [
    ['membershipNumber', 'Member number'],
    ['name', 'Name'],
    ['standing', 'Standing'],
    ['feeOwedCents', 'Fee owed', 'money'],
    ['lateFeeOwedCents', 'Late fee owed', 'money'],
    ['daysOverdue', 'Days overdue'],
    ['dueSince', 'Due since'],
    ['lastCall', 'Last call'],
    ['reminderEmailed', 'Reminder emailed'],
    ['needsChecking', 'Amounts need checking'],
    ['email', 'Email', 'contact'],
    ['mobile', 'Mobile', 'contact']
  ].map(([key, label, kind]) => ({ key, label, ...(kind ? { kind } : {}) })),
  rows: [1, 2, 3].map((n) => ({
    membershipNumber: 'MWA-000' + n,
    name: 'Synthetic Member ' + n,
    standing: n === 1 ? 'Suspended' : 'Active',
    feeOwedCents: 14000,
    lateFeeOwedCents: n === 1 ? 1500 : 0,
    daysOverdue: 200 - n,
    dueSince: '2026-07-01',
    lastCall: '2026-09-01 no answer',
    reminderEmailed: '2026-11-03',
    needsChecking: 'No',
    email: 'member' + n + '@example.invalid',
    mobile: '+6140000000' + n
  })),
  summary: [
    { label: 'Members in arrears', value: 3 },
    { label: 'Fee owed', value: 42000, kind: 'money' }
  ]
};
const registerDetail = {
  ...registerItems[0],
  name: 'Synthetic Member 1',
  joinedOn: '2001-02-03',
  endedOn: null,
  contact: { email: 'synthetic.member.one@example.invalid', mobile: '+61 400 000 001' },
  fees: [
    { period: '2027–28', state: 'unpaid', paidCents: 0, dueCents: 14000 },
    { period: '2026–27', state: 'paid', paidCents: 14000, dueCents: null }
  ],
  legacyIds: ['OLD-0012', 'OLD-0418'],
  duplicates: [
    {
      membershipNumber: 'SYN-0107',
      joinedOn: '2026-09-01',
      standing: 'active',
      mergedOn: '2026-12-18',
      years: [{ period: '2026–2027', paidCents: 14000, countedCents: 12000 }],
      receipts: [
        { receiptId: 'r9', number: 'MR-2026-000123', paidOn: '2026-09-01', amountCents: 14000 }
      ]
    }
  ],
  joining: {
    applicationDate: '2001-01-10',
    referees: ['Synthetic Referee One', 'Synthetic Referee Two'],
    ecDate: '2001-01-30',
    ecReference: 'EC-01/2',
    imported: false,
    importedJoinDate: null
  },
  receipts: [
    {
      receiptId: 'r1',
      number: 'MR-2026-0001',
      paidOn: '2026-07-04',
      amountCents: 14000,
      valid: true
    }
  ],
  emails: [
    { kind: 'receipt', on: '2026-07-04', outcome: 'sent', reference: 'MR-2026-0001' },
    { kind: 'reminder', on: '2026-06-01', outcome: 'sent' }
  ],
  calls: [{ kind: 'fee', on: '2026-07-15', outcome: 'will-pay' }],
  timeline: [
    { kind: 'fee-paid', on: '2026-07-04' },
    { kind: 'contact-corrected', on: '2026-02-02', fields: ['mobile', 'email'] },
    { kind: 'joined', on: '2001-02-03' }
  ],
  notes: [
    {
      noteId: 'n1',
      text: 'Prefers phone calls after 6pm.',
      byName: 'Synthetic Secretary',
      at: '2026-03-03T00:00:00Z'
    }
  ],
  canWriteNotes: true
};
const applications = [
  {
    applicationId: 'synthetic-application',
    revision: 3,
    state: 'referral_correction_required',
    meetingRequired: true,
    category: 'ordinary',
    name: 'Synthetic Applicant',
    email: 'synthetic.applicant@example.invalid',
    mobile: '+61 400 000 009',
    refereesNeeded: 1,
    applicationForm: null,
    inPersonReviewComplete: false,
    secretaryMeeting: null,
    referrals: [1, 2].map((slot) => ({
      slot,
      referrerMembershipId: 'r' + slot,
      referrerNameSnapshot: 'Synthetic Member ' + slot,
      verificationStatus: slot === 1 ? 'not_verified' : 'pending'
    })),
    emails: [
      { kind: 'received', state: 'sent', reason: null, at: '2026-12-17T02:00:00.000Z' },
      {
        kind: 'referee',
        state: 'not-sent',
        reason: 'undeliverable',
        at: '2026-12-18T02:00:00.000Z'
      }
    ]
  }
];
const holds = {
  canPropose: true,
  canDecide: true,
  items: [
    {
      holdId: 'h1',
      name: 'Synthetic Member',
      membershipNumber: 'SYN-001',
      target: 'renewal',
      amountCents: 14000,
      test: true,
      reason: 'refunded-or-disputed',
      detail: null,
      counted: true,
      since: '2026-12-15T02:00:00.000Z',
      latestNote: { text: 'Waiting for the bank.', name: 'T. Example', at: '2026-12-16T02:00:00Z' },
      proposal: {
        proposalId: 'x',
        outcome: 'returned',
        reason: 'Refund shown in Stripe.',
        name: 'T. Example',
        at: '2026-12-17T02:00:00Z'
      }
    },
    {
      holdId: 'h2',
      name: 'Synthetic Applicant',
      membershipNumber: '',
      target: 'first',
      amountCents: 14000,
      test: false,
      reason: 'activation-evidence-needs-review',
      detail: 'Two verified referees are required.',
      counted: false,
      since: '2026-12-16T02:00:00.000Z',
      latestNote: null,
      proposal: null
    }
  ],
  returned: [
    {
      holdId: 'h3',
      name: 'Synthetic Returned',
      membershipNumber: 'SYN-003',
      target: 'renewal',
      mobile: '+61 400 000 003',
      decidedAt: '2026-12-10T02:00:00.000Z',
      phonedAt: null,
      canEnd: true
    }
  ]
};
const privacyFirst = createRequire(import.meta.url)(
  '../functions/membership-privacy-notice.js'
).FIRST;
const privacy = {
  canPublish: true,
  versions: [
    {
      ...privacyFirst,
      version: 2,
      ecReference: 'EC meeting 10 December 2026',
      publishedByName: 'S. Example',
      publishedAt: '2026-12-11T02:00:00.000Z'
    },
    privacyFirst
  ]
};
const entry = (page) =>
  page === 'admin'
    ? `import React from 'react';import {createRoot} from 'react-dom/client';import Admin from './website/MembershipAdmin.jsx';
window.calls=[];window.fetch=async(url,o)=>({ok:!String(url).includes('/fee-settings'),json:async()=>(o?.body&&window.calls.push([String(url),JSON.parse(o.body)]),String(url).includes('/return-find')?{membershipId:'m1',membershipNumber:'SYN-011',name:'Synthetic Former',endedOn:'2026-10-01'}:String(url).endsWith('/dashboard')?${JSON.stringify(dashboard)}:String(url).endsWith('/memberships/search')?{items:${JSON.stringify(registerItems)}.filter(i=>(i.firstName+' '+i.lastName).includes(JSON.parse(o.body).q)),matched:JSON.parse(o.body).q?1:12,total:12,next:null}:String(url).endsWith('/memberships/detail')?${JSON.stringify(registerDetail)}:String(url).endsWith('/drive/campaigns/preview')?{matched:14,leftOut:{'no-consent':11},willReceive:3}:String(url).endsWith('/drive/campaigns')?${JSON.stringify(campaigns)}:String(url).includes('/reports?scope=drive')?${JSON.stringify(driveReport)}:String(url).endsWith('/invitations')?${JSON.stringify(invitations)}:String(url).includes('/privacy-notice')?${JSON.stringify(privacy)}:String(url).includes('/payments/hold')?${JSON.stringify(holds)}:String(url).includes('/fee-follow-up')?${JSON.stringify(followUp)}:String(url).endsWith('/api/membership/payments')?{manualEnabled:true,items:[{applicationId:'a1',name:'Synthetic Payer',revision:1,feeSnapshot:{totalCents:14000,annualFeeCents:12000,joiningFeeCents:2000,period:{label:'2027-2028'}}}],next:null}:/\\/applications(\\?|$)/.test(String(url))?{emailsOn:true,items:${JSON.stringify(applications)},next:null,secretaryActionsAllowed:true}:String(url).endsWith('/reports/view')?${JSON.stringify(reportView)}:String(url).endsWith('/duplicates/fees')?${JSON.stringify(mergeFees)}:String(url).endsWith('/duplicates/accounts')?{role:window.mergeRole||'secretary',enabled:true,items:${JSON.stringify(accountMerges)}}:String(url).endsWith('/duplicates/accounts/preview')?(JSON.parse(o.body).keepPersonId?{...${JSON.stringify(mergeView)},reviewToken:'t',enabled:true}:{choose:true,enabled:true,records:${JSON.stringify(mergeRecords.map(({ stays, ...r }) => ({ ...r, account: { ...r.account, kept: undefined } })))}}):String(url).endsWith('/undo-preview')?{requestId:'r2',newActivity:[{type:'event-contact',recordedAt:'2026-12-18T01:00:00.000Z'}]}:String(url).includes('/people/review')?${JSON.stringify(review)}:String(url).includes('/people')?{...${JSON.stringify(directory)},reviewWaiting:2,items:${JSON.stringify(people)},next:null}:{items:[],next:null})});
createRoot(document.getElementById('root')).render(<Admin/>);`
    : page === 'apply'
      ? `import React from 'react';import {createRoot} from 'react-dom/client';import Apply from './website/MembershipApplication.jsx';
createRoot(document.getElementById('root')).render(<div className="membership-admin my-mwa"><Apply onSubmitted={()=>{}}/></div>);`
      : `import React from 'react';import {createRoot} from 'react-dom/client';import MyMwa from './website/MyMwa.jsx';
createRoot(document.getElementById('root')).render(<MyMwa/>);`;
async function bundle(page) {
  const result = await build({
    stdin: { contents: entry(page), resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    define: { 'import.meta.env': '{}' },
    loader: { '.png': 'dataurl', '.css': 'empty' },
    plugins: [
      {
        name: 'fixture-services',
        setup(b) {
          // One React copy for Website and Calendar components.
          b.onResolve({ filter: /^(react|react-dom|lucide-react)(\/.*)?$/ }, (a) => ({
            path: requireHere.resolve(a.path)
          }));
          b.onResolve({ filter: /^@calendar\/(contexts|firebase)\// }, (a) => ({
            path: a.path,
            namespace: 'fixture'
          }));
          b.onResolve({ filter: /^@calendar\// }, (a) => ({
            path: path.resolve('../Centralised Calendar/src', a.path.replace('@calendar/', ''))
          }));
          b.onResolve({ filter: /community-auth\.js$/ }, () => ({
            path: 'community-auth',
            namespace: 'fixture'
          }));
          b.onResolve({ filter: /^firebase\/auth$/ }, () => ({
            path: 'firebase-auth',
            namespace: 'fixture'
          }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => ({
            loader: 'js',
            contents: a.path.includes('AuthContext')
              ? `export const useAuth=()=>({isAdmin:true,isOwner:true,loading:false,canAccess:()=>true,user:{uid:'fixture'}});`
              : a.path.includes('firebase/')
                ? `export const auth={currentUser:{uid:'fixture',getIdToken:async()=>'fixture-only'}};`
                : a.path === 'firebase-auth'
                  ? `const member=${page !== 'signin'};const user={uid:'fixture',email:'synthetic.a@example.invalid',emailVerified:true,reload:async()=>{}};
export const onAuthStateChanged=(_a,cb)=>{setTimeout(()=>cb(member?user:null));return()=>{}};
export const createUserWithEmailAndPassword=async()=>{};export const signInWithEmailAndPassword=async()=>{};export const sendEmailVerification=async()=>{};export const sendPasswordResetEmail=async()=>{};export const signOut=async()=>{};export const updatePassword=async()=>{};export const verifyBeforeUpdateEmail=async()=>{};export const reload=async()=>{};`
                  : `export const communityAuth={currentUser:null};export const communityReady=Promise.resolve();
window.calls=[];let connected=${page !== 'reclaim'};
export const portalApi=async(path,body)=>{if(path==='/privacy-notice'){window.version=(window.version||0)+1;return{...${JSON.stringify(privacyFirst)},version:window.version};}if(path==='/application-draft'){if(body)window.calls.push([path,body]);return body?{savedAt:'2026-12-17T01:00:00.000Z',expiresOn:'2027-03-17'}:{draft:null};}if(path==='/application')throw Error('The privacy notice has changed. Read the new notice and tick the box again.');if(body)window.calls.push([path,body]);if(path==='/membership-reclaim'){connected=true;return{status:'linked'};}return connected?member:reclaim;};
const reclaim={accountStatus:'active',kind:'non-member',canReadMemberDetails:false,action:'reclaim-membership',reclaim:{name:'Synthetic A.',number:'ending 001'},contacts:{email:'synthetic.a@example.invalid',mobile:'+61400000001'},profile:{firstName:'Synthetic',preferredName:'Synthetic'},benefits:[],security:{canLinkMobile:true}};
const member=({accountStatus:'active',kind:'member',canReadMemberDetails:true,financialStatus:'unpaid',profile:{firstName:'Synthetic',preferredName:'Synthetic'},membership:{membershipNumber:'SYN-A001',status:'active'},benefits:[],security:{canLinkMobile:true},governance:{voting:{status:'eligible'},ecElectionVoting:{status:'not_yet_eligible',reason:'twelve-month-wait',tenureRemaining:{months:3,days:4}},officeHolding:{status:'review_required',reason:'review-required'}}});
export const passwordLogin=async()=>{};export const sendMobileLinkCode=async()=>{};export const confirmMobileLink=async()=>{};export const clearMobileVerifier=()=>{};export const enableExistingMobile=async()=>{};export const googleConfirmNeeded=()=>true;export const existingAdminGoogle=async()=>{};export const mobileRegistrationAvailable=true;export const sendMobileSignInCode=async()=>{};export const confirmMobileSignIn=async()=>{};export const verifyMembershipCard=async()=>{};
export const emailCodeAvailable=true;export const contactChangeAvailable=true;export const membershipClaimAvailable=true;export const googleSignIn=async()=>{};export const sendEmailCode=async()=>{};export const confirmEmailCode=async()=>{};export const recoverAccount=async()=>{};export const sessionProvider=async()=>'custom';`
          }));
        }
      }
    ]
  });
  return result.outputFiles[0].text;
}
const pages = {
  admin: await bundle('admin'),
  apply: await bundle('apply'),
  signin: await bundle('signin'),
  member: await bundle('member'),
  reclaim: await bundle('reclaim')
};
// Real site styles: the built index stylesheet and inline styles plus the module stylesheets.
const html = fs.readFileSync('dist/index.html', 'utf8');
const inline = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
const css = [
  ...fs
    .readdirSync('dist/assets')
    .filter((f) => /^index-.*\.css$/.test(f))
    .map((f) => 'dist/assets/' + f),
  'shared/admin-ui.css',
  'website/firebase-website.css',
  'website/membership.css',
  'website/my-mwa.css',
  'website/password-input.css',
  '../Centralised Calendar/src/components/admin-back.css'
]
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('\n');
http
  .createServer((req, res) => {
    // Match against the known pages so nothing from the request reaches the response.
    const script = req.url.endsWith('.js'),
      wanted = req.url.replace(/^\/|\.js$/g, '') || 'admin',
      page = Object.keys(pages).find((name) => name === wanted);
    if (!page) return res.writeHead(404).end();
    if (script) {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(pages[page]);
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>${inline}\n${css}</style><body class="garden"><div class="wrap" style="padding:20px"><div id="root"></div></div><script src="/${page}.js"></script></body>`
    );
  })
  .listen(5179, '127.0.0.1', () =>
    console.log('Membership UI fixture http://127.0.0.1:5179/admin')
  );
