const test = require('node:test'),
  assert = require('node:assert/strict'),
  L = require('./membership-daily-ledger-model');
const cash = (allocationId, receivedDate, amountCents) => ({
    allocationId,
    receivedDate,
    amountCents
  }),
  p = (v) =>
    L.project({
      year: 2027,
      principalCents: 14000,
      dailyRateCents: 100,
      asOfDate: '2027-08-10',
      ...v
    });
test('partial receipts cover principal first and stop accrual on its actual clearing date', () => {
  const first = p({ receipts: [cash('one', '2027-08-01', 5000)] });
  assert.equal(first.principalDueCents, 9000);
  assert.equal(first.lateFeeDueCents, 1000);
  assert.equal(first.payableCents, 10000);
  assert.equal(first.fullyPaid, false);
  const cleared = p({
    receipts: [cash('one', '2027-08-01', 5000), cash('two', '2027-08-03', 9000)]
  });
  assert.equal(cleared.principalPaidOn, '2027-08-03');
  assert.equal(cleared.lateFeeDueCents, 300);
  assert.equal(cleared.principalDueCents, 0);
  const paid = p({
    receipts: [
      cash('late', '2027-08-09', 300),
      cash('two', '2027-08-03', 9000),
      cash('one', '2027-08-01', 5000)
    ]
  });
  assert.equal(paid.fullyPaid, true);
  assert.equal(paid.lateFeeCents, 300);
  assert.equal(paid.parts[2].lateFeeCents, 300);
});
test('an EC waiver clears accrued fees without changing paid or owed principal', () => {
  const waived = p({
    maximumWaivedCents: 1000,
    receipts: [cash('principal', '2027-08-01', 14000)]
  });
  assert.equal(waived.waivedLateFeeCents, 100);
  assert.equal(waived.principalPaidCents, 14000);
  assert.equal(waived.fullyPaid, true);
  assert.equal(p({ maximumWaivedCents: 1000, receipts: [] }).principalDueCents, 14000);
  assert.throws(
    () =>
      p({
        maximumWaivedCents: 1000,
        receipts: [cash('principal', '2027-08-01', 14000), cash('fee', '2027-08-02', 100)]
      }),
    /Reconcile the excess/
  );
});
test('cessation caps accrued debt, zero rates preserve totals and receipt evidence cannot be duplicated or postdated', () => {
  const old = p({ asOfDate: '2028-04-01', receipts: [cash('return', '2028-04-01', 14000)] });
  assert.equal(old.lateFeeDueCents, 6100);
  assert.equal(old.chargeableDays, 61);
  const zero = p({ dailyRateCents: 0, receipts: [cash('principal', '2027-08-01', 14000)] });
  assert.equal(zero.fullyPaid, true);
  assert.throws(
    () => p({ receipts: [cash('same', '2027-08-01', 1), cash('same', '2027-08-01', 1)] }),
    { status: 409 }
  );
  assert.throws(() => p({ receipts: [cash('future', '2027-08-11', 14000)] }), { status: 409 });
});

test('a verified zero-principal date is stable on later reads', () => {
  const q = p({ principalCents: 0, principalDateForZero: '2027-07-01', asOfDate: '2028-04-01' });
  assert.equal(q.principalPaidOn, '2027-07-01');
  assert.equal(q.grossLateFeeCents, 0);
  assert.equal(q.fullyPaid, true);
  assert.throws(() => p({ principalCents: 0, principalDateForZero: '2027-08-11' }), {
    status: 409
  });
});
