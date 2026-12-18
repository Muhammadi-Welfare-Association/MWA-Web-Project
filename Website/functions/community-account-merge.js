'use strict';
// Duplicates with a My MWA account or a membership (B8, #289). The Secretary prepares the request
// and a Super Admin approves it. One account is kept unchanged; another is closed, never deleted.
// When both people have a membership the Treasurer confirms any fees in between (#292).
const { randomUUID } = require('node:crypto');
const { FieldValue } = require('firebase-admin/firestore');
const M = require('./community-identity'),
  Store = require('./community-store'),
  C = require('./community-account-merge-context'),
  Undo = require('./community-account-merge-undo'),
  Two = require('./community-membership-merge'),
  { OWNER_EMAIL } = require('./adminAccess');
const { hash, iso, DAY } = C;
const APPROVAL_DAYS = 14,
  UNDO_DAYS = 30;
const enabled = () => process.env.MWA_COMMUNITY_ACCOUNT_MERGE_ENABLED === 'true';
const ready = (on) => on || M.fail(503, 'Merging records with accounts is not switched on.');
const requests = (db) => db.collection('_communityAccountMerges');
const requestRef = (db, id) =>
  M.validId(id) ? requests(db).doc(id) : M.fail(400, 'Choose a merge request.');
const closedEmail = (uid) =>
  'closed-' + M.hash(['closed', uid]).slice(0, 32) + '@mwa-login.invalid';
const OFFICES = { secretary: 'the Membership Secretary', 'super-admin': 'a Super Admin' };

/** The Super Admin decides; only the Membership Secretary prepares. Anyone else may only look. */
async function role(db, actor, tx) {
  const current = await Store.requireAccess(
    db,
    actor,
    ['membership-community', 'membership-admin'],
    tx
  );
  if (current.email === OWNER_EMAIL) return { ...current, role: 'super-admin' };
  const ref = db.doc('adminAllowlist/' + current.email),
    entry = (await (tx ? tx.get(ref) : ref.get())).data(),
    secretary = entry?.uid === current.uid && entry.membershipOffice === 'secretary';
  return { ...current, role: secretary ? 'secretary' : 'viewer' };
}
async function need(db, actor, wanted, tx) {
  const who = await role(db, actor, tx);
  if (!wanted.includes(who.role))
    M.fail(403, `Only ${wanted.map((w) => OFFICES[w]).join(' or ')} can do this.`);
  return who;
}
function explain(value) {
  if (typeof value !== 'string' || value.trim().length < 12 || value.length > 1200)
    M.fail(400, 'Give a reason of 12 to 1,200 characters.');
  return value.trim();
}
function audit(db, tx, actor, action, details, now) {
  tx.create(db.collection('auditLog').doc(), {
    module: 'membership',
    action: 'membership.account_merge_' + action,
    userId: actor.uid,
    timestamp: iso(now),
    ...details
  });
}
const waiting = (r, now) =>
  (r.status === 'waiting' && r.expiresAt > now) ||
  (r.status === 'approved' && r.undo?.status === 'waiting');
async function current(tx, ref, input) {
  const r = (await tx.get(ref)).data();
  if (!r) M.fail(404, 'Merge request not found.');
  if (r.revision !== input.revision) M.fail(409, 'This request changed. Refresh the page.');
  return r;
}

