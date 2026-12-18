'use strict';
// Member profile sections for the register (B3): joining, receipts, contact history, a timeline of
// changes and officers' notes. Dates and outcomes only: no email text, no form answers.
const M = require('./community-identity'),
  Store = require('./community-store'),
  { OWNER_EMAIL } = require('./adminAccess');
const NOTE_MAX = 1000,
  LIMIT = 200,
  iso = (now) => new Date(now).toISOString(),
  day = (v) => (typeof v === 'string' ? v.slice(0, 10) : ''),
  who = (actor) => actor.token?.name || M.email(actor.token?.email) || 'Officer',
  CONTACT_ACTIONS = {
    'membership.profile_corrected': 'contact-corrected',
    'membership.email_identifier_changed': 'email-changed'
  };
/** What each recorded decision means to an officer. Unknown kinds still show, as an update. */
function change(d) {
  const t = d.admissionType;
  if (d.state === 'approved_pending_payment') return 'approved-awaiting-fee';
  if (d.state === 'approved')
    return (
      {
        'ordinary-payment-activation': 'joined',
        'ordinary-renewal-payment': 'renewed',
        'ordinary-reinstatement': 'returned',
        'annual-fee-principal-clearance': d.liftedSuspensionDecisionId
          ? 'suspension-lifted'
          : 'fee-cleared',
        'ordinary-historical-register': 'imported',
        'honorary-award': 'honorary-awarded',
        'ordinary-merged-payment': 'merged-payment'
      }[t] || 'approved'
    );
  return (
    {
      suspended: 'suspended',
      ceased: 'ceased',
      'renewal-payment-verified': 'fee-paid',
      'renewal-payment-partial': 'fee-part-paid',
      'fee-issued': 'fee-issued',
      'late-fee-waiver-approved': 'late-fee-waived'
    }[d.state] || 'updated'
  );
}
const rows = async (db, collection, field, value) =>
  value
    ? (await db.collection(collection).where(field, '==', value).limit(LIMIT).get()).docs.map(
        (d) => ({ id: d.id, ...d.data() })
      )
    : [];
const newest = (a, b) => (b.on || '').localeCompare(a.on || '');
/**
 * The extra sections. `allowed.finance` adds receipts. Everything else needs only membership
 * admin, which the caller has already checked.
 */
