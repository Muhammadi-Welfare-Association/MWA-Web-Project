import { cleanFields, FIELD_TYPES } from '../functions/registration-model.mjs';
const supported = new Set(FIELD_TYPES.map(([type]) => type));
export function importCompetitionQuestions(config) {
  const groups = [
    ['registration', config?.form?.registration || []],
    ['submission', config?.form?.submission || []]
  ];
  const used = new Set(),
    fields = [];
  for (const [group, rows] of groups) {
    const idMap = new Map();
    for (const row of rows) {
      let id = row.id;
      if (used.has(id)) id = group + '_' + id;
      if (used.has(id)) throw Error('Competition question identifiers must be unique.');
      used.add(id);
      idMap.set(row.id, id);
    }
    for (const row of rows) {
      if (!supported.has(row.type))
        throw Error(
          `The ${row.type} question needs a supported shared Form Builder field before import.`
        );
      const id = idMap.get(row.id);
      const terms =
        row.type === 'consent'
          ? row.terms ||
            (/guardian|parent/i.test(row.label)
              ? 'I am the parent or guardian and consent to this competition entry.'
              : 'I agree to the competition terms and confirm this declaration.')
          : '';
      fields.push({
        id,
        type: row.type,
        label: row.label,
        description: row.helpText || '',
        required: row.required,
        options: row.options || [],
        terms,
        showWhen: row.showWhen
          ? {
              fieldId: idMap.get(row.showWhen.fieldId) || row.showWhen.fieldId,
              equals: row.showWhen.equals
            }
          : null
      });
    }
  }
  if (!fields.length)
    throw Error('Add competition questions before importing them into Form Builder.');
  return cleanFields(fields);
}