async function preview(db, auth, actor, input, { now = Date.now() } = {}) {
  await need(db, actor, ['secretary']);
  const users = await C.users(db, auth, [input.personA, input.personB]);
  return db.runTransaction(async (tx) => {
    await need(db, actor, ['secretary'], tx);
    const c = await C.context(db, tx, actor, input, users, now);
    audit(db, tx, actor, 'previewed', { personIds: [input.personA, input.personB] }, now);
    if (c.choose) return { ...c, enabled: enabled() };
    return { ...c.view, reviewToken: c.evidence, enabled: enabled() };
  });
}
/** How the Secretary identified the person. Never by a contact of the account being kept. */
function identified(input, c) {
  if (input.identityChecked !== true || !['in-person', 'existing-contact'].includes(input.method))
    M.fail(400, 'Confirm that you identified this person, and how.');
  if (input.method === 'in-person') return { method: 'in-person' };
  const field = input.contactType === 'mobile' ? 'mobile' : 'email',
    value = M[field](input.contact),
    recorded = [c.S, c.O].some((s) => M[field](s.person.data().profile[field]) === value);
  if (!value || !recorded || value === c.kept?.verified[field])
    M.fail(
      400,
      'Use an email or mobile already on one of these records that does not belong to the account being kept. Otherwise check the person face to face.'
    );
  return {
    method: 'existing-contact',
    contactType: field,
    contactHash: M.hash([field, value])
  };
}
async function request(db, auth, actor, input, { now = Date.now(), on = enabled() } = {}) {
  await need(db, actor, ['secretary']);
  ready(on);
  if (!M.validId(input.operationId) || input.confirmed !== true)
    M.fail(400, 'Confirm the merge shown.');
  const reason = explain(input.reason),
    personIds = [C.personId(input.personA), C.personId(input.personB)],
    users = await C.users(db, auth, personIds),
    ref = requests(db).doc(hash([actor.uid, input.operationId]));
  return db.runTransaction(async (tx) => {
    const who = await need(db, actor, ['secretary'], tx),
      old = (await tx.get(ref)).data();
    if (old) {
      if (!C.sameSet(old.personIds, personIds) || old.reason !== reason)
        M.fail(409, 'This request was already used. Start again.');
      return { requestId: ref.id, status: old.status, replayed: true };
    }
    const others = await tx.get(
      requests(db).where('personIds', 'array-contains-any', personIds).limit(100)
    );
    if (others.docs.some((d) => waiting(d.data(), now)))
      M.fail(409, 'A merge request for one of these people is already waiting for approval.');
    const c = await C.context(db, tx, actor, input, users, now);
    if (c.choose) M.fail(400, 'Choose which account the person wants to keep.');
    if (c.evidence !== input.reviewToken)
      M.fail(409, 'These records changed. Check them again before sending.');
    const proof = identified(input, c),
      money = c.two?.view.lines.length > 0;
    tx.create(ref, {
      status: 'waiting',
      personIds,
      personA: input.personA,
      personB: input.personB,
      keepPersonId: c.view.keepPersonId,
      evidence: c.evidence,
      view: c.view,
      reason,
      identity: proof,
      requestedBy: { uid: who.uid, email: who.email },
      requestedAt: iso(now),
      expiresAt: now + APPROVAL_DAYS * DAY,
      accountStep: 'none',
      fees: money ? { status: 'waiting' } : null,
      revision: 1
    });
    audit(db, tx, actor, 'requested', { requestId: ref.id, personIds, method: proof.method }, now);
    return { requestId: ref.id, status: 'waiting', treasurer: money, replayed: false };
  });
}
async function withdraw(db, actor, input, { now = Date.now() } = {}) {
  const ref = requestRef(db, input.requestId);
  return db.runTransaction(async (tx) => {
    await need(db, actor, ['secretary'], tx);
    const r = await current(tx, ref, input),
      undo = r.status === 'approved';
    if (!waiting(r, now)) M.fail(409, 'This request is no longer waiting.');
    tx.update(ref, {
      ...(undo ? { undo: { ...r.undo, status: 'withdrawn' } } : { status: 'withdrawn' }),
      revision: r.revision + 1
    });
    audit(db, tx, actor, undo ? 'undo_withdrawn' : 'withdrawn', { requestId: ref.id }, now);
    return { requestId: ref.id, status: undo ? 'undo-withdrawn' : 'withdrawn' };
  });
}

/** What the sign-in account looked like, so that an undo can give it back. */
function signIn(user) {
  const google = user.providerData?.find((p) => p.providerId === 'google.com');
  return {
    email: user.email || null,
    emailVerified: !!user.emailVerified,
    phoneNumber: user.phoneNumber || null,
    google: google
      ? { uid: google.uid, email: google.email || null, displayName: google.displayName || null }
      : null
  };
}
function masked(v) {
  if (!v.email) return 'the mobile ending ' + v.mobile.slice(-3);
  const [name, host] = v.email.split('@');
  return name.slice(0, 1) + '***@' + host;
}
/** One short notice to the verified email of each account. A trigger delivers it. */
function notify(db, tx, kind, h, now) {
  for (const to of [h.closedVerified.email, h.keptVerified.email].filter(Boolean))
    tx.create(db.collection('_communityContactNotices').doc(), {
      to,
      field: kind,
      closedSignIn: masked(h.closedVerified),
      status: 'queued',
      createdAt: iso(now)
    });
}
const bump = (db, tx) =>
  tx.set(
    db.doc('_communityState/identity'),
    { generation: FieldValue.increment(1) },
    { merge: true }
  );
