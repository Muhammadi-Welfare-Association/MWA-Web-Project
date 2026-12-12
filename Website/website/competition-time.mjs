function parts(instant, timezone) {
  const output = {};
  for (const part of new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(instant)))
    if (part.type !== 'literal') output[part.type] = part.value;
  return output;
}
export function toCompetitionLocal(iso, timezone = 'Australia/Sydney') {
  if (!iso) return '';
  const p = parts(iso, timezone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export function fromCompetitionLocal(local, timezone = 'Australia/Sydney') {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local))
    throw Error('Choose a valid local date and time.');
  const [year, month, day, hour, minute] = local.match(/\d+/g).map(Number),
    target = Date.UTC(year, month - 1, day, hour, minute);
  if (!Number.isFinite(target)) throw Error('Choose a valid date.');
  let candidate = target;
  for (let i = 0; i < 4; i++) {
    const p = parts(candidate, timezone),
      observed = Date.UTC(
        Number(p.year),
        Number(p.month) - 1,
        Number(p.day),
        Number(p.hour),
        Number(p.minute)
      ),
      delta = target - observed;
    if (delta === 0) break;
    candidate += delta;
  }
  if (toCompetitionLocal(new Date(candidate).toISOString(), timezone) !== local)
    throw Error('That local time does not exist in the selected timezone.');
  return new Date(candidate).toISOString();
}
