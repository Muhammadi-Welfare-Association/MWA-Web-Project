'use strict';
const { randomUUID } = require('node:crypto');
const M = require('./community-identity'),
  Store = require('./community-store'),
  Staging = require('./import-staging'),
  Model = require('./import-historical-model'),
  Schema = require('./membership-import-schema.json'),
  E = require('./membership-payment-evidence');
const grants = ['membership-community', 'membership-admin'],
  id = (v) => (M.validId(v) ? v : M.fail(400, 'Choose a valid import reference.')),
  hash = E.hash;
const stamp = (now) => new Date(now).toISOString();
function audit(db, tx, actor, action, details, now) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action,
    userId: actor.uid,
    timestamp: stamp(now),
    ...details
  });
}
function sourceKey(reference) {
  return hash(['mwa-historical-membership-register', reference]);
}
async function load(db, actor, input, tx, snapshot, now) {
  const jobId = id(input.jobId),
    staged = await Staging.readRows(db, actor, jobId, { tx, now });
  if (staged.job.templateVersion !== Schema.version)
    M.fail(
      409,
      'Use the historical-v2 template for confirmed imports. Identity-v1 remains preview-only.'
    );
  const reference = M.text(input.migrationReference, 'migration reference', 160),
    matches = staged.rows.filter((r) => r.migrationReference?.trim() === reference);
  if (matches.length !== 1)
    M.fail(409, 'Choose one unique stable migration reference, not a worksheet row number.');
  const raw = matches[0],
    row = Model.row(raw);
  if (Model.repeated(staged.rows, row))
    M.fail(409, 'Resolve repeated membership/migration identifiers before importing.');
  const key = sourceKey(reference),
    sourceHash = hash(row),
    previous = (await tx.get(db.doc('_membershipImportKeys/' + key))).data();
  if (previous) {
    if (previous.sourceHash !== sourceHash)
      M.fail(
        409,
        'This migration reference already has different source data. Reconcile its history before updating.'
      );
    return {
      alreadyImported: true,
      result: previous.result,
      requiresFinance: !!staged.job.requiresFinance
    };
  }
  const state = (await tx.get(db.doc('_communityState/identity'))).data();
  if ((state?.generation || 0) !== snapshot.generation)
    M.fail(409, 'Community identities changed. Preview the row again.');
  const result = M.preview(staged.rows, snapshot.people, snapshot.memberships),
    item = result.items[staged.rows.indexOf(raw)];
  if (item.status === 'invalid') M.fail(400, item.issues.join(' '));
  if (
    item.issues.some((i) => /Unknown person|unavailable person|Duplicate membership number/.test(i))
  )
    M.fail(409, 'Resolve the conflicting stable identity before importing.');
  let selected = input.personId || '';
  if (selected) id(selected);
  if (!selected && item.status === 'proposed-match') selected = item.candidates[0].personId;
  if (input.automaticOnly === true && !['no-match', 'proposed-match'].includes(item.status))
    M.fail(409, 'This row now needs individual assisted review.');
  if (item.status === 'review-required' && !selected)
    M.fail(
      409,
      'Choose and independently review an existing candidate. Ambiguous identities cannot create new people.'
    );
  if (selected && !item.candidates.some((c) => c.personId === selected))
    M.fail(409, 'Choose a candidate from the current source preview.');
  if (
    selected &&
    item.candidates.find((c) => c.personId === selected)?.conflicts.includes('merged-person')
  )
    M.fail(409, 'Resolve the merged identity through duplicate review.');
  if (raw.personId?.trim() && raw.personId.trim() !== selected)
    M.fail(409, 'The explicit source person ID conflicts with this selection.');
  if ((staged.job.mode === 'create' && selected) || (staged.job.mode === 'update' && !selected))
    M.fail(409, 'This row is skipped by the selected create/update mode.');
  if (staged.job.mode === 'update' && !raw.personId && !row.membershipNumber && !row.membershipId)
    M.fail(409, 'Updates require a stable identifier.');
  const personId = selected || 'historical_' + key.slice(0, 40),
    personRef = db.doc('communityPeople/' + personId),
    personDoc = await tx.get(personRef),
    person = personDoc.data();
  if ((selected && (!personDoc.exists || person.mergedInto)) || (!selected && personDoc.exists))
    M.fail(409, 'The selected identity changed. Preview again.');
  if (
    selected &&
    hash({ ...person, id: personId }) !== hash(snapshot.people.find((p) => p.id === personId))
  )
    M.fail(409, 'The person profile changed. Preview again.');
  const owner = (await tx.get(db.doc('_communityPersonAccounts/' + personId))).data(),
    account = M.validId(owner?.uid)
      ? (await tx.get(db.doc('_communityAccountLinks/' + owner.uid))).data()
      : null,
    accounts = await tx.get(
      db.collection('_communityAccountLinks').where('personId', '==', personId).limit(2)
    );
  if (
    (owner &&
      (!account ||
        account.personId !== personId ||
        account.status !== 'active' ||
        account.identityAssistancePending === true ||
        accounts.size !== 1 ||
        accounts.docs[0].id !== owner.uid)) ||
    (!owner && accounts.size)
  )
    M.fail(409, 'Resolve the identity/account hold before importing.');
  const personMembers = await tx.get(
      db.collection('memberships').where('personId', '==', personId).limit(2)
    ),
    numberMembers = await tx.get(
      db.collection('memberships').where('membershipNumber', '==', row.membershipNumber).limit(2)
    );
  if (personMembers.size > 1 || numberMembers.size > 1)
    M.fail(409, 'Duplicate memberships require controlled member review.');
  const existing = personMembers.docs[0] || numberMembers.docs[0],
    member = existing?.data(),
    memberId = existing?.id || row.membershipId || 'historical_' + key.slice(0, 40);
  if (
    (member &&
      (member.personId !== personId || member.membershipNumber !== row.membershipNumber)) ||
    (row.membershipId && memberId !== row.membershipId)
  )
    M.fail(409, 'Membership ID, number and permanent person must agree.');
  if (
    existing &&
    (!snapshot.memberships.some((m) => m.id === existing.id) ||
      hash({ ...member, id: existing.id }) !==
        hash(snapshot.memberships.find((m) => m.id === existing.id)))
  )
    M.fail(409, 'Membership history changed. Preview again.');
  const memberRef = db.doc('memberships/' + id(memberId)),
    byId = await tx.get(memberRef);
  if (!existing && byId.exists) M.fail(409, 'The source membership ID is already in use.');
  const memberIndexRef = db.doc('_communityMembershipIndex/' + personId),
    numberIndexRef = db.doc('_membershipNumbers/' + M.hash(row.membershipNumber)),
    memberIndex = await tx.get(memberIndexRef),
    numberIndex = await tx.get(numberIndexRef);
  if (
    (memberIndex.exists && memberIndex.data().membershipId !== memberId) ||
    (numberIndex.exists &&
      (numberIndex.data().membershipId !== memberId ||
        numberIndex.data().membershipNumber !== row.membershipNumber))
  )
    M.fail(409, 'Membership uniqueness indexes conflict. Resolve them first.');
  const proposed = Model.additions(person?.profile || {}, row.profile, { owned: !!owner }),
    contactKeys = [
      ...new Set([...M.contactHashes(person?.profile || {}), ...M.contactHashes(proposed.profile)])
    ].sort(),
    contacts = [];
  for (const key of contactKeys) {
    const ref = db.doc('_communityContactIndex/' + key),
      bucket = await tx.get(ref),
      login = await tx.get(db.doc('_communityLoginIdentifiers/' + key)),
      old = person && M.contactHashes(person.profile || {}).includes(key);
    if (
      bucket.exists &&
      (!Array.isArray(bucket.data().personIds) ||
        bucket.data().personIds.length > 100 ||
        bucket.data().personIds.some((p) => !M.validId(p)))
    )
      M.fail(409, 'Contact indexing needs assisted review.');
    if (!old && (bucket.data()?.personIds?.some((p) => p !== personId) || login.exists))
      M.fail(
        409,
        'A proposed contact is already assigned. Resolve the identity before filling it.'
      );
    if (old && bucket.exists && !bucket.data().personIds.includes(personId))
      M.fail(409, 'The existing contact index conflicts with the chosen person.');
    contacts.push({ ref, exists: bucket.exists, data: bucket.data(), old });
  }
  if (person && (!Number.isSafeInteger(person.revision) || person.revision < 1))
    M.fail(409, 'The profile revision requires assisted correction.');
  for (const field of ['email', 'mobile'])
    if (
      proposed.filled.includes(field) &&
      (person?.contactVerification?.[field] || person?.contactVerifiedAt?.[field])
    )
      M.fail(409, 'Verified contact evidence conflicts with a blank field. Use identity recovery.');
  const historyId = key,
    plan = {
      personId,
      membershipId: memberId,
      membershipNumber: row.membershipNumber,
      historyId,
      createdPerson: !personDoc.exists,
      createdMembership: !existing,
      filled: proposed.filled,
      retained: proposed.retained
    };
  const token = hash({
    jobId,
    mode: staged.job.mode,
    rowHash: staged.job.rowHash,
    sourceHash,
    matching: item.candidates,
    matchStatus: item.status,
    person: person || null,
    member: member || null,
    owner: owner || null,
    account: account || null,
    contacts: contacts.map((c) => ({ path: c.ref.path, data: c.data || null })),
    memberIndex: memberIndex.data() || null,
    numberIndex: numberIndex.data() || null,
    plan
  });
  return {
    jobId,
    job: staged.job,
    row,
    sourceHash,
    key,
    historyId,
    personId,
    personRef,
    person,
    memberRef,
    member,
    memberIndexRef,
    numberIndexRef,
    memberIndex,
    numberIndex,
    proposed,
    contacts,
    plan,
    reviewToken: token,
    requiresFinance: !!staged.job.requiresFinance,
    generation: snapshot.generation
  };
}
async function preview(db, actor, input, { now = Date.now() } = {}) {
  await Store.requireAccess(db, actor, grants);
  const snapshot = await Store.inventory(db);
  return db.runTransaction(async (tx) => {
    const c = await load(db, actor, input, tx, snapshot, now);
    if (c.alreadyImported) return { ...c.result, alreadyImported: true };
    audit(
      db,
      tx,
      actor,
      'membership.historical_row_previewed',
      { jobId: c.jobId, personId: c.personId, membershipId: c.memberRef.id },
      now
    );
    return {
      ...c.plan,
      reviewToken: c.reviewToken,
      sourceProfile: c.row.profile,
      retainedProfile: c.person?.profile || null,
      proposedProfile: c.proposed.profile,
      category: c.row.category,
      joinDate: c.row.joinDate,
      recordedStatus: c.row.recordedStatus,
      notes: c.row.notes,
      sourcePaymentClaim: c.requiresFinance
        ? { status: c.row.paymentStatus, start: c.row.periodStart, end: c.row.periodEnd }
        : null,
      enabled: process.env.MWA_MEMBERSHIP_IMPORT_COMMIT_ENABLED === 'true'
    };
  });
}
async function commit(
  db,
  actor,
  input,
  { enabled = process.env.MWA_MEMBERSHIP_IMPORT_COMMIT_ENABLED === 'true', now } = {}
) {
  await Store.requireAccess(db, actor, grants);
  if (!enabled) M.fail(503, 'Historical import confirmation is not enabled.');
  id(input.operationId);
  if (
    input.identityVerified !== true ||
    input.confirmed !== true ||
    typeof input.reason !== 'string' ||
    input.reason.trim().length < 12 ||
    input.reason.length > 1200 ||
    typeof input.reviewToken !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.reviewToken)
  )
    M.fail(400, 'Verify the identity, record evidence and confirm the displayed import.');
  const body = {
      jobId: input.jobId,
      migrationReference: input.migrationReference,
      personId: input.personId || '',
      automaticOnly: input.automaticOnly === true,
      reviewToken: input.reviewToken,
      reason: input.reason.trim(),
      identityVerified: true,
      confirmed: true
    },
    requestRef = db.doc('_membershipImportRequests/' + hash([actor.uid, input.operationId])),
    fingerprint = hash(body),
    snapshot = await Store.inventory(db);
  return db.runTransaction(async (tx) => {
    const at = now ?? Date.now();
    await Store.requireAccess(db, actor, grants, tx);
    const previous = await tx.get(requestRef);
    if (previous.exists) {
      if (previous.data().requiresFinance)
        await Store.requireAccess(db, actor, ['membership-finance'], tx);
      if (previous.data().fingerprint !== fingerprint)
        M.fail(409, 'This operation ID was already used.');
      return { ...previous.data().result, replayed: true };
    }
    const c = await load(db, actor, body, tx, snapshot, at);
    if (c.alreadyImported) return { ...c.result, replayed: true };
    if (c.reviewToken !== body.reviewToken)
      M.fail(409, 'The import source or selected identity changed. Preview again.');
    if (c.job.expiresAt.toMillis() <= (now ?? Date.now()))
      M.fail(410, 'Staged rows expired before confirmation. Upload again.');
    const result = c.plan,
      createdAt = stamp(at);
    if (!c.person)
      tx.create(c.personRef, {
        personId: c.personId,
        profile: c.proposed.profile,
        revision: 1,
        contactVerification: { email: false, mobile: false },
        source: 'reviewed-historical-import',
        createdBy: actor.uid,
        createdAt,
        updatedAt: createdAt
      });
    else if (c.proposed.filled.length)
      tx.update(c.personRef, {
        profile: c.proposed.profile,
        contactVerification: {
          ...(c.person.contactVerification || {}),
          ...Object.fromEntries(
            ['email', 'mobile'].filter((f) => c.proposed.filled.includes(f)).map((f) => [f, false])
          )
        },
        revision: c.person.revision + 1,
        updatedAt: createdAt
      });
    for (const contact of c.contacts)
      if (!contact.exists || !contact.old)
        tx.set(contact.ref, {
          ...(contact.data || {}),
          personIds: [...new Set([...(contact.data?.personIds || []), c.personId])]
        });
    if (!c.member)
      tx.create(c.memberRef, {
        membershipId: c.memberRef.id,
        personId: c.personId,
        membershipNumber: c.row.membershipNumber,
        category: c.row.category || null,
        status: 'review-required',
        ...(c.row.legacyIds ? { legacyIds: c.row.legacyIds } : {}),
        historicalImportId: c.historyId,
        createdAt
      });
    if (!c.memberIndex.exists)
      tx.create(c.memberIndexRef, { personId: c.personId, membershipId: c.memberRef.id });
    if (!c.numberIndex.exists)
      tx.create(c.numberIndexRef, {
        membershipId: c.memberRef.id,
        membershipNumber: c.row.membershipNumber
      });
    tx.create(db.doc('_membershipImportHistory/' + c.historyId), {
      historyId: c.historyId,
      jobId: c.jobId,
      sourceHash: c.sourceHash,
      source: c.row,
      reason: body.reason,
      identityVerifiedBy: actor.uid,
      createdAt,
      beforePerson: c.person || null,
      beforeMembership: c.member || null,
      result,
      requiresFinance: c.requiresFinance
    });
    tx.create(db.doc('_membershipImportKeys/' + c.key), {
      sourceHash: c.sourceHash,
      result,
      createdAt
    });
    tx.create(requestRef, { fingerprint, result, requiresFinance: c.requiresFinance, createdAt });
    tx.update(db.doc('membershipImportJobs/' + c.jobId), {
      committedRows: (c.job.committedRows || 0) + 1
    });
    tx.set(db.doc('_communityState/identity'), { generation: c.generation + 1 });
    audit(
      db,
      tx,
      actor,
      'membership.historical_row_imported',
      {
        jobId: c.jobId,
        personId: c.personId,
        membershipId: c.memberRef.id,
        historyId: c.historyId,
        createdPerson: result.createdPerson,
        createdMembership: result.createdMembership
      },
      at
    );
    return { ...result, replayed: false };
  });
}
module.exports = { preview, commit, sourceKey };
