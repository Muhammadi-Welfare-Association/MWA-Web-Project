import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanFields,
  cleanIntroduction,
  cleanIntroductionRuns,
  templateFields,
  FORM_TEMPLATES,
  cleanChildren,
  validateFamily,
  childName,
  totalFee,
  money,
  makeField,
  validateAnswers,
  moveField,
  moveFieldTo,
  cleanTableColumns,
  applyTemplate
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
    Array.from({ length: 51 }, (_, i) => ({ ...choice, id: 'q' + i })),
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
test('Form Builder accepts up to 50 questions and the Saturday School template validates', async () => {
  const { MAX_FORM_QUESTIONS } = await import('./registration-model.mjs');
  assert.equal(MAX_FORM_QUESTIONS, 50);
  const text = (i) => ({ id: 'q' + i, type: 'text', label: 'Q' + i, required: false });
  assert.equal(cleanFields(Array.from({ length: 50 }, (_, i) => text(i))).length, 50);
  assert.throws(() => cleanFields(Array.from({ length: 51 }, (_, i) => text(i))), /1 and 50/);
  const template = FORM_TEMPLATES.find((item) => item.name === 'MWA Saturday School registration');
  assert(template);
  const fields = cleanFields(templateFields(template));
  assert.equal(fields.length, 42);
  const byId = Object.fromEntries(fields.map((field) => [field.id, field]));
  assert.deepEqual(byId.father_title.options, ['Mr', 'Dr']);
  assert.deepEqual(byId.mother_title.options, ['Mrs', 'Miss', 'Ms', 'Dr']);
  assert.deepEqual(byId.child_admission.options, ['New admission', 'Returning student']);
  // #442: the child questions repeat for each child, and the fee is worked out.
  assert.equal(byId.family_fees, undefined);
  assert.deepEqual(
    fields.filter((field) => field.perChild).map((field) => field.id),
    fields.filter((field) => field.id.startsWith('child_')).map((field) => field.id)
  );
  assert.deepEqual(cleanChildren(template.children, fields), {
    max: 5,
    fee: 50,
    feeNote: 'to be paid at the beginning of Term 1'
  });
  assert.equal(byId.volunteer_areas.type, 'checkboxes');
  assert.equal(byId.volunteer_areas.options.length, 8);
  assert.deepEqual(byId.declaration.options, ['Agree', 'Disagree']);
  assert.equal(fields.filter((field) => field.id.startsWith('policy_')).length, 10);
  assert(byId.policy_cleanliness.description.includes('Islamic toilet manners'));
  assert.equal(byId.child_dob.type, 'date');
  assert.equal(byId.signature_date.type, 'date');
  // Required answers are enforced exactly as configured.
  const errors = validateAnswers(fields, {});
  assert.equal(errors.father_family_name, 'This answer is required.');
  assert.equal(errors.father_given_name, undefined);
});
test('shared Form Builder accepts only bounded PDF document answers', () => {
  const fields = cleanFields([
    { ...makeField('document', 'statement'), label: 'Statement', required: true }
  ]);
  assert.deepEqual(
    validateAnswers(fields, {
      statement: { name: 'statement.pdf', type: 'application/pdf', data: 'JVBERi0=' }
    }),
    {}
  );
  assert.match(
    validateAnswers(fields, {
      statement: { name: 'statement.pdf', type: 'image/png', data: 'JVBERi0=' }
    }).statement,
    /PDF/
  );
  assert.throws(() =>
    cleanFields([
      makeField('document', 'one'),
      makeField('document', 'two'),
      makeField('document', 'three')
    ])
  );
});

test('conditional questions require an earlier choice and reject hidden submitted answers', () => {
  const fields = cleanFields([
    { ...makeField('radio', 'minor'), label: 'Under 18?', options: ['Yes', 'No'], required: true },
    {
      ...makeField('text', 'guardian'),
      label: 'Guardian name',
      required: true,
      showWhen: { fieldId: 'minor', equals: 'Yes' }
    }
  ]);
  assert.deepEqual(validateAnswers(fields, { minor: 'No' }), {});
  assert.deepEqual(validateAnswers(fields, { minor: 'Yes', guardian: 'Parent' }), {});
  assert.equal(validateAnswers(fields, { minor: 'Yes' }).guardian, 'This answer is required.');
  assert.match(validateAnswers(fields, { minor: 'No', guardian: 'Parent' }).guardian, /hidden/);
  assert.throws(() => cleanFields([{ ...fields[1] }, fields[0]]), /earlier/);
  assert.throws(
    () =>
      cleanFields([
        { ...fields[0] },
        { ...fields[1], showWhen: { fieldId: 'minor', equals: 'Maybe' } }
      ]),
    /match a choice/
  );
});

const familyFields = () =>
  cleanFields([
    { ...makeField('radio', 'member'), label: 'Member?', required: true, options: ['Yes', 'No'] },
    { ...makeField('text', 'last'), label: "Child's family name", perChild: true, required: true },
    { ...makeField('text', 'first'), label: "Child's first name", perChild: true, required: true },
    { ...makeField('text', 'school'), label: 'Name of school', perChild: true },
    {
      ...makeField('text', 'card'),
      label: 'Card',
      perChild: true,
      required: true,
      showWhen: { fieldId: 'member', equals: 'Yes' }
    }
  ]);