async function sections(db, id, member, allowed) {
  const personId = M.validId(member.personId) ? member.personId : '',
    applicationId = M.validId(member.applicationId) ? member.applicationId : '';
  const [
    decisions,
    application,
    applicantEmails,
    standingEmails,
    receipts,
    reminders,
    invitations,
    feeCalls,
    inviteCalls,
    audits,
    notes
  ] = await Promise.all([
    rows(db, '_membershipDecisions', 'membershipId', id),
    applicationId ? db.doc('membershipApplications/' + applicationId).get() : null,
    rows(db, '_membershipApplicantEmails', 'applicationId', applicationId),
    rows(db, '_membershipStandingEmails', 'membershipId', id),
    rows(db, '_membershipReceipts', 'membershipId', id),
    rows(db, '_membershipNotificationLog', 'membershipId', id),
    rows(db, '_membershipInvitationEmails', 'membershipId', id),
    rows(db, '_membershipFeeCalls', 'membershipId', id),
    rows(db, '_membershipInvitationCalls', 'membershipId', id),
    rows(db, 'auditLog', 'personId', personId),
    rows(db, '_membershipNotes', 'membershipId', id)
  ]);
  const app = application?.data(),
    admission =
      decisions.find((d) => d.admissionType === 'ordinary-ec-approval') ||
      decisions.find((d) => d.historicalAdmission) ||
      null,
    ec = admission?.ecResolution || app?.decision?.ecResolution || null;
  const joining = {
    applicationDate: day(app?.submittedAt) || null,
    referees: (admission?.referees || []).map((r) => r.name).filter(Boolean),
    ecDate: ec?.date || null,
    ecReference: ec?.reference || null,
    imported: !!admission?.historicalAdmission,
    importedJoinDate: admission?.historicalAdmission?.joinDate || null
  };
  const real = receipts.filter((r) => r.number && (!r.test || member.syntheticTestActivation));
  const emails = [
    ...applicantEmails.map((e) => ({
      kind: 'application-' + (e.kind || 'update'),
      on: day(e.sentAt || e.createdAt),
      outcome: ['pending', 'retry', 'sending'].includes(e.state) ? 'waiting' : e.state || ''
    })),
    ...standingEmails.map((e) => ({
      kind: 'standing-' + e.kind,
      on: day(e.sentAt || e.createdAt),
      outcome: ['pending', 'retry', 'sending'].includes(e.state) ? 'waiting' : e.state || ''
    })),
    ...real.flatMap((r) =>
      Object.entries(r.copies || {}).map(([copy, c]) => ({
        kind: copy === 'payer' ? 'receipt-payer' : 'receipt',
        on: day(c.at || r.createdAt),
        outcome: c.state || '',
        reference: r.number
      }))
    ),
    ...reminders.map((n) => ({ kind: 'reminder', on: day(n.sentAt), outcome: n.state || '' })),
    ...invitations.map((n) => ({
      kind: 'invitation',
      on: day(n.completedAt || n.createdAt),
      outcome: ['pending', 'retry', 'sending'].includes(n.state) ? 'waiting' : n.state || ''
    }))
  ].sort(newest);
  const calls = [
    ...feeCalls.map((c) => ({ kind: 'fee', on: c.calledOn, outcome: c.result })),
    ...inviteCalls.map((c) => ({ kind: 'invitation', on: c.calledOn, outcome: c.result }))
  ].sort(newest);
  const timeline = [
    ...decisions.map((d) => ({
      kind: change(d),
      on: d.effectiveDate || d.historicalAdmission?.joinDate || day(d.createdAt)
    })),
    ...audits
      .filter((a) => CONTACT_ACTIONS[a.action])
      .map((a) => ({
        kind: CONTACT_ACTIONS[a.action],
        on: day(a.timestamp),
        fields: Array.isArray(a.fields) ? a.fields.filter((f) => typeof f === 'string') : []
      }))
  ].sort(newest);
  return {
    joining,
    receipts: allowed.finance
      ? real
          .map((r) => ({
            receiptId: r.id,
            number: r.number,
            paidOn: r.paidOn || null,
            amountCents: r.amountCents,
            kind: r.kind || '',
            valid: !r.voidedAt,
            test: !!r.test
          }))
          .sort((a, b) => (b.paidOn || '').localeCompare(a.paidOn || ''))
      : null,
    emails,
    calls,
    timeline,
    notes: notes
      .map((n) => ({ noteId: n.id, text: n.text, byName: n.byName, at: n.at }))
      .sort((a, b) => b.at.localeCompare(a.at))
  };
}
/** Officers add short factual notes. Notes cannot be edited or deleted. */
async function addNote(db, actor, input, { now = Date.now() } = {}) {
  if (M.email(actor.token?.email) === OWNER_EMAIL)
    M.fail(403, 'The Super Admin can read notes but not write them.');
  const id = input?.membershipId,
    text = typeof input?.text === 'string' ? input.text.trim() : '';
  if (!M.validId(id) || !M.validId(input.requestId)) M.fail(400, 'Choose a member.');
  if (!text || text.length > NOTE_MAX || M.hasControl(text.replace(/\n/g, ' ')))
    M.fail(400, `Write a note of up to ${NOTE_MAX} characters.`);
  const ref = db.doc('_membershipNotes/' + M.hash([actor.uid, input.requestId]));
  return db.runTransaction(async (tx) => {
    await Store.requireAccess(db, actor, ['membership-admin'], tx);
    const [old, member] = await Promise.all([tx.get(ref), tx.get(db.doc('memberships/' + id))]);
    if (old.exists) {
      if (old.data().membershipId !== id || old.data().text !== text)
        M.fail(409, 'This note was already saved differently. Reload the member.');
      return { noteId: ref.id, replayed: true };
    }
    if (!member.exists) M.fail(404, 'This membership was not found. Reload the register.');
    tx.create(ref, {
      membershipId: id,
      personId: member.data().personId || null,
      text,
      by: actor.uid,
      byName: who(actor),
      at: iso(now)
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.note_added',
      userId: actor.uid,
      membershipId: id,
      noteId: ref.id,
      timestamp: iso(now)
    });
    return { noteId: ref.id, replayed: false };
  });
}
/** The member's copy of one of their receipts, for an officer with finance access. */
async function receiptPdf(db, actor, input, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, ['membership-admin', 'membership-finance']);
  const id = input?.membershipId,
    receiptId = input?.receiptId;
  if (!M.validId(id) || !M.validId(receiptId)) M.fail(400, 'Choose a receipt.');
  const r = (await db.doc('_membershipReceipts/' + receiptId).get()).data();
  if (
    !r?.number ||
    (r.membershipId !== id &&
      (await require('./community-membership-merge').resolve(db, r.membershipId)) !== id)
  )
    M.fail(404, 'This receipt is not available for this member.');
  const result = await require('./membership-receipts').pdf(db, receiptId, 'member');
  await Store.requireAccess(db, actor, ['membership-admin', 'membership-finance']);
  await db.collection('auditLog').add({
    module: 'membership',
    action: 'membership.receipt_pdf_downloaded',
    userId: actor.uid,
    membershipId: id,
    receiptId,
    copy: 'member',
    timestamp: iso(now)
  });
  return result;
}
module.exports = { sections, addNote, receiptPdf, change, NOTE_MAX };
