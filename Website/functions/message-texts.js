// Wording helpers shared by every module's texts (#454, #490). One text is always one SMS credit:
// 160 plain characters. Details belong in the email or behind the link.
'use strict';
const { plain, ONE } = require('./sms-service');
const shortWhen = (startAt) =>
    new Date(startAt)
      .toLocaleString('en-AU', {
        timeZone: 'Australia/Sydney',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit'
      })
      .replace(/,/g, '')
      .replace(/:00/, '')
      .replace(/\s([ap]m)$/i, '$1'),
  clock = (startAt) => shortWhen(startAt).split(' ').pop();
/** Fits `title` into what is left of one text, but never shorter than is useful. */
function fit(title, build) {
  const name = plain(title) || 'MWA programme',
    room = Math.max(14, ONE - build('').length);
  return build(name.length <= room ? name : name.slice(0, room - 1).trim() + '.');
}
/** Starts with a first name, which helps when a phone is passed around, unless it will not fit. */
function addressed(name, build) {
  const first = plain(name).split(' ')[0].slice(0, 12),
    text = build('MWA: ' + (first ? first + ', ' : ''));
  return text.length <= ONE ? text : build('MWA: ');
}
module.exports = { shortWhen, clock, fit, addressed };
