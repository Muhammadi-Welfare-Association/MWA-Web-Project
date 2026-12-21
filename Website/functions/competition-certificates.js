'use strict';
const { randomBytes, createHash, createHmac } = require('node:crypto');
const Identity = require('./competition-identity');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const valid = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const entryValid = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const kinds = new Set(['appreciation', 'participation', 'achievement', 'winner']);
const activeStages = new Set(['results-published', 'award-distribution', 'completed', 'archived']);
const itemPath = (id, entryId, kind) =>
  `competitionCertificates/${id}/entries/${entryId}/items/${kind}`;
const referencePath = (reference) => 'competitionCertificateReferences/' + reference;
const normalizedName = (value) =>
  String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ');
const nameDigest = (reference, name) =>
  createHash('sha256')
    .update(reference + '\0' + normalizedName(name).toLocaleLowerCase('en-AU'))
    .digest('hex');
function contact(identity) {
  if (identity?.email_verified === true && identity.email)
    return { method: 'email', value: Identity.email(identity.email) };
  if (identity?.firebase?.sign_in_provider === 'phone' && identity.phone_number)
    return { method: 'mobile', value: Identity.phone(identity.phone_number) };
  fail(403, 'Sign in with the verified contact for this entry.');
}
async function entryFor(db, competitionId, formId, entryId) {
  if (!valid(competitionId) || !valid(formId) || !entryValid(entryId))
    fail(400, 'Choose a competition entry.');
  const [competition, form, entry] = await Promise.all([
    db.doc('competitions/' + competitionId).get(),
    db.doc('registrationForms/' + formId).get(),
    db.doc('registrationForms/' + formId + '/responses/' + entryId).get()
  ]);
  if (
    !competition.exists ||
    !form.exists ||
    form.data().competitionId !== competitionId ||
    !entry.exists ||
    entry.data().competitionId !== competitionId
  )
    fail(404, 'Competition entry not found.');
  return { competition, form, entry };
}
function publicRecord(record) {
  return {
    reference: record.reference,
    competitionName: record.competitionName,
    kind: record.kind,
    issuedAt: record.issuedAt,
    status: record.status
  };
}
async function listFor(db, competitionId, formId, entryId) {
  const snap = await db
    .doc('competitionCertificates/' + competitionId + '/entries/' + entryId)
    .collection('items')
    .limit(21)
    .get();
  if (snap.size > 20) fail(409, 'Too many certificates for one entry.');
  return {
    items: snap.docs
      .filter((doc) => doc.data().formId === formId)
      .map((doc) => ({
        ...publicRecord(doc.data()),
        recipientName: doc.data().recipientName,
        certificateTemplate: doc.data().certificateTemplate || {}
      }))
  };
}
async function list(db, actor, competitionId, formId, entryId, canManage) {
  const { competition, entry } = await entryFor(db, competitionId, formId, entryId);
  if (!canManage(actor, competition.data()))
    fail(403, 'Competition Management access is required.');
  return listFor(db, competitionId, formId, entryId);
}
async function mine(db, identity, competitionId, formId, entryId) {
  const { entry } = await entryFor(db, competitionId, formId, entryId);
  const verified = contact(identity),
    recorded = entry.data().contactVerification;
  if (recorded?.method !== verified.method || recorded?.contact !== verified.value)
    fail(404, 'Competition entry not found.');
  return listFor(db, competitionId, formId, entryId);
}
async function issue(
  db,
  actor,
  { competitionId, formId, entryId, kind, recipientName },
  canManage
) {
  if (!kinds.has(kind) || !valid(competitionId) || !valid(formId) || !entryValid(entryId))
    fail(400, 'Choose a certificate type and entry.');
  const name = normalizedName(recipientName);
  // eslint-disable-next-line no-control-regex -- Reject control bytes in certificate recipient names.
  if (name.length < 2 || name.length > 160 || /[\x00-\x1f\x7f<>]/.test(name))
    fail(400, 'Enter the recipient name as it should appear on the certificate.');
  const reference = 'MWA-C-' + randomBytes(12).toString('hex').toUpperCase();
  return db.runTransaction(async (tx) => {
    const competitionRef = db.doc('competitions/' + competitionId),
      formRef = db.doc('registrationForms/' + formId),
      entryRef = db.doc('registrationForms/' + formId + '/responses/' + entryId),
      certificateRef = db.doc(itemPath(competitionId, entryId, kind)),
      resultRef = db.doc('competitionResults/' + competitionId);
    const [competition, form, entry, previous, result] = await Promise.all([
      tx.get(competitionRef),
      tx.get(formRef),
      tx.get(entryRef),
      tx.get(certificateRef),
      tx.get(resultRef)
    ]);
    if (
      !competition.exists ||
      !canManage(actor, competition.data()) ||
      !form.exists ||
      form.data().competitionId !== competitionId ||
      !entry.exists ||
      entry.data().competitionId !== competitionId
    )
      fail(404, 'Competition entry not found.');
    if (
      !activeStages.has(competition.data().status) ||
      entry.data().eligibilityReview?.status !== 'eligible'
    )
      fail(409, 'Only an eligible entry in a results stage can receive a certificate.');
    if (
      ['winner', 'achievement'].includes(kind) &&
      (!result.exists ||
        !result.data().approvedAt ||
        !(result.data().selectedWinnerEntryIds || [result.data().selectedWinnerEntryId]).includes(
          entryId
        ))
    )
      fail(409, 'This entry is not an approved winner.');
    if (previous.exists && previous.data().status === 'valid')
      fail(409, 'This certificate already exists. Revoke it before reissuing.');
    const issuedAt = new Date().toISOString(),
      record = {
        reference,
        competitionId,
        formId,
        entryId,
        kind,
        recipientName: name,
        competitionName: competition.data().config.name,
        certificateTemplate: { ...(competition.data().config.certificateTemplate || {}) },
        issuedAt,
        status: 'valid',
        issuedBy: actor.uid
      };
    tx.set(certificateRef, record);
    tx.create(db.doc(referencePath(reference)), {
      ...publicRecord(record),
      recipientNameDigest: nameDigest(reference, name)
    });
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-certificate',
      entityId: reference,
      competitionId,
      entryId,
      action: 'competition.certificate_issued',
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: issuedAt,
      kind
    });
    return { certificate: record };
  });
}
async function revoke(db, actor, { competitionId, entryId, kind, reason }, canManage) {
  if (
    !valid(competitionId) ||
    !entryValid(entryId) ||
    !kinds.has(kind) ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 1000
  )
    fail(400, 'Choose a certificate and explain the revocation.');
  return db.runTransaction(async (tx) => {
    const competition = await tx.get(db.doc('competitions/' + competitionId)),
      ref = db.doc(itemPath(competitionId, entryId, kind)),
      current = await tx.get(ref);
    if (!competition.exists || !canManage(actor, competition.data()))
      fail(403, 'Competition Management access is required.');
    if (!current.exists || current.data().status !== 'valid')
      fail(409, 'This certificate is not active.');
    const publicRef = db.doc(referencePath(current.data().reference)),
      pointer = await tx.get(publicRef);
    if (!pointer.exists || pointer.data().status !== 'valid')
      fail(409, 'Certificate verification changed. Refresh and retry.');
    const stamp = new Date().toISOString(),
      update = {
        status: 'revoked',
        revokedAt: stamp,
        revokedBy: actor.uid,
        revocationReason: reason.trim()
      };
    tx.update(ref, update);
    tx.update(publicRef, { status: 'revoked' });
    tx.create(db.collection('auditLog').doc(), {
      module: 'competitions',
      entityType: 'competition-certificate',
      entityId: current.data().reference,
      competitionId,
      entryId,
      action: 'competition.certificate_revoked',
      userId: actor.uid,
      userEmail: actor.email,
      timestamp: stamp,
      reason: reason.trim()
    });
    return { certificate: { ...current.data(), ...update } };
  });
}
async function verify(db, reference, name = '') {
  if (typeof reference !== 'string' || !/^MWA-C-[A-F0-9]{24}$/.test(reference))
    fail(400, 'Enter a valid certificate reference.');
  const snap = await db.doc(referencePath(reference)).get();
  if (!snap.exists) fail(404, 'Certificate not found.');
  const record = snap.data();
  return {
    ...publicRecord(record),
    ...(name ? { nameMatches: nameDigest(reference, name) === record.recipientNameDigest } : {})
  };
}
async function verifyName(db, reference, name, ip, secret) {
  if (
    typeof name !== 'string' ||
    normalizedName(name).length < 2 ||
    normalizedName(name).length > 160 ||
    typeof secret !== 'string' ||
    secret.length < 32
  )
    fail(400, 'Enter the recipient name for verification.');
  if (typeof reference !== 'string' || !/^MWA-C-[A-F0-9]{24}$/.test(reference))
    fail(400, 'Enter a valid certificate reference.');
  const key = createHmac('sha256', secret)
      .update(
        reference + '\0' + String(ip || 'unknown') + '\0' + new Date().toISOString().slice(0, 10)
      )
      .digest('hex'),
    ref = db.doc('competitionCertificateChecks/' + key);
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref),
      count = (current.data()?.count || 0) + 1;
    if (count > 10) fail(429, 'Too many verification attempts. Try again tomorrow.');
    tx.set(ref, { count, expiresAt: new Date(Date.now() + 3 * 86400000).toISOString() });
  });
  return verify(db, reference, name);
}
module.exports = { issue, revoke, list, mine, verify, verifyName, nameDigest };
