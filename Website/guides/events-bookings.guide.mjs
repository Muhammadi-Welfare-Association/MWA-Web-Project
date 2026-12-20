import { card, list, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Find your way around',
    flows: ['open', 'find'],
    body: `
<h2>Open the module</h2>
${steps([
  'Sign in and open the <b>Admin Console</b>.',
  'Choose <b>Events &amp; Bookings</b>. If it is not there, your account does not have this module. Ask the Super Admin.',
  'Open <b>Admin</b> to approve requests and look after venues and booking types. Open <b>Bookings</b> to search, import and export.'
])}
${table(
  ['Section in Admin', 'What it is for'],
  [
    [
      '<b>Pending approvals</b>',
      'Requests waiting for a decision. The number beside the name is how many are waiting.'
    ],
    ['<b>Confirmed bookings</b>', 'Approved bookings, earliest first.'],
    ['<b>Venues</b>', 'The halls, how many people they hold and the gap after each booking.'],
    ['<b>Booking Types</b>', 'The types people choose from, with their colour.'],
    ['<b>Merge two programmes</b>', 'Make one programme out of two that overlap.']
  ]
)}
<h2>Find a booking</h2>
${steps([
  'Open <b>Bookings</b>, then <b>Filters</b>.',
  'Type a title or contact in <b>Search</b>, or choose <b>From</b> and <b>To</b> dates, <b>Booking type</b>, <b>Venue</b> or <b>Status</b>.',
  'The list normally goes back 2 years. Choose <b>All time</b> for anything older.',
  'Press <b>Review</b> or <b>View</b> to open a booking.',
  'To start again, press <b>Clear all filters</b>.'
])}
${table(
  ['Badge', 'What it means'],
  [
    ['<b>overlap</b>', 'It clashes with another booking, or with the gap after one.'],
    ['<b>series</b>', 'It is one date of a recurring booking.'],
    ['<b>Private</b>', 'Visitors see only “Private” on the calendar.']
  ]
)}
${card('Times', '<p>Every time is Sydney time.</p>', 'info')}`
  },
  {
    title: 'Approve or reject a request',
    flows: ['approve', 'email-decision', 'conflicts'],
    body: `
${ask(
  [
    ['Is the event suitable for MWA?', 'Reject it, with a kind reason in <b>Decision note</b>'],
    ['Are the hall and audience right?', 'Edit the booking, or ask the person first'],
    ['Is the time free, with no clash?', 'See “It clashes” below']
  ],
  'Press <b>Approve</b>'
)}
<h2>In the Admin Console</h2>
${steps([
  'Open <b>Pending approvals</b> and press <b>Review</b>.',
  'Read the date, time, audience, venue, contact and notes.',
  'Write a <b>Decision note</b> if the person needs to know something. It is sent to them.',
  'Press <b>Approve</b> or <b>Reject</b>. The person is told by email.'
])}
<p>An approved booking shows on the calendar straight away. Until then it shows only as “Unconfirmed booking”.</p>
<h2>From the email</h2>
${steps([
  'Press <b>Approve</b> or <b>Reject</b> in the booking request email. Opening the link changes nothing yet.',
  'Sign in with your admin account if you are asked.',
  'Check the details, add a note if you wish, and press <b>Confirm approval</b> or <b>Confirm rejection</b>.'
])}
<p>If it says “No further decision is required”, another officer has already decided. If it clashes, you can only reject it there. Use the Admin Console instead.</p>
<h2>It clashes</h2>
${table(
  ['The clash', 'What you can do'],
  [
    [
      'Only the gap after another booking in the same hall',
      'Tick <b>Waive a same-venue scheduling buffer</b>, write a reason of at least 5 characters, and approve.'
    ],
    ['The event times overlap', 'It cannot be approved. Change the time or hall, or reject it.'],
    [
      'A linked area, such as Entire MWA Precinct and a hall',
      'It cannot be waived. Change the time or hall, or reject it.'
    ]
  ]
)}`
  },
  {
    title: 'Decide several at once, cancel or delete',
    flows: ['bulk', 'cancel'],
    body: `
<h2>Approve or reject several</h2>
${steps([
  'Open <b>Pending approvals</b> and tick the bookings, or tick <b>Select all pending bookings</b>.',
  'Press <b>Approve selected</b> or <b>Reject selected</b>.',
  'Write the <b>Reason sent to each requester</b>. Everyone gets the same words.',
  'For approvals, you can tick the box to waive the gap where the times do not overlap. This needs a reason.',
  'Confirm, then read <b>Bulk decision results</b>.'
])}
${table(
  ['Result', 'What it means'],
  [
    ['<b>approved</b> or <b>rejected</b>', 'Done.'],
    [
      '<b>need review</b>',
      'It clashes or could not be saved. It is still pending. Open it by itself.'
    ],
    [
      '<b>skipped</b>',
      'Someone changed it while you were working. It is still pending, or already decided.'
    ]
  ]
)}
<h2>Cancel or delete?</h2>
${table(
  ['Choose', 'When', 'What happens'],
  [
    [
      '<b>Cancel booking</b>',
      'The event will not happen',
      'The hall becomes free. The booking stays as a record. The person is told by email.'
    ],
    [
      '<b>Delete</b>',
      'It was a mistake or a duplicate',
      'It is removed for good. If it was confirmed, the person is told by email.'
    ]
  ]
)}
${steps([
  'Open the booking and press <b>Cancel booking</b> or <b>Delete</b>. To delete several, tick them in the list and press <b>Delete selected</b>.',
  'For a recurring booking, choose this occurrence only, this and following, or all.',
  'Check the number of bookings, and confirm.'
])}
${card('You cannot undo a deletion', '<p>Past bookings cannot be deleted, because they are kept as records. If you are not sure, cancel the booking instead.</p>', 'stop')}`
  },
  {
    title: 'Create a booking',
    flows: ['create', 'prayer-times', 'extras'],
    body: `
<p>A booking made by an officer is confirmed as soon as you save it. No approval follows.</p>
${steps([
  'Open the calendar, press the date, then <b>New booking</b> or <b>Add booking</b>.',
  'Choose the <b>Programme audience</b>: family, gents, ladies or kids. Ladies-only halls appear only for ladies.',
  'Fill in the <b>Title</b>, <b>Booking type</b> and <b>Venue</b>.',
  'Under <b>Date based on</b>, choose <b>Hijri (Islamic)</b> for Islamic dates, such as 13 Rajab. Choose <b>Gregorian</b> for an ordinary date that must not move.',
  'Choose the times (see below).',
  'Add a speaker, programme details, contact and notes.',
  'Choose <b>Public</b> to show the title on the calendar, or <b>Private</b> to show only “Private”.',
  'Press <b>Save confirmed booking</b>.'
])}
${card('Hijri or Gregorian?', '<p>If a moon sighting changes the month, a Hijri booking moves to the new date. A Gregorian booking stays where it is.</p>', 'warn')}
<h2>Set the times</h2>
${table(
  ['Choice', 'What it does'],
  [
    ['<b>Set times</b>', 'You choose the start and end.'],
    ['<b>All day</b>', 'From 00:00 to 23:59.'],
    ['<b>All night</b>', 'From 18:00 to 06:00 the next day.'],
    [
      '<b>Prayer time (variable)</b>',
      'The time follows a prayer on that date, for example Maghrib. Use the buttons to make it earlier or later, 30 minutes at a time.'
    ]
  ]
)}
<p>Prayer times are for Kemps Creek. If the date moves, the time moves with the prayer.</p>
<h2>Add sponsors and programme details later</h2>
<p>Open the programme and press <b>Manage</b> to add or change the programme details or Niaz sponsors. Only a sponsor who agreed may be named in public. The full Niaz arrangements are in <b>Niaz Administration</b>.</p>`
  },
  {
    title: 'Recurring bookings',
    flows: ['series', 'edit'],
    body: `
<h2>Create a series</h2>
${steps([
  'Fill in the booking as usual, then tick <b>Repeat this booking</b>.',
  'Choose <b>Daily</b>, <b>Weekly</b>, <b>Monthly</b> or <b>Yearly</b>, and how often, for example every 2 weeks.',
  'Choose when it ends: after a number of occurrences, or on a date. The limit is one year ahead, or 5 occurrences for a yearly booking.',
  'Press <b>Preview series</b>. Every date is checked.',
  'For each clashing date, choose what to do. You can use one choice for them all.',
  'Press the create button. Dates without a clash are confirmed.'
])}
${table(
  ['Choice', 'What happens on that date'],
  [
    [
      '<b>Keep both</b>',
      'Both bookings stay. If only the gap in the same hall clashes, yours is confirmed. If the times overlap or a linked area is booked, yours waits as pending and is not public until an officer sorts it out.'
    ],
    ['<b>Skip this date</b>', 'This date is left out of your series.'],
    [
      '<b>Replace</b>',
      'The other booking is deleted and yours is confirmed. Its contact is emailed if it was confirmed. Some bookings cannot be replaced, and the screen says why.'
    ],
    [
      '<b>Merge</b>',
      'Yours is saved as private and pending, then the merge review opens. Both must be MWA Programs in the same hall at overlapping times.'
    ]
  ]
)}
${card('Before you choose Replace', '<p>Read whose booking it is. Speak to them first if it is not an MWA programme.</p>', 'stop')}
<h2>Change a booking</h2>
${steps([
  'Open the booking and press <b>Edit</b>.',
  'Change what you need. The clash check runs again.',
  'For a series, under <b>Apply edits to</b>, choose the dates to change.',
  'Press <b>Save changes</b>.'
])}
${table(
  ['Apply edits to', 'Use it when'],
  [
    ['<b>This occurrence only</b>', 'One date is different, for example another hall this week.'],
    [
      '<b>This and following occurrences</b>',
      'The change starts from now. Earlier dates stay as they were.'
    ],
    ['<b>All occurrences</b>', 'The whole series was wrong, for example a spelling mistake.']
  ]
)}`
  },
  {
    title: 'Merge two programmes',
    flows: ['merge'],
    body: `
<p class="lead">Use this when two MWA programmes at the same time are really one, for example a majlis and an Iftar.</p>
${line([
  { t: 'Choose both programmes', k: 'start' },
  'Choose the one to keep',
  'Choose what moves across',
  'Final review',
  { t: 'One programme', k: 'good' }
])}
${steps([
  'In <b>Pending approvals</b> or <b>Confirmed bookings</b>, press <b>Merge two programmes</b>.',
  'Find the <b>First programme</b> and <b>Second programme</b> by title or date. They must overlap.',
  'Under <b>Which booking record should remain?</b>, choose the one to keep. Then press <b>Review linked records</b>.',
  'Check the combined title, audience, start, end, speaker and details.',
  'Tick the Niaz sponsors to keep, and the Niaz donations to move to the kept programme.',
  'Choose whose Niaz arrangements to keep, or <b>Clear coverage for coordinator review</b>.',
  'Read the <b>Final review</b>. Tick the confirmation, and press <b>Confirm merge</b>.'
])}
${table(
  ['What', 'What happens to it'],
  [
    ['The other booking', 'It is deleted for good.'],
    ['Sponsors you did not tick', 'They are removed from the programme.'],
    [
      'Donations you did not tick',
      'They stay in the finance history, but no longer belong to a programme. Receipts are never deleted.'
    ],
    [
      'Registration forms and their answers, sponsorship requests',
      'They move to the programme you keep.'
    ]
  ]
)}
${card('A merge cannot be undone', '<p>If anyone changes a record while you are reading, the merge stops and nothing changes. Open the review again.</p>', 'stop')}
${card('A series is waiting for a merge', '<p>When you chose <b>Merge</b> for a date in a series, that date stays private and pending until you finish it here.</p>', 'warn')}`
  },
  {
    title: 'Venues and booking types',
    flows: ['venues', 'types', 'recalculate'],
    body: `
<h2>Venues</h2>
${steps([
  'Open <b>Admin</b>, then <b>Venues</b>.',
  'To add a hall, enter the <b>Name</b>, <b>Capacity</b> and <b>Buffer (hours, after booking)</b>, then press <b>Add venue</b>.',
  'To change one, press <b>Edit</b>, change it, and press <b>Save</b>.',
  'To stop new bookings but keep the history, untick <b>Active</b>.',
  'Press <b>Delete</b> only for a hall added by mistake.'
])}
${table(
  ['Setting', 'What it means'],
  [
    ['<b>Capacity</b>', 'How many people the hall holds.'],
    [
      '<b>Buffer</b>',
      'The hours kept free after every booking, for cleaning and preparing the hall.'
    ],
    [
      '<b>Whole site</b>',
      'Booking it blocks every hall, and any hall booking blocks it. Use it only for the entire precinct.'
    ]
  ]
)}
<h2>After you change a buffer</h2>
${steps([
  'Open <b>Bookings</b>.',
  'Press <b>Recalculate conflicts</b>. It checks every booking again with the new buffer.',
  'Look for new <b>overlap</b> badges, and decide what to do with them.'
])}
${card('Bookings are not changed', '<p>Recalculating only updates the clash badges. No booking is moved, cancelled or emailed.</p>', 'good')}
<h2>Booking types</h2>
${steps([
  'Open <b>Admin</b>, then <b>Booking Types</b>.',
  'Enter the <b>Name</b>, choose a <b>Palette shade</b>, and press <b>Add booking type</b>.',
  'To change one, press <b>Edit</b>, then <b>Save</b>.',
  'To stop people choosing it, untick <b>Active</b>. Old bookings keep it.'
])}`
  },
  {
    title: 'Import and export',
    flows: ['import', 'export', 'pdf'],
    body: `
<h2>Import bookings from Excel</h2>
${steps([
  'Open <b>Bookings</b>, then <b>Import</b>.',
  'Press <b>Download template (.xlsx)</b> and fill it in. Keep the column names. A file can be up to 2 MB.',
  'Press <b>Choose Excel file…</b>.',
  'Read the <b>Import preview</b>: how many to create, update, skip as duplicates, and how many errors.',
  'Correct the rows with errors in Excel, and choose the file again.',
  'Press <b>Confirm import</b>.'
])}
${card('Imported bookings are confirmed and public', '<p>That is what happens unless the sheet says otherwise. Check the <b>Status</b> and <b>Visibility</b> columns first. Times are Sydney time.</p>', 'warn')}
<h2>Export a list</h2>
${steps([
  'Open <b>Bookings</b> and set the filters. To export a few only, tick them.',
  'Open <b>Export</b>, and choose all the filtered bookings or only the selected ones.',
  'Choose <b>Excel</b>, <b>CSV</b> or <b>iCal .ics</b>.'
])}
<p>iCal is for calendar apps, and holds confirmed bookings only. Excel and CSV hold contact details, so keep those files private.</p>
<h2>Make a calendar PDF to print</h2>
${steps([
  'On the calendar, press <b>Download calendar (PDF)</b>.',
  'Choose a <b>Month</b> or <b>Full year</b>, by the Hijri or the Gregorian calendar.',
  'Choose the booking types and the venue.',
  'For a notice board, keep <b>Public events only</b> ticked.',
  'Untick any event you want to leave out. Add notes, such as a Niaz contact.',
  'Choose <b>Classic</b> or <b>Decorative</b>, and A4 or A3. Then press <b>Download PDF</b>.'
])}`
  }
];
export default guide({
  name: 'Events and Bookings',
  title: 'Events and Bookings',
  sub: 'A guide for officers who manage the calendar and hall bookings',
  audience: 'officers',
  covers: [
    'Centralised Calendar/src/pages/AdminPage.jsx',
    'Centralised Calendar/src/pages/BookingsPage.jsx',
    'Centralised Calendar/src/components/BookingModal.jsx',
    'Centralised Calendar/src/components/EventMergeModal.jsx',
    'Centralised Calendar/src/components/SeriesDeletePrompt.jsx',
    'Centralised Calendar/src/components/BookingEmailAction.jsx',
    'Centralised Calendar/src/components/PdfExportModal.jsx',
    'Centralised Calendar/src/utils/seriesClashChoices.mjs'
  ],
  lead: 'Use this module to decide on booking requests, create MWA programmes, and look after the halls. Every decision is recorded with your name and the time.',
  chart: line([
    { t: 'A request arrives', k: 'start' },
    'Check the details and clashes',
    { t: 'Approve or reject', k: 'dec' },
    'The person is told by email',
    { t: 'It shows on the calendar', k: 'good' }
  ]),
  left: [
    'Do this often',
    [
      'Look at <b>Pending approvals</b> every day',
      'Answer clashes first',
      'Finish any merge that is waiting'
    ]
  ],
  right: [
    'Take care',
    [
      'A deletion or a merge cannot be undone',
      'An overlap of times can never be waived',
      'Exported files hold private contact details'
    ]
  ],
  pages
});
