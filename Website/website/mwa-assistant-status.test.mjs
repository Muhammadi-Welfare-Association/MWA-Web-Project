import test from 'node:test';
import assert from 'node:assert/strict';
import { readStatus } from './mwa-assistant-status.mjs';
const reply = (body, ok = true) => readStatus(async () => ({ ok, json: async () => body }));
test('Khadim reads the admin switches', async () => {
  assert.deepEqual(await reply({ enabled: true, voice: true }), {
    off: false,
    voice: true,
    questions: false
  });
  assert.deepEqual(await reply({ enabled: false, voice: false }), {
    off: true,
    voice: false,
    questions: false
  });
  assert.deepEqual(await reply({}), { off: false, voice: false, questions: false });
});
test('the chat is told when questions are kept', async () => {
  assert.equal((await reply({ enabled: true, questions: true })).questions, true);
});
test('an unreadable status is reported as unknown, not as off', async () => {
  assert.equal(await reply({}, false), null);
  assert.equal(await readStatus(() => Promise.reject(Error('offline'))), null);
});
