// Adapted from CommunityConnect-WebApp src/registration/prototypeModel.mjs,
// revision 97ee4514022f331bdc1af375dddb09b2f91b4603. No event-booking authority.
export const FIELD_TYPES = [
  ['text', 'Short answer'],
  ['textarea', 'Long answer'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['number', 'Number'],
  ['date', 'Date'],
  ['select', 'Dropdown'],
  ['radio', 'Multiple choice'],
  ['checkboxes', 'Checkboxes'],
  ['consent', 'Consent'],
  ['image', 'Image upload'],
  ['document', 'PDF document upload']
];
const standard = [
  { id: 'name', label: 'Full name', type: 'text', required: true },
  { id: 'email', label: 'Email', type: 'email', required: true },
  { id: 'phone', label: 'Phone', type: 'phone', required: true },
  { id: 'diet', label: 'Dietary requirements', type: 'textarea', required: false },
  { id: 'access', label: 'Accessibility requirements', type: 'textarea', required: false }
];
export const MAX_FORM_QUESTIONS = 50;
export const FORM_TEMPLATES = [
  { name: 'Basic registration', ids: ['name', 'email', 'phone'] },
  { name: 'Community meal', ids: ['name', 'email', 'phone', 'diet', 'access'] },
  {
    name: 'Community feedback',
    fields: [
      { id: 'feedback', type: 'textarea', label: 'Your feedback', required: true },
      { id: 'email', type: 'email', label: 'Email (if you would like a reply)', required: false }
    ]
  },
  {
    // Mirrors the original "MWA Tutoring - Enrolment Form" Google Form (Issue #249).
    name: 'MWA Tutoring enrolment',
    details: {
      title: 'MWA Tutoring - Enrolment Form',
      description:
        'This is the official enrolment form for MWA Tutoring. Please fill one form per child.',
      purpose:
        'All information is collected and shared only with necessary personnel, to arrange MWA Tutoring for your child.'
    },
    fields: [
      { id: 'parent_name', type: 'text', label: 'Parent Full Name', required: true },
      { id: 'parent_mobile', type: 'phone', label: 'Parent Mobile Number', required: true },
      { id: 'parent_email', type: 'email', label: 'Parent Email Address', required: true },
      { id: 'student_name', type: 'text', label: "Student's Full Name", required: true },
      { id: 'student_email', type: 'email', label: 'Student Email Address', required: true },
      {
        id: 'student_age',
        type: 'number',
        label: 'What is the age of the student?',
        required: true
      },
      {
        id: 'student_grade',
        type: 'radio',
        label: 'What grade is the student in?',
        required: true,
        options: ['Year 2', 'Year 3', 'Year 4', 'Year 5', 'Year 6', 'Year 7', 'Year 8', 'Year 9']
      },
      {
        id: 'student_school',
        type: 'text',
        label: 'What school does the student attend?',
        required: true
      },
      {
        id: 'tutoring_subject',
        type: 'radio',
        label: 'What subject does the student need tutoring for?',
        required: true,
        options: ['Math', 'English', 'Both']
      },
      {
        id: 'learning_needs',
        type: 'textarea',
        label:
          'Please provide information on the current level and barriers for the student, as well as the desired outcomes from tutoring',
        required: true
      }
    ]
  },
  {
    // Mirrors the official "MWA Saturday School - Student Registration Form" Google Form (Issue #252),
    // with every child of a family on one form (Issue #442). Long policy wording sits in the question help text.
    name: 'MWA Saturday School registration',
    details: {
      title: 'MWA Saturday School - Student Registration Form',
      description:
        'Fill in all the sections. Use one form for the whole family: press Add another child for each brother or sister.\nAll data is confidential and is only for school use.',
      purpose:
        'All data is confidential and is only used by MWA Saturday School to register and look after your child.'
    },
    children: { max: 5, fee: 50, feeNote: 'to be paid at the beginning of Term 1' },
    tableColumns: ['child_age', 'child_school_year', 'father_mobile'],
    fields: [
      {
        id: 'father_title',
        type: 'radio',
        label: 'Father / male guardian: Title',
        description: 'Parent / guardian information',
        required: false,
        options: ['Mr', 'Dr']
      },
      {
        id: 'father_family_name',
        type: 'text',
        label: 'Father / male guardian: Family name',
        required: true
      },
      {
        id: 'father_given_name',
        type: 'text',
        label: 'Father / male guardian: Given name',
        required: false
      },
      {
        id: 'father_mobile',
        type: 'phone',
        label: 'Father / male guardian: Mobile number',
        required: true
      },
      {
        id: 'father_email',
        type: 'email',
        label: 'Father / male guardian: Email address',
        required: true
      },
      {
        id: 'mother_title',
        type: 'radio',
        label: 'Mother / female guardian: Title',
        required: false,
        options: ['Mrs', 'Miss', 'Ms', 'Dr']
      },
      {
        id: 'mother_family_name',
        type: 'text',
        label: 'Mother / female guardian: Family name',
        required: false
      },
      {
        id: 'mother_given_name',
        type: 'text',
        label: 'Mother / female guardian: Given name',
        required: true
      },
      {
        id: 'mother_mobile',
        type: 'phone',
        label: 'Mother / female guardian: Mobile number',
        required: true
      },
      {
        id: 'mother_email',
        type: 'email',
        label: 'Mother / female guardian: Email address',
        required: false
      },
      {
        id: 'residential_address',
        type: 'text',
        label: 'Residential address',
        description: 'Contact details',
        required: true
      },
      { id: 'home_phone', type: 'phone', label: 'Home phone', required: false },
      {
        id: 'emergency_name',
        type: 'text',
        label: 'Emergency contact name',
        description: 'Emergency contact details',
        required: true
      },
      { id: 'emergency_number', type: 'phone', label: 'Emergency contact number', required: true },
      {
        id: 'emergency_relationship',
        type: 'text',
        label: 'Relationship to student',
        required: true
      },
      {
        id: 'child_admission',
        perChild: true,
        type: 'radio',
        label: 'Admission',
        description: 'Student enrolled',
        required: true,
        options: ['New admission', 'Returning student']
      },
      {
        id: 'child_family_name',
        perChild: true,
        type: 'text',
        label: "Child's family name",
        required: true
      },
      {
        id: 'child_first_name',
        perChild: true,
        type: 'text',
        label: "Child's first name",
        required: true
      },
      {
        id: 'child_dob',
        perChild: true,
        type: 'date',
        label: "Child's date of birth",
        required: true
      },
      { id: 'child_age', perChild: true, type: 'number', label: "Child's age", required: true },
      {
        id: 'child_gender',
        perChild: true,
        type: 'radio',
        label: "Child's gender",
        required: true,
        options: ['Male', 'Female']
      },
      {
        id: 'child_learning_needs',
        perChild: true,
        type: 'text',
        label: 'Any learning difficulties / known disabilities',
        required: false
      },
      {
        id: 'child_allergies',
        perChild: true,
        type: 'text',
        label: 'Known allergies',
        required: false
      },
      {
        id: 'child_medications',
        perChild: true,
        type: 'text',
        label: 'Medications',
        required: false
      },
      {
        id: 'child_medication_allergies',
        perChild: true,
        type: 'radio',
        label: 'Allergies to any medications',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'child_school',
        perChild: true,
        type: 'text',
        label: 'Name of mainstream school',
        required: true
      },
      {
        id: 'child_school_suburb',
        perChild: true,
        type: 'text',
        label: 'Suburb of the school',
        required: true
      },
      {
        id: 'child_school_year',
        perChild: true,
        type: 'text',
        label: 'Class / year in mainstream school',
        required: true
      },
      {
        id: 'policy_excursions',
        type: 'radio',
        label:
          'I consent for my child/children to go on supervised excursion/trips outside school and indemnify school of all liabilities.',
        description:
          'Policies: please read the following school policies carefully and indicate your consent.',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'policy_photographs',
        type: 'radio',
        label:
          'I agree to permit the school to take photographs of my child/children and to publish the photographs/work of child on different occasions such as school newsletter, school website etc.',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'policy_funding',
        type: 'radio',
        label:
          'I agree to permit the school to use the provided information about my child/children for the purpose of applying for and monitoring funding under the NSW Community Languages Schools Program',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'policy_fee_timing',
        type: 'radio',
        label: 'I agree to pay term fees during the first two weeks of the Term.',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'policy_fee_attendance',
        type: 'radio',
        label:
          'I agree to pay term fees regardless of however many classes my child(/ren) attend or is/are absent from.',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'volunteer_areas',
        type: 'checkboxes',
        label: 'I agree to contribute to any other volunteer roster as requested by MWA School.',
        description: 'Please select AT LEAST ONE or more areas you can volunteer at MWASS.',
        required: true,
        options: [
          'Cleaning up/vacuuming',
          'Snack preparation',
          'Outdoor supervision of students',
          'Admin assistance',
          'Teaching assistance',
          'Teaching: Quran (Tajweed and Makharij)',
          'Teaching: Islamic Studies',
          'Teaching: Urdu'
        ]
      },
      {
        id: 'policy_punctuality',
        type: 'radio',
        label: 'I agree that I shall bring the child to the school on time',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'policy_cleanliness',
        type: 'radio',
        label:
          'I agree that I am responsible to ensure that the child is not najis while at the school.',
        description:
          "If the child needs assistance to use the toilet I will be available to help my child. Although it might be part of the curriculum it is not the school's duty to ensure your child follows Islamic toilet manners.",
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'policy_dress_code',
        type: 'radio',
        label:
          'I agree that the child shall always attend the school in the proper Islamic Dress Code (long sleeves and long pants for all children above 9 years, hijab for all girls).',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'policy_after_classes',
        type: 'radio',
        label: 'I agree and understand that I shall look after the child after classes.',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'policy_devices',
        type: 'radio',
        label:
          'I understand that devices used or displayed during school hours might be confiscated and may not be returned.',
        description:
          'If the child is found to be using/displaying video games, consoles, iPods, mobile phones or similar devices during the school hours the devices might be confiscated and may not be returned.',
        required: true,
        options: ['Yes', 'No']
      },
      {
        id: 'declaration',
        type: 'radio',
        label: 'I state that all the details provided on this form are correct.',
        required: true,
        options: ['Agree', 'Disagree']
      },
      {
        id: 'signature',
        type: 'text',
        label: 'Signature (Please enter full name)',
        required: true
      },
      { id: 'signature_date', type: 'date', label: 'Date', required: true }
    ]
  }
];
export function templateFields(template) {
  return (template.fields || standard.filter((field) => template.ids.includes(field.id))).map(
    (field) => ({
      ...field,
      description: field.description || '',
      options: Array.isArray(field.options) ? [...field.options] : [],
      terms: field.terms || ''
    })
  );
}
// Applies a template's questions, and fills its title, introduction and purpose only where the
// draft has none of its own yet.
export function applyTemplate(draft, template, defaultPurpose = '') {
  const next = {
    ...draft,
    fields: templateFields(template),
    children: template.children ? { ...template.children } : null,
    tableColumns: [...(template.tableColumns || [])]
  };
  const details = template.details;
  if (!details) return next;
  if (!String(draft.title || '').trim()) next.title = details.title;
  if (!String(draft.description || '').trim()) {
    next.description = details.description;
    next.descriptionRuns = [{ text: details.description, bold: false }];
  }
  if (!String(draft.purpose || '').trim() || draft.purpose === defaultPurpose)
    next.purpose = details.purpose;
  return next;
}
export function makeField(type, id) {
  return {
    id,
    type,
    label: type === 'consent' ? 'Agreement' : 'New question',
    description: '',
    terms: '',
    showWhen: null,
    required: type === 'consent',
    options: ['select', 'radio', 'checkboxes'].includes(type) ? ['Option 1', 'Option 2'] : []
  };
}
export function consentLast(fields) {
  return [
    ...fields.filter((field) => field.type !== 'consent'),
    ...fields.filter((field) => field.type === 'consent')
  ];
}
export function moveField(fields, index, direction) {
  const target = index + direction;
  if (
    index < 0 ||
    target < 0 ||
    index >= fields.length ||
    target >= fields.length ||
    fields[index].type === 'consent' ||
    fields[target].type === 'consent'
  )
    return fields;
  const next = [...fields];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
/** Moves one question to any place among the questions; agreements stay where they are. */
export function moveFieldTo(fields, from, to) {
  const last = fields.filter((field) => field.type !== 'consent').length - 1,
    target = Math.max(0, Math.min(to, last));
  if (!fields[from] || fields[from].type === 'consent' || target === from) return fields;
  const next = [...fields];
  next.splice(target, 0, ...next.splice(from, 1));
  return next;
}
export function validDate(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
  );
}
function text(value, max, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()))
    throw Error('Check the question labels, help text and options.');
  return value.trim();
}
export function cleanIntroductionRuns(runs) {
  if (!Array.isArray(runs) || runs.length > 200)
    throw Error('Keep the introduction to no more than 200 text sections.');
  const result = [];
  let length = 0;
  for (const run of runs) {
    if (
      !run ||
      typeof run !== 'object' ||
      Array.isArray(run) ||
      typeof run.text !== 'string' ||
      typeof run.bold !== 'boolean' ||
      Object.keys(run).some((key) => key !== 'text' && key !== 'bold')
    )
      throw Error('Check the introduction formatting.');
    length += run.text.length;
    if (length > 2000) throw Error('Keep the introduction to 2,000 characters or fewer.');
    if (!run.text) continue;
    const previous = result.at(-1);
    if (previous && previous.bold === run.bold) previous.text += run.text;
    else result.push({ text: run.text, bold: run.bold });
  }
  const plain = result.map((run) => run.text).join(''),
    trimmed = plain.trim();
  if (plain !== trimmed) {
    const start = plain.length - plain.trimStart().length,
      end = plain.trimEnd().length;
    let offset = 0;
    return result
      .map((run) => {
        const from = Math.max(0, start - offset),
          to = Math.max(0, Math.min(run.text.length, end - offset));
        offset += run.text.length;
        return { text: run.text.slice(from, to), bold: run.bold };
      })
      .filter((run) => run.text);
  }
  return result;
}
export function cleanIntroduction(description, runs) {
  const plain = text(description ?? '', 2000);
  if (runs === undefined)
    return { description: plain, descriptionRuns: plain ? [{ text: plain, bold: false }] : [] };
  const descriptionRuns = cleanIntroductionRuns(runs),
    formatted = descriptionRuns.map((run) => run.text).join('');
  if (plain !== formatted) throw Error('The introduction text and formatting do not match.');
  return { description: formatted, descriptionRuns };
}
export function cleanFields(fields) {
  if (!Array.isArray(fields) || !fields.length || fields.length > MAX_FORM_QUESTIONS)
    throw Error('Add between 1 and ' + MAX_FORM_QUESTIONS + ' questions.');
  const ids = new Set();
  const result = fields.map((field) => {
    if (
      !field ||
      typeof field !== 'object' ||
      typeof field.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(field.id) ||
      ['__proto__', 'prototype', 'constructor'].includes(field.id) ||
      ids.has(field.id)
    )
      throw Error('Question identifiers must be unique and valid.');
    ids.add(field.id);
    if (!FIELD_TYPES.some(([type]) => type === field.type) || typeof field.required !== 'boolean')
      throw Error('Choose a supported question type and required setting.');
    const clean = {
      id: field.id,
      type: field.type,
      label: text(field.label, 200, true),
      description: text(field.description ?? '', 500),
      required: field.required,
      options: [],
      terms: '',
      showWhen: null
    };
    // Left out when not used, so forms saved before #442 keep the same question definitions.
    if (field.perChild === true) {
      if (!canRepeat(field))
        throw Error('Consent and upload questions cannot be asked for each child.');
      clean.perChild = true;
    }
    if (field.showWhen != null) {
      if (
        !field.showWhen ||
        typeof field.showWhen !== 'object' ||
        Array.isArray(field.showWhen) ||
        typeof field.showWhen.fieldId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(field.showWhen.fieldId)
      )
        throw Error('Choose a valid earlier question for the condition.');
      clean.showWhen = {
        fieldId: field.showWhen.fieldId,
        equals: text(field.showWhen.equals, 200, true)
      };
    }
    if (['select', 'radio', 'checkboxes'].includes(field.type)) {
      if (!Array.isArray(field.options) || field.options.length < 2 || field.options.length > 20)
        throw Error('Choice questions need 2 to 20 different options.');
      clean.options = field.options.map((option) => text(option, 100, true));
      if (new Set(clean.options).size !== clean.options.length)
        throw Error('Choice options must be different.');
    }
    if (field.type === 'consent') {
      clean.terms = text(field.terms, 1000, true);
      if (!field.required) throw Error('Consent must be required when included.');
    }
    return clean;
  });
  if (result.filter((field) => field.type === 'image').length > 2)
    throw Error('A form may have at most two image upload questions.');
  if (result.filter((field) => field.type === 'document').length > 2)
    throw Error('A form may have at most two PDF upload questions.');
  const ordered = consentLast(result);
  for (const [index, field] of ordered.entries())
    if (
      field.showWhen &&
      !ordered
        .slice(0, index)
        .some(
          (previous) =>
            previous.id === field.showWhen.fieldId &&
            ['select', 'radio', 'checkboxes'].includes(previous.type) &&
            previous.options.includes(field.showWhen.equals)
        )
    )
      throw Error('Conditions must match a choice from an earlier question.');
  if (
    ordered.some(
      (field) =>
        field.showWhen &&
        !field.perChild &&
        ordered.find((previous) => previous.id === field.showWhen.fieldId)?.perChild
    )
  )
    throw Error('A question asked once cannot depend on a question asked for each child.');
  return ordered;
}
// Several children on one form (#442). Questions marked perChild are asked again for each child;
// the others are answered once. Each child is saved as a response of its own.
export const MAX_CHILDREN = 10;
export const canRepeat = (field) => !['consent', 'image', 'document'].includes(field.type);
export function cleanChildren(children, fields) {
  if (!fields.some((field) => field.perChild)) return null;
  if (children != null && (typeof children !== 'object' || Array.isArray(children)))
    throw Error('Check the settings for several children.');
  const max = Number(children?.max ?? 5),
    fee = Number(children?.fee || 0);
  if (!Number.isInteger(max) || max < 1 || max > MAX_CHILDREN)
    throw Error('Most children on one form must be between 1 and ' + MAX_CHILDREN + '.');
  if (!Number.isFinite(fee) || fee < 0 || fee > 10000 || Math.round(fee * 100) / 100 !== fee)
    throw Error('Fee for each child must be an amount in dollars, such as 50 or 52.50.');
  return { max, fee, feeNote: fee ? text(children?.feeNote ?? '', 120) : '' };
}
// #446: questions an officer shows as extra columns in the responses table.
export const MAX_TABLE_COLUMNS = 3;
export const canBeColumn = (field) => !['consent', 'image', 'document'].includes(field.type);
export function cleanTableColumns(columns, fields) {
  if (columns == null) return [];
  if (!Array.isArray(columns) || columns.some((id) => typeof id !== 'string'))
    throw Error('Check the responses table columns.');
  // A question removed from the form takes its column with it.
  const allowed = new Set(fields.filter(canBeColumn).map((field) => field.id)),
    clean = [...new Set(columns)].filter((id) => allowed.has(id));
  if (clean.length > MAX_TABLE_COLUMNS)
    throw Error('Choose no more than ' + MAX_TABLE_COLUMNS + ' extra columns.');
  return clean;
}
export const totalFee = (fee, count) => (Math.round(fee * 100) * count) / 100;
export const money = (amount) =>
  '$' + (Number.isInteger(amount) ? String(amount) : Number(amount).toFixed(2));
