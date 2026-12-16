const test = require('node:test'),
  assert = require('node:assert/strict'),
  P = require('./membership-eligibility-model');
const now = Date.parse('2026-12-12T01:00:00Z');
function fixture() {
  const record = {
      id: 'm',
      personId: 'p',
      category: 'ordinary',
      status: 'active',
      admissionDecisionId: 'admit',
      joinedAt: '2023-12-12T01:00:00Z'
    },
    decision = { admissionType: 'ordinary-payment-activation', createdAt: record.joinedAt },
    review = {
      membershipId: 'm',
      personId: 'p',
      admissionDecisionId: 'admit',
      sourceDigest: 'source',
      reviewedBy: 'officer',
      reviewedAt: new Date(now).toISOString(),
      asOfDate: '2026-12-12',
      validUntil: P.endOfSydneyDay(now),
      ordinaryTenureVerified: true,
      ordinaryMemberSince: '2023-12-12',
      allMoneyDuePaid: true,
      goodStandingConfirmed: true,
      goodStandingSince: '2023-12-12'
    };
  return {
    record,
    decision,
    review,
    sourceDigest: 'source',
    financialCurrent: true,
    admitted: true,
    now
  };
}
function assess(value) {
  const result = P.assessment(value);
  assert.deepEqual(result.voting, result.ecElectionVoting);
  return result;
}
test('EC and general-meeting votes share the same 12-month rule and calendar countdowns', () => {
  const f = fixture();
  f.record.joinedAt = '2026-11-12T01:00:00Z';
  f.decision.createdAt = f.record.joinedAt;
  f.review = null;
  const r = assess(f);
  assert.equal(r.voting.status, 'not_yet_eligible');
  assert.equal(r.voting.eligibleFrom, '2027-11-12');
  assert.deepEqual(r.voting.tenureRemaining, { months: 11, days: 0 });
  assert.deepEqual(r.officeHolding.tenureRemaining, { months: 23, days: 0 });
  assert.deepEqual(P.remaining('2026-12-12', '2027-03-12'), { months: 3, days: 0 });
  assert.deepEqual(P.remaining('2027-01-31', '2027-02-28'), { months: 1, days: 0 });
  assert.deepEqual(P.remaining('2026-12-12', '2026-12-13'), { months: 0, days: 1 });
  assert.equal(P.remaining('2026-12-12', '2026-12-12'), null);
});
test('positive tags require fresh protected dues/tenure review and current financial evidence', () => {
  const f = fixture();
  assert.equal(assess(f).voting.status, 'eligible');
  assert.equal(assess(f).officeHolding.status, 'eligible');
  for (const changes of [
    { review: null },
    { sourceDigest: 'changed' },
    { financialCurrent: false },
    { identityHold: true },
    { review: { ...f.review, reviewedBy: null } },
    { review: { ...f.review, validUntil: new Date(now).toISOString() } }
  ]) {
    const r = assess({ ...f, ...changes });
    assert.notEqual(r.voting.status, 'eligible');
    assert.notEqual(r.officeHolding.status, 'eligible');
  }
  assert.equal(
    assess({ ...f, review: { ...f.review, allMoneyDuePaid: false } }).voting.status,
    'not_eligible'
  );
  assert.equal(
    assess({ ...f, review: { ...f.review, goodStandingConfirmed: false } }).officeHolding.status,
    'review_required'
  );
  const changed = assess({ ...f, review: { ...f.review, goodStandingSince: '2025-12-12' } });
  assert.equal(changed.officeHolding.status, 'not_yet_eligible');
  assert.deepEqual(changed.officeHolding.tenureRemaining, { months: 12, days: 0 });
});
test('Honorary/nonmember flags and pre-cessation tenure never grant rights', () => {
  const f = fixture();
  assert.equal(
    assess({ ...f, record: { ...f.record, category: 'honorary' } }).voting.status,
    'not_eligible'
  );
  assert.equal(assess({ ...f, admitted: false }).officeHolding.status, 'not_eligible');
  const r = assess({
    ...f,
    record: { ...f.record, reinstatedAt: '2026-01-01T01:00:00Z' },
    decision: { admissionType: 'ordinary-reinstatement' }
  });
  assert.equal(r.voting.status, 'review_required');
  assert.equal(r.voting.reason, 'reinstatement-voting-tenure-unresolved');
  assert.equal(r.officeHolding.status, 'not_yet_eligible');
  assert.equal(r.officeHolding.eligibleFrom, '2028-01-01');
});
test('review expiry and refresh follow Sydney midnight across daylight-saving boundaries', () => {
  for (const value of ['2026-12-12T01:00:00Z', '2026-04-04T13:00:00Z', '2026-10-03T14:00:00Z']) {
    const n = Date.parse(value),
      end = Date.parse(P.endOfSydneyDay(n));
    assert.ok(end > n);
    assert.ok(end - n <= 25 * 3600000);
    const day = require('./membership-fees-model').sydneyDate;
    assert.equal(day(end - 1), day(n));
    assert.notEqual(day(end), day(n));
  }
  assert.equal(P.endOfSydneyDay(Date.parse('2026-04-04T13:00:00Z')), '2026-04-05T14:00:00.000Z');
  assert.equal(P.anniversary('2024-02-29', 1), '2025-03-01');
});

test('expiry removes positive clearance but retains verified dates for an honest minimum-tenure countdown', () => {
  const f = fixture();
  f.record.joinedAt = '2026-03-12T01:00:00Z';
  f.decision.admissionType = 'reviewed-historical-admission';
  f.review = {
    ...f.review,
    ordinaryMemberSince: '2026-03-12',
    goodStandingSince: '2026-03-12',
    reviewedAt: '2026-12-11T01:00:00Z',
    asOfDate: '2026-12-11',
    validUntil: '2026-12-11T13:00:00Z'
  };
  const r = assess(f);
  assert.equal(r.voting.status, 'not_yet_eligible');
  assert.deepEqual(r.voting.tenureRemaining, { months: 3, days: 0 });
  assert.equal(r.officeHolding.status, 'not_yet_eligible');
  assert.deepEqual(r.officeHolding.tenureRemaining, { months: 15, days: 0 });
});

test('renewal carries original admission countdowns and cannot clear reinstatement tenure holds', () => {
  const now = Date.parse('2027-07-01T01:00:00Z'),
    record = {
      id: 'm',
      personId: 'p',
      category: 'ordinary',
      status: 'active',
      joinedAt: '2026-07-01',
      admissionDecisionId: 'renewal'
    },
    decision = {
      state: 'approved',
      category: 'ordinary',
      admissionType: 'ordinary-renewal-payment',
      membershipId: 'm',
      personId: 'p',
      originalAdmissionDecisionId: 'original',
      ordinaryTenureStart: '2026-07-01'
    };
  const a = require('./membership-eligibility-model').assessment({
    record,
    decision,
    admitted: true,
    financialCurrent: true,
    now
  });
  assert.equal(a.officeHolding.eligibleFrom, '2028-07-01');
  const reinstated = require('./membership-eligibility-model').assessment({
    record: { ...record, reinstatedAt: '2027-06-01' },
    decision,
    admitted: true,
    financialCurrent: true,
    now
  });
  assert.equal(reinstated.voting.reason, 'reinstatement-voting-tenure-unresolved');
  assert.equal(reinstated.officeHolding.eligibleFrom, '2029-06-01');
});
