'use strict';
// Saving an unfinished application, withdrawing one and applying again (#256, D19).
const { Timestamp } = require('firebase-admin/firestore'),
  M = require('./community-identity'),
  Meeting = require('./membership-meeting');
const DAY = 86400000,
  DRAFT_DAYS = 90,
  WITHDRAWN_YEARS = 2,
  WITHDRAWALS_PER_YEAR = 2,
  // Before the Executive Committee decides.
  OPEN = [
    'referral_assistance_required',
    'pending_referral_verification',
    'referral_correction_required',
    'ready_for_approval',
    'pending_approval',
    'in_person_review_required'
  ],
  FIELDS = {
    street: 160,
    suburb: 100,
    postcode: 4,
    homePhone: 20,
    alternateEmail: 254,
    age: 3,
    nswResidentSince: 10,
    lapseReason: 600,
    previousFromYear: 4,
    previousToYear: 4,
    expulsionReason: 600,
    signedName: 200
  },
  draftRef = (db, personId) => db.doc('_membershipApplicationDrafts/' + personId),
  historyRef = (db, personId) => db.doc('_membershipApplicantHistory/' + personId),
  indexRef = (db, personId) => db.doc('_membershipApplicantIndex/' + personId),
  iso = (now) => new Date(now).toISOString();
