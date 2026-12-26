import { childName, fieldVisible, canBeColumn } from '../functions/registration-model.mjs';
export function responseAnswer(field, value) {
  if (value == null || value === '') return '';
  if (field.type === 'consent') return value === true ? 'Agreed' : 'Not agreed';
  if (field.type === 'image' || field.type === 'document')
    return typeof value === 'object' && value.name ? value.name : 'File attached';
  return Array.isArray(value) ? value.join(', ') : String(value);
}
const day = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric'
});
/** An answer as an officer reads it: dates in words, and why an answer is missing. */
export function displayAnswer(field, response) {
  const value = response.answers[field.id];
  if (field.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value || ''))
    return day.format(new Date(value + 'T00:00:00Z'));
  // An event viewer may not have the question this one depends on, so nothing is assumed then.
  const known = response.fields.some((item) => item.id === field.showWhen?.fieldId);
  return (
    responseAnswer(field, value) ||
    (known && !fieldVisible(field, response.answers) ? 'Not applicable' : 'Not answered')
  );
}
export const receivedAt = (value) =>
  new Date(value).toLocaleString('en-AU', {
    timeZone: 'Australia/Sydney',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
/** The child's questions, the rest, then agreements, for the pop-up card and the PDF (#446). */
export function responseSections(response) {
  const consents = response.fields.filter((field) => field.type === 'consent'),
    rest = response.fields.filter((field) => field.type !== 'consent'),
    each = response.family ? rest.filter((field) => field.perChild) : [];
  return [
    { title: 'Child’s details', fields: each },
    {
      title: each.length ? 'Family details' : 'Details',
      fields: each.length ? rest.filter((field) => !field.perChild) : rest
    },
    { title: 'Agreements', fields: consents }
  ].filter((section) => section.fields.length);
}
/** The extra columns an officer chose, using the wording of the form as it is now. */
export function tableColumns(form) {
  return (form?.tableColumns || [])
    .map((id) => (form.fields || []).find((field) => field.id === id && canBeColumn(field)))
    .filter(Boolean);
}
export function sortResponses(rows, sort) {
  if (!sort?.key) return rows;
  const value = (row) => {
    if (sort.key === 'name') return responseName(row);
    if (sort.key === 'received') return row.createdAt;
    if (sort.key === 'family') return row.family ? row.family.reference + row.family.child : '';
    if (sort.key === 'fee') return row.family?.fee ?? '';
    const answer = row.answers[sort.key.replace(/^field:/, '')];
    return Array.isArray(answer) ? answer.join(', ') : (answer ?? '');
  };
  const order = new Intl.Collator('en-AU', { numeric: true, sensitivity: 'base' });
  return rows
    .map((row) => [row, String(value(row)).trim()])
    .sort(([, a], [, b]) => {
      // Blank answers stay at the end, whichever way the column is sorted.
      if (!a || !b) return (a ? 0 : 1) - (b ? 0 : 1);
      return order.compare(a, b) * (sort.descending ? -1 : 1);
    })
    .map(([row]) => row);
}
/** The same family's responses that are loaded, in child order. */
export const familyResponses = (rows, response) =>
  response.family
    ? rows
        .filter((row) => row.family?.reference === response.family.reference)
        .sort((a, b) => a.family.child - b.family.child)
    : [];
export function responseName(response) {
  // A child's own name, rather than the parent's, for a family form (#442).
  const child = response.family && childName(response.fields, response.answers);
  if (child) return child;
  const field =
    response.fields.find((field) => field.type === 'text' && field.id === 'name') ||
    response.fields.find(
      (field) =>
        field.type === 'text' && /^(full name|name|respondent name)$/i.test(field.label.trim())
    );
  return field
    ? responseAnswer(field, response.answers[field.id]).trim() || 'Name not provided'
    : 'Name not provided';
}
export function filterResponses(rows, { field = '', query = '' } = {}) {
  const needle = query.trim().toLocaleLowerCase('en-AU');
  if (!needle) return rows;
  return rows.filter(
    (row) =>
      (!field && row.family?.reference.toLocaleLowerCase('en-AU').includes(needle)) ||
      row.fields.some(
        (question) =>
          (!field || question.id === field) &&
          responseAnswer(question, row.answers[question.id])
            .toLocaleLowerCase('en-AU')
            .includes(needle)
      )
  );
}
export function responseQuestions(form, rows) {
  const questions = new Map();
  for (const field of [...(form?.fields || []), ...rows.flatMap((row) => row.fields)]) {
    if (!questions.has(field.id)) questions.set(field.id, { id: field.id, labels: new Set() });
    questions.get(field.id).labels.add(field.label);
  }
  return [...questions.values()].map((question) => ({
    id: question.id,
    label: [...question.labels].join(' / ')
  }));
}