function choice(input) {
  if (!['approve', 'reject'].includes(input.decision)) M.fail(400, 'Choose approve or reject.');
  if (input.decision === 'reject') return explain(input.reason);
  if (input.confirmed !== true) M.fail(400, 'Confirm the change shown.');
  return null;
}
async function decide(db, auth, actor, input, { now = Date.now(), on = enabled() } = {}) {
  await need(db, actor, ['super-admin']);
  ready(on);
  const reason = choice(input),
    ref = requestRef(db, input.requestId),
    first = (await ref.get()).data();
  if (!first) M.fail(404, 'Merge request not found.');
  const users = reason ? {} : await C.users(db, auth, [first.personA, first.personB]),
    mergeId = randomUUID();
  const result = await db.runTransaction(async (tx) => {
    const who = await need(db, actor, ['super-admin'], tx),
      r = await current(tx, ref, input);
    if (r.status !== 'waiting') M.fail(409, 'This request is no longer waiting.');
    if (r.expiresAt <= now) M.fail(409, 'This request expired. The Secretary can send it again.');
    if ([r.requestedBy.uid, r.fees?.by?.uid].includes(who.uid))
      M.fail(403, 'A different person must approve this.');
    if (!reason && r.fees && r.fees.status !== 'confirmed')
      M.fail(409, 'The Treasurer must confirm the fees first.');
    const decision = { by: { uid: who.uid, email: who.email }, at: iso(now) },
      end = (status, why) => {
        tx.update(ref, {
          status,
          decision: { ...decision, reason: why },
          revision: r.revision + 1
        });
        audit(db, tx, actor, status, { requestId: ref.id }, now);
        return { requestId: ref.id, status, reason: why };
      };
    if (reason) return end('rejected', reason);
    let c;
    try {
      c = await C.context(db, tx, actor, r, users, now, Date.parse(r.requestedAt));
      if (c.choose || c.evidence !== r.evidence)
        M.fail(409, 'One of the records changed after this was sent.');
    } catch (e) {
      if (![409, 422].includes(e.status)) throw e;
      return end('returned', e.message);
    }
    const at = iso(now),
      { S, O, kept, closed, two } = c,
      list = Undo.writes(c, { mergeId, at }),
      links = (s) => s.sources.docs.map((d) => ({ path: d.ref.path, data: d.data() }));
    const history = {
      kind: 'account',
      requestId: ref.id,
      mergeId,
      sourceId: O.id,
      targetId: S.id,
      actorUid: who.uid,
      preparedBy: r.requestedBy.uid,
      identityVerified: true,
      confirmed: true,
      reason: r.reason,
      createdAt: at,
      keptUid: kept?.uid || null,
      keptVerified: kept?.verified || null,
      closedUid: closed?.uid || null,
      closedVerified: closed?.verified || null,
      closedSignIn: closed ? signIn(users[closed.uid]) : null,
      standing: C.standing(S),
      earlierMerges: [...S.aliases.docs, ...S.tombstones.docs].map((d) => d.id),
      before: { sourceLinks: links(O), targetLinks: links(S) },
      after: { source: list.find((x) => x.kind === 'source').after },
      writes: list
    };
    if (Buffer.byteLength(JSON.stringify(history)) > 700000)
      return end('returned', 'These records are too large to merge safely.');
    Undo.apply(db, tx, list);
    if (two) {
      const paid = Two.settle(db, tx, two, { mergeId, actorUid: who.uid, now });
      history.writes = [...list, ...paid];
      history.standing = C.standing(S, paid);
      history.memberships = {
        keptId: two.kept.id,
        duplicateId: two.duplicate.id,
        fees: r.fees,
        ...two.view
      };
    }
    const before = S.person.data().profile;
    for (const field of c.moving ? ['email', 'mobile'] : [])
      if (kept.verified[field] && M[field](before[field]) !== kept.verified[field])
        tx.create(db.collection('_communityContactHistory').doc(), {
          personId: S.id,
          field,
          previous: before[field] || '',
          replacement: kept.verified[field],
          actorUid: who.uid,
          source: 'approved-account-merge',
          mergeId,
          updatedAt: at
        });
    // Someone who asked MWA not to contact them stays that way on the record that remains.
    if (O.recruitment.data()?.consentStatus === 'opted-out')
      require('./membership-drive').applyMergedOptOut(db, tx, S.id, S.recruitment.data(), {
        mergeId,
        now
      });
    tx.create(db.doc('_communityMergeHistory/' + mergeId), history);
    bump(db, tx);
    if (closed) notify(db, tx, 'account-closed', history, now);
    tx.update(ref, {
      status: 'approved',
      decision,
      mergeId,
      accountStep: closed ? 'close-pending' : 'none',
      undoUntil: now + UNDO_DAYS * DAY,
      ...(Object.values(r.fees?.choices || {}).includes('return')
        ? { fees: { ...r.fees, returnDue: true } }
        : {}),
      revision: r.revision + 1
    });
    audit(
      db,
      tx,
      actor,
      'approved',
      {
        requestId: ref.id,
        mergeId,
        sourceId: O.id,
        targetId: S.id,
        accountClosed: !!closed,
        ...(two ? { membershipId: two.kept.id, duplicateMembershipId: two.duplicate.id } : {})
      },
      now
    );
    return { requestId: ref.id, status: 'approved', mergeId, pending: !!closed };
  });
  return settle(db, auth, ref, result);
}

