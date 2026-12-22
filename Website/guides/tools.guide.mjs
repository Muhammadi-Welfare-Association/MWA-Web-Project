import { card, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Notification settings',
    flows: ['notices'],
    body: `
<p>These are the emails MWA’s modules send by themselves. You see only those for the modules you can open.</p>
${steps([
  'Open <b>Tools &amp; Automation</b>, then <b>Notification Settings</b>.',
  'Find the module, then the notice.',
  'Tick or untick <b>Enabled</b>, or press <b>Edit</b>.',
  'For a reminder, choose the days before, how often, how many times and the time to send. Times are Sydney time.',
  'Tick the confirmation, and press <b>Save notification rule</b>.'
])}
${table(
  ['Module', 'Examples of its notices'],
  [
    [
      '<b>Events and Bookings</b>',
      'A request arrived, a decision, a change, a reminder, the list of waiting requests'
    ],
    ['<b>Niaz</b>', 'Approved sponsorship, the coordinator’s reminder, the sponsor follow-up'],
    [
      '<b>Membership</b>',
      'Application steps, renewal reminders 90, 60, 30 and 7 days before, suspension and ending'
    ],
    ['<b>Contact and Enquiries</b>', 'New messages for the team']
  ]
)}
${table(
  ['It says', 'What it means'],
  [
    ['<b>Read-only</b>', 'You can see it, but you cannot change it.'],
    ['<b>Managed by source service</b>', 'It cannot be changed here, for example sign-in codes.'],
    ['<b>Unsaved change</b>', 'Press save, or it will be lost.']
  ]
)}
<h2>Who receives a notice</h2>
<p>Each module decides this, not this page. A person who did not agree to emails is still not emailed. A fee reminder stops when the fee is paid.</p>
${card('Think before you turn one off', '<p>People may be waiting for that email, such as a booking decision. Ask the officer who runs the module first. Turning a notice on does not prove that email works.</p>', 'warn')}`
  },
  {
    title: 'MWA Khadim and its voice',
    flows: ['khadim'],
    body: `
${steps([
  'Open <b>Tools &amp; Automation</b>, then <b>MWA Khadim</b>.',
  'Use the first switch for Khadim, and the second for its voice.',
  'Read the <b>Last changed</b> line to check that it saved.'
])}
${table(
  ['Switch', 'When it is off'],
  [
    [
      '<b>MWA Khadim on the public website</b>',
      'New questions are refused straight away. Khadim disappears the next time a page loads. The website forms still work.'
    ],
    [
      '<b>MWA Khadim voice on the public website</b>',
      'The microphone disappears. People can still type their questions.'
    ]
  ]
)}
<h2>What the numbers mean</h2>
${table(
  ['Number', 'What it counts'],
  [
    [
      '<b>Questions answered today</b>',
      'All answers since midnight, Sydney time, with the daily limit beside it.'
    ],
    ['<b>Spoken replies today</b>', 'Answers given by voice.']
  ]
)}
<p>When a daily limit is reached, Khadim asks people to use the website or contact MWA. It starts again at midnight.</p>
${card('Khadim and privacy', '<p>Khadim sees only what any visitor can see. It cannot open accounts, bookings or admin pages. MWA does not keep the conversations or the voice recordings.</p>', 'info')}
<h2>When to turn Khadim off</h2>
${ask(
  [
    ['Is it giving a wrong answer?', 'Leave it on'],
    ['Could the answer harm or mislead people?', 'Note the question, and tell the Super Admin']
  ],
  'Turn it off, then tell the Super Admin'
)}
<p>Write down the exact question and answer. They are needed to correct it. Often the mistake is on the website itself, and changing the website also corrects Khadim.</p>`
  },
  {
    title: 'Khadim notes',
    flows: ['khadim'],
    body: `
<p>Notes are short facts and contacts that Khadim can share, such as whom to contact for Niaz.</p>
${steps([
  'Open <b>Tools &amp; Automation</b>, then <b>MWA Khadim</b>, and scroll to <b>Khadim notes</b>.',
  'Write one fact per note, such as “For Niaz, contact Salman Kazmi.” English or Urdu both work.',
  'Press <b>Save notes</b>. Khadim uses them from the next question.'
])}
${table(
  ['To…', 'Do this'],
  [
    ['Add a fact', '<b>Add a note</b>, write it, then <b>Save notes</b>'],
    ['Pause a fact', 'Switch it to <b>Turned off</b>, then <b>Save notes</b>'],
    ['Remove a fact', '<b>Delete</b>, then <b>Save notes</b>'],
    ['Discard changes', '<b>Undo changes</b>']
  ]
)}
${card('Notes are public', '<p>Khadim may repeat them to anyone. Add a phone number or email only if that person has agreed. Never add card, bank or member details; card and bank numbers are refused.</p>', 'warn')}
<p>A contact named in a programme’s details is given before your notes. Up to 50 notes of 300 characters. Every save is shown in the Audit log.</p>`
  },
  {
    title: 'Audit log and Admin team',
    flows: ['audit', 'team'],
    body: `
<h2>Search the audit log</h2>
<p>The audit log shows who did what, and when.</p>
${steps([
  'Open <b>Tools &amp; Automation</b>, then <b>Audit log</b>.',
  'Enter a <b>User email or ID</b>, or leave it for all users.',
  'Choose the dates and the <b>Module</b>.',
  'Under <b>Activity</b>, choose <b>Changes and decisions</b>, <b>Sign-ins and navigation</b>, or <b>All activity</b>.',
  'Press <b>Apply filters</b>.',
  'Press <b>View changes</b> on a line to see what it was before and after.',
  'If nothing matches, press <b>Load older activity</b>. Each press looks further back.'
])}
${table(
  ['You want to know', 'Look for'],
  [
    ['Who approved a booking', 'Module: Events &amp; Bookings. Activity: Changes and decisions'],
    ['Who turned Khadim off', 'Module: Tools &amp; Automation'],
    ['What “System / public” means', 'The website did it by itself, or a visitor did']
  ]
)}
${card('It cannot be changed', '<p>Nobody can edit or remove a line. Use the log to understand what happened, and speak to the person before you decide anything.</p>', 'info')}
<h2>See the Admin team</h2>
<p>Open <b>Admin team</b> to see who has access, to which modules, until when, and when they last signed in.</p>
${table(
  ['It shows', 'What it means'],
  [
    ['<b>Indefinite</b>', 'The access has no end date.'],
    ['<b>Through</b> a date', 'It ends at the end of that day, Sydney time.'],
    ['<b>Expired</b>', 'The person cannot use their modules any more.'],
    ['<b>No module access assigned</b>', 'They are on the list, but cannot open any module.'],
    ['<b>Never</b>, under Last sign-in', 'They have not signed in yet.']
  ]
)}
${card('Giving or changing access', '<p>Only the Super Admin can do this. If you need a module, or someone has left the team, please ask the Super Admin or Secretary.</p>', 'stop')}`
  }
];
export default guide({
  name: 'Tools and Automation',
  title: 'Tools and Automation',
  sub: 'A guide for officers',
  audience: 'officers',
  covers: [
    'Centralised Calendar/src/pages/ModulePages.jsx',
    'Centralised Calendar/src/components/AuditLog.jsx',
    'Centralised Calendar/src/components/NotificationSettings.jsx',
    'Centralised Calendar/src/components/KhadimSettings.jsx',
    'Centralised Calendar/src/components/AdminTeam.jsx'
  ],
  lead: 'Use this module to choose which emails are sent, turn Khadim on or off, and see who did what.',
  chart: line([
    { t: 'Open Tools &amp; Automation', k: 'start' },
    'Choose the section',
    'Make one change',
    { t: 'It is kept in the audit log', k: 'good' }
  ]),
  left: [
    'The four sections',
    [
      '<b>Audit log</b>: who did what',
      '<b>Admin team</b>: who has access',
      '<b>Notification Settings</b>: automatic emails',
      '<b>MWA Khadim</b>: the helper and its voice'
    ]
  ],
  right: [
    'Take care',
    [
      'A change here affects everyone',
      'Ask the module’s officer first',
      'Never share your admin sign-in'
    ]
  ],
  pages
});