export function childName(fields, answers) {
  const names = fields.filter(
    (field) =>
      field.perChild &&
      field.type === 'text' &&
      /\bname\b/i.test(field.label) &&
      !/school|teacher|doctor|parent|guardian|contact/i.test(field.label)
  );
  const first = (field) => (/first|given|full/i.test(field.label) ? 0 : 1);
  return names
    .sort((a, b) => first(a) - first(b))
    .map((field) => String(answers?.[field.id] ?? '').trim())
    .filter(Boolean)
    .join(' ');
}
/** The family's answers are checked once, then each child's own answers beside them. */
export function validateFamily(fields, answers, children, max) {
  const once = fields.filter((field) => !field.perChild),
    each = new Set(fields.filter((field) => field.perChild).map((field) => field.id)),
    family = validateAnswers(once, answers);
  if (!Array.isArray(children) || !children.length || children.length > max)
    return { family: { ...family, form: 'Add between 1 and ' + max + ' children.' }, children: [] };
  const list = children.map((child) => {
    if (!child || typeof child !== 'object' || Array.isArray(child))
      return { form: 'Check the answers for this child.' };
    if (Object.keys(child).some((id) => !each.has(id)))
      return { form: 'The questions changed. Reload this form.' };
    return Object.fromEntries(
      Object.entries(validateAnswers(fields, { ...answers, ...child })).filter(([id]) =>
        each.has(id)
      )
    );
  });
  return { family, children: list };
}
export function fieldVisible(field, answers) {
  const condition = field.showWhen;
  if (!condition) return true;
  const answer = answers?.[condition.fieldId];
  return Array.isArray(answer) ? answer.includes(condition.equals) : answer === condition.equals;
}
export function validateAnswers(fields, answers) {
  const errors = {};
  if (!answers || typeof answers !== 'object' || Array.isArray(answers))
    return { form: 'Check your answers.' };
  if (Object.keys(answers).some((id) => !fields.some((field) => field.id === id)))
    errors.form = 'The questions changed. Reload this form.';
  for (const field of fields) {
    const value = Object.hasOwn(answers, field.id) ? answers[field.id] : undefined;
    if (!fieldVisible(field, answers)) {
      if (
        value !== undefined &&
        value !== null &&
        value !== '' &&
        value !== false &&
        !(Array.isArray(value) && !value.length)
      )
        errors[field.id] = 'This question is hidden for the selected answer.';
      continue;
    }
    const empty =
      value == null ||
      value === false ||
      (typeof value === 'string' && !value.trim()) ||
      (Array.isArray(value) && !value.length);
    if (empty) {
      if (field.required) errors[field.id] = 'This answer is required.';
      continue;
    }
    if (field.type === 'consent') {
      if (value !== true) errors[field.id] = 'Select this checkbox to agree.';
      continue;
    }
    if (field.type === 'image') {
      const fresh =
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        typeof value.name === 'string' &&
        value.name.length <= 160 &&
        ['image/jpeg', 'image/png', 'image/webp'].includes(value.type) &&
        typeof value.data === 'string' &&
        value.data.length <= 6990512;
      const saved =
        value &&
        typeof value === 'object' &&
        typeof value.fileId === 'string' &&
        /^[a-f0-9]{64}$/.test(value.fileId) &&
        typeof value.name === 'string';
      if (!fresh && !saved) errors[field.id] = 'Choose a PNG, JPEG or WebP image up to 5 MB.';
      continue;
    }
    if (field.type === 'document') {
      const fresh =
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        typeof value.name === 'string' &&
        value.name.length <= 160 &&
        value.type === 'application/pdf' &&
        typeof value.data === 'string' &&
        value.data.length <= 6990512;
      const saved =
        value &&
        typeof value === 'object' &&
        typeof value.fileId === 'string' &&
        /^[a-f0-9]{64}$/.test(value.fileId) &&
        typeof value.name === 'string';
      if (!fresh && !saved) errors[field.id] = 'Choose a PDF document up to 5 MB.';
      continue;
    }
    if (field.type === 'checkboxes') {
      if (
        !Array.isArray(value) ||
        value.length > field.options.length ||
        new Set(value).size !== value.length ||
        value.some((option) => !field.options.includes(option))
      )
        errors[field.id] = 'Choose only listed options.';
      continue;
    }
    if (typeof value !== 'string' || value.length > 2000) {
      errors[field.id] = 'Use an answer of no more than 2,000 characters.';
      continue;
    }
    if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
      errors[field.id] = 'Enter a valid email address.';
    else if (field.type === 'phone' && !/^\+?[\d\s()-]{7,20}$/.test(value))
      errors[field.id] = 'Enter a valid phone number.';
    else if (field.type === 'number' && !Number.isFinite(Number(value)))
      errors[field.id] = 'Enter a number.';
    else if (field.type === 'date' && !validDate(value)) errors[field.id] = 'Enter a valid date.';
    else if (['select', 'radio'].includes(field.type) && !field.options.includes(value))
      errors[field.id] = 'Choose a listed option.';
  }
  return errors;
}
