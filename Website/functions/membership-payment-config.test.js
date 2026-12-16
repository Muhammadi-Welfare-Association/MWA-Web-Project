const test = require('node:test'),
  assert = require('node:assert/strict'),
  { configuration, PRODUCTION_PROJECT } = require('./membership-payment-config');
test('test payments cannot activate production; live mode requires explicit server configuration', () => {
  assert.deepEqual(configuration({}), { mode: 'test', allowTestActivation: false });
  for (const override of [
    {},
    { MWA_MEMBERSHIP_TEST_ACTIVATION_PROJECT: PRODUCTION_PROJECT },
    { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8185' }
  ])
    assert.equal(
      configuration({ GCLOUD_PROJECT: PRODUCTION_PROJECT, ...override }).allowTestActivation,
      false
    );
  assert.equal(configuration({ GCLOUD_PROJECT: 'demo-mwa-payments' }).allowTestActivation, true);
  assert.equal(
    configuration({
      GCLOUD_PROJECT: 'mwa-staging',
      MWA_MEMBERSHIP_TEST_ACTIVATION_PROJECT: 'other'
    }).allowTestActivation,
    false
  );
  assert.equal(
    configuration({
      GCLOUD_PROJECT: 'mwa-staging',
      MWA_MEMBERSHIP_TEST_ACTIVATION_PROJECT: 'mwa-staging'
    }).allowTestActivation,
    true
  );
  assert.throws(() => configuration({ MWA_MEMBERSHIP_STRIPE_MODE: 'live' }));
  assert.throws(() => configuration({ MWA_MEMBERSHIP_STRIPE_MODE: 'unexpected' }));
  assert.deepEqual(
    configuration({
      MWA_MEMBERSHIP_STRIPE_MODE: 'live',
      MWA_MEMBERSHIP_STRIPE_LIVE_ENABLED: 'true'
    }),
    { mode: 'live', allowTestActivation: false }
  );
});
