'use strict';
const { createHash, randomUUID } = require('node:crypto');
const { OWNER_EMAIL } = require('./adminAccess');
const iso = () => new Date().toISOString();
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
const id = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value))
    fail(400, 'Choose a valid competition.');
  return value;
};
const hash = (value) => createHash('sha256').update(value).digest('hex');
const defaultSettings = () => ({
  enabled: false,
  entryConfirmation: false,
  eligibilityDecision: false,
  certificateAvailable: false,
  deliverableReview: false,
  revision: 0
});
const settingsRef = (db, competitionId) =>
  db.doc('competitionNotificationSettings/' + id(competitionId));
const outboxRef = (db, key) => db.doc('competitionNotificationOutbox/' + hash(key));
async function settings(db, actor, competitionId, canManage) {
  const competition = await db.doc('competitions/' + id(competitionId)).get();
  if (!competition.exists || !canManage(actor, competition.data()))
    fail(404, 'Competition not found.');
  return { ...defaultSettings(), ...(await settingsRef(db, competitionId).get()).data() };
}
async function saveSettings(db, actor, competitionId, input, canManage) {
  if (actor.email !== OWNER_EMAIL)
    fail(403, 'Only the MWA Super Admin can change competition email delivery.');
  if (
    !Number.isSafeInteger(input?.revision) ||
    input.revision < 0 ||
    [
      'enabled',
      'entryConfirmation',
      'eligibilityDecision',
      'certificateAvailable',
      'deliverableReview'
    ].some((key) => typeof input[key] !== 'boolean')
  )
    fail(400, 'Choose valid notification settings and current revision.');
  return db.runTransaction(async (tx) => {
    const competition = await tx.get(db.doc('competitions/' + id(competitionId))),
      ref = settingsRef(db, competitionId),
      prior = await tx.get(ref);
    if (!competition.exists || !canManage(actor, competition.data()))
      fail(404, 'Competition not found.');
    const before = { ...defaultSettings(), ...prior.data() };
    if (before.revision !== input.revision)
      fail(409, 'Notification settings changed. Refresh before saving.');
    const value = {
      enabled: input.enabled,
      entryConfirmation: input.entryConfirmation,
      eligibilityDecision: input.eligibilityDecision,
      certificateAvailable: input.certificateAvailable,
      deliverableReview: input.deliverableReview,
      revision: before.revision + 1,
      enabledAt: input.enabled
        ? before.enabled && before.enabledAt
          ? before.enabledAt
          : iso()
        : null,
      updatedAt: iso(),
      updatedBy: actor.uid
    };
    tx.set(ref, value);
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-notifications',
      entityId: competitionId,
      action: 'competition.notifications_configured',
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: value.updatedAt,
      enabled: value.enabled,
      revision: value.revision
    });
    return value;
  });
}
function sourceJob(kind, formId, responseId, row) {
  if (
    !row?.competitionId ||
    !row?.contactVerification ||
    row.contactVerification.method !== 'email' ||
    !row.contactVerification.contact
  )
    return null;
  const revision = kind === 'eligibilityDecision' ? row.eligibilityReview?.revision || 0 : 0;
  if (
    kind === 'eligibilityDecision' &&
    (!revision ||
      !['eligible', 'ineligible', 'needs-information'].includes(row.eligibilityReview?.status))
  )
    return null;
  return {
    kind,
    competitionId: row.competitionId,
    formId,
    responseId,
    revision,
    sourceUpdatedAt:
      kind === 'eligibilityDecision' ? row.eligibilityReview.decidedAt : row.createdAt
  };
}
async function queueEntry(db, formId, responseId, before, after) {
  if (!after?.competitionId) return;
  const kind = !before
    ? 'entryConfirmation'
    : before.eligibilityReview?.revision !== after.eligibilityReview?.revision
      ? 'eligibilityDecision'
      : null;
  if (!kind) return;
  const job = sourceJob(kind, formId, responseId, after);
  if (!job) return;
  await queue(db, job);
}
async function queueCertificate(db, competitionId, entryId, kind, before, after) {
  if (
    !after ||
    after.status !== 'valid' ||
    before?.reference === after.reference ||
    after.competitionId !== competitionId ||
    after.entryId !== entryId ||
    after.kind !== kind
  )
    return;
  await queue(db, {
    kind: 'certificateAvailable',
    competitionId,
    formId: after.formId,
    responseId: entryId,
    certificateKind: kind,
    reference: after.reference,
    sourceUpdatedAt: after.issuedAt
  });
}
async function queueDeliverable(db, competitionId, entryId, deliverableId, before, after) {
  if (
    !after ||
    after.competitionId !== competitionId ||
    after.entryId !== entryId ||
    after.deliverableId !== deliverableId ||
    !['approved', 'revision-requested'].includes(after.status) ||
    (before?.status === after.status && before?.version === after.version) ||
    !after.reviewedAt
  )
    return { suppressed: true };
  const config = { ...defaultSettings(), ...(await settingsRef(db, competitionId).get()).data() };
  if (!config.enabled || !config.deliverableReview) return { suppressed: true };
  const packet = (
    await db.doc(`competitionJudgingPackets/${competitionId}/entries/${entryId}`).get()
  ).data();
  if (!packet?.formId) return { suppressed: true };
  return queue(db, {
    kind: 'deliverableReview',
    competitionId,
    formId: packet.formId,
    responseId: entryId,
    deliverableId,
    version: after.version,
    decision: after.status,
    reference: `${deliverableId}:${after.version}:${after.status}`,
    sourceUpdatedAt: after.reviewedAt
  });
}
async function queue(db, job) {
  const config = {
    ...defaultSettings(),
    ...(await settingsRef(db, job.competitionId).get()).data()
  };
  if (
    !config.enabled ||
    !config[job.kind] ||
    !config.enabledAt ||
    Date.parse(job.sourceUpdatedAt) < Date.parse(config.enabledAt)
  )
    return { suppressed: true };
  const key = [
    job.kind,
    job.competitionId,
    job.formId,
    job.responseId,
    job.revision || '',
    job.reference || ''
  ].join(':');
  await outboxRef(db, key)
    .create({
      ...job,
      state: 'pending',
      attempts: 0,
      nextAttempt: Date.now(),
      leaseUntil: 0,
      createdAt: iso()
    })
    .catch((error) => {
      if (error.code !== 6 && error.code !== 'already-exists') throw error;
    });
  return { queued: true };
}
async function prepare(db, job) {
  const config = {
    ...defaultSettings(),
    ...(await settingsRef(db, job.competitionId).get()).data()
  };
  if (
    !config.enabled ||
    !config[job.kind] ||
    !config.enabledAt ||
    Date.parse(job.sourceUpdatedAt) < Date.parse(config.enabledAt)
  )
    return null;
  const competition = (await db.doc('competitions/' + job.competitionId).get()).data();
  const form = (await db.doc('registrationForms/' + job.formId).get()).data();
  const entry = (
    await db.doc('registrationForms/' + job.formId + '/responses/' + job.responseId).get()
  ).data();
  if (
    !competition ||
    !form ||
    form.competitionId !== job.competitionId ||
    !entry ||
    entry.competitionId !== job.competitionId ||
    entry.contactVerification?.method !== 'email' ||
    !entry.contactVerification?.contact
  )
    return null;
  const to = entry.contactVerification.contact,
    name = competition.config?.name || 'MWA competition',
    url = 'https://refreshed.muhammadiwelfare.org.au/competitions/' + competition.slug;
  if (job.kind === 'entryConfirmation')
    return {
      to,
      subject: 'MWA Competition Entry Confirmation',
      body: `Your ${entry.competitionPhase || 'competition'} entry for ${name} was received.\n\nReference: ${entry.reference}\n\nView your entry: ${url}\n\nMWA`
    };
  if (job.kind === 'eligibilityDecision') {
    const review = entry.eligibilityReview;
    if (
      review?.revision !== job.revision ||
      !['eligible', 'ineligible', 'needs-information'].includes(review.status)
    )
      return null;
    return {
      to,
      subject: 'MWA Competition Eligibility Update',
      body: `Your entry for ${name} is ${review.status.replaceAll('-', ' ')}.\n\nReference: ${entry.reference}\n${review.reason ? 'Review note: ' + review.reason + '\n' : ''}\nView your entry: ${url}\n\nMWA`
    };
  }
  if (job.kind === 'deliverableReview') {
    const file = (
      await db
        .doc(
          `competitionDeliverables/${job.competitionId}/entries/${job.responseId}/items/${job.deliverableId}`
        )
        .get()
    ).data();
    if (
      !file ||
      file.version !== job.version ||
      file.status !== job.decision ||
      file.reviewedAt !== job.sourceUpdatedAt
    )
      return null;
    const task = competition.config?.deliverables?.find((item) => item.id === job.deliverableId);
    if (!task) return null;
    const state = job.decision === 'approved' ? 'approved' : 'needs a revision';
    return {
      to,
      subject: 'MWA Competition Winner File Review',
      body: `Your winner file ${task.name} for ${name} ${state}.\n\nReference: ${entry.reference}\n${file.reviewNote ? 'Review note: ' + file.reviewNote + '\n' : ''}View your winner files: ${url}\n\nMWA`
    };
  }
  if (job.kind === 'certificateAvailable') {
    const cert = (
      await db
        .doc(
          `competitionCertificates/${job.competitionId}/entries/${job.responseId}/items/${job.certificateKind}`
        )
        .get()
    ).data();
    if (
      !cert ||
      cert.status !== 'valid' ||
      cert.reference !== job.reference ||
      cert.formId !== job.formId
    )
      return null;
    return {
      to,
      subject: 'MWA Competition Certificate Available',
      body: `Your ${job.certificateKind} certificate for ${name} is available.\n\nSign in with your verified entry email to download it: ${url}\n\nMWA`
    };
  }
  return null;
}
async function deliverJob(db, ref, send, time = Date.now()) {
  const lease = randomUUID();
  let job;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref),
      row = snap.data();
    if (
      !row ||
      !['pending', 'retry', 'sending'].includes(row.state) ||
      row.nextAttempt > time ||
      row.leaseUntil > time
    )
      return;
    job = row;
    tx.update(ref, {
      state: 'sending',
      lease,
      leaseUntil: time + 240000,
      nextAttempt: time + 240000,
      attempts: (row.attempts || 0) + 1
    });
  });
  if (!job) return { ignored: true };
  try {
    const notice = await prepare(db, job);
    if (!notice) {
      await db.runTransaction(async (tx) => {
        const row = await tx.get(ref);
        if (row.data()?.lease === lease)
          tx.update(ref, { state: 'suppressed', leaseUntil: 0, completedAt: iso() });
      });
      return { suppressed: true };
    }
    const result = await send(db, { ...notice, key: 'competition:' + ref.id });
    await db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (row.data()?.lease === lease) {
        tx.update(ref, {
          state: 'sent',
          leaseUntil: 0,
          completedAt: iso(),
          gmailId: result.gmailId
        });
        tx.create(db.collection('auditLog').doc(), {
          module: 'competitions',
          entityType: 'competition-notification',
          entityId: ref.id,
          competitionId: job.competitionId,
          action: 'competition.notification_sent',
          timestamp: iso(),
          kind: job.kind
        });
      }
    });
    return { sent: true };
  } catch (error) {
    await db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      if (row.data()?.lease === lease)
        tx.update(ref, {
          state:
            error.deliveryUncertain || (row.data()?.attempts || 0) >= 4 ? 'attention' : 'retry',
          leaseUntil: 0,
          nextAttempt: time + Math.min(3600000, 2 ** (row.data()?.attempts || 1) * 60000),
          lastError: error.deliveryUncertain
            ? 'Gmail outcome uncertain; reconcile before retry.'
            : 'Delivery delayed; check the connected mailbox.'
        });
    });
    return { delayed: true };
  }
}
async function run(db, send = require('./enquiries-gmail').sendServiceNotice) {
  const jobs = await db
    .collection('competitionNotificationOutbox')
    .where('state', 'in', ['pending', 'retry', 'sending'])
    .where('nextAttempt', '<=', Date.now())
    .orderBy('nextAttempt')
    .limit(10)
    .get();
  for (const job of jobs.docs) await deliverJob(db, job.ref, send);
  return { processed: jobs.size };
}
module.exports = {
  settings,
  saveSettings,
  queueEntry,
  queueCertificate,
  queueDeliverable,
  queue,
  prepare,
  deliverJob,
  run,
  defaultSettings
};
