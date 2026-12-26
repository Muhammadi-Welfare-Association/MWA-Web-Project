import { card, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Create a form',
    flows: ['create', 'questions', 'rules'],
    body: `
${steps([
  'Open <b>Form Builder</b> in the Admin Console, and press <b>Create form</b>.',
  '<b>Start with a template</b> is first. Press the card closest to what you need; each shows how many questions it has. Or skip it and write your own.',
  'Under <b>Connect this form</b>, choose an event, a competition, or <b>No connection (standalone form)</b>.',
  'Enter the <b>Form title</b>.',
  'Change, add, move or remove questions (see below).',
  'Choose the <b>Expiry date</b>. Every form needs one.',
  'Press <b>Preview form</b> and try it.',
  'Press <b>Save form</b>. When it saves, you go back to the list of forms.'
])}
${table(
  ['Template', 'Good for'],
  [
    ['<b>Basic registration</b>', 'Name, email and phone'],
    ['<b>Community meal</b>', 'The same, with food and access needs'],
    ['<b>Community feedback</b>', 'Opinions after an event'],
    ['<b>MWA Tutoring enrolment</b>', 'Tutoring for school years 2 to 9'],
    ['<b>MWA Saturday School registration</b>', 'New and returning students']
  ]
)}
${card('A template replaces your questions', '<p>That is why it comes first. If you choose one later, the questions already in the form are lost.</p>', 'warn')}
<h2>Questions</h2>
${steps([
  'Press <b>Add a question</b> and choose the type.',
  'Write the question, and <b>Help text</b> if people may be unsure.',
  'For a choice question, write the <b>Options</b>, one on each line.',
  'Tick <b>Required</b> only if you really need the answer.',
  'To ask a question only after a certain answer, use <b>Show this question when</b> and choose the earlier question and answer.',
  'Press <b>Reorder questions</b>, then drag a question to its new place. The arrows on each question still work. Press <b>Done</b>, then <b>Save form</b>.',
  'Use the bin to remove a question. A form can have up to 50 questions.'
])}
${card('Several children on one form', '<p>To register brothers and sisters together, tick <b>Ask for each child</b> on the questions about the child. Then set the <b>most children on one form</b> and the <b>fee for each child</b>. Each child is saved as a separate response with the same family reference. If family details change, correct them on each child’s response.</p>', 'info')}
${table(
  ['Type', 'Use it for'],
  [
    ['<b>Short answer</b>, <b>Long answer</b>', 'Names, comments'],
    [
      '<b>Email</b>, <b>Phone</b>, <b>Number</b>, <b>Date</b>',
      'The form checks that these are written correctly'
    ],
    ['<b>Dropdown</b>, <b>Multiple choice</b>', 'One answer from a list'],
    ['<b>Checkboxes</b>', 'Several answers from a list'],
    [
      '<b>Image upload</b>, <b>PDF document upload</b>',
      'A picture or a document up to 5 MB. Up to two of each on a form. Only officers can download them'
    ],
    ['<b>Consent</b>', 'Terms the person must read and agree to. It is always last']
  ]
)}`
  },
  {
    title: 'Poster, event link and publishing',
    flows: ['poster', 'dates', 'preview', 'share'],
    body: `
<h2>Make it clear and welcoming</h2>
${table(
  ['Part', 'What to do'],
  [
    [
      '<b>Event poster</b>',
      'Choose a PNG, JPEG or WebP picture up to 2 MB. Choose Small, Medium or Large, and describe it in words for people who cannot see it.'
    ],
    ['<b>Introduction</b>', 'A few lines about the event.'],
    [
      '<b>Why are you collecting these answers?</b>',
      'Say it simply, for example “To plan the food”. People see this.'
    ],
    [
      '<b>Connect this form</b>',
      'An event: choose the month, then the confirmed public event. It does not change or reserve a booking. A competition: see the Competitions guide. Or leave it standalone.'
    ],
    [
      '<b>Email each response to</b>',
      'Up to 3 MWA mailboxes, separated by commas. Each new response is emailed in full, with a filled-in PDF attached. A family form has one PDF for each child. Leave it blank to send no emails.'
    ],
    [
      '<b>Responses table</b>',
      'Choose up to 3 answers to show beside each name, such as age or a mobile number.'
    ]
  ]
)}
<h2>Publish it</h2>
${ask(
  [
    ['Did you test it in the preview?', 'Press <b>Preview form</b> first'],
    ['Are the expiry date and event right?', 'Correct them'],
    ['Do you ask only for what you need?', 'Remove the extra questions']
  ],
  'Publish'
)}
${table(
  ['You want', 'Tick', 'Then'],
  [
    [
      'Only people you send the link to',
      '<b>Open for responses until expiry</b>',
      'Its card says <b>Open · link only</b>'
    ],
    [
      'Everyone to see it',
      'Both boxes: also <b>Also show in the public Registrations list</b>',
      'Its card says <b>Open · listed</b>, and Khadim can mention it'
    ]
  ]
)}
${steps([
  'Tick what you want, and press <b>Save form</b>. You go back to the list.',
  "On the form's card, press <b>Share form</b>. Choose <b>WhatsApp</b>, <b>Text message</b> or <b>Copy link</b>.",
  "To put it on the Tutoring or Saturday School page, paste the link into that page's <b>Registration form</b> box in Website CMS."
])}
`
  },
  {
    title: 'Close a form, and read responses',
    flows: ['responses', 'filter'],
    body: `
<h2>Close or reopen a form</h2>
${table(
  ['You want to', 'Do this'],
  [
    [
      'Let it close by itself',
      'Nothing. It closes at midnight, Sydney time, at the end of the expiry date.'
    ],
    [
      'Close it now',
      'Press <b>Edit form</b>, untick <b>Open for responses until expiry</b>, and save. The answers are kept.'
    ],
    [
      'Open it again',
      'Choose a later expiry date, tick <b>Open for responses until expiry</b>, and save.'
    ]
  ]
)}
${card('Changing a form that is open', '<p>Someone who is filling it in must reload the page before they can send it. Make small changes only, at a quiet time.</p>', 'warn')}
<h2>Read responses</h2>
${steps([
  'Find the form and press <b>Responses</b> to see the table, newest first. Click a heading to sort.',
  'Click a name to open the full response. Use <b>Previous</b> and <b>Next</b> to move between responses, or press a brother’s or sister’s name.',
  'Press <b>Load more responses</b> to see older ones.'
])}
<h2>Find some of them</h2>
${steps([
  'Above the table, choose a question, or <b>All answers</b>.',
  'In <b>Answer contains</b>, type a word, for example a name.',
  'Press <b>Apply filter</b>. It searches every response, and shows how many match.',
  'If new responses arrive, apply the filter again.',
  'Press <b>Clear filter</b> to see everything.'
])}
<h2>Correct a response</h2>
<p>People cannot change a form after they send it. They write to MWA instead.</p>
${steps([
  'Check that the person asking is the one who sent it. Ask for their reference number.',
  'Find the response and press <b>Edit response</b>.',
  'Correct the answer and press <b>Save response</b>.',
  'It is now marked <b>Corrected by MWA</b>, with your account recorded.'
])}
${table(
  ['You cannot', 'Why, and what to do'],
  [
    ['Change the consent', 'It is what the person agreed to. Ask them to send the form again.'],
    [
      'Add a response for someone',
      'Open the public form and fill it in with them, with their permission.'
    ],
    ['Delete a response', 'There is no delete button. Ask the Super Admin.']
  ]
)}
${card('These answers are private', '<p>Forms may hold health, food or family details. Open only the forms you work on.</p>', 'stop')}`
  },
  {
    title: 'Export responses, and problems',
    flows: ['export'],
    body: `
${steps([
  'Open <b>Responses</b>. Set a filter if you need only some of them.',
  'Press <b>Export Excel</b> or <b>Export PDF</b>. With a filter, the button says <b>Export filtered Excel</b>.',
  '<b>Export PDF</b> makes a separate filled-in form for each response, in one file. For one person, open their response and press <b>Download PDF</b>.',
  'Wait while every page is prepared. Press <b>Cancel export</b> to stop.',
  'Keep the file private, and delete it after the event.'
])}
<p>An export can hold up to 20,000 responses. It includes every match, not only those on your screen.</p>
<h2>Problems and answers</h2>
${table(
  ['Problem', 'What to do'],
  [
    [
      'The form is not on the Registrations page',
      'Its card must say <b>Open · listed</b>. <b>Open · link only</b> works only with the link. <b>Draft</b> means it is closed. <b>Expired</b> means the date has passed.'
    ],
    [
      'The calendar event is not in the list',
      'It must be confirmed and public. Check it in Events and Bookings.'
    ],
    [
      'A visitor says they cannot send it',
      'Ask them to reload the page. The form may have changed or closed.'
    ],
    ['The poster is refused', 'Use PNG, JPEG or WebP, under 2 MB.'],
    [
      'A form linked to a competition is not open',
      'It opens only when that competition stage opens. See the Competitions guide.'
    ],
    [
      'Response emails do not arrive',
      'Check the addresses under <b>Email each response to</b>, and the spam folder. The responses are still saved here.'
    ],
    ['You want totals and charts', 'Open <b>Insights</b>. This needs the Form Insights module.']
  ]
)}
<h2>A volunteer needs to see the responses for one event</h2>
<p>The Super Admin can give one person access to one event, to the answers they choose, until a date. The person sees only <b>Assigned Event Responses</b>. Ask the Super Admin.</p>`
  }
];
export default guide({
  name: 'Form Builder',
  title: 'Form Builder',
  sub: 'A guide for officers who make registration forms',
  audience: 'officers',
  covers: [
    'Website/website/FormBuilder.jsx',
    'Website/website/RegistrationShare.jsx',
    'Website/website/EventViewers.jsx',
    'Website/functions/registration-model.mjs'
  ],
  lead: 'Use this module to make a registration form, put it on the website, and read the answers.',
  chart: line([
    { t: 'Choose a template', k: 'start' },
    'Write the questions',
    'Preview it',
    'Publish and share',
    { t: 'Read and export answers', k: 'good' }
  ]),
  left: [
    'A good form',
    ['Is short', 'Says why you ask', 'Has a clear closing date', 'Is tested on a phone']
  ],
  right: [
    'Take care',
    [
      'Ask only for what you need',
      'Never ask for a password or card number',
      'Keep exported files private'
    ]
  ],
  pages
});
