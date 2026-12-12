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
