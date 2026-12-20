const test = require('node:test'),
  assert = require('node:assert/strict');
const { programmeWindow, programmeAnswer } = require('./mwa-ai-programmes');
test('Sydney week boundaries handle Sunday UTC and daylight savings', () => {
  assert.deepEqual(programmeWindow('this-week', new Date('2026-10-04T14:00:00Z')), {
    start: '2026-10-05',
    end: '2026-10-12',
    from: '2026-10-04T13:00:00.000Z',
    to: '2026-10-11T13:00:00.000Z'
  });
  assert.equal(
    programmeWindow('this-week', new Date('2026-10-03T14:00:00Z')).from,
    '2026-09-27T14:00:00.000Z'
  );
});
test('only confirmed public MWA programmes appear, with bounded output', async () => {
  const rows = [
    {
      title: 'Public programme',
      status: 'confirmed',
      departmentName: 'MWA Programs',
      startAt: '2026-11-11T07:00:00Z'
    },
    ...['private', 'pending', 'other', 'cancelled'].map((kind) => ({
      title: 'SECRET ' + kind,
      status: kind === 'pending' || kind === 'cancelled' ? kind : 'confirmed',
      departmentName: kind === 'private' || kind === 'other' ? 'Venue' : 'MWA Programs',
      visibility: kind === 'private' ? 'private' : 'public',
      startAt: '2026-11-11T07:00:00Z'
    })),
    // The public calendar shows every confirmed MWA programme, whatever its saved visibility (#328).
    {
      title: 'Programme saved as private',
      status: 'confirmed',
      departmentName: 'MWA Programs',
      visibility: 'private',
      startAt: '2026-11-12T07:00:00Z'
    }
  ];
  const query = {
    where() {
      return this;
    },
    orderBy() {
      return this;
    },
    select() {
      return this;
    },
    limit(n) {
      assert.equal(n, 201);
      return this;
    },
    async get() {
      return { docs: rows.map((r) => ({ data: () => r })), size: rows.length };
    }
  };
  const result = await programmeAnswer(
    { collection: () => query },
    'this-week',
    new Date('2026-11-11T01:00:00Z')
  );
  assert.match(result.answer, /Public programme/);
  assert.match(result.answer, /Programme saved as private/);
  assert.doesNotMatch(result.answer, /SECRET/);
  assert.match(result.answer, /6:00 pm/);
});
test('query failures never masquerade as an empty calendar', async () => {
  const result = await programmeAnswer(
    {
      collection() {
        throw Error('offline');
      }
    },
    'today'
  );
  assert.match(result.answer, /could not refresh/);
});

test('Khadim shows exactly the programmes the public calendar shows in full', () => {
  const { projectPublicEvent } = require('../../Centralised Calendar/functions/publicProjection');
  const { isPublicProgramme } = require('./mwa-ai-programme-details');
  for (const status of ['confirmed', 'pending', 'cancelled', 'rejected'])
    for (const departmentName of ['MWA Programs', ' mwa programs ', 'Venue Hire', undefined])
      for (const visibility of ['public', 'private', undefined])
        for (const masked of [true, undefined]) {
          const e = { status, departmentName, visibility, masked };
          const shown = projectPublicEvent(e, 'x');
          assert.equal(
            isPublicProgramme(e),
            !!shown && !shown.masked && /^mwa programs$/i.test(String(departmentName).trim()),
            JSON.stringify(e)
          );
        }
});
