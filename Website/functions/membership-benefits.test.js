const test = require('node:test'),
  assert = require('node:assert/strict'),
  B = require('./membership-benefits');
const item = {
  id: 'benefit',
  title: 'Approved benefit',
  description: 'Only approved text',
  module: 'venue',
  eligibility: 'paid-current',
  categories: ['ordinary'],
  effectiveFrom: '2027-01-01',
  effectiveUntil: null,
  displayOrder: 1,
  enabled: true,
  promotion: false,
  url: '/venue',
  discountRule: { kind: 'percentage', value: 500 }
};
const input = {
  operationId: 'op',
  revision: 0,
  approved: true,
  approvalReference: 'EC resolution',
  items: [item]
};
test('benefits require explicit approval, safe links, unique IDs, dates and financial discount eligibility', () => {
  assert.equal(B.clean(input).items[0].discountRule.value, 500);
  for (const change of [
    { url: 'javascript:alert(1)' },
    { url: '//host.invalid' },
    { url: 'https://user:password@host.invalid' },
    { eligibility: 'admitted' },
    { effectiveUntil: '2026-12-31' },
    { discountRule: { kind: 'percentage', value: 10001 } },
    { title: 'bad' + String.fromCharCode(0) }
  ])
    assert.throws(() => B.clean({ ...input, items: [{ ...item, ...change }] }));
  assert.throws(() => B.clean({ ...input, approved: false }));
  assert.throws(() => B.clean({ ...input, items: [item, item] }));
});
test('benefit selection respects effective dates, categories and confirmed finances without a voting-tenure gate', () => {
  assert.equal(
    B.eligible([item], { category: 'ordinary', financial: false, today: '2027-01-02' }).length,
    0
  );
  assert.equal(
    B.eligible([item], { category: 'ordinary', financial: true, today: '2027-01-02' }).length,
    1
  );
  assert.equal(
    B.eligible([item], { category: 'honorary', financial: true, today: '2027-01-02' }).length,
    0
  );
  assert.equal(
    B.eligible([item], { category: 'ordinary', financial: true, today: '2026-12-31' }).length,
    0
  );
  assert.equal(
    B.eligible([{ ...item, eligibility: 'admitted', discountRule: { kind: 'none', value: 0 } }], {
      category: 'ordinary',
      financial: false,
      today: '2027-01-02'
    }).length,
    1
  );
});