const hasGoogle = (user) => user.providerData?.some((p) => p.providerId === 'google.com');
/** The database already refuses a closed account; this also closes the sign-in itself. */
async function close(auth, h) {
  const user = await auth.getUser(h.closedUid);
  await auth.updateUser(h.closedUid, {
    disabled: true,
    // Frees the email and mobile so that the same person can add them to the account they kept.
    ...(user.email ? { email: closedEmail(h.closedUid), emailVerified: false } : {}),
    ...(user.phoneNumber ? { phoneNumber: null } : {}),
    ...(hasGoogle(user) ? { providersToUnlink: ['google.com'] } : {})
  });
  await auth.revokeRefreshTokens(h.closedUid);
}
async function reopen(auth, h) {
  const was = h.closedSignIn,
    user = await auth.getUser(h.closedUid);
  await auth.updateUser(h.closedUid, {
    disabled: false,
    ...(was.email ? { email: was.email, emailVerified: was.emailVerified } : {}),
    ...(was.phoneNumber ? { phoneNumber: was.phoneNumber } : {}),
    ...(was.google && !hasGoogle(user)
      ? {
          providerToLink: {
            providerId: 'google.com',
            uid: was.google.uid,
            ...(was.google.email ? { email: was.google.email } : {}),
            ...(was.google.displayName ? { displayName: was.google.displayName } : {})
          }
        }
      : {})
  });
}
async function step(db, auth, ref) {
  const r = (await ref.get()).data();
  if (!['close-pending', 'reopen-pending'].includes(r?.accountStep)) return;
  const h = (await db.doc('_communityMergeHistory/' + r.mergeId).get()).data();
  await (r.accountStep === 'close-pending' ? close : reopen)(auth, h);
  await db.runTransaction(async (tx) => {
    const latest = (await tx.get(ref)).data();
    if (latest.accountStep === r.accountStep)
      tx.update(ref, { accountStep: 'done', revision: latest.revision + 1 });
  });
}
/** The decision is saved either way; officers see "Finish" if the sign-in step still needs doing. */
async function settle(db, auth, ref, { pending, ...result }) {
  if (pending)
    try {
      await step(db, auth, ref);
    } catch (e) {
      console.error('The account merge sign-in step needs a retry', e.code || e.message);
      return { ...result, accountPending: true };
    }
  return { ...result, accountPending: false };
}
async function finish(db, auth, actor, input) {
  await need(db, actor, ['secretary', 'super-admin']);
  const ref = requestRef(db, input.requestId);
  if (!(await ref.get()).exists) M.fail(404, 'Merge request not found.');
  await step(db, auth, ref);
  return { requestId: ref.id, accountPending: false };
}

