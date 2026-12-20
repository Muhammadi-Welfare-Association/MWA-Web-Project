import { card, list, steps, table, two } from './layout.mjs';
import { guide, line, MAIL } from './kit.mjs';
const INFO = MAIL('info');
const pages = [
  {
    title: 'Offer Niaz or donate for Niaz',
    flows: ['difference', 'kind'],
    body: `
${table(
  ['You want to', 'Open', 'What happens'],
  [
    [
      'Provide or sponsor the food for a programme',
      '<b>Sponsor Niaz</b>',
      'You send an offer. The Niaz Coordinator reviews it and agrees the arrangements with you.'
    ],
    [
      'Give money towards Niaz',
      '<b>Donate</b>, then <b>Niaz Contribution</b>',
      'You choose General Niaz or one event. No offer or approval is needed.'
    ],
    [
      'Help, but you do not know how',
      '<b>Sponsor Niaz</b>, then <b>Niaz Coordinator discretion</b>',
      'The coordinator decides where your help is needed.'
    ]
  ]
)}
<h2>Ways you can arrange the food</h2>
<p>On the offer form, under <b>Offer / arrangement details</b>, choose one:</p>
${table(
  ['Arrangement', 'What it means'],
  [
    ['<b>Donating Cash - Niaz Arranged by MWA</b>', 'You cover the cost. MWA arranges the food.'],
    ['<b>Packed Niaz Distribution</b>', 'You bring food that is already packed, to be given out.'],
    [
      '<b>Cooked Niaz Delivery - Packed at MWA for Distribution</b>',
      'You bring cooked food. It is packed at MWA and given out.'
    ],
    ['<b>Cooked Niaz Delivery - Served at MWA</b>', 'You bring cooked food. It is served at MWA.'],
    ['<b>Cooked and Packed at MWA</b>', 'The food is cooked and packed at the centre.'],
    ['<b>Cooked and Served at MWA</b>', 'The food is cooked and served at the centre.']
  ]
)}
${card('Anything else you can offer', '<p>Use <b>Additional Offers / Requests</b> for drinks, fruit, plates, helpers or a special wish. It is optional.</p>', 'info')}
<h2>Sole, joint or permanent?</h2>
${table(
  ['Word', 'What it means'],
  [
    ['<b>Sole Sponsor</b>', 'You ask to be the only sponsor of the programme.'],
    [
      '<b>Request Joint Sponsorship</b>',
      'You share it with others. If a programme already has a sponsor, choose this. It works only when the coordinator is accepting more offers for that programme.'
    ],
    ['<b>One time</b>', 'For this programme only.'],
    [
      '<b>Permanent sponsorship</b>',
      'The same programme every year. It is not a choice on the form. Ask for it in <b>Additional Offers / Requests</b>, and the coordinator decides.'
    ]
  ]
)}`
  },
  {
    title: 'Send your offer',
    flows: ['find', 'verify', 'offer', 'name'],
    body: `
${line([
  { t: 'Verify your email or mobile', k: 'start' },
  'Choose the programme',
  'Say how you will help',
  'Press <b>Submit EOI</b>',
  { t: 'The coordinator reviews it', k: 'dec' }
])}
<p>EOI means Expression of Interest. It is your offer, not a confirmed sponsorship.</p>
<h2>1. Verify your contact</h2>
${list([
  'Open <b>Support MWA | Donate</b>, then <b>Sponsor Niaz</b>. You can also press <b>Offer Niaz sponsorship</b> on a programme in the calendar.',
  'If you are signed in to My MWA, your contact is already verified.',
  'Otherwise choose email or mobile, ask for a code, and type it. This lets you see and change your own offers later.',
  'Choose email if you can. The approval notice comes by email.'
])}
<h2>2. Choose the programme</h2>
${list([
  'Choose a <b>Programme date</b> and press <b>Find programmes</b>.',
  'Tick the programme. You can choose up to 20, on different dates. Your choices stay when you look at another date.',
  '<b>No sponsor</b> means nobody has been approved yet. <b>Already sponsored</b> means someone has.',
  'If nothing is listed, there is no confirmed programme that day. Try another date.'
])}
<h2>3. Send the offer</h2>
${steps([
  'Type your <b>Name</b>.',
  'Under <b>Sponsorship type</b>, choose <b>Sponsorship offer</b> or <b>Niaz Coordinator discretion</b>.',
  'Under <b>Your request</b>, choose <b>Sole Sponsor</b> or <b>Request Joint Sponsorship</b>.',
  'Choose the arrangement, and add anything else you would like to say.',
  'Tick the name box only if you want your name shown in public.',
  'Tick the follow-up box if you want an email 3 days before the programme.',
  'Press <b>Submit EOI</b>. You see <b>EOI submitted; not yet approved</b>.'
])}
${card('Your name', '<p>Your contact details are always private. Your name appears on the programme card only if you tick the box <b>and</b> the offer is approved. You can change your mind at any time: open your offers and press <b>Revoke public-name consent</b> or <b>Allow public-name display</b>.</p>', 'info')}`
  },
  {
    title: 'After you send it',
    flows: ['review', 'edit', 'history', 'pay'],
    body: `
${table(
  ['What happens', 'What it means for you'],
  [
    [
      'The coordinator approves it',
      'You get an approval email. The programme shows as sponsored, with your name only if you allowed it.'
    ],
    [
      'The coordinator declines it',
      'Your request shows the result. You can offer for another programme.'
    ],
    [
      'The coordinator proposes another programme',
      'You see <b>Proposed alternative</b>. Nothing is moved for you. If you agree, send a new offer for that programme.'
    ],
    ['Arrangement confirmed', 'The details of the food have been agreed.'],
    [
      'Contact coordinator for arrangement status',
      'You are approved, but the details are not agreed yet. Contact MWA.'
    ]
  ]
)}
${two(
  card(
    'Emails you may get',
    list([
      'An approval email when your offer is approved.',
      'A follow-up 3 days before, only if you asked for it.',
      'No other Niaz emails are sent to sponsors.'
    ])
  ),
  card(
    'You verified only a mobile?',
    `<p>Niaz notices need an email address. Contact MWA at ${INFO} to add one.</p>`,
    'warn'
  )
)}
<h2>See, change or withdraw your offers</h2>
${steps([
  'Open <b>Sponsor Niaz</b> and verify the same email or mobile, or sign in.',
  'Find <b>Your sponsorships and requests</b>. Press <b>Load more</b> for older ones.',
  'To change the details, press <b>Edit pending offer details</b>. You can change how you will help, but not the programme.',
  'To choose another programme, or to stop, press <b>Withdraw pending requests</b> and send a new offer.'
])}
${card('Already approved?', `<p>You cannot change or withdraw it online. Contact the Niaz Coordinator through ${INFO} as early as you can, so that someone else can be found.</p>`, 'warn')}
<h2>Questions</h2>
${table(
  ['Question', 'Answer'],
  [
    [
      'How do I pay for my Niaz?',
      'Sending an offer takes no payment. If you chose to give cash, the coordinator tells you how. Online donations are still in test mode.'
    ],
    [
      'How much does it cost? How many people?',
      `The website does not say, because each programme is different. Ask the coordinator through ${INFO}.`
    ],
    [
      'How early should I offer?',
      'As soon as you can. The website sets no limit, but the coordinator needs time to arrange it.'
    ],
    [
      'Will I sponsor it again next year?',
      'An approved offer is looked at again for next year’s programme with the same title and Islamic date. The coordinator decides, and may remove it.'
    ],
    [
      'The date moved after a moon sighting',
      'Your sponsorship stays with the programme. Check the calendar for the new date.'
    ],
    [
      'Can Khadim approve it?',
      'No. Khadim can open the form with you. The Niaz Coordinator decides.'
    ]
  ]
)}`
  }
];
export default guide({
  name: 'Offering Niaz',
  title: 'Offer Niaz',
  sub: 'Sponsor a community meal for an MWA programme',
  covers: [
    'Website/website/NiazEOI.jsx',
    'Website/website/niaz-offer.mjs',
    'Centralised Calendar/src/components/NiazPublicSponsors.jsx'
  ],
  lead: 'Anyone can offer Niaz for an MWA programme. You do not need to be a member or have an account.',
  chart: line(
    [
      { t: 'Choose a programme', k: 'start' },
      'Verify your contact and send your offer',
      { t: 'The Niaz Coordinator reviews it', k: 'dec' },
      { t: 'Approval email', k: 'mail' },
      { t: 'Agree the details', k: 'good' }
    ],
    110
  ),
  left: [
    'Have these ready',
    [
      'The programme and its date',
      'How you would like to help',
      'An email or mobile you can open now'
    ]
  ],
  right: [
    'Good to know',
    [
      'An offer is not approved until you get the email.',
      'Your contact details are never public.',
      'To give money instead, use <b>Donate</b>.'
    ]
  ],
  pages
});
