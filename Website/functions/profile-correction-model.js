'use strict';
const M = require('./community-identity'),
  E = require('./membership-payment-evidence'),
  Profile = require('./community-profile'),
  Schema = require('./membership-correction-schema.json');
const referenceHash = (reference) => E.hash(['profile-correction-reference', reference]);
function groups(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > Schema.maxRows)
    M.fail(400, 'Use up to 500 correction rows.');
  if (
    rows.some(
      (row) =>
        !row ||
        Schema.headers.some((h) => typeof row[h] !== 'string') ||
        !Number.isSafeInteger(row.worksheetRow) ||
        row.worksheetRow < 2 ||
        row.worksheetRow > 501
    )
  )
    M.fail(400, 'Use validated text rows from the correction template.');
  const grouped = new Map();
  for (const row of rows) {
    const ref = typeof row.correctionReference === 'string' ? row.correctionReference.trim() : '';
    const key = ref || 'invalid-row-' + row.worksheetRow;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(row);
  }
  const result = [...grouped.values()].map((items, index) => {
    const first = items[0],
      reference =
        typeof first.correctionReference === 'string' ? first.correctionReference.trim() : '',
      personId = typeof first.personId === 'string' ? first.personId.trim() : '';
    const value = {
      row: index + 1,
      worksheetRow: first.worksheetRow,
      worksheetRows: items.map((r) => r.worksheetRow),
      correctionReference: reference,
      personId,
      issues: [],
      changes: []
    };
    try {
      if (!reference || reference.length > 160 || M.hasControl(reference) || !M.validId(personId))
        M.fail(400, 'Use a stable correction reference and existing canonical person ID.');
      if (!/^(0|[1-9]\d{0,8})$/.test(first.expectedRevision?.trim() || ''))
        M.fail(400, 'Expected revision must be integer text matching the current profile.');
      const evidence = Profile.reason(first);
      if (M.hasControl(evidence.reason, true) || M.hasControl(evidence.sourceReference))
        M.fail(400, 'Correction evidence contains unsupported control characters.');
      if (
        items.some(
          (r) =>
            r.personId.trim() !== personId ||
            r.expectedRevision.trim() !== first.expectedRevision.trim() ||
            r.reason.trim() !== evidence.reason ||
            r.sourceReference.trim() !== evidence.sourceReference
        )
      )
        M.fail(
          400,
          'Every field row in a correction group must use the same person, revision, reason and source reference.'
        );
      if (items.some((r) => r.action.trim() === 'clear' && r.value.trim()))
        M.fail(400, 'Clear actions must leave the value cell blank.');
      const changes = Profile.clean({
        personId,
        changes: items.map((r) => ({
          field: r.field.trim(),
          action: r.action.trim(),
          value: r.value
        }))
      });
      Object.assign(value, evidence, {
        changes,
        expectedRevision: Number(first.expectedRevision.trim())
      });
    } catch (e) {
      if (![400, 409].includes(e.status)) throw e;
      value.issues.push(e.message);
    }
    return value;
  });
  const personRefs = new Map();
  for (const g of result) {
    if (!g.personId) continue;
    const refs = personRefs.get(g.personId) || new Set();
    refs.add(g.correctionReference);
    personRefs.set(g.personId, refs);
  }
  for (const g of result)
    if (personRefs.get(g.personId)?.size > 1)
      g.issues.push('Use one correction reference per person in this workbook.');
  return result;
}
function preview(rows, snapshot, job = {}) {
  const items = groups(rows).map((g) => {
    const person = snapshot.people.find((p) => p.id === g.personId),
      issues = [...g.issues],
      revision = person?.revision || 0;
    const completed = Object.hasOwn(
      job.correctionResults || {},
      referenceHash(g.correctionReference)
    );
    let status = issues.length ? 'invalid' : 'proposed-correction';
    if (!issues.length && !person) {
      status = 'invalid';
      issues.push('Existing person ID was not found. Corrections cannot create a person.');
    }
    if (status !== 'invalid' && person?.mergedInto) {
      status = 'review-required';
      issues.push('Use the retained canonical person ID in a fresh workbook.');
    }
    if (status !== 'invalid' && person && g.expectedRevision !== revision) {
      status = 'review-required';
      issues.push(
        'Expected revision changed. Review the current profile and upload a fresh workbook.'
      );
    }
    const differences = g.changes
      .filter((c) => (person?.profile?.[c.field] || '') !== c.value)
      .map((c) => ({
        field: c.field,
        existing: person?.profile?.[c.field] || '',
        proposed: c.value,
        action: c.action
      }));
    if (status === 'proposed-correction' && !differences.length) status = 'no-change';
    if (
      status !== 'invalid' &&
      differences.some(
        (d) =>
          ['email', 'mobile'].includes(d.field) &&
          (person?.contactVerification?.[d.field] || person?.contactVerifiedAt?.[d.field])
      )
    ) {
      status = 'review-required';
      issues.push('Verified contacts require secure identifier review, not profile correction.');
    }
    if (completed) status = 'applied';
    return {
      ...g,
      issues,
      status,
      completed,
      candidates: [],
      differences,
      proposedAction: completed
        ? 'skip-applied'
        : status === 'no-change'
          ? 'skip-no-change'
          : status === 'proposed-correction'
            ? 'review-correction'
            : 'review'
    };
  });
  return {
    items,
    sourceRows: rows.length,
    counts: Object.fromEntries(
      ['proposed-correction', 'review-required', 'invalid', 'no-change', 'applied'].map((s) => [
        s,
        items.filter((i) => i.status === s).length
      ])
    ),
    scope: { people: snapshot.people.length, memberships: snapshot.memberships.length },
    generation: snapshot.generation,
    notice:
      'Preliminary validation only. Detailed current profile and contact review is required before an atomic correction batch.'
  };
}
function select(rows, references) {
  if (
    !Array.isArray(references) ||
    !references.length ||
    references.length > Schema.batchSize ||
    new Set(references).size !== references.length ||
    references.some(
      (r) =>
        typeof r !== 'string' || !r.trim() || r !== r.trim() || r.length > 160 || M.hasControl(r)
    )
  )
    M.fail(400, 'Choose up to 20 distinct displayed correction references.');
  const all = groups(rows),
    selected = references.map((ref) => all.find((g) => g.correctionReference === ref));
  if (selected.some((g) => !g || g.issues.length))
    M.fail(409, 'The selected correction groups need source review in the workbook.');
  return selected.sort((a, b) => a.worksheetRow - b.worksheetRow);
}
module.exports = { referenceHash, groups, preview, select };
