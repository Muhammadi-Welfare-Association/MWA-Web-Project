const test = require('node:test'),
  assert = require('node:assert/strict');
const T = require('./membership-test-activation'),
  C = require('./membership-payment-config'),
  E = require('./membership-payment-evidence');
const now = Date.parse('2026-12-13T00:00:00Z');
function setup() {
  const checkout = {
    applicationId: 'app-test',
    uid: 'test-user',
    attemptId: 'attempt-test',
    mode: 'test',
    sessionId: 'cs_test',
    feeHash: E.hash('fee'),
    totalCents: 14000
  };
  const person = { profile: { firstName: 'Synthetic', lastName: 'Fixture' } },
    account = {
      uid: checkout.uid,
      personId: 'test-person',
      status: 'active',
      verifiedContacts: { email: 'fixture@example.invalid' }
    };
  const fid = T.fixtureId(checkout.uid),
    pid = T.permitId(checkout),
    fixture = {
      schema: 'mwa-synthetic-membership-fixture-v1',
      active: true,
      synthetic: true,
      projectId: C.PRODUCTION_PROJECT,
      uid: checkout.uid,
      personId: 'test-person',
      membershipId: 'test-member',
      approvedBy: 'test-operator',
      approvedAt: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + 3600000).toISOString(),
      identityHash: T.identityHash(person, account)
    };
  const permit = {
    schema: 'mwa-synthetic-membership-permit-v1',
    active: true,
    projectId: C.PRODUCTION_PROJECT,
    uid: checkout.uid,
    fixtureId: fid,
    personId: fixture.personId,
    membershipId: fixture.membershipId,
    approvedBy: 'test-operator',
    approvedAt: fixture.approvedAt,
    expiresAt: fixture.expiresAt,
    target: 'application',
    applicationId: checkout.applicationId,
    attemptId: checkout.attemptId,
    sessionId: checkout.sessionId,
    feeHash: checkout.feeHash,
    totalCents: checkout.totalCents
  };
  const docs = new Map(
    Object.entries({
      ['_membershipTestFixtures/' + fid]: fixture,
      ['_membershipTestActivationPermits/' + pid]: permit,
      ['_membershipTestActivationHistory/' + pid]: {
        fixture: structuredClone(fixture),
        permit: structuredClone(permit)
      },
      ['communityPeople/' + fixture.personId]: person,
      ['_communityAccountLinks/' + checkout.uid]: account,
      ['_communityPersonAccounts/' + fixture.personId]: { uid: checkout.uid },
      ['memberships/' + fixture.membershipId]: { personId: fixture.personId },
      ['membershipApplications/' + checkout.applicationId]: {
        membershipId: fixture.membershipId,
        applicantPersonId: fixture.personId,
        applicantUid: fixture.uid
      }
    })
  );
  docs.set('_membershipStripeCheckouts/' + checkout.applicationId, structuredClone(checkout));
  const db = { projectId: C.PRODUCTION_PROJECT, doc: (p) => p },
    tx = { get: async (p) => ({ data: () => docs.get(p) }) },
    options = {
      mode: 'test',
      now,
      allowTestActivation: true,
      prelaunchTestActivation: { projectId: C.PRODUCTION_PROJECT, uids: [checkout.uid] }
    };
  return { db, tx, checkout, options, docs, fixture, permit, account, person, fid, pid };
}
test('canonical pre-launch configuration needs all explicit controls and a bounded unique server UID allowlist', () => {
  const env = {
    GCLOUD_PROJECT: C.PRODUCTION_PROJECT,
    MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_ENABLED: 'true',
    MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_PROJECT: C.PRODUCTION_PROJECT,
    MWA_MEMBERSHIP_PRELAUNCH_TEST_UIDS: JSON.stringify(['test-user'])
  };
  assert.equal(C.configuration(env).allowTestActivation, false);
  assert.deepEqual(C.configuration(env).prelaunchTestActivation, {
    projectId: C.PRODUCTION_PROJECT,
    uids: ['test-user']
  });
  for (const key of [
    'MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_ENABLED',
    'MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_PROJECT'
  ])
    assert.equal(C.configuration({ ...env, [key]: '' }).prelaunchTestActivation, undefined);
  for (const v of [
    'null',
    '[]',
    '["a","a"]',
    '["bad/path"]',
    'invalid',
    JSON.stringify(Array.from({ length: 21 }, (_, i) => 'u' + i))
  ])
    assert.throws(() => C.configuration({ ...env, MWA_MEMBERSHIP_PRELAUNCH_TEST_UIDS: v }));
  assert.equal(
    C.configuration({
      ...env,
      MWA_MEMBERSHIP_STRIPE_MODE: 'live',
      MWA_MEMBERSHIP_STRIPE_LIVE_ENABLED: 'true'
    }).prelaunchTestActivation,
    undefined
  );
});
test('canonical test activation requires immutable matching synthetic identity and exact current checkout permission', async () => {
  const c = setup();
  assert.deepEqual(await T.check(c.db, c.tx, c.checkout, c.options), {
    fixtureId: c.fid,
    permitId: c.pid,
    testOnly: true
  });
  for (const change of [
    (c) => (c.options.prelaunchTestActivation = null),
    (c) => (c.options.prelaunchTestActivation.uids = ['other']),
    (c) => (c.fixture.active = false),
    (c) => (c.fixture.synthetic = false),
    (c) => (c.fixture.uid = 'other'),
    (c) => (c.fixture.expiresAt = new Date(now).toISOString()),
    (c) => (c.fixture.identityHash = 'tampered'),
    (c) => (c.permit.feeHash = 'wrong'),
    (c) => (c.permit.sessionId = 'cs_other'),
    (c) => (c.permit.totalCents = 1),
    (c) => (c.permit.active = false),
    (c) => (c.checkout.attemptId = 'other'),
    (c) => (c.account.status = 'revoked'),
    (c) => (c.account.personId = 'other'),
    (c) => (c.person.mergedInto = 'other'),
    (c) => c.docs.delete('_membershipTestActivationHistory/' + c.pid),
    (c) =>
      (c.docs.get('membershipApplications/' + c.checkout.applicationId).applicantPersonId = 'other')
  ]) {
    const c = setup();
    change(c);
    await assert.rejects(T.check(c.db, c.tx, c.checkout, c.options), { status: 409 });
  }
});
test('expiry windows cannot be extended by client flags, future approvals or altered private authorisation', async () => {
  assert.equal(
    T.windowValid(
      {
        approvedAt: new Date(now + 1).toISOString(),
        expiresAt: new Date(now + 1000).toISOString()
      },
      now,
      10000
    ),
    false
  );
  const c = setup();
  c.fixture.expiresAt = new Date(now + 8 * 86400000).toISOString();
  await assert.rejects(T.check(c.db, c.tx, c.checkout, c.options), { status: 409 });
  const other = setup();
  other.permit.notes = 'changed';
  await assert.rejects(T.check(other.db, other.tx, other.checkout, other.options), { status: 409 });
  const demo = setup();
  demo.db.projectId = 'demo-mwa-payments';
  assert.equal(
    await T.check(demo.db, demo.tx, demo.checkout, { mode: 'test', allowTestActivation: true }),
    null
  );
  await assert.rejects(T.check(demo.db, demo.tx, demo.checkout, { mode: 'test' }), { status: 409 });
  assert.equal(await T.check(c.db, c.tx, c.checkout, { mode: 'live' }), null);
});

test('delayed rollover and officer activation recheck the same current permit, including revoked/expired replay', async () => {
  const c = setup(),
    member = {
      id: c.fixture.membershipId,
      syntheticTestActivation: { fixtureId: c.fid, permitId: c.pid, testOnly: true }
    };
  await T.recheck(c.db, c.tx, member, c.checkout.applicationId, now, c.options);
  await assert.rejects(T.recheck(c.db, c.tx, member, 'other-checkout', now, c.options), {
    status: 409
  });
  c.permit.active = false;
  await assert.rejects(T.recheck(c.db, c.tx, member, c.checkout.applicationId, now, c.options), {
    status: 409
  });
  const expired = setup();
  await assert.rejects(
    T.recheck(
      expired.db,
      expired.tx,
      member,
      expired.checkout.applicationId,
      now + 3600001,
      expired.options
    ),
    { status: 409 }
  );
  assert.equal(await T.recheck(null, null, { id: 'ordinary' }, 'anything', now), undefined);
});
