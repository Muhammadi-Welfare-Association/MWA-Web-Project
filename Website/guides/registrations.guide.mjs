import { card, list, steps, table, two } from './layout.mjs';
import { guide, line, MAIL } from './kit.mjs';
const INFO = MAIL('info');
const pages = [
  {
    title: 'Find and fill in a form',
    flows: ['find', 'fill', 'required', 'share'],
    body: `
<h2>Find an open form</h2>
${steps([
  'On the website home page, find <b>Registrations</b> and press <b>View all open forms</b>.',
  'Each form shows its name and the day it <b>closes</b>. Press <b>Load more forms</b> to see others.',
  'Press <b>Open form</b>.'
])}
<p>You can also ask Khadim “Which registrations are open?” A link from MWA opens one form directly. Some forms are shared only by link, so they are not in the list.</p>
<h2>Fill it in</h2>
${steps([
  'Read the introduction. If the form is for a programme, it shows the <b>Linked event</b>.',
  'Answer the questions. Those marked <b>*</b> are required. Some questions appear only after a certain answer.',
  'Some forms take several children. Press <b>Add another child</b>, and keep the <b>family reference</b> you get at the end.',
  'If a question asks for a picture or a PDF, choose a file up to 5 MB from your phone or computer.',
  'If there are terms and conditions, read them and tick <b>I agree</b>.',
  'Press <b>Submit response</b>.',
  'Wait for <b>Thank you</b>. Write down your <b>reference number</b>, or take a picture of it.'
])}
${card('You do not need an account', '<p>No sign-in is needed. Your answers are private. Only the MWA officers who run forms can read them.</p>')}
<h2>Register with Khadim</h2>
${steps([
  'Tell Khadim you want to register, and choose the form.',
  'Khadim asks the form’s own questions one at a time. Press <b>Next</b> or <b>Previous</b>.',
  'Check your answers. Press <b>Edit answers</b> to correct them.',
  'Press <b>Submit registration</b> and keep the reference.'
])}
${two(
  card(
    'Share a form',
    '<p>Send the link of the form page to a friend. It opens that one form without signing in.</p>',
    'info'
  ),
  card(
    'One form for each person?',
    '<p>Follow the introduction on the form. If it does not say, ask MWA.</p>',
    'warn'
  )
)}`
  },
  {
    title: 'Problems and changes',
    flows: ['closed', 'change', 'membership'],
    body: `
<h2>Messages</h2>
${table(
  ['Message', 'What to do'],
  [
    [
      'Check the highlighted answers before submitting',
      'Go back to the marked questions. Something required is empty, or an email, number or date is not right.'
    ],
    [
      'This form has expired and no longer accepts responses',
      `The closing day has passed. Contact MWA at ${INFO} to ask if you can still join.`
    ],
    [
      'This form link is invalid',
      'The link is not complete. Open <b>Registrations</b> on the website and find the form there.'
    ],
    [
      'No registrations are open at the moment',
      'Nothing is open today. Look again later, or ask Khadim for upcoming programmes.'
    ],
    [
      'Choose a PNG, JPEG or WebP image up to 5 MB',
      'The picture is too big or the wrong kind. Take a new photo, or a screenshot of it, and choose that.'
    ],
    [
      'Choose a PDF document up to 5 MB',
      'Save the document as a PDF, or make it smaller, and choose it again.'
    ],
    [
      'Could not connect',
      'Check your internet connection. Your answers stay while the page is open. Press <b>Submit response</b> again.'
    ]
  ]
)}
<h2>After you send it</h2>
${table(
  ['Question', 'Answer'],
  [
    [
      'Did it work?',
      'Yes, if you saw <b>Thank you</b> and a reference number. If not, it was not sent.'
    ],
    [
      'Will I get an email?',
      'The reference on the screen is your proof. Do not wait for an email. MWA contacts you if it needs to.'
    ],
    [
      'Can I change or cancel my response?',
      `Not yourself. Write to ${INFO} with the form name, your reference and what should change.`
    ],
    ['I sent it twice', `Write to ${INFO} with both references. Say which one to keep.`],
    [
      'I lost my reference',
      `Write to ${INFO} with the form name, your name and the day you sent it.`
    ],
    [
      'Am I confirmed for the event?',
      'A reference means MWA has your response. If places are limited, wait until MWA tells you.'
    ],
    [
      'Do I pay on the form?',
      'The forms do not take payments. If there is a cost, the introduction or MWA tells you how to pay.'
    ],
    [
      'Can I save it and finish later?',
      'No. Finish the form in one go. Leaving the page loses your answers.'
    ],
    ['When exactly does it close?', 'At the end of the closing day, Sydney time.'],
    ['Can Khadim see my answers later?', 'No. Khadim sees only which forms are open.']
  ]
)}
<h2>The membership box</h2>
${list([
  'Some forms may have an optional box asking if MWA may contact you about becoming a member.',
  'It is never ticked for you. Leave it empty if you do not want this. Your registration is not affected.',
  'If you tick it and change your mind, press <b>Unsubscribe</b> in any invitation email.'
])}`
  }
];
export default guide({
  name: 'Registrations and Forms',
  title: 'Register with MWA',
  sub: 'Find a form, fill it in and get help',
  covers: ['Website/website/Registrations.jsx', 'Website/website/RegistrationFields.jsx'],
  lead: 'MWA uses online forms for events, classes and feedback. Anyone can fill in an open form.',
  chart: line(
    [
      { t: 'Open <b>Registrations</b>', k: 'start' },
      'Choose a form',
      'Answer the questions',
      'Press <b>Submit response</b>',
      { t: 'Keep your reference', k: 'good' }
    ],
    100
  ),
  left: ['Have these ready', ['Your contact details', 'Details of anyone you are registering']],
  right: [
    'Good to know',
    [
      'Forms close at the end of the closing day.',
      'You cannot change a response yourself.',
      'Your answers are private.'
    ]
  ],
  pages
});
