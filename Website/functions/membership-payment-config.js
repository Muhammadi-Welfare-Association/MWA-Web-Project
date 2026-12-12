'use strict';
const PRODUCTION_PROJECT = 'project-7a4fb531-414f-4ade-88e';
function configuration(env = process.env) {
  const mode = env.MWA_MEMBERSHIP_STRIPE_MODE || 'test';
  if (
    !['test', 'live'].includes(mode) ||
    (mode === 'live' && env.MWA_MEMBERSHIP_STRIPE_LIVE_ENABLED !== 'true')
  )
    throw Error('Membership payment mode not enabled');
  const project = env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || '';
  const allowTestActivation =
    mode === 'test' &&
    project !== PRODUCTION_PROJECT &&
    (!!env.FIRESTORE_EMULATOR_HOST ||
      project.startsWith('demo-') ||
      (!!project && env.MWA_MEMBERSHIP_TEST_ACTIVATION_PROJECT === project));
  return { mode, allowTestActivation };
}
module.exports = { configuration, PRODUCTION_PROJECT };