function oneYearAfter(date) {
  const [y, m, d] = date.split('-').map(Number),
    next = new Date(Date.UTC(y + 1, m - 1, d));
  // 29 February moves to 1 March.
  return next.toISOString().slice(0, 10);
}
/** Whether a person whose last application ended may apply again, and from when. */
function reapply(index, history, now = Date.now()) {
  if (!index) return { allowed: true };
  if (index.state === 'withdrawn') {
    const recent = (history?.withdrawals || []).filter((at) => now - Date.parse(at) < 365 * DAY);
    return recent.length <= WITHDRAWALS_PER_YEAR
      ? { allowed: true }
      : { allowed: false, reason: 'withdrawal-limit' };
  }
  if (index.state === 'rejected') {
    const decided = index.decidedOn || String(index.updatedAt || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(decided)) return { allowed: false, reason: 'review' };
    const from = oneYearAfter(decided);
    return Meeting.sydneyToday(now) >= from
      ? { allowed: true }
      : { allowed: false, reason: 'after-refusal', from };
  }
  return { allowed: false, reason: 'open' };
}
function clean(value, max) {
  if (value == null) return '';
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string' || text.length > max || M.hasControl(text, max > 200))
    M.fail(400, 'Something in the form could not be saved. Check it and try again.');
  return text;
}
/** A draft keeps whatever has been typed so far; nothing in it is checked as an application. */
function draftOf(input) {
  const pathway = ['two_known', 'one_known', 'assistance_needed'].includes(input?.pathway)
      ? input.pathway
      : 'assistance_needed',
    fields = Object.fromEntries(
      Object.entries(FIELDS).map(([key, max]) => [key, clean(input?.fields?.[key], max)])
    ),
    flag = (value) => (typeof value === 'boolean' ? value : null),
    organisations = input?.organisations ?? [],
    referees = input?.referees ?? [],
    declarations = input?.declarations ?? [];
  if (!Array.isArray(organisations) || organisations.length > 3)
    M.fail(400, 'Save up to three other organisations.');
  if (!Array.isArray(referees) || referees.length > 2) M.fail(400, 'Save up to two referees.');
  if (!Array.isArray(declarations) || declarations.length > 10)
    M.fail(400, 'Check the declarations.');
  return {
    pathway,
    fields,
    previousMember: flag(input.previousMember),
    expelled: flag(input.expelled),
    organisations: organisations.map((row) => ({
      name: clean(row?.name, 160),
      membershipNumber: clean(row?.membershipNumber, 80),
      joined: clean(row?.joined, 40),
      period: clean(row?.period, 80)
    })),
    // The label is what the person saw when choosing; the server checks the member on applying.
    referees: referees.map((row) =>
      M.validId(row?.membershipId)
        ? { membershipId: row.membershipId, label: clean(row.label, 160) }
        : M.fail(400, 'Choose your referees again.')
    ),
    declarations: require('./membership-application-form').DECLARATIONS.filter((key) =>
      declarations.includes(key)
    )
  };
}
async function owner(db, who) {
  const self = await require('./membership-application').account(db, who);
  if (!M.validId(self.personId)) M.fail(409, 'Your community profile needs review.');
  return self;
}
async function saveDraft(db, who, input, { now = Date.now() } = {}) {
  const self = await owner(db, who),
    draft = draftOf(input);
  return db.runTransaction(async (tx) => {
    const [index, history] = await Promise.all([
      tx.get(indexRef(db, self.personId)),
      tx.get(historyRef(db, self.personId))
    ]);
    if (index.exists && !reapply(index.data(), history.data(), now).allowed)
      M.fail(409, 'You cannot start a new application at the moment.');
    const expiresAt = Timestamp.fromMillis(now + DRAFT_DAYS * DAY);
    tx.set(draftRef(db, self.personId), {
      ...draft,
      uid: who.uid,
      savedAt: iso(now),
      expiresAt
    });
    return { savedAt: iso(now), expiresOn: Meeting.sydneyToday(expiresAt.toMillis()) };
  });
}
async function getDraft(db, who, { now = Date.now() } = {}) {
  const self = await owner(db, who),
    value = (await draftRef(db, self.personId).get()).data();
  if (!value || value.uid !== who.uid || value.expiresAt.toMillis() <= now) return { draft: null };
  const { uid, expiresAt, ...draft } = value;
  return { draft: { ...draft, expiresOn: Meeting.sydneyToday(expiresAt.toMillis()) } };
}
async function withdraw(db, who, input, { now = Date.now() } = {}) {
  const self = await owner(db, who),
    applicationId = M.validId(input?.applicationId)
      ? input.applicationId
      : M.fail(400, 'Choose your application.'),
    reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length > 500 || M.hasControl(reason, true))
    M.fail(400, 'Keep the reason to 500 characters of plain text.');
  return db.runTransaction(async (tx) => {
    const appRef = db.doc('membershipApplications/' + applicationId),
      [app, index, history] = await Promise.all([
        tx.get(appRef),
        tx.get(indexRef(db, self.personId)),
        tx.get(historyRef(db, self.personId))
      ]),
      a = app.data();
    if (
      !a ||
      a.applicantPersonId !== self.personId ||
      index.data()?.applicationId !== applicationId
    )
      M.fail(404, 'Application not found.');
    if (a.state === 'withdrawn') return { applicationId, state: 'withdrawn', replayed: true };
    if (!OPEN.includes(a.state))
      M.fail(409, 'This application has already been decided, so it can no longer be withdrawn.');
    const at = iso(now),
      revision = a.revision + 1;
    tx.update(appRef, {
      state: 'withdrawn',
      withdrawal: { at, reason, byUid: who.uid },
      withdrawnAt: at,
      revision,
      updatedAt: at
    });
    tx.create(appRef.collection('history').doc(), {
      action: 'applicant-withdrew',
      previousState: a.state,
      actorUid: who.uid,
      createdAt: at,
      revision
    });
    tx.set(indexRef(db, self.personId), { applicationId, state: 'withdrawn', updatedAt: at });
    tx.set(
      historyRef(db, self.personId),
      {
        withdrawals: [
          ...(history.data()?.withdrawals || []).filter((w) => now - Date.parse(w) < 365 * DAY),
          at
        ]
      },
      { merge: true }
    );
    tx.create(db.collection('auditLog').doc(), {
      module: 'membership',
      action: 'membership.application_withdrawn',
      applicationId,
      personId: self.personId,
      userId: who.uid,
      timestamp: at
    });
    require('./membership-applicant-emails').queue(db, tx, {
      applicationId,
      kind: 'withdrawn',
      step: revision,
      now
    });
    return { applicationId, state: 'withdrawn', replayed: false };
  });
}
/** Inside the application transaction, before any write: may this person apply now? */
async function beforeSubmit(db, tx, personId, current, now) {
  const history = await tx.get(historyRef(db, personId)),
    rule = reapply(current, history.data(), now);
  if (!rule.allowed)
    M.fail(
      409,
      rule.reason === 'after-refusal'
        ? `You can apply again from ${rule.from}. Please contact the Membership Secretary if you would like to talk about it.`
        : 'Please contact the Membership Secretary about applying again.'
    );
  const earlier = [
    ...(history.data()?.earlier || []),
    { applicationId: current.applicationId, state: current.state, at: current.updatedAt || null }
  ].slice(-10);
  return {
    earlier,
    write: (tx) => tx.set(historyRef(db, personId), { earlier }, { merge: true })
  };
}
/** Deletes withdrawn applications after two years (D19). Drafts expire through their TTL field. */
async function cleanup(db, { now = Date.now() } = {}) {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - WITHDRAWN_YEARS);
  const rows = await db
    .collection('membershipApplications')
    .where('withdrawnAt', '<=', cutoff.toISOString())
    .orderBy('withdrawnAt')
    .limit(25)
    .get();
  let deleted = 0;
  for (const doc of rows.docs) {
    const a = doc.data();
    // An application that was withdrawn and later reopened is not deleted.
    if (a.state !== 'withdrawn') continue;
    const emails = await db
      .collection('_membershipApplicantEmails')
      .where('applicationId', '==', doc.id)
      .get();
    for (const e of emails.docs) await e.ref.delete();
    await db.runTransaction(async (tx) => {
      const index = await tx.get(indexRef(db, a.applicantPersonId));
      if (index.data()?.applicationId === doc.id) {
        tx.delete(index.ref);
        tx.delete(historyRef(db, a.applicantPersonId));
      }
    });
    await db.recursiveDelete(doc.ref);
    await db.collection('auditLog').add({
      module: 'membership',
      action: 'membership.withdrawn_application_deleted',
      applicationId: doc.id,
      timestamp: iso(now)
    });
    deleted++;
  }
  return { deleted, more: rows.size === 25 };
}
module.exports = {
  OPEN,
  reapply,
  oneYearAfter,
  draftOf,
  saveDraft,
  getDraft,
  withdraw,
  beforeSubmit,
  cleanup,
  draftRef
};
