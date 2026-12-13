const PRODUCTION_ORIGINS = [
  'https://refreshed.muhammadiwelfare.org.au',
  'https://mwa-community-web.web.app',
  'https://mwa-community-web.firebaseapp.com'
];

const EMULATOR_ORIGINS = ['http://127.0.0.1:5174', 'http://localhost:5174'];

function buildWebsiteCorsOrigins(env = process.env) {
  return new Set(
    env?.FUNCTIONS_EMULATOR === 'true'
      ? [...PRODUCTION_ORIGINS, ...EMULATOR_ORIGINS]
      : PRODUCTION_ORIGINS
  );
}

module.exports = {
  PRODUCTION_ORIGINS,
  EMULATOR_ORIGINS,
  buildWebsiteCorsOrigins
};
