import { card, list, steps, table, two } from './layout.mjs';
import { guide, line, MAIL } from './kit.mjs';
const INFO = MAIL('info');
const pages = [
  {
    title: 'Send your offer',
    flows: ['offer', 'mobile', 'closing'],
    body: `
<p>MWA shares an invitation link when reciters are needed. Open that link to begin.</p>
<h2>1. Find your mobile number</h2>
${list([
  'If you are signed in to My MWA and your mobile is on your record, your details are already filled in.',
  'Otherwise type your whole mobile number and press <b>Select</b> when it appears.',
  'If your number is new to MWA, press <b>Send code by SMS</b>, type the code, and enter your name. You do this only once.',
  'If your family shares one number, type your full name too.'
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
    ['You get a message saying your offer was received', 'You are not selected yet.'],
    [
      'You get an approval message',
      'You are selected. Open the link in it and choose <b>Going</b> or <b>Not going</b>.'
    ],
    ['You hear nothing more before the event', 'You have not been selected this time.'],
    [
      'The date or time changes',
      'If you were selected, please answer <b>Going</b> or <b>Not going</b> again.'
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
<p>Sign in to <b>My MWA</b> and press <b>Reciting</b>. You can answer for your approved programmes and see where you have recited before. <b>Reciting</b> appears once you have an approved programme.</p>
${card('No email on your record?', `<p>Messages go by email for now. If MWA has no email for you, the coordinator will call you. To add one, write to ${INFO}.</p>`, 'warn')}`
  }
];
export default guide({
  name: 'Offering to Recite',
  title: 'Offer to recite',
  sub: 'Recite at an MWA programme',
  covers: [
    'Website/website/RecitersPublic.jsx',
    'Website/website/ReciterReplies.jsx',
    'Website/website/MyMwaReciting.jsx'
  ],
  lead: 'Anyone can offer to recite at an MWA programme. You do not need to be a member or have an account.',
  chart: line(
    [
      { t: 'Open the invitation link', k: 'start' },
      'Choose events and recitations',
      { t: 'The coordinator chooses', k: 'dec' },
      { t: 'Approval message', k: 'mail' },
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
      'An offer is not an approval.',
      'If you hear nothing before the event, you were not selected this time.',
      'Your mobile number is never shown to the public.'
    ]
  ],
  pages
});
