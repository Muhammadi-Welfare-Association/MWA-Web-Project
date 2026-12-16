const test = require('node:test'),
  assert = require('node:assert/strict');
const M = require('./community-identity');
const row = {
  firstName: 'Test',
  lastName: 'Person',
  email: ' Test@EXAMPLE.ORG ',
  mobile: '0412 345 678',
  membershipNumber: '0007'
};
const person = (id, profile = {}) => ({ id, profile: { ...row, ...profile } });
test('contact normalisation reuses Form Insights without verifying imported contacts', () => {
  assert.equal(M.email(row.email), 'test@example.org');
  assert.equal(M.mobile(row.mobile), '+61412345678');
  assert.equal(M.mobile('+44 7700 900123'), '+447700900123');
  assert.equal(M.mobile('not a number'), '');
  assert.equal(M.email('invalid'), '');
  assert.equal(M.normalName(' TEST  Person '), 'test person');
  assert.deepEqual(
    M.contactHashes(row),
    M.contactHashes({ ...row, email: 'test@example.org', mobile: '+61412345678' })
  );
});
test('name alone never matches; contact alone cannot establish identity', () => {
  assert.equal(
    M.candidateMatches({ ...row, email: '', mobile: '' }, [person('a')]).status,
    'no-match'
  );
  assert.equal(
    M.candidateMatches({ ...row, firstName: 'Other' }, [person('a')]).status,
    'review-required'
  );
  assert.equal(M.candidateMatches(row, [person('a')]).status, 'proposed-match');
});
test('household contacts, conflicting identifiers and merged aliases require review', () => {
  for (const people of [
    [person('a'), person('b', { firstName: 'Family' })],
    [person('a', { mobile: '+61499999999' })],
    [{ ...person('a'), mergedInto: 'b' }]
  ])
    assert.equal(M.candidateMatches(row, people).status, 'review-required');
  assert.equal(
    M.candidateMatches({ ...row, personId: 'missing' }, [person('a')]).status,
    'review-required'
  );
  assert.equal(
    M.candidateMatches(row, [person('a')], [{ personId: 'a', membershipNumber: '0008' }]).status,
    'review-required'
  );
  assert.equal(
    M.candidateMatches(row, [], [{ personId: 'missing', membershipNumber: '0007' }]).status,
    'review-required'
  );
});
test('preserve leading zeros and reject numeric membership numbers; never infer financial status', () => {
  const result = M.preview([row, { ...row, membershipNumber: 7 }], [], []);
  assert.equal(result.items[0].input.membershipNumber, '0007');
  assert.equal(result.items[1].status, 'invalid');
  assert.equal(Object.hasOwn(result.items[0].input, 'financial'), false);
  assert.throws(() => M.preview([], [], []));
  assert.throws(() => M.preview(Array(501).fill(row), [], []));
});
test('file duplicate targets and shared contacts are flagged; blanks never propose clearing fields', () => {
  const result = M.preview(
    [row, { ...row, firstName: 'Family', membershipNumber: '0008' }],
    [person('a')],
    []
  );
  assert.equal(result.counts['review-required'], 2);
  const single = M.preview(
    [{ ...row, preferredName: '' }],
    [person('a', { preferredName: 'Preferred' })],
    []
  );
  assert.equal(
    single.items[0].differences.some((d) => d.field === 'preferredName'),
    false
  );
});
test('stable membership number is strong evidence only when unique and conflict-free', () => {
  const input = { ...row, email: '', mobile: '' },
    people = [person('a')];
  assert.equal(
    M.candidateMatches(input, people, [{ personId: 'a', membershipNumber: '0007' }]).status,
    'proposed-match'
  );
  assert.equal(
    M.candidateMatches(input, people, [
      { personId: 'a', membershipNumber: '0007' },
      { personId: 'a', membershipNumber: '0007' }
    ]).status,
    'review-required'
  );
});

test('security validation rejects ASCII control characters while historical multiline notes keep allowed whitespace', () => {
  const value = require('./community-identity');
  for (let code = 0; code < 32; code++) {
    const character = String.fromCharCode(code);
    assert.equal(value.hasControl('a' + character + 'b'), true);
    assert.equal(value.hasControl('a' + character + 'b', true), ![9, 10, 13].includes(code));
  }
  assert.equal(value.hasControl('A café — Arabic العربية'), false);
});
