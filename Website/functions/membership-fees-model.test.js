const test = require('node:test'),
  assert = require('node:assert/strict'),
  F = require('./membership-fees-model');
const now = Date.parse('2026-12-11T00:00:00Z');
test('approved baseline is annual AUD 140, no joining charge, July-June periods and award-only Honorary exemption', () => {
  assert.equal(F.currentYear(Date.parse('2026-06-30T13:59:59Z')), 2025);
  assert.equal(F.currentYear(Date.parse('2026-06-30T14:00:00Z')), 2026);
  const ordinary = F.quote('ordinary', 2026, 'new-member');
  assert.equal(ordinary.totalCents, 14000);
  assert.equal(ordinary.joiningFeeCents, 0);
  assert.equal(ordinary.period.startDate, '2026-07-01');
  assert.equal(ordinary.period.endDate, '2027-06-30');
  assert.equal(ordinary.period.renewalPaymentDeadlineDate, '2026-06-30');
  const honorary = F.quote('honorary', 2026, 'new-member', [
    {
      effectiveFromYear: 2026,
      versionId: 'override',
      annualFeeCents: 99900,
      joiningFeeEnabled: true,
      joiningFeeCents: 5000
    }
  ]);
  assert.equal(honorary.totalCents, 0);
  assert.equal(honorary.admissionRequired, 'verified-honorary-award');
  assert.equal(F.Policy.categories.find((c) => c.id === 'honorary').admission, 'award-only');
  assert.equal(F.Policy.categories.find((c) => c.id === 'honorary').canVote, false);
  assert.equal(F.Policy.categories.find((c) => c.id === 'honorary').canHoldOffice, false);
  assert.throws(() => F.quote('family', 2026, 'renewal'), { status: 400 });
  assert.throws(() => F.quote('ordinary', 2025, 'renewal'), { status: 400 });
});
test('future fee versions carry forward, joining applies once and earlier fee snapshots do not change', () => {
  const versions = [],
    old = F.quote('ordinary', 2026, 'new-member', versions),
    oldCopy = JSON.stringify(old);
  versions.push({
    effectiveFromYear: 2027,
    versionId: 'future-1',
    annualFeeCents: 16000,
    joiningFeeEnabled: true,
    joiningFeeCents: 2500
  });
  const planned = F.quote('ordinary', 2027, 'new-member', versions),
    plannedCopy = JSON.stringify(planned);
  assert.equal(planned.totalCents, 18500);
  assert.equal(F.quote('ordinary', 2027, 'renewal', versions).totalCents, 16000);
  assert.equal(F.quote('ordinary', 2028, 'renewal', versions).feeVersionId, 'future-1');
  versions[0] = { ...versions[0], versionId: 'future-2', annualFeeCents: 17000 };
  assert.equal(JSON.stringify(old), oldCopy);
  assert.equal(JSON.stringify(planned), plannedCopy);
  assert.equal(F.quote('ordinary', 2027, 'renewal', versions).totalCents, 17000);
  assert.equal(F.quote('ordinary', 2026, 'renewal', versions).totalCents, 14000);
});
test('fee validation is exact cents, future-only, authority-attested and ignores injected Honorary prices', () => {
  const input = {
      effectiveFromYear: 2027,
      annualFee: '140',
      joiningFeeEnabled: false,
      joiningFee: '99',
      requestId: 'request-1',
      revision: 0,
      authorityAttested: true,
      approvalReference: 'Standing fee / EC decision',
      notes: ''
    },
    value = F.clean({ ...input, honoraryFee: '140' }, { now });
  assert.equal(value.annualFeeCents, 14000);
  assert.equal(value.joiningFeeCents, 0);
  assert.equal(value.honoraryFee, undefined);
  for (const annualFee of ['-1', '1e2', '140.001', 'NaN', ''])
    assert.throws(() => F.clean({ ...input, annualFee }, { now }), { status: 400 });
  assert.equal(F.amount('140.05'), 14005);
  assert.throws(() => F.clean({ ...input, effectiveFromYear: 2026 }, { now }), { status: 409 });
  assert.throws(() => F.clean({ ...input, authorityAttested: false }, { now }), { status: 400 });
});

test('late fee starts at zero, accepts exact cents and never silently alters an annual fee quote', () => {
  assert.equal(F.Policy.baseline.dailyLateFeeCents, 0);
  const input = {
    effectiveFromYear: 2027,
    annualFee: '140',
    joiningFeeEnabled: false,
    joiningFee: '0',
    dailyLateFee: '12.50',
    requestId: 'late-config',
    revision: 0,
    authorityAttested: true,
    approvalReference: 'Approved future late-fee amount',
    notes: 'Configuration only.'
  };
  assert.equal(F.clean(input, { now }).dailyLateFeeCents, 1250);
  for (const dailyLateFee of ['-1', '1e2', '0.001', ''])
    assert.throws(() => F.clean({ ...input, dailyLateFee }, { now }), { status: 400 });
  const schedule = { ...F.Policy.baseline, effectiveFromYear: 2027, dailyLateFeeCents: 1250 };
  assert.equal(F.quote('ordinary', 2027, 'renewal', [schedule]).totalCents, 14000);
});
