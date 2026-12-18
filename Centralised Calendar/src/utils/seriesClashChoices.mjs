// Choices for one clashing date in an admin-created repeating series (#273).
// Mirrors functions/recurringConflictPlan.js, which re-checks every choice on the server.

const quote = (title) => `“${String(title || '').trim() || 'the existing event'}”`;
const names = (conflicts) => conflicts.map((c) => quote(c.title)).join(', ');

export function clashKind(occurrence) {
  return occurrence.conflicts.every((c) => c.overlap === 'buffer') ? 'buffer' : 'time';
}

// Each option: { action, label, detail, disabled, reason }. The order is the order shown.
export function clashOptions(occurrence) {
  const conflicts = occurrence.conflicts || [];
  const kind = clashKind(occurrence);
  const one = conflicts.length === 1 ? conflicts[0] : null;
  const mergeable = !!one && one.canMerge;
  const blocked = conflicts.find((c) => c.replaceBlocker);
  return [
    {
      action: 'merge',
      label: one ? `Merge with ${quote(one.title)}` : 'Merge with the existing event',
      detail:
        'Combine both into one programme. The merge review opens after the series is created; the merged programme is approved.',
      disabled: !mergeable,
      reason: !one
        ? 'Not available: this date clashes with more than one event.'
        : 'Not available: merging needs both to be MWA Programs in the same venue at overlapping times.'
    },
    {
      action: 'keep',
      label: 'Keep both events',
      detail:
        kind === 'buffer'
          ? 'Only the venue’s set-up/clean-up buffer clashes, so both events are approved.'
          : 'The times overlap, so the new event is added unconfirmed (pending, not public) for an admin to resolve later.',
      disabled: false,
      reason: ''
    },
    {
      action: 'replace',
      label: conflicts.length > 1 ? 'Replace the existing events' : 'Replace the existing event',
      detail: `Deletes ${names(conflicts)} and adds the new event approved. Its contact is emailed if it was confirmed.`,
      disabled: !!blocked,
      reason: blocked
        ? `Not available: ${quote(blocked.title)} can’t be deleted because ${blocked.replaceBlocker}.`
        : ''
    },
    {
      action: 'skip',
      label: 'Skip this date',
      detail: `Keep ${names(conflicts)} and don’t add the new event on this date.`,
      disabled: false,
      reason: ''
    }
  ];
}

// The value sent to createRecurringBooking for a chosen action.
export function clashDecision(occurrence, action) {
  if (action === 'merge') return { action, conflictId: occurrence.conflicts[0].id };
  if (action === 'replace') return { action, conflictIds: occurrence.conflicts.map((c) => c.id) };
  return { action };
}

// Apply one action to every clashing date where it is allowed; others keep their current choice.
export function applyToAll(occurrences, action, current = {}) {
  const next = { ...current };
  let applied = 0;
  for (const occurrence of occurrences) {
    if (!occurrence.hasConflict) continue;
    const option = clashOptions(occurrence).find((o) => o.action === action);
    if (!option || option.disabled) continue;
    next[occurrence.index] = clashDecision(occurrence, action);
    applied += 1;
  }
  return { choices: next, applied };
}
