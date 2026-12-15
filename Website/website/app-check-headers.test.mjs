import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appCheckHeaders } from './app-check-headers.js';

test('attaches the App Check token when available', async () => {
  const headers = await appCheckHeaders(async () => ({
    appCheck: {},
    getToken: async () => ({ token: 'tok' })
  }));
  assert.deepEqual(headers, { 'X-Firebase-AppCheck': 'tok' });
});

test('fails open with no header when App Check is unconfigured, errors or hangs', async () => {
  assert.deepEqual(await appCheckHeaders(async () => ({ appCheck: null, getToken: null })), {});
  assert.deepEqual(
    await appCheckHeaders(async () => ({
      appCheck: {},
      getToken: async () => {
        throw new Error('recaptcha blocked');
      }
    })),
    {}
  );
  assert.deepEqual(
    await appCheckHeaders(async () => {
      throw new Error('module failed to load');
    }),
    {}
  );
  const started = Date.now();
  assert.deepEqual(
    await appCheckHeaders(
      async () => ({ appCheck: {}, getToken: () => new Promise(() => {}) }),
      50
    ),
    {}
  );
  assert.ok(Date.now() - started < 1000);
});
