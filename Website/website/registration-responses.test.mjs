import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { jsPDF } from 'jspdf';
import { responseFormsPdf } from './registration-form-pdf.mjs';
import { createFormWriter, isLatin, lineParts } from '../functions/registration-form-writer.mjs';
import {
  displayAnswer,
  familyResponses,
  responseSections,
  sortResponses,
  tableColumns
} from '../functions/registration-response-model.mjs';
const field = (id, label, more = {}) => ({
  id,
  type: 'text',
  label,
  description: '',
  required: false,
  options: [],
  terms: '',
  showWhen: null,
  ...more
});
const fields = [
  field('parent', 'Parent name'),
  field('first', "Child's first name", { perChild: true }),
  field('age', 'Age', { type: 'number', perChild: true }),
  field('born', 'Date of birth', { type: 'date', perChild: true }),
  field('member', 'Member?', { type: 'radio', options: ['Yes', 'No'] }),
  field('number', 'Member number', { showWhen: { fieldId: 'member', equals: 'Yes' } }),
  field('agree', 'Privacy', { type: 'consent', terms: 'We keep your answers private.' })
];
const row = (n, first, age, more = {}) => ({
  id: 'r' + n,
  reference: 'MWA-R-' + n,
  createdAt: `2026-12-2${n}T03:00:00.000Z`,
  formTitle: 'School',
  revision: 1,
  fields,
  answers: { parent: 'Sara', first, age, born: '2018-05-14', member: 'No', agree: true },
  family: { reference: 'MWA-F-A', child: n, children: 2, fee: 50, total: 100, feeNote: '' },
  ...more
});
const rows = [row(1, 'Zahra', '10'), row(2, 'Ali', '9')],
  single = row(3, 'Hasan', '', { family: undefined }),
  form = { title: 'School', fields, tableColumns: ['age', 'agree', 'gone'] };
