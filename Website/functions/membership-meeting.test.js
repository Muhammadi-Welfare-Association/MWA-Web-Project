const test = require('node:test'),
  assert = require('node:assert/strict'),
  M = require('./membership-meeting');
const meeting = () => ({
  status: 'completed',
  method: 'in-person',
  attested: true,
  recordedBy: 'secretary',
  recordedAt: new Date().toISOString(),
  meetingDate: M.sydneyToday(),
  revision: 1,
  notes: 'Met applicant in person at MWA.'
});
const refs = () =>
  [1, 2].map((slot) => ({
    slot,
    referrerCategorySnapshot: 'ordinary',
    referrerMembershipId: 'member-' + slot,
    referrerPersonId: 'person-' + slot,
    referrerNameSnapshot: 'Synthetic ' + slot,
    verificationStatus: 'verified',
    eligibilityAttested: true,
    meetingRevision: 1
  }));
test('new applications cannot become ready without in-person evidence and two named distinct referees', () => {
  const m = meeting();
  assert.equal(M.nextState([], m), 'referral_assistance_required');
  assert.equal(M.nextState(refs().slice(0, 1), m), 'referral_assistance_required');
  assert.equal(M.nextState(refs(), null), 'in_person_review_required');
  assert.equal(M.nextState(refs(), m), 'ready_for_approval');
  for (const change of [
    { method: 'existing-contact' },
    { attested: false },
    { recordedBy: null },
    { recordedAt: null },
    { meetingDate: '2999-01-01' },
    { revision: 0 }
  ])
    assert.equal(M.complete({ ...m, ...change }), false);
  for (const change of [
    { referrerNameSnapshot: null },
    { meetingRevision: 0 },
    { eligibilityAttested: false },
    { verificationStatus: 'pending' },
    { referrerMembershipId: 'member-1' },
    { referrerPersonId: 'person-1' },
    { slot: 1 }
  ]) {
    const r = refs();
    Object.assign(r[1], change);
    assert.notEqual(M.nextState(r, m), 'ready_for_approval');
  }
});
test('meeting dates use Sydney calendar days and reject invalid or future dates', () => {
  const now = Date.parse('2026-12-10T14:00:00Z');
  assert.equal(M.sydneyToday(now), '2026-12-11');
  assert.equal(M.validDate('2026-12-11', now), true);
  assert.equal(M.validDate('2026-12-12', now), false);
  assert.equal(M.validDate('2026-02-30', now), false);
});
test('two applicant nominees need no meeting; missing, refused or officer-arranged nominees do', () => {
  const own = () =>
    refs().map((r) => ({ ...r, nominationSource: 'applicant', meetingRevision: null }));
  assert.equal(M.required({ referrals: own() }), false);
  assert.equal(M.required({ referrals: own().slice(0, 1) }), true);
  assert.equal(M.required({}), true);
  for (const change of [
    { referrerMembershipId: null },
    { verificationStatus: 'not_verified' },
    { nominationSource: 'secretary' }
  ]) {
    const r = own();
    Object.assign(r[1], change);
    assert.equal(M.required({ referrals: r }), true);
  }
  // The stored flag wins, so a refusal is not cleared by verifying the same nominee again.
  assert.equal(M.required({ meetingRequired: true, referrals: own() }), true);
  assert.equal(M.satisfied({ meetingRequired: true, referrals: own() }), false);
  assert.equal(M.satisfied({ meetingRequired: true, secretaryMeeting: meeting() }), true);
  assert.equal(M.nextState(own(), null, false), 'ready_for_approval');
  assert.equal(M.nextState(own(), null, true), 'in_person_review_required');
  assert.equal(M.nextState(own(), null), 'in_person_review_required');
  const pending = own();
  pending[0].verificationStatus = 'pending';
  assert.equal(M.nextState(pending, null, false), 'pending_referral_verification');
  // Evidence gathered before a meeting was recorded does not carry over to it.
  assert.notEqual(M.nextState(own(), meeting(), false), 'ready_for_approval');
});
