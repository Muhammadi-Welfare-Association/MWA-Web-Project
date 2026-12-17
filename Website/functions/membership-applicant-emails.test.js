const test = require('node:test'),
  assert = require('node:assert/strict'),
  { compose, outdated } = require('./membership-applicant-emails'),
  { refereesNeeded } = require('./membership-meeting');
const fee = {
    currency: 'AUD',
    totalCents: 14000,
    annualFeeCents: 12000,
    joiningFeeCents: 2000,
    period: { label: '2026-2027', endDate: '2027-06-30' }
  },
  now = Date.parse('2026-12-17T02:00:00Z'),
  app = {
    state: 'approved_pending_payment',
    feeSnapshot: fee,
    referralPathway: 'two_known',
    referrals: [
      { slot: 1, referrerNameSnapshot: 'PRIVATE-REFEREE', verificationNotes: 'PRIVATE-NOTE' }
    ],
    decision: { reason: 'PRIVATE-REASON' }
  };
test('applicant emails use the approved wording and never reveal referees, notes or reasons', () => {
  for (const kind of ['received', 'referee', 'approved', 'rejected']) {
    const mail = compose(kind, app, { firstName: 'Zara' }, { online: true });
    assert.match(mail.body, /^Assalamu Alaikum Zara,\n\n/);
    assert.match(mail.body, /Membership Secretary\nMuhammadi Welfare Association$/);
    assert.doesNotMatch(mail.subject + mail.body, /PRIVATE/);
  }
  const body = (kind, extra = {}, options = { online: true }) =>
    compose(kind, { ...app, ...extra }, { firstName: 'Zara' }, options).body;
  assert.match(body('received'), /will check your referees/);
  assert.match(body('received', { referralPathway: 'assistance_needed' }), /find two members/);
  assert.match(body('received', { referralPathway: 'one_known' }), /find a second member/);
  assert.match(
    body('approved'),
    /Joining fee: \$20\.00\nAnnual fee for 2026-2027: \$120\.00\nTotal: \$140\.00/
  );
  assert.match(body('approved'), /Sign in to My MWA to pay:/);
  assert.doesNotMatch(body('approved', {}, { online: false }), /my-mwa/);
  assert.match(body('rejected'), /has not approved it at this time/);
  assert.match(body('referee'), /arrange a short meeting in person/);
});
test('a missed-call email says how many referees are needed, and stops once none are', () => {
  const ref = (verificationStatus, category = 'ordinary') => ({
      referrerMembershipId: 'm',
      referrerNameSnapshot: 'PRIVATE-REFEREE',
      referrerCategorySnapshot: category,
      verificationStatus
    }),
    open = (...referrals) => ({ state: 'pending_referral_verification', referrals });
  for (const [needed, application] of [
    [2, open()],
    [2, open({ verificationStatus: 'assistance_requested' }, ref('not_verified'))],
    [1, open(ref('verified'), ref('not_verified'))],
    [1, open(ref('pending', 'honorary'), ref('pending', 'honorary'))],
    [0, open(ref('pending'), ref('verified', 'honorary'))]
  ]) {
    assert.equal(refereesNeeded(application), needed);
    assert.equal(outdated('contact', application, now), needed ? null : 'application-moved-on');
    if (!needed) continue;
    const { body } = compose('contact', application, { firstName: 'Zara' });
    assert.match(body, needed > 1 ? /needs two referees/ : /needs one more referee/);
    assert.match(body, /reply to this email/);
    assert.match(body, /81–89 Clifton Avenue, Kemps Creek NSW 2178/);
    assert.doesNotMatch(body, /PRIVATE/);
  }
  assert.equal(outdated('contact', { ...open(), state: 'rejected' }, now), 'application-moved-on');
});
test('names cannot add links or lines to an email', () => {
  const body = compose('rejected', app, { firstName: 'A\r\nhttps://bad.example' }).body;
  assert.doesNotMatch(body, /https:|bad\.example/);
  assert.match(compose('rejected', app, {}).body, /^Assalamu Alaikum,\n/);
});
test('an email is out of date once its step has passed or the fee year has ended', () => {
  assert.equal(outdated('approved', app, now), null);
  assert.equal(outdated('approved', { ...app, state: 'approved' }, now), 'application-moved-on');
  assert.equal(
    outdated('approved', app, Date.parse('2027-07-02T02:00:00Z')),
    'fee-review-required'
  );
  assert.equal(outdated('received', app, now), 'application-moved-on');
  assert.equal(outdated('rejected', app, now), 'application-moved-on');
  const open = { state: 'referral_correction_required', referrals: [] };
  assert.equal(outdated('received', open, now), null);
  assert.equal(outdated('referee', open, now), 'application-moved-on');
  assert.equal(
    outdated('referee', { ...open, referrals: [{ verificationStatus: 'not_verified' }] }, now),
    null
  );
  assert.equal(outdated('received', undefined, now), 'application-missing');
});
