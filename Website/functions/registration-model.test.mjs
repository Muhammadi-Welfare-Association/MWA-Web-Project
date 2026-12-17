import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanFields,
  cleanIntroduction,
  cleanIntroductionRuns,
  templateFields,
  FORM_TEMPLATES,
  makeField,
  validateAnswers,
  moveField
} from './registration-model.mjs';
test('form introductions preserve plain-text forms and accept only bounded bold runs', () => {
  assert.deepEqual(cleanIntroduction('  Existing introduction  '), {
    description: 'Existing introduction',
    descriptionRuns: [{ text: 'Existing introduction', bold: false }]
  });
  assert.deepEqual(
    cleanIntroduction('Welcome to MWA', [
      { text: 'Welcome to ', bold: false },
      { text: 'MWA', bold: true }
    ]),
    {
      description: 'Welcome to MWA',
      descriptionRuns: [
        { text: 'Welcome to ', bold: false },
        { text: 'MWA', bold: true }
      ]
    }
  );
  assert.deepEqual(
    cleanIntroductionRuns([
      { text: ' ', bold: false },
      { text: 'Bold', bold: true },
      { text: ' ', bold: false }
    ]),
    [{ text: 'Bold', bold: true }]
  );
  assert.throws(() => cleanIntroduction('Different text', [{ text: 'Bold', bold: true }]));
  assert.throws(() => cleanIntroduction('x'.repeat(2001)));
  assert.throws(() => cleanIntroductionRuns([{ text: 'x'.repeat(2001), bold: false }]));
  assert.throws(() =>
    cleanIntroductionRuns([{ text: '<img src=x onerror=alert(1)>', bold: 'yes' }])
  );
  assert.throws(() => cleanIntroductionRuns([{ text: 'x', bold: false, html: '<script>' }]));
});
test('builder preserves Community Connect field types, validates choices and keeps consent last', () => {
  const consent = { ...makeField('consent', 'agreement'), terms: 'Please agree to these terms.' };
  const choice = { ...makeField('checkboxes', 'choices'), required: true };
  const fields = cleanFields([consent, ...templateFields(FORM_TEMPLATES[0]), choice]);
  assert.equal(fields.at(-1).id, 'agreement');
  for (const patch of [
    { options: ['One', 'One'] },
    { options: [''] },
    { options: new Array(21).fill('One') }
  ]) {
    assert.throws(() => cleanFields([{ ...choice, ...patch }]));
  }
  for (const input of [
    [],
    new Array(31).fill(choice),
    [{ ...choice, id: '__proto__' }],
    [{ ...choice, id: 123 }],
    [choice, choice],
    [{ ...consent, required: false }],
    [{ ...consent, terms: '' }]
  ]) {
    assert.throws(() => cleanFields(input));
  }
  assert.deepEqual(moveField(fields, fields.length - 2, 1), fields);
  assert.equal(moveField(fields, 0, 1)[1].id, fields[0].id);
});
test('answers enforce required fields, actual value types, choice allowlists and consent', () => {
  const fields = cleanFields([
    ...templateFields(FORM_TEMPLATES[0]),
    { ...makeField('number', 'age'), required: true },
    { ...makeField('date', 'date'), required: true },
    { ...makeField('checkboxes', 'choices'), required: true },
    { ...makeField('consent', 'agreement'), terms: 'Terms' }
  ]);
  const answers = {
    name: 'Visitor',
    email: 'visitor@example.com',
    phone: '0412345678',
    age: '0',
    date: '2027-02-28',
    choices: ['Option 1'],
    agreement: true
  };
  assert.deepEqual(validateAnswers(fields, answers), {});
  for (const patch of [
    { email: 'invalid' },
    { email: {} },
    { phone: 'a' },
    { age: 'Infinity' },
    { date: '2027-02-30' },
    { choices: ['other'] },
    { choices: ['Option 1', 'Option 1'] },
    { agreement: 'true' },
    { name: ' ' },
    { name: 'x'.repeat(2001) },
    { unknown: 'answer' }
  ]) {
    assert.ok(
      Object.keys(validateAnswers(fields, { ...answers, ...patch })).length,
      JSON.stringify(patch)
    );
  }
  assert.ok(validateAnswers(fields, []).form);
});
test('MWA Tutoring enrolment template mirrors the enrolment questions and keeps choice options', async () => {
  const { applyTemplate } = await import('./registration-model.mjs');
  const template = FORM_TEMPLATES.find((item) => item.name === 'MWA Tutoring enrolment');
  assert(template);
  const fields = cleanFields(templateFields(template));
  assert.deepEqual(
    fields.map((field) => [field.label, field.type, field.required]),
    [
      ['Parent Full Name', 'text', true],
      ['Parent Mobile Number', 'phone', true],
      ['Parent Email Address', 'email', true],
      ["Student's Full Name", 'text', true],
      ['Student Email Address', 'email', true],
      ['What is the age of the student?', 'number', true],
      ['What grade is the student in?', 'radio', true],
      ['What school does the student attend?', 'text', true],
      ['What subject does the student need tutoring for?', 'radio', true],
      [
        'Please provide information on the current level and barriers for the student, as well as the desired outcomes from tutoring',
        'textarea',
        true
      ]
    ]
  );
  assert.deepEqual(fields[6].options, [
    'Year 2',
    'Year 3',
    'Year 4',
    'Year 5',
    'Year 6',
    'Year 7',
    'Year 8',
    'Year 9'
  ]);
  assert.deepEqual(fields[8].options, ['Math', 'English', 'Both']);
  // Applying the template twice never shares option arrays with the template itself.
  templateFields(template)[6].options.push('Year 10');
  assert.equal(templateFields(template)[6].options.length, 8);
  const blank = applyTemplate(
    { title: '', description: '', descriptionRuns: [], purpose: 'default', fields: [] },
    template,
    'default'
  );
  assert.equal(blank.title, 'MWA Tutoring - Enrolment Form');
  assert.equal(blank.descriptionRuns[0].text, blank.description);
  assert.match(blank.purpose, /necessary personnel/);
  const own = applyTemplate(
    { title: 'Term 1', description: 'Mine', descriptionRuns: [], purpose: 'Custom', fields: [] },
    template,
    'default'
  );
  assert.deepEqual([own.title, own.description, own.purpose], ['Term 1', 'Mine', 'Custom']);
  assert.equal(own.fields.length, 10);
});
