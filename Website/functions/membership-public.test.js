const test = require('node:test'),
  assert = require('node:assert/strict'),
  P = require('./membership-public');
const benefit = (over) => ({
  id: 'b',
  title: 'Hall hire discount',
  description: 'Members pay less to hire the hall.',
  module: 'documents',
  eligibility: 'paid-current',
  categories: ['ordinary'],
  effectiveFrom: '2027-01-01',
  effectiveUntil: null,
  displayOrder: 1,
  enabled: true,
  promotion: true,
  url: '/private-link',
  discountRule: { kind: 'percentage', value: 1000 },
  ...over
});
test('only enabled, promoted benefits in effect today are public, as title and description', () => {
  const shown = P.promoted(
    [
      benefit({ id: 'z', displayOrder: 2, title: 'Second' }),
      benefit({ id: 'a', displayOrder: 0, title: 'First' }),
      benefit({ id: 'off', enabled: false }),
      benefit({ id: 'quiet', promotion: false }),
      benefit({ id: 'later', effectiveFrom: '2027-03-01' }),
      benefit({ id: 'ended', effectiveUntil: '2027-01-31' })
    ],
    '2027-02-01'
  );
  assert.deepEqual(
    shown.map((b) => b.title),
    ['First', 'Second']
  );
  assert.deepEqual(Object.keys(shown[0]), ['title', 'description']);
  assert.deepEqual(P.promoted(null, '2027-02-01'), []);
});
test('fees use the current Ordinary new-member quote, with the joining fee only when enabled', () => {
  const now = Date.parse('2027-08-10T01:00:00Z');
  assert.deepEqual(P.fees([], now), {
    annualFeeCents: 14000,
    joiningFeeCents: 0,
    yearStart: '2027-07-01',
    yearEnd: '2028-06-30'
  });
  const later = {
    versionId: 'v2027',
    effectiveFromYear: 2027,
    annualFeeCents: 15000,
    joiningFeeEnabled: true,
    joiningFeeCents: 2500
  };
  assert.equal(P.fees([later], now).joiningFeeCents, 2500);
  assert.equal(P.fees([{ ...later, joiningFeeEnabled: false }], now).joiningFeeCents, 0);
  assert.throws(() => P.fees([{ ...later, annualFeeCents: -1 }], now));
});
test('the public answer is cached for five minutes and only answers GET', async () => {
  P.reset();
  let reads = 0;
  const db = {
    collection: () => ({
      orderBy: () => ({
        limit: () => ({
          get: async () => {
            reads++;
            return { size: 0, docs: [] };
          }
        })
      })
    })
  };
  const res = () => {
    const r = { headers: {}, code: 200 };
    r.set = (k, v) => (r.headers[k] = v);
    r.status = (c) => ((r.code = c), r);
    r.json = (body) => ((r.body = body), r);
    return r;
  };
  const now = Date.parse('2027-08-10T01:00:00Z');
  const first = await P.serve(db, { method: 'GET' }, res(), { now, enabled: false });
  assert.equal(first.headers['Cache-Control'], 'public, max-age=300');
  assert.deepEqual(first.body.benefits, []);
  assert.equal(first.body.fees.annualFeeCents, 14000);
  await P.serve(db, { method: 'GET' }, res(), { now: now + P.TTL - 1, enabled: false });
  assert.equal(reads, 1);
  await P.serve(db, { method: 'GET' }, res(), { now: now + P.TTL, enabled: false });
  assert.equal(reads, 2);
  assert.equal((await P.serve(db, { method: 'POST' }, res(), { now })).code, 405);
  P.reset();
});
