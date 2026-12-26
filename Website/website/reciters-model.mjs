// Reciters (#453): shared lists and sums for the public form and the coordinator's screen.
// RECITATIONS is kept in step with functions/reciters-model.js (checked by a test).
export const RECITATIONS = [
  'Soz',
  'Salam',
  'Marsiya',
  'Noha',
  'Manqabat',
  'Naat',
  'Quran Recitation',
  'Hadis-e-Kisa',
  'Dua e Kumail',
  'Dua e Tawassul',
  'Dua e Nudba',
  'Other'
];
export const STATUS_LABELS = {
  pending: 'EOI pending',
  approved: 'Approved, awaiting reply',
  going: 'Going',
  not_going: 'Not going',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  cancelled: 'Event cancelled'
};
export const AFTER_NOTE =
  "We'll contact you if you're selected. If you don't hear from us before the event, you haven't been selected this time.";
export const recitationText = (list, other) =>
  (list || []).map((item) => (item === 'Other' && other ? other : item)).join(', ');
export const eventWhen = (startAt) =>
  new Date(startAt).toLocaleString('en-AU', {
    timeZone: 'Australia/Sydney',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
const MAIL_ABOUT = {
  approved: 'Approval',
  moved: 'New time',
  moved_pending: 'New time',
  venue: 'New venue',
  cancelled: 'Cancellation',
  reply: 'Reminder'
};
/** Asks the coordinator to call someone who could not be emailed. */
export function mailNote({ mailState, mailAbout }) {
  const about = MAIL_ABOUT[mailAbout];
  if (!about) return '';
  if (mailState === 'no-email') return about + ' not sent, no email on record: please call';
  return mailState === 'check' ? about + ' email may not have arrived: please call' : '';
}
/** 0412 345 678 for an Australian mobile; other numbers unchanged. */
export const mobileText = (value) =>
  /^\+614\d{8}$/.test(value || '')
    ? ('0' + value.slice(3)).replace(/(\d{4})(\d{3})(\d{3})/, '$1 $2 $3')
    : value || '';
/** An Australian mobile has a known length, so it can be looked up as soon as it is complete. */
export const completeMobile = (digits) => /^(04\d{8}|614\d{8})$/.test(digits);
export function filterEois(eois, { eventId = '', status = '', recitation = '', query = '' } = {}) {
  const text = query.trim().toLowerCase(),
    digits = text.replace(/\D/g, '').replace(/^0/, '');
  return eois.filter(
    (eoi) =>
      (!eventId || eoi.eventId === eventId) &&
      (!status || eoi.status === status) &&
      (!recitation || eoi.offered.includes(recitation) || eoi.approved.includes(recitation)) &&
      (!text ||
        eoi.name.toLowerCase().includes(text) ||
        (digits.length > 2 && eoi.mobile.includes(digits)))
  );
}
export function byReciter(eois, events) {
  const starts = new Map(events.map((event) => [event.id, event.startAt])),
    people = new Map();
  for (const eoi of eois) {
    if (!people.has(eoi.key))
      people.set(eoi.key, { key: eoi.key, name: eoi.name, mobile: eoi.mobile, eois: [] });
    people.get(eoi.key).eois.push(eoi);
  }
  for (const person of people.values())
    person.eois.sort((a, b) =>
      (starts.get(a.eventId) || '').localeCompare(starts.get(b.eventId) || '')
    );
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}
/** What is still short, counting only reciters who said they are going. */
export function shortage(needed, eois) {
  const going = eois.filter((eoi) => eoi.status === 'going'),
    short = [];
  for (const [type, count] of Object.entries(needed?.byType || {})) {
    const have = going.filter((eoi) => eoi.approved.includes(type)).length;
    if (have < count) short.push(`${count - have} ${type}`);
  }
  const total = (needed?.total || 0) - going.length;
  if (total > 0) short.push(`${total} reciter${total === 1 ? '' : 's'} in total`);
  return short;
}
export function inviteLinks(origin, invite) {
  const url = new URL('/reciters/', origin);
  url.searchParams.set('invite', invite.id);
  return {
    url: url.href,
    whatsapp: 'https://wa.me/?text=' + encodeURIComponent(invite.title + '\n' + url.href)
  };
}
