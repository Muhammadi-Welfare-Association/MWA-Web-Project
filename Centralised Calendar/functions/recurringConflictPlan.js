// How an admin-created repeating series handles each clashing date (#273).
//   merge   - create the date pending, then finish it in the merge review (the result is confirmed)
//   keep    - keep both events: confirmed when the clash is only the scheduling buffer in the same
//             venue; unconfirmed (pending, private) when the times overlap or the buffer clash is
//             with a linked venue area (the same rule as approving a single booking, #275)
//   replace - delete the existing event(s) on that date, like the Delete action, and create confirmed
//   skip    - keep the existing event and leave the new one out on that date
// 'review' is the older name for keeping both as pending; it is still accepted from old clients.
const ACTIONS = ['skip', 'merge', 'keep', 'replace', 'review'];

function canMergeOccurrence(occurrence, conflict, venueId, departmentName) {
  return (
    String(departmentName || '')
      .trim()
      .toLowerCase() === 'mwa programs' &&
    String(conflict.departmentName || '')
      .trim()
      .toLowerCase() === 'mwa programs' &&
    conflict.venueId === venueId &&
    ['pending', 'confirmed'].includes(conflict.status) &&
    Date.parse(occurrence.startAt) < Date.parse(conflict.endAt) &&
    Date.parse(conflict.startAt) < Date.parse(occurrence.endAt)
  );
}

// True when the two bookings' own times overlap (not just their buffers).
function overlapsInTime(occurrence, conflict) {
  const values = [occurrence.startAt, occurrence.endAt, conflict.startAt, conflict.endAt].map(
    (value) => Date.parse(value)
  );
  if (!values.every(Number.isFinite)) return true;
  return values[0] < values[3] && values[2] < values[1];
}

// 'time' when the times overlap, 'area' for a buffer-only clash with a booking in another (linked)
// venue area, 'buffer' for a buffer-only clash in the same venue. Only 'buffer' can be waived.
function clashOverlap(occurrence, conflict, venueId) {
  if (overlapsInTime(occurrence, conflict)) return 'time';
  return conflict.venueId === venueId ? 'buffer' : 'area';
}

// Why an existing event can't be replaced, or '' when it can (mirrors deleteBooking's rules).
function replaceBlocker(conflict, nowIso) {
  if (conflict.hasMergeHistory)
    return 'it is a combined programme with merge history (cancel it instead)';
  if (!conflict.startAt || conflict.startAt <= nowIso)
    return 'it has already started and is kept as a record';
  return '';
}

function sameIds(a, b) {
  const left = [...new Set(a || [])].sort(),
    right = [...new Set(b || [])].sort();
  return left.length === right.length && left.every((value, i) => value === right[i]);
}

function planRecurringConflicts(
  occurrences,
  refs,
  overlapMap,
  decisions,
  venueId,
  departmentName,
  nowIso = new Date().toISOString()
) {
  if (!Array.isArray(decisions) || decisions.length > occurrences.length)
    throw new Error('Review the choices for this recurring series again.');
  const choices = new Map();
  for (const value of decisions) {
    if (
      !Number.isInteger(value?.index) ||
      choices.has(value.index) ||
      !ACTIONS.includes(value.action)
    )
      throw new Error('Choose one valid action for each conflicting date.');
    choices.set(value.index, value);
  }
  const plan = occurrences.map((occurrence, position) => {
    const conflicts = overlapMap.details.get(refs[position].id) || [];
    const choice = choices.get(occurrence.index);
    if (!conflicts.length) {
      if (choice) throw new Error('The series conflicts changed. Preview it again.');
      return { occurrence, position, action: 'create', status: 'confirmed' };
    }
    if (!choice)
      throw new Error('Choose how to handle every conflicting date before creating the series.');
    if (choice.action === 'skip') return { occurrence, position, action: 'skip' };
    if (choice.action === 'keep' || choice.action === 'review') {
      const bufferOnly =
        choice.action === 'keep' &&
        conflicts.every((conflict) => clashOverlap(occurrence, conflict, venueId) === 'buffer');
      return {
        occurrence,
        position,
        action: 'keep',
        status: bufferOnly ? 'confirmed' : 'pending',
        waivedConflictIds: bufferOnly ? conflicts.map((conflict) => conflict.id) : []
      };
    }
    if (choice.action === 'replace') {
      const ids = conflicts.map((conflict) => conflict.id);
      if (!sameIds(choice.conflictIds, ids))
        throw new Error('The events clashing with this series changed. Preview it again.');
      for (const conflict of conflicts) {
        const blocker = replaceBlocker(conflict, nowIso);
        if (blocker)
          throw new Error(
            `"${conflict.title || 'An existing event'}" can't be replaced: ${blocker}.`
          );
      }
      return { occurrence, position, action: 'replace', status: 'confirmed', removeIds: ids };
    }
    if (
      conflicts.length !== 1 ||
      conflicts[0].id !== choice.conflictId ||
      !canMergeOccurrence(occurrence, conflicts[0], venueId, departmentName)
    ) {
      throw new Error(
        'This clash cannot be merged, or the conflict changed. Preview the series again.'
      );
    }
    return {
      occurrence,
      position,
      action: 'merge',
      status: 'pending',
      existingId: choice.conflictId
    };
  });
  if (choices.size !== plan.filter((item) => item.action !== 'create').length)
    throw new Error('The series choices changed. Preview it again.');
  const replaced = new Set(plan.flatMap((item) => item.removeIds || []));
  if (plan.some((item) => item.action === 'merge' && replaced.has(item.existingId)))
    throw new Error("An event can't be both merged and replaced. Choose again.");
  if (plan.every((item) => item.action === 'skip'))
    throw new Error('Choose at least one date to create.');
  return plan;
}

module.exports = {
  canMergeOccurrence,
  clashOverlap,
  overlapsInTime,
  replaceBlocker,
  planRecurringConflicts
};