test('answers read as an officer expects, and missing ones say why (#446)', () => {
  const answer = (id, response = rows[0]) =>
    displayAnswer(
      fields.find((item) => item.id === id),
      response
    );
  assert.equal(answer('born'), '14 May 2018');
  assert.equal(answer('number'), 'Not applicable');
  assert.equal(answer('age', single), 'Not answered');
  assert.equal(answer('agree'), 'Agreed');
  // An event viewer may not be given the question that this one depends on.
  const viewer = { fields: [fields[5]], answers: { number: null } };
  assert.equal(answer('number', viewer), 'Not answered');
});
test('responses sort by any column, with numbers in order and blanks last', () => {
  const list = [...rows, single],
    ids = (sort) =>
      sortResponses(list, sort)
        .map((item) => item.id)
        .join();
  assert.equal(ids({ key: 'name' }), 'r2,r3,r1');
  assert.equal(ids({ key: 'field:age' }), 'r2,r1,r3');
  assert.equal(ids({ key: 'field:age', descending: true }), 'r1,r2,r3');
  assert.equal(ids({ key: 'received', descending: true }), 'r3,r2,r1');
  assert.equal(list[0].id, 'r1', 'the loaded list is not changed');
});
test('a response is grouped for reading, and a family is found in child order', () => {
  assert.deepEqual(
    responseSections(rows[0]).map((section) => section.title),
    ['Child’s details', 'Family details', 'Agreements']
  );
  assert.deepEqual(
    responseSections(single).map((section) => section.title),
    ['Details', 'Agreements']
  );
  assert.deepEqual(
    familyResponses([rows[1], single, rows[0]], rows[1]).map((item) => item.id),
    ['r1', 'r2']
  );
  assert.deepEqual(familyResponses(rows, single), []);
  assert.deepEqual(
    tableColumns(form).map((item) => item.id),
    ['age']
  );
});
test('the PDF has a form for each response, each with page numbers of its own', async () => {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' }),
    drawn = [],
    pictures = [],
    text = pdf.text.bind(pdf);
  pdf.text = (value, ...rest) => {
    drawn.push([pdf.getCurrentPageInfo().pageNumber, value]);
    return text(value, ...rest);
  };
  const picture =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    writer = createFormWriter(pdf, {
      textImage: (value, size, bold, color) => {
        if (color) pictures.push(value);
        return { data: picture, width: value.length, height: 4, baseline: 3 };
      }
    });
  const long = row(1, 'زہرا', '10', {
    fields: [...fields, field('note', 'Notes', { type: 'textarea' })]
  });
  long.answers = { ...long.answers, note: 'word '.repeat(2400) + 'last' };
  const pages = writer.form('School', long, true);
  assert(pages > 2);
  assert.equal(writer.form('School', rows[1], false), 1);
  assert.equal(pdf.getNumberOfPages(), pages + 1);
  const on = (page) => drawn.filter(([at]) => at === page).map(([, value]) => value);
  assert(on(1).includes(`Page 1 of ${pages}`));
  assert(on(pages).includes(`Page ${pages} of ${pages}`));
  assert(on(pages + 1).includes('Page 1 of 1'));
  for (const value of ['Ali', 'MWA-R-2', 'MWA-F-A', '2 of 2', '$50', 'Not applicable', 'Agreed'])
    assert(on(pages + 1).includes(value), value);
  // Nothing of a long answer is lost where it runs on to another page.
  const words = drawn.filter(([, value]) => /^(word|last)( |$)/.test(value)).map(([, v]) => v);
  assert.equal(words.join(' ').split(' ').length, 2401);
  // Urdu is drawn as a picture, as the built-in PDF fonts cannot show it.
  assert(pictures.includes('زہرا'));
  assert.deepEqual(lineParts('حسن علی Hasan Ali'), ['Hasan Ali', ' ', 'علی', ' ', 'حسن']);
  assert.deepEqual(lineParts('Name حسن علی here'), ['Name', ' ', 'علی', ' ', 'حسن', ' ', 'here']);
  assert.equal(isLatin('Zoë $5'), true);
  assert.equal(isLatin('زہرا'), false);
});
test('the PDF stops when it is cancelled, and refuses an empty list', async () => {
  assert.equal((await responseFormsPdf(form, rows)).type, 'application/pdf');
  await assert.rejects(responseFormsPdf(form, []), /no responses/);
  await assert.rejects(responseFormsPdf(form, rows, { cancelled: () => true }), /cancelled/);
});
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  output = await build({
    stdin: {
      contents:
        "export * from './website/RegistrationResponses.jsx';export {default as QuestionOrder} from './website/QuestionOrder.jsx';",
      resolveDir: root,
      loader: 'jsx'
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    packages: 'external'
  }),
  module = { exports: {} };
new Function('require', 'module', 'exports', output.outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports
);
const { ResponsesTable, ResponseCard, QuestionOrder } = module.exports,
  render = (component, props, ...children) =>
    renderToStaticMarkup(React.createElement(component, props, ...children));
test('the table shows the chosen columns, and family columns only when they are used', () => {
  const table = render(ResponsesTable, { form, rows, sort: { key: 'received', descending: true } });
  for (const text of [
    'Zahra',
    'MWA-R-1',
    'Child 1 of 2',
    '\\$50',
    'aria-sort="descending"',
    '>Age<'
  ])
    assert.match(table, new RegExp(text));
  const plain = render(ResponsesTable, { form, rows: [single], sort: { key: 'name' } });
  assert.doesNotMatch(plain, /Family|Fee/);
  assert.match(plain, /aria-label="Not answered"/);
});
test('the card shows the family, and an event viewer cannot edit or download files', () => {
  const props = { response: rows[0], rows, position: 1, total: 2 },
    card = render(ResponseCard, props);
  assert.match(card, /<button[^>]*aria-current="true"[^>]*>Zahra<\/button>/);
  assert.match(card, />Ali<\/button>/);
  assert.match(card, /Edit<span>/);
  assert.match(card, /We keep your answers private/);
  const image = {
    ...single,
    fields: [field('photo', 'Photo', { type: 'image' })],
    answers: { photo: { fileId: 'f', name: 'a.png' } }
  };
  assert.match(render(ResponseCard, { ...props, response: image }), /Download private image/);
  const viewer = render(ResponseCard, { ...props, response: image, viewer: true });
  assert.doesNotMatch(viewer, /Download private image|Edit<span>/);
  // While a response is edited, the form takes the place of the answers and the buttons.
  const editing = render(ResponseCard, props, React.createElement('form', null, 'Editing'));
  assert.match(editing, /Editing/);
  assert.doesNotMatch(editing, /Next response/);
});
test('the reorder view flags a question moved above the answer it depends on (#447)', () => {
  const moved = [fields[5], ...fields.slice(0, 5), fields[6]],
    list = render(QuestionOrder, { fields: moved });
  assert.match(list, /Move this below question 6/);
  assert.equal(list.match(/aria-label="Move question/g).length, 6);
  assert.doesNotMatch(render(QuestionOrder, { fields }), /Move this below/);
});
