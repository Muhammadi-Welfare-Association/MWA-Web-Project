// Volunteers (#473): wording and small sums shared by the public page, My MWA and the calls screen.
import { eventWhen } from './reciters-model.mjs';
export const GROUPS = { ladies: 'Ladies', gents: 'Gents' };
export const otherGroup = (group) => (group === 'ladies' ? 'gents' : 'ladies');
export const ACTIVITY = 'activity';
const zone = { timeZone: 'Australia/Sydney' };
const clock = (value) =>
  new Date(value).toLocaleTimeString('en-AU', { ...zone, hour: 'numeric', minute: '2-digit' });
export const dateInput = (value) => new Date(value).toLocaleDateString('en-CA', zone);
const timeInput = (value) =>
  new Date(value).toLocaleTimeString('en-GB', { ...zone, hour: '2-digit', minute: '2-digit' });
export function placeWhen(place) {
  if (!place.startAt) return '';
  return eventWhen(place.startAt) + (place.endAt ? ' to ' + clock(place.endAt) : '');
}
/** A job's own hours; the day is added when it is not the day of the event. */
export function jobHours(job, place) {
  if (!job.startAt) return '';
  const day =
    dateInput(job.startAt) === dateInput(place.startAt)
      ? ''
      : new Date(job.startAt).toLocaleDateString('en-AU', { ...zone, weekday: 'long' }) + ' ';
  return day + clock(job.startAt) + (job.endAt ? ' to ' + clock(job.endAt) : '');
}
export const countText = (job) =>
  `${job.signed} signed up${job.unsure ? `, ${job.unsure} not confirmed` : ''}, ${job.needed} needed`;
/** Why the Lead should ring someone we could not email. */
export const ringText = (about) =>
  ({
    moved: 'about the new date or time',
    back: 'to say it is going ahead after all',
    cancelled: 'to say it is not going ahead',
    details: 'about the new place or finish time',
    reminder: 'to remind them about tomorrow',
    changed: 'about their new jobs',
    removed: 'to say they are off the list'
  })[about] || '';
const HOUR = 3600000;
/**
 * Chosen jobs that run at the same time. Two jobs at one event with no hours of their own are not
 * reported: nobody has said when they are.
 */
export function overlaps(call, chosen) {
  const places = new Map(call.places.map((place) => [place.id, place])),
    rows = call.jobs
      .filter((job) => chosen.includes(job.id))
      .map((job) => {
        const place = places.get(job.at),
          start = Date.parse(job.startAt || place?.startAt),
          end = Date.parse(job.startAt ? job.endAt : place?.endAt);
        return { job, timed: !!job.startAt, start, end: end || start + HOUR };
      })
      .filter((row) => row.start),
    found = [];
  rows.forEach((a, i) =>
    rows.slice(i + 1).forEach((b) => {
      if (a.job.at === b.job.at && !(a.timed && b.timed)) return;
      if (a.start < b.end && b.start < a.end) found.push([a.job.name, b.job.name]);
    })
  );
  return found;
}
export function callLinks(origin, call) {
  const url = new URL('/volunteers/', origin);
  url.searchParams.set('call', call.id);
  const place = call.places?.find((row) => row.startAt),
    text = [
      `${GROUPS[call.group]}: ${call.title}`,
      place && eventWhen(place.startAt),
      'Please choose a job:',
      url.href
    ]
      .filter(Boolean)
      .join('\n');
  return { url: url.href, whatsapp: 'https://wa.me/?text=' + encodeURIComponent(text) };
}
export const blankJob = (at = ACTIVITY) => ({
  at,
  name: '',
  needed: 1,
  from: '',
  to: '',
  note: '',
  minors: false
});
export const blankCall = (me = '') => ({
  kind: 'event',
  group: '',
  title: '',
  note: '',
  eventIds: [],
  date: '',
  from: '',
  to: '',
  place: '',
  bring: '',
  closesDate: '',
  closesTime: '',
  jobs: [blankJob('')],
  leads: me ? [me] : []
});
/** Fills the form from a saved call. A copy gets the other label and none of the people. */
export function callForm(call, copy = false) {
  const { date = '', from = '', to = '', place = '', bring = '' } = call.activity || {},
    keepDates = !copy || !call.closesAt || Date.parse(call.closesAt) > Date.now();
  return {
    ...(copy ? {} : { id: call.id, revision: call.revision }),
    kind: call.kind,
    group: copy ? otherGroup(call.group) : call.group,
    title: call.title,
    note: call.note,
    eventIds: call.eventIds,
    date,
    from,
    to,
    place,
    bring,
    closesDate: call.closesAt && keepDates ? dateInput(call.closesAt) : '',
    closesTime: call.closesAt && keepDates ? timeInput(call.closesAt) : '',
    jobs: call.jobs.map(({ id, at, name, needed, from, to, note, minors }) => ({
      ...(copy ? {} : { id }),
      at,
      name,
      needed,
      from,
      to,
      note,
      minors
    })),
    leads: call.leads.map((lead) => lead.personId)
  };
}
/** What still has to be filled in, in the order of the form. */
export function callProblem(form) {
  if (!form.group) return 'Choose Ladies or Gents.';
  if (form.kind === 'event' && !form.eventIds.length) return 'Choose at least one event.';
  if (form.kind === 'activity') {
    if (!form.title.trim()) return 'Enter a title.';
    if (!form.date || !form.from) return 'Enter the date and start time.';
    if (!form.place.trim()) return 'Enter the place.';
  }
  if (!form.jobs.length) return 'Add at least one job.';
  if (form.jobs.some((job) => !job.name.trim())) return 'Name each job.';
  if (form.kind === 'event' && form.jobs.some((job) => !form.eventIds.includes(job.at)))
    return 'Choose the event for each job.';
  if (form.jobs.some((job) => job.to && !job.from))
    return 'Add a start time to each job that has a finish time.';
  if (!!form.closesDate !== !!form.closesTime) return 'Enter both a closing date and time.';
  return '';
}
export function personProblem({ person, age, guardian, jobs }) {
  if (!person) return 'Select your mobile number first.';
  if (person.shared && !person.name?.trim()) return 'Enter your full name.';
  if (person.isNew && !(person.firstName?.trim() && person.lastName?.trim()))
    return 'Enter your first and last name.';
  if (!person.adult && !age) return 'Choose 18 or over, or Under 18.';
  if (!person.adult && age === 'under18' && !(guardian.name.trim() && guardian.mobile.trim()))
    return 'Enter your parent or guardian’s name and mobile.';
  return jobs.length ? '' : 'Choose at least one job.';
}
