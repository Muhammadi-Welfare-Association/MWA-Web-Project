import { card, list, steps, table, two } from './layout.mjs';
import { guide, line, MAIL } from './kit.mjs';
const INFO = MAIL('info');
const pages = [
  {
    title: 'Send your offer',
    flows: ['offer', 'mobile', 'closing'],
    body: `
<p>MWA shares an invitation link when reciters are needed. Open that link to begin.</p>
<h2>1. Confirm your mobile and email</h2>
${list([
  'If you are signed in to My MWA, details you have already verified are filled in.',
  'Otherwise type your own mobile number. The first time, we send a code by SMS to confirm it.',
  'Add your email and type the code we send you, or tick <b>I don’t have an email</b>. We ask again each time until you add one.',
  'If you are new to MWA, enter your name.',
  'Each person needs their own mobile number. If yours is on more than one record, please contact the MWA office.'
])}
<h2>2. Choose events and recitations</h2>
${steps([
  'Tick each event you can attend.',
  'For each one, choose what you will recite. You can choose more than one.',
  'To use the same choices everywhere, press <b>Copy to all selected events</b>.',
  'Press <b>Submit</b>.'
])}
${two(
  card(
    'When offers close',
    '<p>The closing time is shown under each event. It is usually 12 noon, two days before. <b>Urgent: closes soon</b> means MWA needs a reciter quickly.</p>',
    'info'
  ),
  card(
    'Changed your mind?',
    '<p>Open the same link and submit that event again with your new choices. To withdraw, contact the reciter coordinator.</p>'
  )
)}`
  },
  {
    title: 'After you send it',
    flows: ['selected', 'reply', 'changes', 'my-mwa'],
    body: `
${table(
  ['What happens', 'What it means for you'],
  [
    [
      'You get a message saying your offer was submitted',
      'MWA has your offer. Please wait to hear from us.'
    ],
    [
      'You get a message asking you to confirm',
      'A place is available for you. Open the link in it and choose <b>Going</b> or <b>Not going</b>.'
    ],
    [
      'You hear nothing more before the event',
      'Places were not available this time. Please offer again.'
    ],
    [
      'The date or time changes',
      'If we had asked you to confirm, please answer <b>Going</b> or <b>Not going</b> again.'
    ],
    ['The event is cancelled', 'We tell you. You do not need to do anything.']
  ]
)}
<h2>Going or Not going</h2>
${list([
  'Please answer as soon as you can, so that someone else can be asked if you cannot come.',
  'You can change your answer until the event starts.',
  'If you are going, we remind you at 5 pm the day before.'
])}
<h2>In My MWA</h2>
<p>Sign in to <b>My MWA</b> and press <b>Reciting</b>. You can answer for the programmes MWA asked you to confirm, and see where you have recited before. <b>Reciting</b> appears once there is a programme to confirm.</p>
${card('No email on your record?', `<p>MWA may contact you by email, SMS or phone. If you have no email on your record, the coordinator can call you. To add one, write to ${INFO}.</p>`, 'warn')}`
  }
];
export default guide({
  name: 'Offering to Recite',
  title: 'Offer to recite',
  sub: 'Recite at an MWA programme',
  covers: [
    'Website/website/RecitersPublic.jsx',
    'Website/website/ContactCheck.jsx',
    'Website/website/ReciterReplies.jsx',
    'Website/website/MyMwaReciting.jsx'
  ],
  lead: 'Anyone can offer to recite at an MWA programme. You do not need to be a member or have an account.',
  chart: line(
    [
      { t: 'Open the invitation link', k: 'start' },
      'Choose events and recitations',
      { t: 'Is a place available?', k: 'dec' },
      { t: 'Message to confirm', k: 'mail' },
      { t: 'Answer Going', k: 'good' }
    ],
    110
  ),
  left: [
    'Have these ready',
    ['Your mobile number', 'The dates you can attend', 'What you will recite']
  ],
  right: [
    'Good to know',
    [
      'Please wait for our message before you plan to recite.',
      'If you hear nothing before the event, places were not available this time.',
      'Your mobile number is never shown to the public.'
    ]
  ],
  pages
});
