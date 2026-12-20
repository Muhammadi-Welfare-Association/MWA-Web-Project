import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseVerifiedContact, verifiedFields } from './competition-entry-contact.mjs';

test('verified Australian mobile is normalised for the matching form field', () => {
  const value = normaliseVerifiedContact('mobile', '0412 345 678');
  assert.equal(value, '+61412345678');
  assert.deepEqual(
    verifiedFields(
      [
        { id: 'email', type: 'email' },
        { id: 'phone', type: 'phone' }
      ],
      'mobile',
      value
    ),
    { phone: value }
  );
});
test('verified email fills email questions only and is case normalised', () => {
  const value = normaliseVerifiedContact('email', ' Visitor@Example.org ');
  assert.equal(value, 'visitor@example.org');
  assert.deepEqual(
    verifiedFields(
      [
        { id: 'email', type: 'email' },
        { id: 'alternate', type: 'phone' }
      ],
      'email',
      value
    ),
    { email: value }
  );
});
