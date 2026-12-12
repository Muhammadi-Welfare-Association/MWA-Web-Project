import test from 'node:test';
import assert from 'node:assert/strict';
import { publicEventsPayload } from './publicEventsPayload.mjs';

test('publicEventsPayload omits undefined and null fields so Firebase callable does not serialize nulls', () => {
  assert.deepEqual(publicEventsPayload(), {});
  assert.deepEqual(publicEventsPayload(null), {});
  assert.deepEqual(publicEventsPayload({ from: undefined, to: undefined, cursor: null }), {});
  assert.equal(
    Object.hasOwn(publicEventsPayload({ from: undefined, to: undefined, cursor: null }), 'from'),
    false
  );
  assert.equal(
    Object.hasOwn(publicEventsPayload({ from: undefined, to: undefined, cursor: null }), 'to'),
    false
  );
  assert.equal(
    Object.hasOwn(publicEventsPayload({ from: undefined, to: undefined, cursor: null }), 'cursor'),
    false
  );
});

test('publicEventsPayload keeps explicit range bounds and pagination cursor', () => {
  assert.deepEqual(
    publicEventsPayload({
      from: '2026-12-01T00:00:00+11:00',
      to: '2026-12-31T23:59:59+10:00',
      cursor: null
    }),
    { from: '2026-12-01T00:00:00+11:00', to: '2026-12-31T23:59:59+10:00' }
  );
  assert.deepEqual(
    publicEventsPayload({
      from: '2026-12-01T00:00:00+11:00',
      to: '2026-12-31T23:59:59+10:00',
      cursor: 'abc123'
    }),
    { from: '2026-12-01T00:00:00+11:00', to: '2026-12-31T23:59:59+10:00', cursor: 'abc123' }
  );
});
