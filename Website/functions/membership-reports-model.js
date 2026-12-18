'use strict';
// Membership reports (#265, brief B2): renewal arrears, application progress, new members, the
// receipt register and the yearly EC summary. Pure functions: the caller reads the records and
// decides who may see money and contact details. Test receipts and synthetic members are left out.
const M = require('./community-identity'),
  Dates = require('./membership-eligibility-model');
const REPORTS = ['arrears', 'applications', 'new-members', 'receipts', 'ec-summary'],
  TITLES = {
    arrears: 'Renewal arrears',
    applications: 'Application progress',
    'new-members': 'New members',
    receipts: 'Receipt register',
    'ec-summary': 'EC summary'
  },
  PDF = ['receipts', 'ec-summary'],
  UNPAID = ['awaiting-payment', 'part-paid', 'late-fee-pending'],
  CLOSED = ['approved', 'rejected', 'withdrawn'],
  MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  STAGES = {
    approved: 'Approved',
    approved_pending_payment: 'Approved, awaiting joining fee',
    rejected: 'Not approved',
    withdrawn: 'Withdrawn'
  };
const int = (v) => Number.isSafeInteger(v) && v >= 0,
  stage = (s) => STAGES[s] || String(s || 'review required').replaceAll('_', ' '),
  between = (d, from, to) => !!d && d >= from && d <= to,
  days = (from, to) =>
    Math.round((Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86400000),
  dayBefore = (d) => new Date(Date.parse(d + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10),
  byText = (a, b) => String(a || '').localeCompare(String(b || ''));
/** The membership year (1 July to 30 June) that `today` falls in. */
function yearOf(today) {
  const [y, m] = today.split('-').map(Number),
    start = m >= 7 ? y : y - 1;
  return { startYear: start, from: `${start}-07-01`, to: `${start + 1}-06-30` };
}
/** From and To dates. They start on the current membership year and span at most 5 years. */
function range(input, today) {
  const current = yearOf(today),
    from = input?.from || current.from,
    to = input?.to || current.to;
  if (!Dates.validDate(from) || !Dates.validDate(to)) M.fail(400, 'Use valid From and To dates.');
  if (from > to) M.fail(400, 'The From date must be on or before the To date.');
  if (to >= Dates.anniversary(from, 5)) M.fail(400, 'Choose dates no more than 5 years apart.');
  return { from, to };
}
/** One membership year. It starts on the last completed year, the one shown at the AGM. */
function year(input, today) {
  const current = yearOf(today).startYear,
    value = input?.year === undefined || input.year === '' ? current - 1 : Number(input.year);
  if (!Number.isInteger(value) || value < 1950 || value > current)
    M.fail(400, 'Choose a membership year that has started.');
  return {
    startYear: value,
    label: `${value}-${String(value + 1).slice(2)}`,
    from: `${value}-07-01`,
    to: `${value + 1}-06-30`,
    finished: `${value + 1}-06-30` < today
  };
}
/** What one request asks for, checked. */
function clean(input, today) {
  const report = input?.report;
  if (!REPORTS.includes(report)) M.fail(400, 'Choose a report.');
  if (!['', undefined, 'active', 'suspended'].includes(input.standing))
    M.fail(400, 'Choose Active, Suspended or both.');
  return {
    report,
    standing: input.standing || '',
    ...(report === 'ec-summary'
      ? { year: year(input, today) }
      : report === 'arrears'
        ? {}
        : range(input, today))
  };
}
const name = (p) =>
  [p?.firstName, p?.lastName].filter(Boolean).join(' ') || p?.preferredName || 'Name missing';
const real = (m) => !!m && !m.syntheticTestActivation,
  // A membership merged into another one (#292) is not a second member, but its receipts stand.
  counted = (m) => real(m) && m.status !== 'duplicate';
/**
 * Ordinary members, Active or Suspended, who still owe an annual fee or a late fee that is due.
 * A bill whose figures need checking is listed without amounts rather than guessed.
 */
function arrears({ members, people, periods, calls, reminders, today, standing = '' }) {
  const owing = new Map();
  for (const p of periods) {
    const m = members.get(p.membershipId);
    if (
      !real(m) ||
      p.syntheticTestBilling ||
      m.category !== 'ordinary' ||
      !['active', 'suspended'].includes(m.status) ||
      (standing && m.status !== standing)
    )
      continue;
    const due = p.dueDate || p.startDate;
    if (!Dates.validDate(due) || due > today) continue;
    const ok =
      !p.financialReviewRequired &&
      int(p.expectedCents) &&
      int(p.verifiedPaidCents) &&
      ['assessedLateFeeCents', 'waivedLateFeeCents', 'verifiedLateFeePaidCents'].every(
        (k) => p[k] === undefined || int(p[k])
      );
    const fee =
        ok && UNPAID.includes(p.paymentStatus)
          ? Math.max(0, p.expectedCents - p.verifiedPaidCents)
          : 0,
      late = ok
        ? Math.max(
            0,
            (p.assessedLateFeeCents || 0) -
              (p.waivedLateFeeCents || 0) -
              (p.verifiedLateFeePaidCents || 0)
          )
        : 0,
      check = !ok && (UNPAID.includes(p.paymentStatus) || p.financialReviewRequired);
    if (!fee && !late && !check) continue;
    const row = owing.get(p.membershipId) || { fee: 0, late: 0, check: false, since: due };
    row.fee += fee;
    row.late += late;
    row.check = row.check || check;
    if (due < row.since) row.since = due;
    owing.set(p.membershipId, row);
  }
  const last = (list, id, date, pick) =>
    list
      .filter((x) => x.membershipId === id && Dates.validDate(date(x)))
      .sort((a, b) => date(b).localeCompare(date(a)))
      .map(pick)[0] || null;
  const rows = [...owing].map(([id, o]) => {
    const m = members.get(id),
      p = people.get(m.personId) || {};
    return {
      membershipNumber: m.membershipNumber || '',
      name: name(p),
      standing: m.status === 'suspended' ? 'Suspended' : 'Active',
      feeOwedCents: o.check ? null : o.fee,
      lateFeeOwedCents: o.check ? null : o.late,
      daysOverdue: days(o.since, today),
      dueSince: o.since,
      lastCall: last(
        calls,
        id,
        (c) => c.calledOn,
        (c) => `${c.calledOn} ${String(c.result || '').replaceAll('-', ' ')}`.trim()
      ),
      reminderEmailed: last(
        reminders.filter((r) => r.state === 'sent'),
        id,
        (r) => Dates.day(r.sentAt) || '',
        (r) => Dates.day(r.sentAt)
      ),
      needsChecking: o.check ? 'Yes' : 'No',
      email: M.email(p.email) || '',
      mobile: M.mobile(p.mobile) || ''
    };
  });
  rows.sort((a, b) => b.daysOverdue - a.daysOverdue || byText(a.name, b.name));
  const sum = (k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
  return {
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
    ],
    rows,
    summary: [
      ['Members in arrears', rows.length],
      ['Fee owed', sum('feeOwedCents'), 'money'],
      ['Late fees owed', sum('lateFeeOwedCents'), 'money'],
      ['Amounts that need checking', rows.filter((r) => r.needsChecking === 'Yes').length]
    ]
  };
}
/** When a finished application was closed: the EC date, the decision, or the withdrawal. */
function closedOn(a) {
  return (
    (Dates.validDate(a.decision?.ecResolution?.date) && a.decision.ecResolution.date) ||
    Dates.day(a.decision?.createdAt) ||
    Dates.day(a.withdrawal?.at) ||
    Dates.day(a.updatedAt) ||
    null
  );
}
/** Every open application, and finished ones closed within the dates. */
function applications({ apps, today, from, to }) {
  const rows = [],
    counts = new Map();
  let received = 0;
  for (const a of apps) {
    const applied = Dates.day(a.submittedAt);
    if (between(applied, from, to)) received++;
    const closed = CLOSED.includes(a.state) ? closedOn(a) : null;
    if (CLOSED.includes(a.state) && !between(closed, from, to)) continue;
    const label = stage(a.state),
      p = a.profileSnapshot || {};
    counts.set(label, (counts.get(label) || 0) + 1);
    rows.push({
      name: name(p),
      appliedOn: applied,
      stage: label,
      open: closed ? 'No' : 'Yes',
      closedOn: closed,
      daysWaiting: applied ? days(applied, closed || today) : null
    });
  }
  rows.sort(
    (a, b) =>
      byText(b.open, a.open) ||
      (b.daysWaiting ?? -1) - (a.daysWaiting ?? -1) ||
      byText(a.name, b.name)
  );
  return {
    columns: [
      ['name', 'Applicant'],
      ['appliedOn', 'Date applied'],
      ['stage', 'Stage'],
      ['open', 'Still open'],
      ['closedOn', 'Closed on'],
      ['daysWaiting', 'Days waiting']
    ],
    rows,
    summary: [
      ['Applications received in these dates', received],
      ['Still open', rows.filter((r) => r.open === 'Yes').length],
      ...[...counts].sort((a, b) => byText(a[0], b[0])).map(([k, n]) => ['Stage: ' + k, n])
    ]
  };
}
/** Members whose joining date falls within the dates, with a count for each month. */
function newMembers({ members, people, from, to }) {
  const rows = [];
  for (const m of members.values()) {
    const joined = Dates.day(m.joinedAt);
    if (!counted(m) || !between(joined, from, to)) continue;
    rows.push({
      membershipNumber: m.membershipNumber || '',
      name: name(people.get(m.personId)),
      joinedOn: joined,
      category:
        m.category === 'honorary'
          ? 'Honorary'
          : m.category === 'ordinary'
            ? 'Ordinary'
            : 'Needs review'
    });
  }
  rows.sort(
    (a, b) => byText(a.joinedOn, b.joinedOn) || byText(a.membershipNumber, b.membershipNumber)
  );
  const months = new Map();
  for (const r of rows) {
    const [y, mo] = r.joinedOn.split('-');
    const k = `${MONTHS[Number(mo) - 1]} ${y}`;
    months.set(k, (months.get(k) || 0) + 1);
  }
  return {
    columns: [
      ['membershipNumber', 'Member number'],
      ['name', 'Name'],
      ['joinedOn', 'Joining date'],
      ['category', 'Category']
    ],
    rows,
    summary: [['New members', rows.length], ...[...months].map(([k, n]) => ['Joined ' + k, n])]
  };
}
const KINDS = { joining: 'Joining fee', renewal: 'Annual fee', return: 'Return fee' };
/** Issued receipts paid within the dates. Cancelled ones are listed and kept out of the total. */
function receipts({ receipts: list, members, people, from, to }) {
  const rows = [];
  for (const r of list) {
    const m = members.get(r.membershipId);
    if (!r.number || r.test || !real(m) || !between(r.paidOn, from, to) || !int(r.amountCents))
      continue;
    rows.push({
      number: r.number,
      paidOn: r.paidOn,
      membershipNumber: m.membershipNumber || '',
      name: name(people.get(m.personId)),
      type: KINDS[r.kind] || 'Membership payment',
      amountCents: r.amountCents,
      cancelled: r.voidedAt ? 'Yes' : 'No'
    });
  }
  rows.sort((a, b) => byText(a.paidOn, b.paidOn) || byText(a.number, b.number));
  const valid = rows.filter((r) => r.cancelled === 'No'),
    cancelled = rows.filter((r) => r.cancelled === 'Yes'),
    total = (list) => list.reduce((n, r) => n + r.amountCents, 0);
  return {
    columns: [
      ['number', 'Receipt number'],
      ['paidOn', 'Date paid'],
      ['membershipNumber', 'Member number'],
      ['name', 'Member'],
      ['type', 'Type'],
      ['amountCents', 'Amount', 'money'],
      ['cancelled', 'Cancelled']
    ],
    rows,
    summary: [
      ['Receipts', valid.length],
      ['Total received', total(valid), 'money'],
      ['Cancelled receipts', cancelled.length],
      ['Cancelled amount', total(cancelled), 'money'],
      ...Object.values(KINDS).map((k) => [k, total(valid.filter((r) => r.type === k)), 'money'])
    ]
  };
}
/**
 * Whether a membership stood on `date`: joined by then, and not ended unless it returned later.
 * Suspended members still count as members.
 */
function memberOn(m, events, date) {
  const joined = Dates.day(m.joinedAt);
  if (!joined || joined > date) return false;
  const last = events.filter((e) => e.date <= date && ['ended', 'returned'].includes(e.kind)).pop();
  return !last || last.kind === 'returned';
}
function events(decisions) {
  const out = [];
  for (const d of decisions) {
    const e =
      d.state === 'ceased'
        ? { kind: 'ended', date: d.effectiveDate }
        : d.state === 'suspended'
          ? { kind: 'suspended', date: d.effectiveDate }
          : d.state === 'approved' && d.admissionType === 'ordinary-reinstatement'
            ? { kind: 'returned', date: Dates.day(d.createdAt) }
            : null;
    if (e && Dates.validDate(e.date)) out.push(e);
  }
  return out.sort((a, b) => byText(a.date, b.date));
}
/** The yearly EC summary for one membership year. */
function ecSummary({ members, decisions, receipts: list, apps, year: y, today }) {
  const byMember = new Map();
  for (const d of decisions) {
    if (!M.validId(d.membershipId)) continue;
    byMember.set(d.membershipId, [...(byMember.get(d.membershipId) || []), d]);
  }
  const end = y.finished ? y.to : today,
    start = dayBefore(y.from);
  const c = { start: 0, end: 0, joined: 0, returned: 0, suspended: 0, ended: 0 };
  for (const [id, m] of members) {
    if (!counted(m)) continue;
    const ev = events(byMember.get(id) || []);
    if (memberOn(m, ev, start)) c.start++;
    if (memberOn(m, ev, end)) c.end++;
    if (between(Dates.day(m.joinedAt), y.from, end)) c.joined++;
    for (const e of ev) if (between(e.date, y.from, end) && c[e.kind] !== undefined) c[e.kind]++;
  }
  const paid = list.filter((r) => {
      const m = members.get(r.membershipId);
      return (
        r.number &&
        !r.test &&
        !r.voidedAt &&
        real(m) &&
        int(r.amountCents) &&
        between(r.paidOn, y.from, end)
      );
    }),
    a = { received: 0, approved: 0, refused: 0, withdrawn: 0 };
  for (const app of apps) {
    if (between(Dates.day(app.submittedAt), y.from, end)) a.received++;
    const closed = ['approved', 'approved_pending_payment', 'rejected', 'withdrawn'].includes(
      app.state
    )
      ? closedOn(app)
      : null;
    if (!between(closed, y.from, end)) continue;
    if (app.state === 'rejected') a.refused++;
    else if (app.state === 'withdrawn') a.withdrawn++;
    else a.approved++;
  }
  const rows = [
    ['Members at the start of the year (' + start + ')', c.start],
    [
      (y.finished ? 'Members at the end of the year (' : 'Members now, year not finished (') +
        end +
        ')',
      c.end
    ],
    ['Joined', c.joined],
    ['Returned', c.returned],
    ['Suspended', c.suspended],
    ['Membership ended', c.ended],
    ['Fees collected', paid.reduce((n, r) => n + r.amountCents, 0), 'money'],
    ['Receipts issued', paid.length],
    ['Applications received', a.received],
    ['Applications approved', a.approved],
    ['Applications not approved', a.refused],
    ['Applications withdrawn', a.withdrawn]
  ].map(([measure, value, kind]) => ({
    measure,
    value: kind === 'money' ? null : value,
    valueCents: kind === 'money' ? value : null
  }));
  return {
    columns: [
      ['measure', 'Measure'],
      ['value', 'Number'],
      ['valueCents', 'Amount', 'money']
    ],
    rows,
    summary: [
      ['Membership year', '1 July ' + y.startYear + ' to 30 June ' + (y.startYear + 1)],
      ['Year finished', y.finished ? 'Yes' : 'No, year not finished']
    ]
  };
}
/**
 * Leaves out what this officer may not see: money without finance access, contact details
 * without community access. A row that only held money (an EC summary amount) stays, blank.
 */
function restrict(result, { finance, contact }) {
  const keep = result.columns.filter(
    ([, , kind]) => (kind !== 'money' || finance) && (kind !== 'contact' || contact)
  );
  const keys = keep.map(([k]) => k);
  return {
    ...result,
    columns: keep.map(([key, label, kind]) => ({ key, label, ...(kind ? { kind } : {}) })),
    rows: result.rows
      .filter((r) => finance || !('valueCents' in r) || r.value !== null)
      .map((r) => Object.fromEntries(keys.map((k) => [k, r[k] ?? null]))),
    summary: result.summary
      .filter(([, , kind]) => kind !== 'money' || finance)
      .map(([label, value, kind]) => ({ label, value, ...(kind ? { kind } : {}) }))
  };
}
module.exports = {
  REPORTS,
  TITLES,
  PDF,
  yearOf,
  range,
  year,
  clean,
  arrears,
  applications,
  newMembers,
  receipts,
  ecSummary,
  memberOn,
  restrict,
  closedOn
};
