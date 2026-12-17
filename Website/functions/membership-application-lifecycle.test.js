const test = require('node:test'),
  assert = require('node:assert/strict'),
  L = require('./membership-application-lifecycle');
const DAY = 86400000,
  now = Date.parse('2026-12-17T01:00:00Z');
test('withdrawn applicants may apply again at most twice in 12 months', () => {
  const ago = (days) => new Date(now - days * DAY).toISOString();
  assert.equal(L.reapply(null, null, now).allowed, true);
  assert.equal(L.reapply({ state: 'withdrawn' }, { withdrawals: [ago(1)] }, now).allowed, true);
  assert.equal(
    L.reapply({ state: 'withdrawn' }, { withdrawals: [ago(1), ago(100)] }, now).allowed,
    true
  );
  assert.deepEqual(
    L.reapply({ state: 'withdrawn' }, { withdrawals: [ago(1), ago(100), ago(200)] }, now),
    { allowed: false, reason: 'withdrawal-limit' }
  );
  // Withdrawals older than a year no longer count.
  assert.equal(
    L.reapply({ state: 'withdrawn' }, { withdrawals: [ago(1), ago(100), ago(400)] }, now).allowed,
    true
  );
});
test('refused applicants may apply again 12 months after the EC decision', () => {
  assert.deepEqual(L.reapply({ state: 'rejected', decidedOn: '2026-01-10' }, null, now), {
    allowed: false,
    reason: 'after-refusal',
    from: '2027-01-10'
  });
  assert.equal(L.reapply({ state: 'rejected', decidedOn: '2025-12-17' }, null, now).allowed, true);
  assert.equal(L.reapply({ state: 'rejected' }, null, now).reason, 'review');
  assert.equal(L.oneYearAfter('2028-02-29'), '2029-03-01');
  for (const state of ['pending_approval', 'approved_pending_payment', 'active'])
    assert.equal(L.reapply({ state }, null, now).allowed, false);
});
test('a draft keeps only known fields and plain text', () => {
  const draft = L.draftOf({
    pathway: 'unknown',
    fields: { street: '1 St', age: 40, extra: 'dropped' },
    previousMember: 'yes',
    declarations: ['adult', 'other']
  });
  assert.equal(draft.pathway, 'assistance_needed');
  assert.equal(draft.fields.age, '40');
  assert.equal(draft.fields.extra, undefined);
  assert.equal(draft.previousMember, null);
  assert.deepEqual(draft.declarations, ['adult']);
  assert.throws(() => L.draftOf({ fields: { street: 'a\u0007' } }), { status: 400 });
});
