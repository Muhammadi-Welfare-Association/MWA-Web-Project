const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('./membership-reports');
test('financial reporting separates due balances, future charges, invalid periods and reconciled receipts', () => {
  const periods = [
      {
        expectedCents: 14000,
        verifiedPaidCents: 5000,
        startDate: '2027-07-01',
        assessedLateFeeCents: 1000,
        waivedLateFeeCents: 200,
        verifiedLateFeePaidCents: 100
      },
      { expectedCents: 14000, verifiedPaidCents: 0, startDate: '2028-07-01' },
      { expectedCents: 100, verifiedPaidCents: 200, startDate: '2027-07-01' }
    ],
    allocations = [
      { referenceId: 'ok', amountCents: 5000, currency: 'AUD', method: 'cash' },
      { referenceId: 'refund', amountCents: 1000, currency: 'AUD', method: 'cash' },
      { referenceId: 'missing', amountCents: 100, currency: 'AUD', method: 'cash' }
    ],
    refs = [
      {
        id: 'ok',
        method: 'cash',
        sourceTotalCents: 6000,
        allocatedCents: 5000,
        receivedDate: '2027-07-01'
      },
      {
        id: 'refund',
        method: 'cash',
        sourceTotalCents: 1000,
        allocatedCents: 1000,
        receivedDate: '2027-07-01',
        refunded: true
      }
    ];
  assert.deepEqual(R.money(periods, allocations, refs, '2027-08-02'), {
    recordedAnnualOutstandingCents: 9000,
    recordedLateOutstandingCents: 700,
    verifiedReceivedCents: 5000,
    heldReceiptCount: 2,
    periodReviewCount: 1
  });
});
