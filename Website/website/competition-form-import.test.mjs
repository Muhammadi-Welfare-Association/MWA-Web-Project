import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importCompetitionQuestions } from './competition-form-import.mjs';
const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../functions/fixtures/logo-design-2026-2027.draft.json', import.meta.url)
    ),
    'utf8'
  )
);
test('Logo draft questions import while guardian verification stays in the competition entry flow', () => {
  const fields = importCompetitionQuestions(fixture);
  assert.equal(fields.length, 9);
  assert.equal(fields.find((field) => field.id === 'entry').type, 'image');
  assert.deepEqual(fields.find((field) => field.id === 'aiTools').showWhen, {
    fieldId: 'usedAi',
    equals: 'Yes'
  });
  assert.equal(fixture.eligibility.guardianConsent, true);
  assert.equal(fields.at(-1).type, 'consent');
});
test('unsupported legacy file question is rejected before an editor draft is changed', () => {
  assert.throws(
    () =>
      importCompetitionQuestions({
        form: { registration: [{ id: 'video', type: 'video', label: 'Film', required: true }] }
      }),
    /supported shared Form Builder/
  );
});
