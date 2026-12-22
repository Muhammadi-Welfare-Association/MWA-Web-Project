import { card, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Find your way around',
    flows: ['open', 'dashboard'],
    body: `
<p>Open <b>Niaz Administration</b> in the Admin Console.</p>
${table(
  ['Section', 'Use it to'],
  [
    ['<b>Sponsorship Requests</b>', 'Review the offers people send.'],
    [
      '<b>Monthly Programme Dashboard</b>',
      'See which programmes have a sponsor, and edit the arrangements.'
    ],
    ['<b>Assign Sponsors</b>', 'Put a sponsor on one or more programmes yourself.'],
    ['<b>Sponsorship History</b>', 'Read past and present sponsorships, and changes to them.'],
    ['<b>Sponsor Directory</b>', 'Look after sponsor names, contacts and consent.']
  ]
)}
<h2>What you may do</h2>
<p>The badge beside <b>Current Niaz access</b> shows it:</p>
${table(
  ['Badge', 'What it lets you do'],
  [
    [
      '<b>Coordinator management</b>',
      'Review offers, assign sponsors, and change arrangements and contacts.'
    ],
    ['<b>Read-only access</b>', 'See everything, but change nothing.'],
    ['<b>Finance reports</b>', 'Also see Niaz donations in reports.'],
    ['<b>Super Admin</b>', 'Also set up email delivery.']
  ]
)}
<h2>Use the monthly dashboard</h2>
${steps([
  'Open <b>Monthly Programme Dashboard</b> and choose a month. You can choose Hijri or Gregorian months.',
  'Look for programmes with <b>No sponsor</b> or <b>EOI pending</b>.',
  'To see only those, type the badge words in <b>Search</b>.',
  'Press <b>View arrangements</b> on a programme to see or change it.'
])}
${table(
  ['Badge', 'What it means'],
  [
    ['<b>No sponsor</b>', 'Nobody is approved and MWA has not taken it on.'],
    ['<b>EOI pending</b>', 'Someone has made an offer. Review it.'],
    ['<b>MWA arranged</b>', 'MWA provides the Niaz.'],
    ['<b>Arrangement confirmed</b>', 'Everything is agreed with the sponsor.']
  ]
)}`
  },
  {
    title: 'Review an offer',
    flows: ['offers', 'joint'],
    body: `
<p>An offer is also called an EOI (Expression of Interest). One offer can name several programmes. You decide each programme separately.</p>
${ask(
  [
    ['Is the offer clear, and the contact right?', 'Call or email the person first'],
    ['Does the programme still need a sponsor?', 'Approve as joint, or propose another programme'],
    ['Can MWA accept these arrangements?', 'Decline it, with a kind reason']
  ],
  'Approve it'
)}
${steps([
  'Open <b>Sponsorship Requests</b> and then the offer.',
  'Read the <b>Offer details</b> and <b>Additional Offers / Requests</b>.',
  'For the programme, press <b>Review event decision</b>. The sponsors it already has are shown.',
  'Under <b>Decision</b>, choose <b>Approve</b> or <b>Decline</b>.',
  'Under <b>Role</b>, choose <b>Joint</b> or <b>Sole</b>. Sole works only if no other approved sponsor remains.',
  'If the person left it to you, choose one time or every year under <b>Approved sponsorship type</b>.',
  'Write the reason. It is required and is kept in the history.',
  'Press <b>Approve and finalise EOI</b>, or <b>Save decision</b> if you are declining.',
  'Do the same for the other programmes in the offer.'
])}
${card('Approving never removes anyone', '<p>The sponsors already there stay, and become joint. To replace one, tick their name under <b>Optional explicit reassignment</b>. Speak to them first.</p>', 'warn')}
<h2>Suggest a different programme</h2>
${steps([
  'Open the offer, and press <b>Propose alternative programme</b>.',
  'Choose the <b>Alternative programme date</b>, press <b>Find alternative programmes</b>, and choose one.',
  'Write the reason and press <b>Save Niaz action</b>.'
])}
<p>Nothing is moved. The person must agree by sending a new offer for that programme.</p>
<h2>After you approve</h2>
<p>The person can get an approval email if those emails are turned on. Contact them to agree the food, the time and who brings it. Their name is public only if they agreed.</p>`
  },
  {
    title: 'Assign a sponsor yourself',
    flows: ['assign', 'event', 'mwa-arranged'],
    body: `
<p>Use this when someone offers by phone or in person. These assignments are approved straight away.</p>
${steps([
  'Add the person to the <b>Sponsor Directory</b> first, if they are not there.',
  'Open <b>Assign Sponsors</b>.',
  'Choose one programme and one or more sponsors, or one sponsor and several programmes. You can choose up to 25 on the longer side.',
  'Choose <b>One time</b> or <b>Permanent</b>, and <b>Sole sponsor</b> or <b>Joint sponsor</b>. More than one sponsor is always joint.',
  'Add <b>Additional Offers / Requests</b> and <b>Internal notes</b>. Only officers see internal notes.',
  'Press <b>Review assignments</b>. Check what is new, removed and already there.',
  'Press <b>Save assignment</b>, then read the results.'
])}
${card('To remove a sponsor', '<p>In Assign Sponsors, choose the programme and untick the sponsor. A sponsor marked <b>Donation-linked</b> comes from a payment and cannot be removed here.</p>', 'info')}
<h2>Edit the arrangements for one programme</h2>
${steps([
  'On the dashboard, press <b>View arrangements</b>, then <b>Edit arrangements</b>.',
  'Under <b>Arranged by</b>, choose the external sponsor or <b>MWA Arranged</b>.',
  'Enter <b>Funds Required (AUD)</b> if money is needed, and any internal notes.',
  'Find and add sponsors. Press <b>Add joint sponsor</b> for another one.',
  'Tick <b>Accept requests for joint sponsorship</b> if you want more offers.',
  'Tick <b>Arrangements confirmed</b> when everything is agreed.',
  'Press <b>Save arrangements</b>.'
])}
${table(
  ['Choice', 'What it does'],
  [
    [
      '<b>MWA Arranged</b>',
      'MWA provides the Niaz. The programme no longer counts as having no sponsor.'
    ],
    [
      '<b>Accept requests for joint sponsorship</b>',
      'Visitors can still offer, even though there is a sponsor.'
    ],
    ['<b>Arrangements confirmed</b>', 'Shows the team that nothing is left to agree.']
  ]
)}`
  },
  {
    title: 'Permanent, paused and cancelled sponsorships',
    flows: ['pause', 'payments'],
    body: `
<h2>Permanent sponsorship</h2>
<p>The sponsor has the same programme every year. The programme must be part of a yearly series. If the screen says it needs a stable programme series, edit the series in <b>Events and Bookings</b> first.</p>
${line([
  { t: 'Permanent sponsorship', k: 'start' },
  'Propose the annual review',
  'Ask the sponsor',
  { t: 'Confirm next year', k: 'good' }
])}
<p>Each year, use <b>Propose annual review</b> and enter the year. It only prepares next year’s dates. Nothing is approved or public until you decide each one.</p>
<h2>Change a sponsorship</h2>
${table(
  ['Action', 'Use it when'],
  [
    ['<b>paused</b>', 'The sponsor needs a break, and may come back.'],
    ['<b>cancelled</b>', 'The sponsor will not provide it.'],
    ['<b>fulfilled</b>', 'The Niaz was provided. This completes it.'],
    ['<b>active</b>', 'A paused permanent sponsorship starts again.'],
    ['<b>Transfer future commitment</b>', 'Another sponsor takes over the years to come.']
  ]
)}
${steps([
  'Open the sponsorship and choose the action.',
  'Write the <b>Action reason</b>. It is kept in the history.',
  'Press <b>Save Niaz action</b>.',
  'Check the programme on the dashboard. If it now has no sponsor, find another one.'
])}
${card('A transfer changes only the future', '<p>Programmes already assigned stay with the first sponsor. Change them one at a time if you need to.</p>', 'warn')}
<h2>Money for Niaz</h2>
${table(
  ['What', 'Where'],
  [
    [
      'Someone gives money for Niaz',
      'It is recorded by <b>Donations</b>, not here. Assigning a sponsor never records a payment.'
    ],
    [
      'See the money given for a programme',
      'Open its arrangements. You need the <b>Finance reports</b> access.'
    ],
    ['The amount a programme needs', '<b>Funds Required</b> in the arrangements.']
  ]
)}
${card('Donations are in test mode now', '<p>Amounts marked <b>TEST</b> are not real money. They do not make someone a sponsor.</p>', 'stop')}`
  },
  {
    title: 'Sponsors and their contacts',
    flows: ['sponsors', 'import'],
    body: `
<h2>Add or change a sponsor</h2>
${steps([
  'Open <b>Sponsor Directory</b> and search first, so you do not add the same person twice.',
  'Press <b>Create</b>, or <b>Edit sponsor</b>.',
  'Enter the name, email and mobile. Add internal notes if they help.',
  'Tick <b>Explicit consent to show name publicly</b> only if the person said yes.',
  'Press <b>Save sponsor</b>.'
])}
${table(
  ['Setting', 'What it means'],
  [
    [
      '<b>Public name consented</b>',
      'The name may be shown on the calendar. Otherwise they are a <b>Private sponsor</b>.'
    ],
    [
      '<b>Active sponsor</b>',
      'You can assign them. Untick it for someone who no longer takes part. Their history stays.'
    ],
    [
      'A sponsor who verified their own contact',
      'They manage their own choice about showing their name.'
    ]
  ]
)}
<h2>Import a list from Excel</h2>
${steps([
  'In <b>Sponsor Directory</b>, press <b>Download Import Template</b> and fill it in. Only <b>Name</b> is required.',
  'Press <b>Import</b> and choose the file.',
  'Match your columns. The <b>Name</b> column must be matched.',
  'Press <b>Preview contacts</b>. It shows the contacts, errors and duplicates.',
  'Press <b>Export review/errors</b> if you want to correct them in Excel.',
  'Press <b>Import next batch</b>. Up to 40 contacts are saved each time. Continue until it says the import is complete.'
])}
${card('What an import does not do', '<p>It does not assign anyone to a programme, record money or send an email. A contact with the same email or mobile is skipped for you to check.</p>', 'good')}`
  },
  {
    title: 'Reports and notices',
    flows: ['export', 'notices'],
    body: `
<h2>Export to Excel</h2>
${table(
  ['Button', 'Where', 'What you get'],
  [
    ['<b>Export register</b>', 'At the top', 'The full Niaz register'],
    [
      '<b>Export filtered history</b>',
      'Sponsorship History',
      'Only the records that match your filters'
    ],
    ['<b>Export sponsors</b>', 'Sponsor Directory', 'The sponsors that match your filters']
  ]
)}
<p>Use <b>Filters</b> first: name or event, year, dates and status. An export holds up to 10,000 records. If it is larger, choose fewer dates. The files hold private contact details, and each export is recorded.</p>
<h2>The emails Niaz can send</h2>
${table(
  ['Email', 'Who gets it'],
  [
    ['New request', 'The Niaz <b>Send to</b> list, when someone offers to sponsor'],
    ['Approved sponsorship', 'The sponsor, when you approve their offer'],
    ['Programme reminder', 'The Niaz <b>Send to</b> list, normally 7 days before'],
    ['Follow-up', 'Sponsors who agreed to it, normally 3 days before']
  ]
)}
<p>Each can be turned on or off, and its days changed, in <b>Tools and Automation</b>, under <b>Notification Settings</b>. Coordinator emails go to the Niaz <b>Send to</b> list there.</p>
<p>To switch Niaz emails on, the Super Admin presses <b>Niaz Notification Tools</b> on the Niaz card, then <b>Notification settings</b>, ticks <b>Enable the Niaz email delivery setup</b> and saves.</p>
<h2>A notice needs attention</h2>
${steps([
  'Open <b>Tools and Automation</b>, then <b>Notification Settings</b>, and press <b>Niaz Notification Tools</b> on the Niaz card.',
  'Read the status, the number of attempts and the next attempt.',
  'If another attempt is planned, wait for it.',
  'If not, contact the sponsor yourself.',
  'Press <b>Acknowledge review only</b> when you have dealt with it.'
])}
${card('Acknowledge does not send it', '<p>It only records that you have seen it. Even “completed” does not prove the email was read.</p>', 'warn')}`
  }
];
export default guide({
  name: 'Niaz Administration',
  title: 'Niaz Administration',
  sub: 'A guide for Niaz coordinators and officers',
  audience: 'officers',
  covers: [
    'Website/website/NiazAdmin.jsx',
    'Website/website/NiazAssignmentWorkspace.jsx',
    'Website/website/NiazEventEditor.jsx'
  ],
  lead: 'Use this module to make sure every programme has its Niaz, to answer offers, and to keep a good record of sponsors.',
  chart: line([
    { t: 'An offer arrives', k: 'start' },
    { t: 'Review each programme', k: 'dec' },
    'Agree the arrangements',
    'Mark them confirmed',
    { t: 'Niaz is provided', k: 'good' }
  ]),
  left: [
    'Every week',
    [
      'Answer new offers',
      'Look for programmes with no sponsor',
      'Confirm the arrangements for the next 7 days'
    ]
  ],
  right: [
    'Take care',
    [
      'Show a name only with consent',
      'Speak to a sponsor before replacing them',
      'TEST amounts are not real money'
    ]
  ],
  pages
});
