'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const M = require('./competition-model');
const logo = require('./fixtures/logo-design-2026-2027.draft.json');
const minimal = () => ({
  name: 'Example',
  type: 'general',
  method: 'online-submission',
  eligibility: {},
  form: { registration: [], submission: [] },
  assessment: {},
  voting: {},
  scoring: {},
  fees: {},
  ai: {}
});
test('five independently configured competition types remain drafts at creation', () => {
  for (const [type, method] of [
    ['logo-design', 'online-submission'],
    ['quran-recitation', 'in-person'],
    ['photography', 'online-submission'],
    ['islamic-knowledge', 'online-assessment'],
    ['children', 'hybrid']
  ]) {
    const c = M.cleanConfig({ ...minimal(), type, method });
    assert.equal(c.type, type);
    assert.equal(c.method, method);
    assert.equal(c.timezone, 'Australia/Sydney');
    assert.equal(c.scoring.automaticPublish, false);
  }
});
test('logo policy and scoring are configurable data', () => {
  const c = M.cleanConfig({
    ...minimal(),
    name: 'MWA Logo Design Competition',
    type: 'logo-design',
    theme: 'Faith, Unity, Service and Community',
    eligibility: {
      audience: 'public',
      geography: 'Australia',
      teamMode: 'individual',
      maxEntries: 1,
      guardianConsent: true,
      customRules: 'EC members and judges excluded; declare conflicts.'
    },
    ai: {
      policy: 'limited-disclosed',
      permitted: 'Brainstorming and minor technical help.',
      prohibited: 'Substantially AI-generated final designs.'
    },
    assessment: {
      anonymous: true,
      criteria: [
        { id: 'values', name: 'MWA values', weight: 30 },
        { id: 'original', name: 'Originality', weight: 25 },
        { id: 'visual', name: 'Visual appeal', weight: 20 },
        { id: 'versatile', name: 'Versatility', weight: 15 },
        { id: 'simple', name: 'Simplicity', weight: 10 }
      ]
    },
    voting: { enabled: true, verification: true },
    scoring: { judging: 70, voting: 30, automatic: 0, winnerCount: 1 },
    prizes: [{ id: 'winner', name: 'Winner', type: 'cash', value: 1000 }],
    schedule: {
      announcement: '2026-12-15T00:00:00+11:00',
      submissionClose: '2027-02-15T23:59:00+11:00',
      winnerAnnouncement: '2027-02-28T18:00:00+11:00'
    }
  });
  assert.equal(
    c.assessment.criteria.reduce((sum, row) => sum + row.weight, 0),
    100
  );
  assert.equal(c.scoring.voting, 30);
  assert.equal(c.prizes[0].value, 1000);
  assert.equal(c.schedule.submissionClose, '2027-02-15T12:59:00.000Z');
});
test('the full logo draft fixture validates but cannot publish itself', () => {
  const c = M.cleanConfig(logo);
  assert.equal(c.name, 'MWA Logo Design Competition');
  assert.equal(c.fees.entry, 0);
  assert.equal(c.eligibility.excludeAssignedJudges, true);
  assert.equal(c.form.registration.length, 3);
  assert.equal(c.form.submission.length, 6);
  assert.equal(c.deliverables.length, 9);
  assert.equal(c.scoring.automaticPublish, false);
  assert.deepEqual(
    c.deliverables
      .filter((item) => ['transparent-png', 'high-resolution-jpg', 'favicon-ico'].includes(item.id))
      .map((item) => item.formats),
    [['png'], ['jpg', 'jpeg'], ['ico']]
  );
});
test('certificate wording is configurable and validated', () => {
  const c = M.cleanConfig({
    ...minimal(),
    certificateTemplate: {
      message: 'For service to the community',
      signatoryName: 'MWA President',
      signatoryTitle: 'President',
      footer: 'Issued by MWA'
    }
  });
  assert.equal(c.certificateTemplate.message, 'For service to the community');
  assert.throws(
    () => M.cleanConfig({ ...minimal(), certificateTemplate: { message: '<script>' } }),
    /unsupported/
  );
  assert.throws(
    () => M.cleanConfig({ ...minimal(), certificateTemplate: { footer: 'x'.repeat(251) } }),
    /text fields/
  );
});
test('invalid weights, duplicate fields and unsafe conditions are rejected', () => {
  assert.throws(
    () => M.cleanConfig({ ...minimal(), scoring: { judging: 70, voting: 30 } }),
    /voting enabled/
  );
  assert.throws(
    () =>
      M.cleanConfig({
        ...minimal(),
        assessment: { criteria: [{ id: 'x', name: 'X', weight: 20 }] }
      }),
    /100%/
  );
  assert.throws(
    () =>
      M.cleanConfig({
        ...minimal(),
        form: {
          registration: [
            { id: 'a', type: 'text', label: 'A', required: true },
            { id: 'a', type: 'text', label: 'B', required: true }
          ]
        }
      }),
    /unique/
  );
  assert.throws(
    () =>
      M.cleanConfig({
        ...minimal(),
        form: {
          registration: [
            {
              id: 'a',
              type: 'text',
              label: 'A',
              required: true,
              showWhen: { fieldId: 'missing', equals: 'yes' }
            }
          ]
        }
      }),
    /earlier field/
  );
  assert.throws(
    () =>
      M.cleanConfig({
        ...minimal(),
        schedule: {
          submissionOpen: '2027-02-17T00:00:00Z',
          submissionClose: '2027-02-16T00:00:00Z'
        }
      }),
    /must follow/
  );
  assert.throws(
    () => M.cleanConfig({ ...minimal(), stages: ['draft', 'completed', 'submission-open'] }),
    /terminal/
  );
});
