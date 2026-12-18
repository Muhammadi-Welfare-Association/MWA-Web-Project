'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('./community-recording-model');

const person = (id, first, last, email = '', mobile = '', extra = {}) => ({
  id,
  profile: { firstName: first, lastName: last, email, mobile },
  ...extra
});
const facts = (contact, more = {}) => ({
  contact,
  byEmail: [],
  byMobile: [],
  staffEmail: false,
  loginOwners: [],
  sameName: [],
  ...more
});
const ali = { name: 'Ali  Raza', email: 'ali@example.org', mobile: '', suburb: '' };

test('an exact name and contact match to one person is recorded against them', () => {
  const p = person('p1', 'ali', 'RAZA', 'ali@example.org');
  assert.deepEqual(R.decide(facts(ali, { byEmail: [p] })), { action: 'record', personId: 'p1' });
  // A new mobile is offered as a suggestion only.
  const withMobile = { ...ali, mobile: '+61400000001' };
  assert.deepEqual(R.decide(facts(withMobile, { byEmail: [p] })), {
    action: 'record',
    personId: 'p1',
    suggestion: { mobile: '+61400000001' }
  });
});

test('conflicting, shared, staff, merged and sign-in bound contacts go to the queue', () => {
  const a = person('a', 'Ali', 'Raza', 'ali@example.org'),
    b = person('b', 'Ali', 'Raza', '', '+61400000001');
  const both = { ...ali, mobile: '+61400000001' };
  assert.equal(R.decide(facts(both, { byEmail: [a], byMobile: [b] })).reason, 'contact-conflict');
  assert.equal(R.decide(facts(ali, { byEmail: [a, b] })).reason, 'shared-contact');
  assert.equal(
    R.decide(facts(ali, { byEmail: [person('c', 'Sara', 'Khan', 'ali@example.org')] })).reason,
    'name-differs'
  );
  assert.equal(R.decide(facts(ali, { staffEmail: true, byEmail: [a] })).reason, 'staff-contact');
  assert.equal(
    R.decide(facts(ali, { byEmail: [{ ...a, mergedInto: 'z' }] })).reason,
    'merged-person'
  );
  assert.equal(
    R.decide(facts(ali, { byEmail: [a], loginOwners: ['other'] })).reason,
    'account-contact'
  );
  assert.equal(R.decide(facts(ali, { loginOwners: ['other'] })).reason, 'account-contact');
});

test('no match creates a person; the same name only flags a possible duplicate', () => {
  const created = R.decide(facts({ ...ali, suburb: 'Austral' }));
  assert.equal(created.action, 'create');
  assert.deepEqual(created.profile, {
    firstName: 'Ali',
    lastName: 'Raza',
    preferredName: '',
    email: 'ali@example.org',
    mobile: '',
    suburb: 'Austral'
  });
  assert.equal(created.duplicates, undefined);
  const dup = R.decide(
    facts(ali, {
      sameName: [
        person('d', 'Ali', 'Raza', 'other@example.org'),
        person('e', 'Ali', 'Raza', '', '', { mergedInto: 'd' }),
        person('f', 'Alia', 'Raza')
      ]
    })
  );
  assert.deepEqual(dup.duplicates, ['d']);
  assert.equal(R.decide(facts({ ...ali, name: 'Ali' })).reason, 'single-name');
});

test('sources say who the person is, and skip test, anonymous and repeat records', () => {
  assert.deepEqual(
    R.contact('niaz-sponsor', {
      verification: 'coordinator-recorded',
      name: 'Sara Khan',
      email: 'SARA@example.org',
      phone: '0400 000 002'
    }),
    { name: 'Sara Khan', email: 'sara@example.org', mobile: '+61400000002', suburb: '' }
  );
  assert.equal(
    R.contact('niaz-sponsor', { verification: 'verified-contact', name: 'Sara Khan' }).skip,
    'not-coordinator'
  );
  assert.equal(
    R.contact('niaz-eoi', { applicantName: 'Other Name' }, { sponsor: { name: 'Sara Khan' } })
      .queue,
    'source-review'
  );
  assert.equal(
    R.contact('enquiry', { name: 'A B', email: 'a@b.org', status: 'spam' }).skip,
    'spam'
  );
  assert.equal(
    R.contact('event-contact', { contactName: 'A B', seriesIndex: 3 }).skip,
    'repeat-date'
  );
  assert.equal(
    R.contact('donation', { name: 'A B', email: 'a@b.org', sandbox: true }).skip,
    'test'
  );
  assert.equal(R.contact('donation', { name: 'A B', email: 'a@b.org' }).skip, 'test');
  assert.equal(
    R.contact('donation', { livemode: true, anonymous: true, name: 'A B' }).skip,
    'anonymous'
  );
  assert.equal(R.contact('enquiry', { name: '', email: 'a@b.org' }).skip, 'anonymous');
  assert.equal(R.contact('enquiry', { name: 'A B' }).skip, 'no-contact');
  assert.equal(R.contact('registration-response', {}, {}).skip, 'no-contact-mapping');
  assert.equal(
    R.contact(
      'registration-response',
      {},
      { evidence: { names: ['Zahra Ali'], emails: ['z@example.org'], mobiles: [] } }
    ).email,
    'z@example.org'
  );
});

test('enquiry topics, response ids and the queue view', () => {
  assert.equal(R.kindOf('enquiries', { topic: 'Tutoring' }), 'education-enquiry');
  assert.equal(R.kindOf('enquiries', { topic: 'Saturday School' }), 'education-enquiry');
  assert.equal(R.kindOf('enquiries', { topic: 'Volunteering' }), 'enquiry');
  const id = R.responseId('8f1d2c3b-0000-4000-8000-000000000001', 'resp1');
  assert.deepEqual(R.splitResponse(id), {
    formId: '8f1d2c3b-0000-4000-8000-000000000001',
    id: 'resp1'
  });
  assert.equal(R.splitResponse('bad'), null);
  assert.equal(R.SOURCES.enquiry.mode, 'queue');
  assert.equal(R.SOURCES['event-contact'].mode, 'queue');
  assert.equal(R.SOURCES['education-enquiry'].mode, 'auto');
  const view = R.queueView(
    {
      kind: 'enquiry',
      reason: 'needs-confirmation',
      status: 'open',
      contact: { name: 'A B', email: 'a@b.org' },
      topic: 'Volunteering',
      body: 'private message',
      amountCents: 5000
    },
    'q1'
  );
  assert.equal(view.topic, 'Volunteering');
  assert.equal(JSON.stringify(view).includes('private message'), false);
  assert.equal(JSON.stringify(view).includes('5000'), false);
});
