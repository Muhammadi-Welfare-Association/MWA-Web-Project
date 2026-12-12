const test = require('node:test'),
  assert = require('node:assert/strict'),
  M = require('./my-mwa-model');
const token = {
    uid: 'u',
    email: 'test@example.invalid',
    email_verified: true,
    auth_time: 1000,
    firebase: { sign_in_provider: 'password' }
  },
  user = { uid: 'u', email: 'test@example.invalid', emailVerified: true };
test('activation requires independently verified, current Auth identity and recent sign-in', () => {
  assert.equal(M.identity(token, user, { recent: true, now: 1100000 }).email, user.email);
  for (const [t, u] of [
    [{ ...token, email_verified: false }, user],
    [token, { ...user, disabled: true }],
    [token, { ...user, email: 'other@example.invalid' }],
    [{ ...token, firebase: { sign_in_provider: 'anonymous' } }, user],
    [{ ...token, auth_time: 1 }, user]
  ])
    assert.throws(() => M.identity(t, u, { recent: true, now: 1100000 }));
  assert.equal(
    M.identity(
      {
        ...token,
        email_verified: false,
        phone_number: '+61412345678',
        firebase: { sign_in_provider: 'phone' }
      },
      { ...user, emailVerified: false, phoneNumber: '+61412345678' }
    ).mobile,
    '+61412345678'
  );
  const replayed = {
    ...token,
    auth_time: 1100,
    mwaPasswordLogin: true,
    mwaPasswordVerifiedAt: 1,
    firebase: { sign_in_provider: 'custom' }
  };
  assert.throws(() => M.identity(replayed, user, { recent: true, now: 1100000 }), { status: 401 });
});
test('untrusted profile contacts and membership flags cannot become account identity or entitlements', () => {
  const profile = M.registration(
    {
      privacyAccepted: true,
      profile: {
        firstName: 'Test',
        lastName: 'Person',
        email: 'victim@example.invalid',
        mobile: '+61499999999',
        financial: true,
        role: 'admin'
      }
    },
    { email: user.email, mobile: '' }
  );
  assert.equal(profile.email, user.email);
  assert.equal(profile.mobile, '');
  assert.equal(profile.financial, undefined);
  assert.equal(profile.role, undefined);
  assert.throws(() => M.registration({ profile }, { email: user.email, mobile: '' }));
});
test('non-members and imported paid/active flags receive no member details or benefits', () => {
  for (const record of [
    null,
    { id: 'm', personId: 'p', status: 'active', financial: true, membershipNumber: '0001' }
  ]) {
    const result = M.membershipProjection(record, null, 'p');
    assert.equal(result.canReadMemberDetails, false);
    assert.deepEqual(result.benefits, []);
    assert.equal(result.membership, undefined);
  }
  const record = {
      category: 'ordinary',
      id: 'm',
      personId: 'p',
      status: 'approved',
      membershipNumber: '0001'
    },
    decision = { state: 'approved', category: 'ordinary', personId: 'p', membershipId: 'm' };
  const result = M.membershipProjection(record, decision, 'p');
  assert.equal(result.canReadMemberDetails, true);
  assert.equal(result.membership.membershipNumber, '0001');
  assert.deepEqual(result.benefits, []);
  assert.equal(result.financialStatus, 'not-confirmed');
  assert.equal(
    M.membershipProjection({ ...record, status: 'suspended' }, decision, 'p').canReadMemberDetails,
    false
  );
  assert.equal(
    M.membershipProjection(record, { ...decision, personId: 'other' }, 'p').canReadMemberDetails,
    false
  );
});

test('Honorary category needs verified award evidence; unknown categories cannot unlock membership', () => {
  const record = {
      id: 'honorary-member',
      personId: 'p',
      category: 'honorary',
      status: 'approved',
      membershipNumber: 'H001'
    },
    decision = { state: 'approved', category: 'honorary', personId: 'p', membershipId: record.id };
  assert.equal(M.membershipProjection(record, decision, 'p').canReadMemberDetails, false);
  const awarded = {
    ...decision,
    admissionType: 'honorary-award',
    award: {
      verified: true,
      executiveCommitteeNominationReference: 'EC resolution',
      generalMeetingResolutionReference: 'General meeting resolution',
      resolutionType: 'ordinary'
    }
  };
  const result = M.membershipProjection(record, awarded, 'p');
  assert.equal(result.canReadMemberDetails, true);
  assert.equal(result.votingAllowed, false);
  assert.equal(result.officeHoldingAllowed, false);
  assert.deepEqual(result.benefits, []);
  assert.equal(
    M.membershipProjection({ ...record, category: null }, awarded, 'p').canReadMemberDetails,
    false
  );
});