test('questions can be asked for each child, but not consent, uploads or in the wrong order (#442)', () => {
  // A form that does not use it keeps exactly the question definition it had.
  assert(!('perChild' in cleanFields([makeField('text', 'a')])[0]));
  assert(!('perChild' in cleanFields([{ ...makeField('text', 'a'), perChild: false }])[0]));
  for (const type of ['image', 'document'])
    assert.throws(() => cleanFields([{ ...makeField(type, 'a'), perChild: true }]), /each child/);
  assert.throws(
    () =>
      cleanFields([
        { ...makeField('radio', 'a'), perChild: true },
        { ...makeField('text', 'b'), showWhen: { fieldId: 'a', equals: 'Option 1' } }
      ]),
    /asked once cannot depend/
  );
});
test('settings for several children are bounded, and dropped when no question repeats', () => {
  const fields = familyFields();
  assert.equal(cleanChildren({ max: 5, fee: 50 }, cleanFields([makeField('text', 'a')])), null);
  assert.deepEqual(cleanChildren(undefined, fields), { max: 5, fee: 0, feeNote: '' });
  assert.deepEqual(cleanChildren({ max: '3', fee: '52.50', feeNote: ' Term 1 ' }, fields), {
    max: 3,
    fee: 52.5,
    feeNote: 'Term 1'
  });
  for (const bad of [
    { max: 0 },
    { max: 11 },
    { max: 1.5 },
    { max: '' },
    { fee: -1 },
    { fee: 'x' },
    { fee: 1.001 }
  ])
    assert.throws(() => cleanChildren(bad, fields), /must be/, JSON.stringify(bad));
  assert.equal(totalFee(0.1, 3), 0.3);
  assert.deepEqual([money(150), money(52.5)], ['$150', '$52.50']);
});
test('each child is checked with the family answers, and cannot change them', () => {
  const fields = familyFields(),
    child = { first: 'Ali', last: 'Raza', card: '7' };
  assert.deepEqual(validateFamily(fields, { member: 'Yes' }, [child, child], 5), {
    family: {},
    children: [{}, {}]
  });
  const errors = validateFamily(fields, { member: 'Yes' }, [child, { first: 'Zahra' }], 5);
  assert.deepEqual(errors.children, [
    {},
    { last: 'This answer is required.', card: 'This answer is required.' }
  ]);
  assert.match(validateFamily(fields, { member: 'No' }, [child], 5).children[0].card, /hidden/);
  assert(
    validateFamily(fields, { member: 'No' }, [{ ...child, member: 'Yes' }], 5).children[0].form
  );
  assert(validateFamily(fields, { member: 'Yes', first: 'x' }, [child], 5).family.form);
  assert(validateFamily(fields, {}, [child], 5).family.member);
  for (const list of [undefined, [], [child, child]])
    assert.match(validateFamily(fields, { member: 'Yes' }, list, 1).family.form, /1 and 1/);
  assert(validateFamily(fields, { member: 'Yes' }, [null], 5).children[0].form);
});
test('a child is named from the child name questions, first name first', () => {
  const fields = familyFields();
  assert.equal(
    childName(fields, { first: ' Ali ', last: 'Raza', school: 'Public School' }),
    'Ali Raza'
  );
  assert.equal(childName(fields, { school: 'Public School' }), '');
});
test('a question can be dragged to any place, but never among the agreements (#447)', () => {
  const list = ['a', 'b', 'c', 'd'].map((id) => ({ id, type: id === 'd' ? 'consent' : 'text' })),
    order = (from, to) =>
      moveFieldTo(list, from, to)
        .map((field) => field.id)
        .join('');
  assert.equal(order(0, 2), 'bcad');
  assert.equal(order(2, 0), 'cabd');
  assert.equal(order(0, 9), 'bcad');
  assert.equal(order(1, -4), 'bacd');
  assert.equal(moveFieldTo(list, 3, 0), list);
  assert.equal(moveFieldTo(list, 1, 1), list);
});
test('extra table columns are questions on the form, up to three (#446)', () => {
  const list = ['a', 'b', 'c', 'd'].map((id) => makeField('text', id)),
    fields = [...list, makeField('consent', 'agree'), makeField('image', 'photo')];
  assert.deepEqual(cleanTableColumns(undefined, fields), []);
  assert.deepEqual(cleanTableColumns(['b', 'gone', 'b', 'agree', 'photo'], fields), ['b']);
  assert.throws(() => cleanTableColumns(['a', 'b', 'c', 'd'], fields), /no more than 3/);
  assert.throws(() => cleanTableColumns('a', fields));
  assert.throws(() => cleanTableColumns([{}], fields));
  for (const template of FORM_TEMPLATES) {
    const draft = applyTemplate({ tableColumns: ['old'] }, template);
    assert.deepEqual(cleanTableColumns(draft.tableColumns, draft.fields), draft.tableColumns);
  }
});
