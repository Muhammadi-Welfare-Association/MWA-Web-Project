import { card, list, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Who gets each alert',
    flows: ['send-to'],
    body: `
<p>When someone books, writes to MWA or offers Niaz, a team gets an email alert. The <b>Send to</b> lists decide who gets it. <b>Only the Super Admin can change a list.</b></p>
<h2>Change a list</h2>
${steps([
  'Only the Super Admin can do this. Open <b>Tools &amp; Automation</b>, then <b>Notification Settings</b>.',
  'Find the module, then the <b>Send to</b> list, and press <b>Edit</b>.',
  'Type an email address. Press <b>Add an email</b> for another, up to 5.',
  'To take one away, press the <b>×</b> beside it.',
  'Press <b>Save list</b>. The next alert uses the new list.'
])}
${table(
  ['Send to list', 'What its alerts are about', 'If the list is empty'],
  [
    [
      '<b>Bookings team</b>',
      'New requests, cancellations, the list of waiting requests, moon-sighting changes',
      'events@ and admin@'
    ],
    [
      '<b>Niaz team</b>',
      'New sponsorship requests and programme reminders',
      'The Niaz coordinators'
    ],
    ['<b>General enquiries</b>', 'General enquiries, community feedback and volunteering', 'info@'],
    ['<b>Tutoring enquiries</b>', 'The Tutoring topic', 'tutoring@'],
    ['<b>Saturday School enquiries</b>', 'The Saturday School topic', 'school@'],
    ['<b>Membership enquiries</b>', 'The Membership topic', 'secretary@'],
    [
      '<b>Resident Aalim and services enquiries</b>',
      'Counselling, Community support, Funeral Services and Resident Aalim',
      'aalim@'
    ],
    ['<b>Donations team</b>', 'Each donation, once online donations are live', 'treasurer@'],
    ['<b>Membership officers</b>', 'New applications, once Membership launches', 'secretary@']
  ]
)}
${card('Choose addresses with care', '<p>Alerts can include names and contact details. Add only people who should see them. Check the spelling, because a wrong address sends private details to a stranger.</p>', 'warn')}
<p>Niaz alerts are sent only when Niaz emails are switched on. The Super Admin presses <b>Niaz Notification Tools</b> on the Niaz card, then <b>Notification settings</b>, ticks <b>Enable the Niaz email delivery setup</b> and saves. Other officers see how many addresses a list has, not the addresses. The audit log shows who changed a list.</p>`
  },
  {
    title: 'Turn automatic emails on or off',
    flows: ['notices'],
    body: `
<p>Below each <b>Send to</b> list are the emails that module sends by itself. You see only the modules you can open. Emails to the person who booked, applied or donated always go to that person.</p>
${card('The switches are locked for now', '<p>Nobody can turn an email on or off until Membership launches. This stops emails to members starting by accident. The <b>Send to</b> lists can be changed now.</p>', 'stop')}
<h2>When the switches are unlocked</h2>
${steps([
  'Open <b>Tools &amp; Automation</b>, then <b>Notification Settings</b>.',
  'Find the module, then the email.',
  'Use the switch for <b>On</b> or <b>Off</b>, or press <b>Edit</b>.',
  'For a reminder, choose the days before, how often, how many times and the time to send. Times are Sydney time.',
  'Tick the confirmation, and press <b>Save notification rule</b>.'
])}
${table(
  ['Module', 'Examples of its emails'],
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
    ['<b>Contact and Enquiries</b>', 'New messages for the team, and replies to visitors']
  ]
)}
${table(
  ['It says', 'What it means'],
  [
    ['<b>Read-only</b>', 'You can see it, but you cannot change it.'],
    ['<b>Automatic</b>', 'It is always sent when needed, for example sign-in codes.'],
    ['<b>Unsaved change</b>', 'Press save, or it will be lost.']
  ]
)}
<p>A person who did not agree to emails is still not emailed. A fee reminder stops when the fee is paid.</p>
${card('Think before you turn one off', '<p>People may be waiting for that email, such as a booking decision. Ask the officer who runs the module first.</p>', 'warn')}`
  },
  {
    title: 'MWA Khadim and its voice',
    flows: ['khadim'],
    body: `
${steps([
  'Open <b>Tools &amp; Automation</b>, then <b>MWA Khadim</b>.',
  'Use the first switch for Khadim, and the second for its voice. The last two choose who speaks.',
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
    ],
    [
      '<b>OpenAI voice (Cedar)</b>',
      'Cedar does not speak. If the Google voice is on, it speaks every reply.'
    ],
    ['<b>Google voice</b>', 'Only Cedar speaks. If he fails, that reply stays as text.']
  ]
)}
<p>With both voices on, Cedar speaks and Google is the backup. With both off, people can still ask by microphone and read the reply.</p>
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
${card('Khadim and privacy', '<p>Khadim sees only what any visitor can see. It cannot open accounts, bookings or admin pages. MWA does not keep Khadim’s replies or the voice recordings. When <b>Keep questions</b> is on, the words of each question are kept for 30 days for officers with Tools &amp; Automation access, without the person’s name or account. Delete a question if someone typed personal details in it.</p>', 'info')}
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
    title: 'Aalim Q&A Board',
    flows: ['aalim-board'],
    body: `
${list([
  '<b>Aalim Q&amp;A Board</b> in the <b>MWA Khadim</b> settings opens or closes the board. Only the Super Admin can use this switch.',
  'Only the Resident Aalim and the Super Admin can open the questions. The Super Admin enters answers on the Resident Aalim’s behalf when he is not available.',
  '<b>Publish on the board</b> makes an answer public. <b>Save, keep private</b> keeps it for later. <b>Discard</b> keeps a question off the board.',
  'Before publishing, remove anything that shows who asked.',
  'The Resident Aalim gets an email when new questions are waiting.'
])}`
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
    title: 'What Khadim reads from documents',
    flows: ['documents'],
    body: `
<p>Khadim can answer questions from MWA’s public documents, such as the Constitution. He uses only the text that an officer has checked and approved.</p>
${steps([
  'Open <b>Resources Library</b> in the Admin Console.',
  'Find a document marked <b>Khadim: text waiting for approval</b>, and press <b>Khadim’s text</b>.',
  'Press <b>Open</b> on the document too, and compare the two.',
  'Correct any mistakes. Check numbers, dates and clause numbers with care.',
  'Press <b>Approve for Khadim</b>. He uses it from the next question.'
])}
${table(
  ['It says', 'What Khadim does'],
  [
    [
      '<b>Khadim answers from it</b>',
      'He answers, names the clause or section, and gives the link.'
    ],
    ['<b>Khadim: text waiting for approval</b>', 'He gives only the link.'],
    [
      '<b>Khadim: link only</b>',
      'He gives only the link. Nobody has approved a text, or an officer stopped it.'
    ]
  ]
)}
${table(
  ['Question', 'Answer'],
  [
    [
      'How do I name a section?',
      'Start a line with #, such as “# 45 VOTING”. Khadim uses these names to find the right part.'
    ],
    ['I have not finished checking', 'Press <b>Save without approving</b>.'],
    [
      'He should stop using a document',
      'Press <b>Khadim’s text</b>, then <b>Stop answering from it</b>.'
    ],
    ['The file was replaced', 'He stops by himself. Check and approve the new text.'],
    [
      'The box is empty',
      'The PDF is probably a scan. Type or paste the words, or leave it as a link.'
    ],
    [
      'It says the text is too long',
      'Khadim cannot answer from very long books yet. He gives the link.'
    ]
  ]
)}
${card('What he will not do', '<p>Khadim does not give legal advice or rulings of his own. When these answers are turned on, he gives a short summary of a published ruling, with a link to it.</p>', 'info')}`
  },
  {
    title: 'Delete test data',
    flows: ['test-data'],
    body: `
<p>Clear the test records before the website goes live, so that only real records show. <b>Only the Super Admin sees this page.</b> The website cannot tell a test from a real record, so check each one.</p>
${steps([
  'Open <b>Delete test data</b> in the Admin Console.',
  'Choose the <b>Module</b>. Add a name, reference or dates if you like, and press <b>Show records</b>.',
  'Tick the test records, up to 20 at a time. If a button offers the rest of a family or series, press it to tick them too.',
  'Press <b>Check and delete</b>. Read what goes with each record.',
  'Type a short reason, type <b>DELETE</b>, and press <b>Delete</b>.'
])}
${table(
  ['Question', 'Answer'],
  [
    [
      'What can I delete?',
      'Form responses, enquiries, bookings, Niaz records and sandbox donations.'
    ],
    [
      'I deleted the wrong one',
      'Open <b>Bin</b> and press <b>Restore</b>. No emails are sent again.'
    ],
    ['How long is it in the bin?', '30 days. Then it and its uploaded files are removed for good.'],
    [
      'It says a record is kept',
      'It has real money or other records linked to it. The screen says what to do.'
    ],
    ['Does anyone get an email?', 'No. If a real person booked, tell them yourself.']
  ]
)}
${card('On launch day', '<p>Open <b>When the website goes live</b>, type <b>WE ARE LIVE</b> and press <b>We are live</b>. Nothing received after that can be deleted on this page. This cannot be undone.</p>', 'stop')}
<p>The audit log keeps the reference, the date, the reason and who deleted it, but no names.</p>`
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
    'Centralised Calendar/src/components/NotificationRecipients.jsx',
    'Centralised Calendar/src/components/KhadimSettings.jsx',
    'Website/website/ResourcesAdmin.jsx',
    'Website/website/TestDataAdmin.jsx',
    'Centralised Calendar/src/components/AdminTeam.jsx'
  ],
  lead: 'Use this module to choose who gets each alert, turn Khadim on or off, and see who did what.',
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
      '<b>Notification Settings</b>: who gets each alert',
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