async function undoPreview(db, auth, actor, input, { now = Date.now() } = {}) {
  const ref = requestRef(db, input.requestId);
  return db.runTransaction(async (tx) => {
    await need(db, actor, ['secretary', 'super-admin'], tx);
    const r = await current(tx, ref, input),
      u = await Undo.check(db, auth, tx, r, now);
    return {
      requestId: ref.id,
      newActivity: u.since.map((l) => ({
        type: l.sourceType || l.module || 'activity',
        recordedAt: l.origin?.recordedAt || null
      }))
    };
  });
}
async function undoRequest(db, auth, actor, input, { now = Date.now(), on = enabled() } = {}) {
  ready(on);
  const ref = requestRef(db, input.requestId);
  return db.runTransaction(async (tx) => {
    const who = await need(db, actor, ['secretary'], tx),
      reason = explain(input.reason),
      r = await current(tx, ref, input);
    if (input.confirmed !== true) M.fail(400, 'Confirm that this merge should be undone.');
    if (r.undo?.status === 'waiting') M.fail(409, 'An undo is already waiting for approval.');
    await Undo.check(db, auth, tx, r, now);
    tx.update(ref, {
      undo: {
        status: 'waiting',
        reason,
        requestedBy: { uid: who.uid, email: who.email },
        requestedAt: iso(now)
      },
      revision: r.revision + 1
    });
    audit(db, tx, actor, 'undo_requested', { requestId: ref.id, mergeId: r.mergeId }, now);
    return { requestId: ref.id, status: 'undo-waiting' };
  });
}
async function undoDecide(db, auth, actor, input, { now = Date.now(), on = enabled() } = {}) {
  await need(db, actor, ['super-admin']);
  ready(on);
  const reason = choice(input),
    ref = requestRef(db, input.requestId);
  const result = await db.runTransaction(async (tx) => {
    const who = await need(db, actor, ['super-admin'], tx),
      r = await current(tx, ref, input);
    if (r.undo?.status !== 'waiting') M.fail(409, 'This undo is no longer waiting.');
    if (r.undo.requestedBy.uid === who.uid) M.fail(403, 'A different person must approve this.');
    const decision = { by: { uid: who.uid, email: who.email }, at: iso(now) },
      end = (status, why) => {
        tx.update(ref, {
          undo: { ...r.undo, status, decision: { ...decision, reason: why } },
          revision: r.revision + 1
        });
        audit(db, tx, actor, 'undo_' + status, { requestId: ref.id }, now);
        return { requestId: ref.id, status: 'undo-' + status, reason: why };
      };
    if (reason) return end('rejected', reason);
    let u;
    try {
      u = await Undo.check(db, auth, tx, r, now);
    } catch (e) {
      if (e.status !== 409) throw e;
      return end('returned', e.message);
    }
    Undo.apply(db, tx, u.list);
    tx.create(db.doc('_communityMergeRecoveries/' + r.mergeId), {
      mergeId: r.mergeId,
      requestId: ref.id,
      actorUid: who.uid,
      reason: r.undo.reason,
      createdAt: iso(now)
    });
    bump(db, tx);
    if (u.h.closedUid) notify(db, tx, 'account-reopened', u.h, now);
    tx.update(ref, {
      status: 'undone',
      undo: { ...r.undo, status: 'approved', decision },
      accountStep: u.h.closedUid ? 'reopen-pending' : 'none',
      revision: r.revision + 1
    });
    audit(db, tx, actor, 'undone', { requestId: ref.id, mergeId: r.mergeId }, now);
    return { requestId: ref.id, status: 'undone', pending: !!u.h.closedUid };
  });
  return settle(db, auth, ref, result);
}
function item(d, now) {
  const r = d.data(),
    undo = r.undo;
  return {
    requestId: d.id,
    revision: r.revision,
    status: r.status === 'waiting' && r.expiresAt <= now ? 'expired' : r.status,
    view: r.view,
    reason: r.reason,
    method: r.identity.method,
    requestedBy: r.requestedBy.email,
    requestedAt: r.requestedAt,
    expiresAt: iso(r.expiresAt),
    decidedBy: r.decision?.by.email || null,
    decidedAt: r.decision?.at || null,
    decisionReason: r.decision?.reason || null,
    fees: r.fees
      ? {
          status: r.fees.status,
          by: r.fees.by?.email || null,
          note: r.fees.note || '',
          choices: r.fees.choices || {}
        }
      : null,
    accountPending: ['close-pending', 'reopen-pending'].includes(r.accountStep),
    canUndo: r.status === 'approved' && r.undoUntil > now && undo?.status !== 'waiting',
    undoUntil: r.undoUntil ? iso(r.undoUntil) : null,
    undo: undo
      ? {
          status: undo.status,
          reason: undo.reason,
          requestedBy: undo.requestedBy.email,
          decisionReason: undo.decision?.reason || null
        }
      : null
  };
}
async function list(db, actor, { now = Date.now() } = {}) {
  const who = await role(db, actor),
    rows = await requests(db).orderBy('requestedAt', 'desc').limit(50).get();
  return { role: who.role, enabled: enabled(), items: rows.docs.map((d) => item(d, now)) };
}
module.exports = {
  enabled,
  preview,
  request,
  withdraw,
  decide,
  finish,
  undoPreview,
  undoRequest,
  undoDecide,
  list
};
