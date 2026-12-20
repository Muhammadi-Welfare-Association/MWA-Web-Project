import { card, list, steps, table, two } from './layout.mjs';
import { ask, guide, line, MAIL } from './kit.mjs';
const INFO = MAIL('info');
const TEST = card(
  'Online donations are in test mode',
  `<p>Until MWA announces that online giving is open, the form is for testing only. It shows <b>Sandbox</b> or <b>TEST</b>, and <b>no real money moves</b>. Please do not enter a real card. To give now, contact MWA at ${INFO}.</p>`,
  'stop'
);
const pages = [
  {
    title: 'Choose what to support',
    flows: ['choose', 'anonymous'],
    body: `
${TEST}
<h2>The funds</h2>
${table(
  ['Fund', 'Choose it for', 'What the form also asks'],
  [
    ['<b>General Donation</b>', 'MWA programmes and services', 'Nothing more'],
    ['<b>313 Contribution</b>', 'The 313 Contribution', 'Nothing more'],
    [
      '<b>Niaz Contribution</b>',
      'Money towards Niaz',
      'General Niaz, or Niaz for a specific event and its date'
    ],
    ['<b>Youth Fund</b>', 'The Youth Fund', 'Nothing more'],
    [
      '<b>Khums Contribution</b>',
      'Khums',
      'Your Marja, and Sehm-e-Imam, Sehm-e-Sadat or Both Sehm'
    ],
    ['<b>Donation for MWA School</b>', 'MWA School', 'Nothing more'],
    ['<b>Fitra</b>', 'Fitra', 'Syed or Non-Syed'],
    [
      '<b>Membership Fee</b>',
      'A membership payment, not a donation',
      'The member’s contact and surname'
    ]
  ]
)}
${two(
  card(
    'Not sure about Khums or Fitra?',
    '<p>How much you owe and which type to choose are religious questions. Please ask the Resident Aalim. Khadim does not give rulings.</p>',
    'warn'
  ),
  card(
    'Want to bring or sponsor food?',
    '<p>That is a Niaz offer, not a donation. Open <b>Sponsor Niaz</b> instead. See the Offering Niaz guide.</p>',
    'info'
  )
)}
<h2>Giving with or without a name</h2>
${list([
  'The form asks for your name and email so that MWA can send your confirmation. They are not shown to the public.',
  'For Niaz for a specific event, your name shows on the public programme card <b>only if you tick</b> the box that allows it.',
  'Leave that box empty to keep your name private.',
  `To give without any name, contact MWA at ${INFO} or speak to the Treasurer at the centre.`
])}`
  },
  {
    title: 'Give once',
    flows: ['one-off'],
    body: `
${line([
  { t: 'Open <b>Support MWA | Donate</b>', k: 'start' },
  'Choose <b>One-off</b> and a fund',
  'Enter the amount',
  'Pay on the Stripe page',
  { t: 'Confirmation by email', k: 'mail' }
])}
${steps([
  'On the website press <b>Support MWA | Donate</b>, then <b>Donate</b>.',
  'Under <b>How would you like to donate?</b> choose <b>One-off</b>.',
  'Enter your name and email address. The mobile number is optional. It helps MWA find your donation if you lose your reference.',
  'Choose the fund under <b>I would like to support</b>, and answer any extra question it asks.',
  'Press $25, $50, $100 or $250, or type your own amount. It can be from $1 to $100,000.',
  'Add a note if you like.',
  'Press the Stripe button. Check the amount on the Stripe page and enter your card there.',
  'Wait until the website says <b>payment confirmed</b>. You get an email with your donation reference.'
])}
<h2>Niaz for a specific event</h2>
${steps([
  'Choose <b>Niaz Contribution</b>, then <b>Niaz for a specific event</b>.',
  'Choose the <b>Event date</b>, then the event from the list.',
  'Tick the box if you want your name on the event’s public card.',
  'This kind of donation is one-off only.'
])}
${two(
  card(
    'Ask Khadim to prepare it',
    '<p>Say what you want to give to. Khadim collects your choices, shows them for you to check, then opens the Stripe page. Khadim never takes card details.</p>',
    'info'
  ),
  card(
    'Your card is safe',
    '<p>You type your card only on the Stripe page. MWA and Khadim never see the number. Never send card details by email or chat.</p>',
    'stop'
  )
)}
${TEST}`
  },
  {
    title: 'Give regularly',
    flows: ['recurring', 'stop-recurring'],
    body: `
<h2>Set up a recurring donation</h2>
${steps([
  'Open <b>Support MWA | Donate</b>.',
  'Choose <b>Recurring</b>, or <b>Both</b> to also give once today.',
  'Choose the fund. Niaz for a specific event cannot be recurring.',
  'Enter the <b>Recurring amount</b>, and the <b>Frequency</b>: weekly, fortnightly, monthly or yearly.',
  'Choose the <b>First recurring payment date</b>, from today up to one year ahead.',
  'Press the Stripe button and give your permission on the Stripe page.',
  'Wait for the message that your recurring donation is set up, and keep the email.'
])}
${table(
  ['You choose', 'What happens'],
  [
    [
      '<b>Recurring</b>',
      'Nothing is taken today, unless you choose today as the first date. Donations start on your date.'
    ],
    [
      '<b>Both</b>',
      'The one-off amount is paid now. The recurring amount starts on your date. The two amounts can be different.'
    ],
    ['Today as the first date', 'The first recurring donation is due today.']
  ]
)}
${card('It continues until you stop it', '<p>Recurring donations go to the same fund on the same schedule until they are cancelled. You get a notice by email.</p>', 'warn')}
<h2>Stop a recurring donation</h2>
${steps([
  'Open your donation email and press the private link to manage the donation.',
  'Check the fund, amount and frequency.',
  'Tick <b>I want to cancel my recurring donation</b>.',
  'Press <b>Confirm cancellation</b>. A confirmation email follows.'
])}
${two(
  card(
    'What cancelling does',
    '<p>It stops future donations. It does not return money already given, or a payment that is being processed.</p>',
    'info'
  ),
  card(
    'Lost the email?',
    `<p>Contact MWA at ${INFO} with your donation reference, or the name, email and date you used. An officer can cancel it for you.</p>`
  )
)}
<h2>Change the amount, date or card</h2>
<p>You cannot change a recurring donation. Cancel it with the steps above, then set up a new one.</p>`
  },
  {
    title: 'Receipts and problems',
    flows: ['receipt', 'problems'],
    body: `
<h2>Your confirmation</h2>
${list([
  'An email comes to the address you typed on the form. Check your junk folder.',
  'It shows your <b>donation reference</b>. Keep it, because it is the quickest way to find your donation.',
  `If it does not arrive, or you need another copy, write to ${INFO} with the name, email, amount and date.`,
  'Khadim cannot see donations or send receipts.'
])}
${card('Is it tax deductible?', `<p>The website does not say that donations are tax deductible. Please ask the Treasurer at ${INFO} before you rely on it.</p>`, 'warn')}
<h2>Messages after you pay</h2>
${table(
  ['Message', 'What it means', 'What to do'],
  [
    ['Payment confirmed', 'The payment worked.', 'Nothing. Keep the email.'],
    [
      'Confirming your payment',
      'The website is checking with Stripe.',
      'Wait a few seconds. Do not send it again.'
    ],
    [
      'Unable to check payment yet',
      'The payment may still have worked.',
      'Press <b>Check again</b>. Do not pay again.'
    ],
    [
      'Checkout cancelled',
      'You came back without paying.',
      'No payment was confirmed. Start again if you like.'
    ],
    [
      'Checkout expired',
      'The Stripe page was open too long.',
      'No payment was confirmed. Start again.'
    ],
    [
      'Recurring setup needs attention',
      'The payment or permission worked, but the schedule did not.',
      'Do not pay again. Contact MWA.'
    ]
  ]
)}
<h2>Other problems</h2>
${table(
  ['Problem', 'What to do'],
  [
    [
      'The card was refused',
      'Check the number, date and code. Try another card, or ask your bank.'
    ],
    ['I paid twice', `Write to ${INFO} with both references. MWA will check.`],
    [
      'I chose the wrong fund or amount',
      `Write to ${INFO} with your reference and what it should be.`
    ],
    [
      'No events are listed for my date',
      'There is no public programme that day. Try another date, or choose <b>General Niaz</b>.'
    ],
    [
      '“Enter an Australian mobile or an international number starting with +”',
      'Type the mobile again, or leave it empty.'
    ],
    [
      'I want to give cash or by bank transfer',
      `Contact MWA at ${INFO} or speak to the Treasurer at the centre. Use only bank details given to you by MWA.`
    ]
  ]
)}`
  }
];
export default guide({
  name: 'Donations',
  title: 'Donate to MWA',
  sub: 'Giving once, giving regularly, receipts and stopping a donation',
  covers: [
    'Website/website/donations.js',
    'Website/website/donation-fields.js',
    'Website/website/donations-manage.js',
    'Website/functions/donations.js'
  ],
  lead: 'You can support MWA once or regularly, and choose the fund it goes to. You do not need an account.',
  chart: ask(
    [
      ['Do you want to give money, not food?', 'Offer Niaz: press <b>Sponsor Niaz</b>'],
      ['Do you know which fund to choose?', 'See the funds: <b>page 2</b>'],
      ['Do you want to give only once?', 'Give regularly: <b>page 4</b>']
    ],
    'Give once: <b>page 3</b>'
  ),
  left: [
    'Have these ready',
    [
      'The fund and the amount',
      'Your name and email',
      'For Khums, your Marja and the type',
      'For Fitra, Syed or Non-Syed'
    ]
  ],
  right: [
    'Good to know',
    [
      'The form is in <b>test mode</b>. No real money moves yet.',
      'You type your card only on the Stripe page.',
      'Recurring donations continue until you cancel.'
    ]
  ],
  pages
});
