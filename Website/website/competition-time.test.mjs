import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCompetitionLocal, fromCompetitionLocal } from './competition-time.mjs';
test('Sydney competition dates round trip in summer and winter', () => {
  for (const [local, utc] of [
    ['2026-12-15T09:00', '2026-12-14T22:00:00.000Z'],
    ['2027-06-15T09:00', '2027-06-14T23:00:00.000Z']
  ]) {
    assert.equal(fromCompetitionLocal(local), utc);
    assert.equal(toCompetitionLocal(utc), local);
  }
});
test('a nonexistent daylight-saving time is rejected', () => {
  assert.throws(() => fromCompetitionLocal('2026-10-04T02:30'), /does not exist/);
});
