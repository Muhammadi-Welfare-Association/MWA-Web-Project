'use strict';
// Membership reports (#265): reads the records, applies each officer's access, and returns a report
// to view or a file to download. Viewing needs Membership Admin; the receipt register and any
// amounts need Finance; contact details need Community. Downloading also needs Export, a reason
// and the exports switch, and every view and download is logged.
const M = require('./community-identity'),
  Store = require('./community-store'),
  Fees = require('./membership-fees-model'),
  Model = require('./membership-reports-model');
const MAX = 5000;
async function read(query) {
  const rows = await query.limit(MAX + 1).get();
  if (rows.size > MAX)
    M.fail(422, 'There are too many records for one report. Choose shorter dates.');
  return rows.docs.map((d) => ({ ...d.data(), id: d.id }));
}
async function people(db, members) {
  const ids = [...new Set([...members.values()].map((m) => m.personId).filter(M.validId))],
    out = new Map();
  for (let i = 0; i < ids.length; i += 300)
    for (const d of await db.getAll(
      ...ids.slice(i, i + 300).map((id) => db.doc('communityPeople/' + id))
    ))
      if (d.exists) out.set(d.id, d.data().profile || {});
  return out;
}
async function memberships(db) {
  return new Map((await read(db.collection('memberships'))).map((m) => [m.id, m]));
}
const needs = (report, download) => [
  'membership-admin',
  ...(report === 'receipts' ? ['membership-finance'] : []),
  ...(download ? ['membership-export'] : [])
];
/** Reads and builds one report. Money and contact details are added only with access. */
async function build(db, v, today) {
  if (v.report === 'arrears') {
    const members = await memberships(db),
      periods = await read(
        db
          .collection('membershipPeriods')
          .where('paymentStatus', 'in', ['awaiting-payment', 'part-paid', 'late-fee-pending'])
      ),
      since = periods
        .map((p) => p.dueDate || p.startDate)
        .filter(Boolean)
        .sort()[0];
    const [profiles, calls, reminders] = await Promise.all([
      people(db, members),
      since ? read(db.collection('_membershipFeeCalls').where('calledOn', '>=', since)) : [],
      since ? read(db.collection('_membershipNotificationLog').where('sentAt', '>=', since)) : []
    ]);
    return Model.arrears({
      members,
      people: profiles,
      periods,
      calls,
      reminders,
      today,
      standing: v.standing
    });
  }
  if (v.report === 'applications')
    return Model.applications({
      apps: await read(db.collection('membershipApplications')),
      today,
      from: v.from,
      to: v.to
    });
  if (v.report === 'new-members') {
    const members = await memberships(db);
    return Model.newMembers({
      members,
      people: await people(db, members),
      from: v.from,
      to: v.to
    });
  }
  if (v.report === 'receipts') {
    const members = await memberships(db);
    return Model.receipts({
      receipts: await read(
        db
          .collection('_membershipReceipts')
          .where('paidOn', '>=', v.from)
          .where('paidOn', '<=', v.to)
      ),
      members,
      people: await people(db, members),
      from: v.from,
      to: v.to
    });
  }
  const end = v.year.finished ? v.year.to : today;
  const [members, ceasedOrSuspended, returns, receipts, apps] = await Promise.all([
    memberships(db),
    read(db.collection('_membershipDecisions').where('state', 'in', ['ceased', 'suspended'])),
    read(
      db.collection('_membershipDecisions').where('admissionType', '==', 'ordinary-reinstatement')
    ),
    read(
      db
        .collection('_membershipReceipts')
        .where('paidOn', '>=', v.year.from)
        .where('paidOn', '<=', end)
    ),
    read(db.collection('membershipApplications'))
  ]);
  return Model.ecSummary({
    members,
    decisions: [...ceasedOrSuspended, ...returns],
    receipts,
    apps,
    year: v.year,
    today
  });
}
async function prepare(db, actor, input, now, download) {
  const today = Fees.sydneyDate(now),
    v = Model.clean(input, today),
    first = await Store.requireAccess(db, actor, needs(v.report, download)),
    allowed = {
      finance: first.modules.includes('membership-finance'),
      contact: first.modules.includes('membership-community')
    },
    result = Model.restrict(await build(db, v, today), allowed);
  // Access is checked again in case it was withdrawn while the records were being read.
  const last = await Store.requireAccess(db, actor, needs(v.report, download));
  if (
    (allowed.finance && !last.modules.includes('membership-finance')) ||
    (allowed.contact && !last.modules.includes('membership-community'))
  )
    M.fail(403, 'Your access changed. Open the report again.');
  return {
    v,
    report: {
      report: v.report,
      title: Model.TITLES[v.report],
      asOf: new Date(now).toISOString(),
      today,
      ...(v.from ? { from: v.from, to: v.to } : {}),
      ...(v.year ? { year: v.year } : {}),
      ...(v.report === 'arrears' ? { standing: v.standing } : {}),
      formats: ['xlsx', 'csv', ...(Model.PDF.includes(v.report) ? ['pdf'] : [])],
      ...result
    }
  };
}
const scope = (v) =>
  v.year ? { year: v.year.startYear } : v.from ? { from: v.from, to: v.to } : {};
/** The report on screen. */
async function view(db, actor, input, { now = Date.now() } = {}) {
  const { v, report } = await prepare(db, actor, input, now, false);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.report_viewed',
    userId: actor.uid,
    report: v.report,
    ...scope(v),
    rows: report.rows.length,
    timestamp: new Date(now).toISOString()
  });
  return report;
}
/** The same report as a file. Needs Export access, a reason and the exports switch on. */
async function download(
  db,
  actor,
  input,
  { now = Date.now(), enabled = process.env.MWA_MEMBERSHIP_EXPORT_ENABLED === 'true' } = {}
) {
  const format = input?.format,
    purpose = typeof input?.purpose === 'string' ? input.purpose.trim() : '';
  if (!['xlsx', 'csv', 'pdf'].includes(format)) M.fail(400, 'Choose Excel, CSV or PDF.');
  if (format === 'pdf' && !Model.PDF.includes(input?.report))
    M.fail(400, 'This report downloads as Excel or CSV.');
  if (!purpose || purpose.length > 300 || M.hasControl(purpose) || input.confirmed !== true)
    M.fail(400, 'Give a reason of up to 300 characters and confirm the download.');
  await Store.requireAccess(db, actor, needs(input?.report, true));
  if (!enabled) M.fail(503, 'Membership downloads are not switched on.');
  const { v, report } = await prepare(db, actor, input, now, true),
    file = await require('./membership-report-files').encode(report, format);
  await db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, needs(v.report, true), tx);
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.report_downloaded',
      userId: actor.uid,
      report: v.report,
      format,
      purpose,
      ...scope(v),
      rows: report.rows.length,
      timestamp: new Date(now).toISOString()
    });
  });
  return {
    fileName: file.fileName,
    mimeType: file.mimeType,
    base64: file.bytes.toString('base64'),
    asOf: report.asOf
  };
}
module.exports = { view, download, build, needs };
