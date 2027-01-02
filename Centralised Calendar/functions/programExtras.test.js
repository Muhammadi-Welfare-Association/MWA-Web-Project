const test = require('node:test');
const assert = require('node:assert');
const {
  isExpensesModuleLive,
  sanitizeProgramExtras,
  keepSignups,
  expensesTotal
} = require('./programExtras');
const { projectPublicEvent } = require('./publicProjection');

test('program extras: partial patches, trimming, empty rows dropped', () => {
  const out = sanitizeProgramExtras({
    reciters: [{ name: 'Reciter A', role: 'Noha' }, { name: '  ' }],
    expenses: [
      { description: 'Food', amount: '$1,250.50' },
      { description: 'Flowers', amount: 40 }
    ]
  });
  assert.equal(out.reciters.length, 1);
  assert.ok(out.reciters[0].id);
  assert.equal('volunteers' in out, false);
  assert.equal(expensesTotal(out.expenses), 1290.5);
  assert.throws(
    () => sanitizeProgramExtras({ niazSponsor: { name: 'Ali Family' } }),
    /Niaz assignments/
  );
});

test('program extras: invalid amounts and oversized lists are rejected', () => {
  assert.throws(
    () => sanitizeProgramExtras({ expenses: [{ description: 'x', amount: '-5' }] }),
    /positive number/
  );
  assert.throws(
    () => sanitizeProgramExtras({ reciters: Array.from({ length: 51 }, () => ({ name: 'v' })) }),
    /at most 50 /
  );
  // Volunteer calls can bring many more people to one event (#473).
  const many = (length) =>
    sanitizeProgramExtras({ volunteers: Array.from({ length }, () => ({ name: 'v' })) });
  assert.equal(many(500).volunteers.length, 500);
  assert.throws(() => many(501), /at most 500 /);
  assert.throws(() => sanitizeProgramExtras({ reciters: 'nope' }), /must be a list/);
});

test('saving typed volunteers never removes, changes or forges a sign-up from a call', () => {
  const typed = { id: 'a', name: 'Typed' },
    current = { id: 'vol_1', name: 'Signed up after the form was opened' };
  assert.deepEqual(
    keepSignups(
      [{ id: 'old', name: 'Removed by hand' }, current],
      [typed, { id: 'vol_1', name: 'Edited' }, { id: 'vol_2', name: 'Forged' }]
    ),
    [typed, current]
  );
  assert.deepEqual(keepSignups(undefined, [typed]), [typed]);
});

test('program extras never reach the public projection', () => {
  const p = projectPublicEvent({
    id: 'e1',
    title: 'Majlis',
    status: 'confirmed',
    visibility: 'public',
    startAt: '2026-06-21T08:00:00.000Z',
    endAt: '2026-06-21T10:00:00.000Z',
    speakerName: 'Sheikh A',
    niazSponsor: { name: 'Ali Family' },
    reciters: [{ name: 'R' }],
    volunteers: [{ name: 'V' }],
    expenses: [{ description: 'Food', amount: 10 }]
  });
  assert.equal(p.speakerName, 'Sheikh A');
  for (const k of ['niazSponsor', 'reciters', 'volunteers', 'expenses'])
    assert.equal(k in p, false, k);
});

test('VS-19 (#192): inline event.expenses writes stay open while expenses.live is false and reject once expenses.live is true', () => {
  assert.equal(isExpensesModuleLive(), false, 'expenses remains live: false until VS-20 cutover');
  assert.equal(isExpensesModuleLive({ modules: [{ id: 'expenses', live: true }] }), true);

  // When expensesLive === false, inline expenses remain editable for UAT non-disruption
  const allowed = sanitizeProgramExtras(
    { expenses: [{ description: 'Legacy Tea', amount: 25 }] },
    { expensesLive: false }
  );
  assert.equal(allowed.expenses.length, 1);

  // Once expensesLive === true, inline event.expenses writes are rejected while reciters/volunteers remain editable
  assert.throws(
    () =>
      sanitizeProgramExtras(
        { expenses: [{ description: 'Blocked Inline', amount: 50 }] },
        { expensesLive: true }
      ),
    /Use Expenses Management/
  );
  const recitersOnly = sanitizeProgramExtras(
    { reciters: [{ name: 'Reciter B', role: 'Quran' }] },
    { expensesLive: true }
  );
  assert.equal(recitersOnly.reciters.length, 1);
});
