'use strict';
// What the public calendar shows about a confirmed MWA programme besides its name and time: the same
// fields as projectPublicEvent in the calendar's publicProjection.js, and no others (#325).
const FIELDS = ['speakerName', 'venueName', 'audience', 'programDetails'];
const AUDIENCE = {
  family: 'families',
  ladies: 'ladies only',
  gents: 'gents only',
  kids: 'kids only'
};
const tidy = (value, most) =>
  typeof value === 'string'
    ? value
        .trim()
        .replace(/[ \t]+/g, ' ')
        .slice(0, most)
    : '';
const speaker = (event) => {
  const name = tidy(event.speakerName, 200);
  return !name
    ? 'Speaker: not listed'
    : /^(tbc|tba|tbd|to be (confirmed|advised|announced|decided))\.?$/i.test(name)
      ? 'Speaker: to be confirmed'
      : 'Speaker: ' + name;
};
const venue = (event) => tidy(event.venueName, 120);
function details(event) {
  const about = tidy(event.programDetails, 1500);
  return [
    speaker(event),
    venue(event) && 'Venue: ' + venue(event),
    AUDIENCE[event.audience] && 'For: ' + AUDIENCE[event.audience],
    about && 'Details: ' + about
  ]
    .filter(Boolean)
    .join('\n');
}
// The calendar's public rule (projectPublicEvent): a confirmed MWA programme is always shown in full,
// whatever its saved visibility. Anything else Khadim leaves out (#328).
const isPublicProgramme = (e) =>
  e?.status === 'confirmed' &&
  String(e.departmentName || '')
    .trim()
    .toLowerCase() === 'mwa programs';
module.exports = { FIELDS, details, speaker, venue, isPublicProgramme };
