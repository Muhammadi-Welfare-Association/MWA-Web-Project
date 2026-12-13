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
  let prelaunchTestActivation;
  if (
    mode === 'test' &&
    project === PRODUCTION_PROJECT &&
    env.MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_ENABLED === 'true' &&
    env.MWA_MEMBERSHIP_PRELAUNCH_TEST_ACTIVATION_PROJECT === project
  ) {
    let uids;
    try {
      uids = JSON.parse(env.MWA_MEMBERSHIP_PRELAUNCH_TEST_UIDS || 'null');
    } catch {
      uids = null;
    }
    if (
      !Array.isArray(uids) ||
      !uids.length ||
      uids.length > 20 ||
      new Set(uids).size !== uids.length ||
      uids.some((uid) => !require('./community-identity').validId(uid))
    )
      throw Error('Pre-launch test account allowlist is not configured');
    prelaunchTestActivation = { projectId: project, uids };
  }
  return {
    mode,
    allowTestActivation,
    ...(prelaunchTestActivation ? { prelaunchTestActivation } : {})
  };
}
module.exports = { configuration, PRODUCTION_PROJECT };
