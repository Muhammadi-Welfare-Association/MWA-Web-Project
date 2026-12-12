const test = require('node:test'),
  assert = require('node:assert/strict'),
  M = require('./membership-reinstatement-model');
test('reinstatement requires an explanation and membership dues cannot be waived', () => {
  assert.throws(() => M.explanation(' '), { status: 400 });
  assert.equal(M.explanation(' Please reinstate me. '), 'Please reinstate me.');
  const lines = [
    { expectedCents: 12000, verifiedPaidCents: 2000 },
    { expectedCents: 14000, verifiedPaidCents: 0 }
  ];
  assert.equal(M.total(lines).totalCents, 24000);
  assert.throws(() => M.total(lines, { membershipWaiverCents: 1 }), { status: 400 });
  assert.throws(() => M.total([{ expectedCents: 100, verifiedPaidCents: 101 }]), { status: 409 });
  assert.throws(() => M.total(lines, { lateFeeCents: 100, waivedLateFeeCents: 101 }), {
    status: 400
  });
  const waived = M.total(lines, { lateFeeCents: 2500, waivedLateFeeCents: 2500 });
  assert.equal(waived.membershipFeeCents, 24000);
  assert.equal(waived.totalCents, 24000);
  assert.equal(waived.waivedLateFeeCents, 2500);
});
test('reinstatement is confined to proved annual nonpayment cessation, not disciplinary or imported flags', () => {
  const member = { category: 'ordinary', status: 'ceased', personId: 'p' },
    previous = { state: 'approved', category: 'ordinary', membershipId: 'm', personId: 'p' },
    decision = {
      state: 'ceased',
      category: 'ordinary',
      membershipId: 'm',
      personId: 'p',
      reason: 'annual-fee-nonpayment',
      previousAdmissionDecisionId: 'a',
      overduePeriodId: 'period',
      effectiveDate: '2024-10-01'
    };
  assert.equal(M.cessation(member, decision, previous, 'm', '2026-12-11'), true);
  assert.equal(
    M.cessation(member, { ...decision, reason: 'disciplinary' }, previous, 'm', '2026-12-11'),
    false
  );
  assert.equal(M.cessation(member, decision, null, 'm', '2026-12-11'), false);
  assert.equal(
    M.cessation(member, { ...decision, effectiveDate: '2099-10-01' }, previous, 'm', '2026-12-11'),
    false
  );
  assert.equal(
    M.cessation(member, { ...decision, effectiveDate: '2024-02-31' }, previous, 'm', '2026-12-11'),
    false
  );
});
