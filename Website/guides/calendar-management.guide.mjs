import { card, list, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Record a moon sighting',
    flows: ['moon', 'remove', 'effect'],
    body: `
<p>The calendar works out Hijri dates by calculation. When the moon is seen on a different night, you tell the calendar which day was the first of the month.</p>
${ask(
  [
    ['Has MWA agreed on the first day of the month?', 'Wait. Change nothing yet'],
    ['Is it different from the calendar?', 'Nothing to do']
  ],
  'Save an override'
)}
<h2>Save an override</h2>
${steps([
  'Open <b>Calendar Management</b> in the Admin Console.',
  'Choose the <b>Hijri year</b> and <b>Hijri month</b>.',
  'In <b>Day 1 fell on (Gregorian)</b>, choose the ordinary date that was the first day of the month.',
  'Check it once more, and press <b>Save override</b>.'
])}
<p><b>An example.</b> The calendar says 1 Ramadan is a Wednesday, but the moon was not seen and the first fast is on Thursday. Choose Ramadan and enter Thursday’s date.</p>
<h2>What it changes</h2>
${table(
  ['What', 'What happens'],
  [
    [
      'Hijri dates',
      'They change from that month onward, until a later override. The calendar, website, modules and calendar feeds all follow.'
    ],
    ['Bookings based on a Hijri date', 'They move to the new ordinary date.'],
    ['Bookings based on a Gregorian date', 'They stay on the same date.'],
    ['Times that follow a prayer', 'They are worked out again for the new date.'],
    ['People whose booking moved', 'They may get an email with the new date. Officers get a list.'],
    [
      'Clashes',
      'They are checked again. Look for new <b>overlap</b> badges in Events and Bookings.'
    ]
  ]
)}
<h2>Remove an override</h2>
<p>Find the month in the list and press <b>Remove</b>. The calendar goes back to its calculation, and Hijri bookings move again. People may be emailed again, so do this only for a mistake.</p>
${card('One person should do this', '<p>Agree who records moon sightings. Two different answers move bookings twice.</p>', 'warn')}`
  },
  {
    title: 'When an update was interrupted',
    flows: ['recovery'],
    body: `
<p>Moving many bookings takes a little time. If it stops halfway, the calendar finishes it by itself. <b>Hijri update recovery</b> shows how it is going.</p>
${line([
  { t: 'An update stopped', k: 'start' },
  'It is tried again by itself',
  'Press <b>Refresh recovery status</b>',
  { t: 'No updates awaiting recovery', k: 'good' }
])}
${table(
  ['It says', 'What to do'],
  [
    ['<b>No updates awaiting recovery</b>', 'Nothing. Everything is finished.'],
    ['<b>update(s) awaiting recovery</b>', 'Wait a few minutes, then refresh.'],
    [
      '<b>notification(s) require review</b>',
      'Nobody can be sure an email was sent. Check it as below.'
    ]
  ]
)}
<h2>Check an email that needs review</h2>
${steps([
  'Read the booking title, the booking reference and the date under <b>Previous start</b>.',
  'Open the <b>Sent</b> folder of the mailbox shown. Look from the time it shows onwards.',
  'If the email is there, the person was told.',
  'If it is not there, it may still be sent later. Contact the person yourself if the event is soon.',
  'When you have dealt with it, press <b>Mark reviewed</b>.'
])}
${card('Mark reviewed sends nothing', '<p>It only records that someone has checked. It does not send the email again.</p>', 'warn')}
${card('Still waiting after an hour?', '<p>Do not save the same override again. Tell the Super Admin.</p>', 'stop')}`
  },
  {
    title: 'Key Islamic events',
    flows: ['islamic-events'],
    body: `
<p>This is the list of yearly dates, such as Wiladat and Shahadat. They show on the calendar every year. They are not bookings and do not hold a hall.</p>
<h2>Add an event</h2>
${steps([
  'Open <b>Key Islamic Events</b> and press <b>Add event</b>.',
  'Enter the <b>Event title</b>.',
  'Choose the <b>Hijri day</b> and <b>Hijri month</b>.',
  'Choose the <b>Event category</b>: Wiladat / Eid, Shahadat / Wafat / Ayyam-e-Aza, or Amaal / Season / Event. It sets the colour.',
  'Check the Gregorian date that is shown for this year.',
  'Press <b>Add event</b>. It shows every year from now on.'
])}
<h2>Change an event</h2>
${steps([
  'Find it. Use <b>This month</b>, <b>Next month</b>, <b>Full year</b> or <b>Custom Hijri month</b>.',
  'Press <b>Edit</b>.',
  'Change the date or the title, and press <b>Save</b>. Every year changes.'
])}
${card('The filters do not work while you are editing', '<p>Save or cancel your change first.</p>', 'info')}
<h2>Turn the list into bookings</h2>
${steps([
  'Choose the <b>Hijri year</b>, and press <b>Download Excel (.xlsx)</b>. You get the full year, whatever the month filter shows.',
  'Fill in the booking type, venue and times for the programmes MWA will hold. Delete the other rows.',
  'Import the file in <b>Events and Bookings</b>, under <b>Bookings</b>, then <b>Import</b>.'
])}
<p>Downloading the file creates no bookings.</p>
${card('Who can do this', list(['Visitors can see the list and download it.', 'Only officers with access to this module can add or change events.']), 'info')}`
  }
];
export default guide({
  name: 'Calendar Management',
  title: 'Calendar Management',
  sub: 'A guide for officers who look after Hijri dates and Islamic events',
  audience: 'officers',
  covers: [
    'Centralised Calendar/src/pages/IslamicEventsPage.jsx',
    'Centralised Calendar/src/components/HijriSettings.jsx',
    'Centralised Calendar/src/components/HijriRecoveryStatus.jsx'
  ],
  lead: 'Use this module when the moon is seen on a different night, and to keep the list of Islamic dates right.',
  chart: line([
    { t: 'The moon is sighted', k: 'start' },
    { t: 'MWA agrees on day 1', k: 'dec' },
    'Save the override',
    'Hijri bookings move',
    { t: 'People are told', k: 'good' }
  ]),
  left: [
    'Afterwards',
    ['Check the calendar', 'Look for new clashes', 'Look at the recovery status']
  ],
  right: [
    'Take care',
    [
      'One change can move many bookings',
      'People may be emailed every time',
      'Gregorian bookings do not move'
    ]
  ],
  pages
});
