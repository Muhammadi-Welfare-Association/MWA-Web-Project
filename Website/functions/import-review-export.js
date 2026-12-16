'use strict';
const { randomUUID } = require('node:crypto'),
  ExcelJS = require('exceljs'),
  M = require('./community-identity'),
  Store = require('./community-store'),
  Stage = require('./import-staging');
const grants = ['membership-community', 'membership-admin', 'membership-export'],
  mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
function field(issue) {
  const groups = [];
  for (const [pattern, name] of [
    [/first.*last name/i, 'firstName, lastName'],
    [/email/i, 'email'],
    [/mobile/i, 'mobile'],
    [/alternate phone/i, 'alternatePhone'],
    [/person ID/i, 'personId'],
    [/membership number/i, 'membershipNumber'],
    [/migration.*reference/i, 'migrationReference'],
    [/membership category.*status/i, 'membershipCategory, membershipStatus, paymentStatus'],
    [/YYYY-MM-DD|period range/i, 'joinDate, periodStart, periodEnd'],
    [/historical notes/i, 'notes'],
    [/correction reference/i, 'correctionReference'],
    [/expected.*revision/i, 'expectedRevision'],
    [/set\/clear|clear action|supported.*action/i, 'field, action, value'],
    [/correction group|field row/i, 'correction group'],
    [/correction.*evidence|reason.*source/i, 'reason, sourceReference']
  ])
    if (pattern.test(issue)) groups.push(name);
  return [...new Set(groups)].join('; ') || 'row / identity';
}
function rows(preview) {
  if (!Array.isArray(preview?.items) || preview.items.length > 500)
    M.fail(409, 'A bounded current import preview is required.');
  const output = [];
  for (const row of preview.items) {
    if (!Number.isSafeInteger(row.worksheetRow) || row.worksheetRow < 2 || row.worksheetRow > 501)
      M.fail(409, 'Original worksheet row numbers need source review.');
    const issues = [
      ...(row.issues || []),
      ...(row.candidates || []).flatMap((c) => c.conflicts || [])
    ];
    if (!issues.length && (row.status === 'review-required' || row.status === 'invalid'))
      issues.push('Independent identity/source review is required before any import decision.');
    if (row.proposedAction === 'skip-applied')
      issues.push('This correction group was already applied. No changes will be repeated.');
    else if (row.proposedAction === 'skip-no-change')
      issues.push('The proposed values already match. No correction is required.');
    else if (row.proposedAction?.startsWith('skip'))
      issues.push('This import mode skips the row. No master record is created or updated.');
    for (const issue of [...new Set(issues)]) {
      if (typeof issue !== 'string' || issue.length > 1500)
        M.fail(409, 'The row diagnostic needs source review.');
      for (const worksheetRow of row.worksheetRows || [row.worksheetRow]) {
        if (!Number.isSafeInteger(worksheetRow) || worksheetRow < 2 || worksheetRow > 501)
          M.fail(409, 'Original correction worksheet rows need source review.');
        output.push({
          worksheetRow,
          field: field(issue),
          status: row.status,
          action: row.proposedAction,
          reason: issue
        });
      }
    }
  }
  if (output.length > 5000)
    M.fail(
      422,
      'A dedicated paginated error review is required; no truncated workbook was generated.'
    );
  return output;
}
async function workbook(report) {
  const book = new ExcelJS.Workbook(),
    manifest = book.addWorksheet('Manifest'),
    sheet = book.addWorksheet('Row Issues');
  manifest.addRows([
    ['Schema', 'mwa-import-review-v1'],
    ['Job ID', report.jobId],
    ['Template', report.templateVersion],
    ['Mode', report.mode],
    ['Compared source rows', report.sourceRows],
    ['Issue rows', new Set(report.rows.map((r) => r.worksheetRow)).size],
    ['Issue count', report.rows.length],
    ['Generated at', report.generatedAt],
    ['Staging expires at', report.expiresAt],
    ['Purpose', 'Review-only diagnostics; not an import template or completed migration.'],
    [
      'Field grouping',
      'A combined or row-level group is shown when the source validator reports a multi-field/identity issue.'
    ],
    [
      'Privacy',
      'No source names, contacts, candidate IDs, private notes or payment values are included.'
    ],
    [
      'Next step',
      'Correct the original template or resolve identity/source conflicts, then upload a fresh workbook and review it again.'
    ]
  ]);
  sheet.addRow(['Worksheet row', 'Field / review group', 'Result', 'Proposed action', 'Reason']);
  for (const row of report.rows)
    sheet.addRow([
      row.worksheetRow,
      row.field,
      String(row.status || ''),
      String(row.action || ''),
      row.reason
    ]);
  for (const ws of [manifest, sheet]) {
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        if (typeof cell.value === 'string') cell.numFmt = '@';
      })
    );
  }
  manifest.columns = [{ width: 30 }, { width: 110 }];
  sheet.autoFilter = 'A1:E1';
  sheet.columns.forEach((column, index) => {
    column.width = [16, 36, 22, 24, 90][index];
  });
  return Buffer.from(await book.xlsx.writeBuffer());
}
function input(v) {
  if (
    !M.validId(v?.jobId) ||
    v.confirmed !== true ||
    typeof v.purpose !== 'string' ||
    !v.purpose.trim() ||
    v.purpose.length > 500 ||
    M.hasControl(v.purpose)
  )
    M.fail(
      400,
      'Choose your own staged job, record the review purpose and confirm the private download.'
    );
  return { jobId: v.jobId, purpose: v.purpose.trim() };
}
async function generate(
  db,
  actor,
  v,
  { enabled = process.env.MWA_MEMBERSHIP_EXPORT_ENABLED === 'true', encode = workbook } = {}
) {
  await Store.requireAccess(db, actor, grants);
  if (!enabled) M.fail(503, 'Membership exports are not enabled.');
  const value = input(v),
    current = await Stage.get(db, actor, value.jobId),
    report = {
      jobId: value.jobId,
      templateVersion: current.templateVersion,
      mode: current.mode,
      sourceRows: current.preview.sourceRows || current.preview.items.length,
      rows: rows(current.preview),
      generatedAt: new Date().toISOString(),
      expiresAt: current.expiresAt
    },
    bytes = await encode(report),
    exportId = randomUUID();
  if (!Buffer.isBuffer(bytes) || bytes.length > 2 * 1024 * 1024)
    M.fail(422, 'A dedicated larger review export is required; no workbook was delivered.');
  await db.runTransaction(async (tx) => {
    const ref = db.doc('membershipImportJobs/' + value.jobId),
      job = (await tx.get(ref)).data();
    await Store.requireAccess(
      db,
      actor,
      [...grants, ...(job?.requiresFinance ? ['membership-finance'] : [])],
      tx
    );
    if (!job || job.actorUid !== actor.uid) M.fail(404, 'Import staging job not found.');
    if (job.status !== 'staged' || job.expiresAt.toMillis() <= Date.now())
      M.fail(410, 'This staging job expired or was discarded. No workbook was delivered.');
    if (job.fileHash !== current.fileHash || job.templateVersion !== current.templateVersion)
      M.fail(409, 'The staged workbook changed. Review it again.');
    tx.create(db.doc('_communityRequests/' + exportId), {
      kind: 'import-review-export',
      jobId: value.jobId,
      actorUid: actor.uid,
      purpose: value.purpose,
      sourceRows: report.sourceRows,
      issueCount: report.rows.length,
      fileHash: current.fileHash,
      generatedAt: report.generatedAt
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.import_review_exported',
      userId: actor.uid,
      jobId: value.jobId,
      exportId,
      sourceRows: report.sourceRows,
      issueCount: report.rows.length,
      timestamp: report.generatedAt
    });
  });
  return {
    fileName: 'MWA-import-review-' + exportId + '.xlsx',
    mimeType: mime,
    base64: bytes.toString('base64'),
    schema: 'mwa-import-review-v1',
    expiresAt: current.expiresAt,
    sourceRows: report.sourceRows,
    issueCount: report.rows.length
  };
}
module.exports = { field, rows, workbook, input, generate };
