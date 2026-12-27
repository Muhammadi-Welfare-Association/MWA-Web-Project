import { card, list, pic, steps, table, two } from './layout.mjs';
import { ask, guide, line, MAIL } from './kit.mjs';
const INFO = MAIL('info'),
  SEC = 'the Membership Secretary';
const pages = [
  {
    title: 'Create your account',
    flows: ['create'],
    body: `
<p class="lead">A My MWA account is free and open to everyone. It is not a membership. You can apply for membership after your account is ready.</p>
${two(
  pic('m-create', 'Creating an account with email'),
  `<h2>With email or Google</h2>
${steps([
  'On the MWA website press <b>My MWA</b>, then <b>Create account</b>.',
  'Under <b>Create account with</b>, choose <b>Email</b>.',
  'Press <b>Continue with Google</b> if your email is a Google account. Or type your email address and continue.',
  'Enter the <b>6-digit code</b> we email you. It lasts 10 minutes. Check your junk folder too.',
  'Choose a password of <b>at least 12 characters</b> and type it twice. With Google you do not need a password.',
  'Enter your first and last name. A preferred name and suburb help us too.',
  'Tick the box about how your details are used and press <b>Activate community profile</b>.'
])}
<h2>With a mobile number</h2>
${steps([
  'Choose <b>Create account</b>, then <b>Mobile</b>.',
  'Enter your mobile number and press <b>Send mobile verification code</b>.',
  'Type the code from the text message and press <b>Verify mobile and continue</b>.',
  'Choose your password and complete your name.'
])}`,
  '192px 1fr'
)}
${two(
  card(
    'Use the details MWA already has',
    '<p>If you are already a member, sign up with the email and mobile on your MWA record. Then your membership can be connected quickly.</p>',
    'info'
  ),
  card(
    'Never share a code or password',
    '<p>MWA will never ask you for them, by phone, email or message. Khadim will never ask either.</p>',
    'stop'
  )
)}
${card('“The Membership Secretary needs to review your identity”', '<p>Your details match someone already on the MWA list. Nothing is wrong. The Membership Secretary checks it and connects the right record. You can still send and follow a membership application while you wait.</p>', 'warn')}`
  },
  {
    title: 'Sign in and passwords',
    flows: ['sign-in', 'password'],
    body: `
${two(
  `<h2>Sign in</h2>${steps([
    'Press <b>My MWA</b>, then <b>Sign in</b>.',
    'Choose <b>Mobile</b> or <b>Email</b>.',
    'Type your mobile or email and your password, and press <b>Sign in</b>. Or press <b>Continue with Google</b>.'
  ])}
<h2>Sign out</h2>${steps(['Press <b>Sign out</b> at the top of My MWA.', 'Always do this on a shared phone or computer.'])}
<h2>Forgot your password</h2>${steps([
    'Choose <b>Sign in</b>, then <b>Email</b>.',
    'Type your email address and press <b>Forgot password?</b>',
    'Open the email we send and follow the link.',
    'Choose a new password of at least 12 characters, then sign in.'
  ])}`,
  pic('m-signin', 'Signing in to My MWA'),
  '1fr 215px'
)}
<h2>Which way should I sign in?</h2>
${table(
  ['Your account', 'How to sign in or recover it'],
  [
    [
      'Made with Google',
      'Press <b>Continue with Google</b>. There is no MWA password to remember. A text message alone does not open it.'
    ],
    [
      'Has a verified email',
      'Use the email and password. Reset the password with <b>Forgot password?</b>'
    ],
    [
      'Has only a mobile number',
      'Use the mobile and password. If you forget the password press <b>Recover mobile-only account</b> and verify the mobile again.'
    ],
    ['Microsoft or Apple', 'Not available yet. Choose Email, Google or Mobile.']
  ]
)}
<h2>If you cannot sign in</h2>
${table(
  ['What happens', 'What to do'],
  [
    ['The password is refused', 'Check capital letters, then use <b>Forgot password?</b>'],
    [
      'No recovery email arrives',
      'Check your junk folder. Make sure it is the email on your account. You may have signed up with Google or your mobile.'
    ],
    [
      '“Your session changed. Sign in again.”',
      'You were signed out for safety, or someone else signed in on the same device. Sign in again.'
    ],
    [
      '“Finish secure sign-in”',
      'Your contact is verified but there is no password yet. Choose one and press <b>Open My MWA</b>.'
    ],
    ['Nothing works', `Contact ${SEC} at ${INFO}.`]
  ]
)}`
  },
  {
    title: 'Your email and mobile',
    flows: ['add-contact', 'change-contact', 'lost-one'],
    body: `
<p class="lead">You need both a verified email and a verified mobile before you can apply for membership. They also keep your account safe.</p>
${two(
  `<h2>Add an email</h2>${steps([
    'In My MWA press <b>Email</b>.',
    'Type the email address and press <b>Email me a 6-digit code</b>.',
    'Type the code and press <b>Verify email</b>.'
  ])}`,
  `<h2>Add a mobile</h2>${steps([
    'In My MWA press <b>Mobile sign-in</b>.',
    'Type your mobile number and press <b>Text me a code</b>.',
    'Type the code and press <b>Verify mobile</b>.'
  ])}`
)}
<h2>Change your email or mobile</h2>
${line(
  [
    { t: 'Open <b>Email</b> or <b>Mobile sign-in</b>', k: 'start' },
    'Press <b>Change my email</b> or <b>Change my mobile</b>',
    'Confirm your password, or Google',
    'Type the code sent to the new one',
    { t: 'Sign in again', k: 'good' }
  ],
  96
)}
${steps([
  'Press <b>Email</b> or <b>Mobile sign-in</b>, then <b>Change my email</b> or <b>Change my mobile</b>.',
  'Enter your account password. With a Google account, Google asks you to confirm it is you.',
  'Type the new email or mobile and ask for a code.',
  'Type the code. The change is made, and you sign in again.'
])}
${two(
  card(
    'Rules that protect you',
    list([
      'Change only <b>one at a time</b>.',
      'After one changes, the other is locked for <b>7 days</b>.',
      'Add and verify an email before you change your mobile.',
      'We email you when a change is made.'
    ])
  ),
  card(
    '“If this was not you”',
    `<p>If you get a message about a change you did not make, contact ${SEC} <b>straight away</b>.</p>`,
    'stop'
  )
)}
<h2>If you have lost one or both</h2>
${table(
  ['You have lost', 'What to do'],
  [
    [
      'Only your mobile',
      'Sign in with your email, then change the mobile yourself with the steps above.'
    ],
    ['Only your email', 'Sign in with your mobile and password, then change the email yourself.'],
    [
      'One of them, and the other is locked',
      `Wait until the 7 days end, or see ${SEC} in person if you need it sooner.`
    ],
    ['Both', `See ${SEC} in person.`]
  ]
)}`
  },
  {
    title: 'Connect a membership you have',
    flows: ['connect'],
    body: `
<p class="lead">If you joined MWA before My MWA existed, connect that membership. Please do not apply again.</p>
${ask(
  [
    ['Are your email and mobile verified?', 'Verify both first: page 4'],
    [
      'Does My MWA show <b>Is this your membership?</b>',
      'Press <b>Ask the Secretary to connect my existing membership</b>'
    ],
    ['Is it your name and number?', 'Press <b>This is not mine</b>']
  ],
  'Tick the box and press <b>Connect my membership</b>',
  74
)}
${two(
  `<h2>When My MWA finds it</h2>
${steps([
  'Open <b>My membership</b>. You see <b>Is this your membership?</b> with a name and number.',
  'Check that they are yours.',
  'Tick <b>This is my own membership</b>.',
  'Press <b>Connect my membership</b>.'
])}
<h2>When My MWA does not find it</h2>
${steps([
  'Under <b>Already an MWA member?</b> press <b>Ask the Secretary to connect my existing membership</b>.',
  'Add your membership number if you know it, and any email or mobile you used before.',
  'Press <b>Send request</b>.',
  'The Secretary contacts you using the details on your membership record, or asks to see you in person.'
])}`,
  pic('m-reclaim', 'My MWA found a matching membership'),
  '1fr 192px'
)}
${two(
  card(
    'Nothing changes',
    '<p>Your membership number, join date and standing stay the same. It costs nothing to connect.</p>'
  ),
  card(
    '“Your request was not accepted”',
    '<p>Something was missing, or no record was found. Send another request with more detail, or apply for membership if you were never a member.</p>',
    'warn'
  )
)}`
  },
  {
    title: 'Apply for membership',
    flows: ['apply', 'referees'],
    body: `
${line([
  { t: 'Fill in the form', k: 'start', who: 'Applicant' },
  { t: 'Checks your two referees', who: 'Secretary' },
  { t: 'Decides', k: 'dec', who: 'Executive Committee' },
  { t: 'Pay the fee', who: 'Applicant' },
  { t: 'You are a member', k: 'good' }
])}
${two(
  card(
    'You can join if you',
    list([
      'are 18 or over',
      'have lived in NSW as a permanent resident for 6 months or more',
      'follow Ithna Ashari Islam',
      'agree to follow the MWA Constitution and code of conduct'
    ])
  ),
  card(
    'Have these ready',
    list([
      'Your street address, suburb and postcode',
      'The date you started living in NSW',
      'Details of two MWA members as referees',
      'Any past MWA membership',
      'Other organisations you belong to'
    ]),
    'info'
  )
)}
${two(
  pic('m-apply', 'The start of the form'),
  `<h2>Fill in the form</h2>
${steps([
  'Sign in to <b>My MWA</b> and open <b>My membership</b>. Your email and mobile must both be verified.',
  'Under <b>Referral pathway</b>, choose how many members you know.',
  'Find each referee (see below).',
  'Complete your address, age, the date you started living in NSW, and any past MWA membership.',
  'Add other organisations if you have any, up to three. Press <b>Add an organisation</b>.',
  'Read the privacy notice and tick the box.',
  'Tick each declaration and type your full name as your signature.',
  'Press <b>Submit membership application</b>.'
])}
${card('Finish later', '<p>Press <b>Save and finish later</b>. Your answers and referees are kept for <b>90 days</b> and open on any device. You tick the privacy box again when you apply.</p>', 'info')}`,
  '200px 1fr'
)}
<h2>Referees</h2>
${table(
  ['Your choice', 'What happens'],
  [
    [
      '<b>I know two existing MWA members</b>',
      'For each one, type a name, email, mobile or membership number and press <b>Find referee</b>. Then press <b>Select as referee</b>. The Secretary checks them. You do not need a meeting.'
    ],
    [
      '<b>I know one member and need help with a second</b>',
      'Name the one you know, send the form, then come to MWA to meet the Secretary, who helps with the second.'
    ],
    [
      '<b>I need help finding two referrers</b>',
      'Send the form without names and come to MWA to meet the Secretary.'
    ]
  ]
)}`
  },
  {
    title: 'After you apply',
    flows: ['status', 'withdraw', 'privacy'],
    body: `
<h2>Follow your application</h2>
<p>Open <b>My membership</b> to see <b>Application status</b>. We also email you at each step.</p>
${table(
  ['What My MWA says', 'What it means', 'What you do'],
  [
    [
      'MWA is checking your two referees',
      'The Secretary is speaking to them.',
      'Nothing. If MWA rings you about referees, please call back.'
    ],
    [
      'Please come to MWA personally to meet the Secretary',
      'You named fewer than two referees, or one was not accepted.',
      'Come and meet the Secretary, who will help.'
    ],
    [
      'EC approval is recorded. Activation is awaiting verified payment',
      'The Executive Committee said yes.',
      'Pay the fee shown: page 8.'
    ],
    [
      'Your EC approval is retained. An officer must issue the new year’s fee',
      'You were approved, but a new membership year started before you paid.',
      'Wait for the new amount, then pay. You do not apply again.'
    ],
    [
      'You can apply again from a date',
      'The application was not approved.',
      'Apply again after that date, which is 12 months later. You may talk to the Membership Secretary.'
    ],
    [
      'You can start a new application below',
      'Your last application was withdrawn or has closed.',
      'Start again when you are ready.'
    ]
  ]
)}
<h2>Withdraw your application</h2>
${two(
  steps([
    'Open <b>My membership</b> and press <b>Withdraw my application</b>.',
    'Give a reason if you want to. Only MWA officers see it.',
    'Press <b>Yes, withdraw my application</b>. Press <b>Keep my application</b> if you change your mind.'
  ]),
  card(
    'Good to know',
    '<p>You can withdraw any time before the decision. Your application does not go to the Executive Committee. Your account stays open and you can apply again later.</p>',
    'info'
  )
)}
<h2>Your privacy</h2>
${list([
  'Everyone must accept the <b>privacy notice</b> before applying. It says why MWA collects your details and who uses them.',
  'If the notice cannot be loaded you cannot apply yet. Press <b>Try again</b>.',
  'Creating an account does not sign you up for membership invitations.',
  'Only officers who look after membership can see your application. Khadim cannot see it.'
])}
${card('How long does it take?', `<p>There is no fixed time. The Executive Committee decides after both referees are checked. If you have waited a while, contact ${SEC} at ${INFO}.</p>`)}`
  },
  {
    title: 'Pay your membership fee',
    flows: ['pay', 'pay-other'],
    body: `
<p class="lead">The fee is <b>$140 a year</b>. There is no joining fee. You pay only after your application is approved, or when your renewal is issued. Nothing is taken automatically.</p>
${two(
  pic('m-renew', 'Paying in My MWA'),
  `<h2>Pay in My MWA</h2>
${steps([
  'Sign in and open <b>My membership</b>.',
  'Check the amount and the period.',
  'Press <b>Pay securely with Stripe</b> and enter your card on the Stripe page.',
  'Come back to My MWA. It says <b>Payment verified. Your membership is active.</b>'
])}
<h2>Pay from the reminder email</h2>
${steps(['Press the private link in the email. You do not need to sign in.', 'Check the name and amount, then pay by card.'])}`,
  '235px 1fr'
)}
<h2>Pay for yourself or someone else on the Donate form</h2>
${steps([
  'On the website open <b>Support MWA | Donate</b> and choose <b>Membership Fee</b>.',
  'Enter the <b>member’s</b> mobile or email, and the member’s surname. Press <b>Find member</b>.',
  'Check the name, year and amount. Tick <b>This is the member I want to pay for</b>.',
  'Enter your own email for the confirmation and press <b>Pay membership fee with Stripe</b>.'
])}
<h2>Pay MWA directly</h2>
<p>You can pay by <b>cash, EFTPOS or bank transfer</b>. Ask the Treasurer or Secretary for the details. The President, Secretary or Treasurer checks the payment and records it, and then your membership is active.</p>
<h2>If something looks wrong</h2>
${table(
  ['Message', 'What to do'],
  [
    [
      'Payment has not yet been verified',
      'Wait a minute and press <b>Check Stripe payment status</b>. Please do not pay again.'
    ],
    ['A payment is already recorded', 'Refresh the page, or contact MWA before you pay again.'],
    [
      'MWA needs to review the payment',
      'Contact the Treasurer or Membership Secretary. Please do not pay again.'
    ],
    ['Payment not completed, or cancelled', 'No money was taken. You can start again.'],
    ['Online payment is not enabled yet', 'Pay by cash, EFTPOS or bank transfer.'],
    [
      'Find member finds nobody',
      'Both details must match the MWA record. Try the other contact, or check the surname.'
    ]
  ]
)}`
  },
  {
    title: 'Renew, or come back',
    flows: ['renew', 'suspended', 'return'],
    body: `
<h2>The membership year</h2>
${line(
  [
    { t: '<b>30 June</b><br>The year ends', k: 'step' },
    { t: '<b>July</b><br>Still a member. Please pay', k: 'good' },
    { t: '<b>From 1 August</b><br>Suspended until you pay', k: 'dec' },
    { t: '<b>From 1 October</b><br>Membership ends', k: 'stop' }
  ],
  92
)}
${table(
  ['When', 'What happens'],
  [
    [
      'Before 30 June',
      'Renewal opens in My MWA and MWA emails you. If you pay early, the new year still starts on 1 July. Your current year does not change.'
    ],
    ['1 July to 31 July', 'A month of grace. You are still a member. Please pay.'],
    [
      '1 August to 30 September',
      'Your membership is <b>suspended</b>. Member benefits stop. Paying the fee makes you active again.'
    ],
    ['From 1 October', 'Your membership <b>ends</b>. To return, follow the steps below.']
  ]
)}
${two(
  `<h2>Renew</h2>${steps(['Open <b>My membership</b> and find <b>Annual membership renewal</b>.', 'If it says renewal has not opened, come back nearer the end of June.', 'When the fee is issued, check the amount and pay: page 8.'])}`,
  card(
    'Important',
    list([
      'There is no automatic renewal charge.',
      'Your number and join date never change.',
      'Honorary members pay no fee.',
      `Finding it hard to pay? Talk to ${SEC} early.`
    ]),
    'warn'
  )
)}
<h2>Come back after your membership ended</h2>
${line([
  { t: 'Explain in My MWA', k: 'start', who: 'Member' },
  { t: 'Confirms the amount', who: 'Treasurer' },
  { t: 'Pay it', who: 'Member' },
  { t: 'Approves your return', who: 'Officer' },
  { t: 'Active again', k: 'good' }
])}
${steps([
  'Sign in and open <b>My membership</b>. Find <b>Request membership reinstatement</b>.',
  'Explain briefly why it lapsed and press <b>Submit reinstatement explanation</b>. Do not include identity document numbers.',
  'Wait while an officer checks what is owing.',
  'Pay the amount shown. It is any fee recorded as unpaid, plus this year’s fee. You pay nothing for the years in between.',
  'Wait for approval by an office bearer. Payment alone does not bring you back.'
])}
<p>You keep your old number. You do not need referees or a new application. If you have no My MWA account, contact ${SEC}, who can start it for you and send a private link to pay.</p>`
  },
  {
    title: 'Card, receipts and your record',
    flows: ['card', 'receipts', 'history', 'benefits', 'corrections', 'mailing-choices'],
    body: `
${two(
  `<div class="phones">${pic('m-member', 'Your page', 'width:165px')}${pic('m-card', 'Your card', 'width:150px')}</div>`,
  `<h2>Your digital card</h2>
${steps(['Open <b>My membership</b>.', 'Press <b>Show fresh membership card</b>.', 'Show the code. It works for <b>5 minutes</b>, then press the button again.'])}
<p>Scanning it shows only that your membership is current. It does not show your details, and it does not prove who you are.</p>
<h2>Your receipts</h2>
${steps(['Press <b>Payments</b>, then <b>Show my receipts</b>.', 'Press <b>Download receipt</b> to save it as a PDF.'])}
<p>Receipts are also emailed. <b>No longer valid</b> means that money was returned to you.</p>`,
  '335px 1fr'
)}
${table(
  ['You want to', 'Where to find it'],
  [
    [
      'See past payments',
      'Press <b>Payments</b>, then <b>Load payment history</b>. Only your own payments are shown.'
    ],
    [
      'See what you have done with MWA',
      'Press <b>Activity</b>. It lists forms, enquiries and bookings in your name. Some older ones may be missing.'
    ],
    [
      'Reply about reciting at a programme',
      'Press <b>Reciting</b>, shown when MWA asks you to confirm a programme. Choose <b>Going</b> or <b>Not going</b>. Your past recitations are listed there too.'
    ],
    ['See your number, status and category', 'Press <b>My membership</b>.'],
    [
      'See member benefits',
      'They are listed on <b>My membership</b>, with a <b>View benefit</b> button. They stop while a membership is suspended.'
    ],
    [
      'Correct your name, address, join date or a receipt',
      `Tell ${SEC} at ${INFO}. You can change only your email and mobile yourself.`
    ],
    [
      'Stop membership invitation emails',
      'Press <b>Unsubscribe</b> at the bottom of the email. No sign-in is needed. Tick the membership box on any MWA form if you change your mind.'
    ],
    [
      'Stop renewal reminders',
      'These are about your own membership, so they continue until your fee is paid or your membership ends.'
    ]
  ]
)}
${card('Something looks wrong?', `<p>Write to ${INFO} with your membership number and what should change. Never send a password, a code or your card number.</p>`, 'info')}`
  },
  {
    title: 'Voting, office and questions',
    flows: ['eligibility'],
    body: `
<h2>Can I vote or hold office?</h2>
<p>My MWA shows three badges: <b>AGM / EGM Vote</b>, <b>EC Election Vote</b> and <b>Hold Office</b>. A tick means yes. Press a badge to see the reason, or how long is left.</p>
${table(
  ['To do this', 'You need'],
  [
    [
      'Vote at a general meeting or EC election',
      'To be an Ordinary member for at least 12 months, with everything owing paid.'
    ],
    ['Hold office', 'To be an Ordinary member in good standing for two years in a row.'],
    ['Honorary members', 'Pay no fee, but do not vote at general meetings or hold office.'],
    [
      'The badge says “Review required”',
      'An officer needs to check your history first. Contact the Membership Secretary.'
    ]
  ]
)}
<h2>Questions and answers</h2>
${table(
  ['Question', 'Answer'],
  [
    [
      'Is an account the same as a membership?',
      'No. Anyone can have an account. You become a member after approval and payment.'
    ],
    [
      'Can my family share one account or membership?',
      'No. Each adult has their own account and their own membership.'
    ],
    ['Can my child join?', 'Members must be 18 or over.'],
    [
      'Do I have to be a member to take part?',
      'No. Programmes, hall bookings, registrations and donations are open to everyone.'
    ],
    [
      'Can I apply without email or a smartphone?',
      `See ${SEC} at MWA. They can help you in person.`
    ],
    [
      'Can I get my fee back?',
      'Ask the Treasurer or Membership Secretary. Khadim cannot look at payments.'
    ],
    ['I paid twice by mistake', `Do not pay again. Contact ${SEC} at ${INFO}.`],
    [
      'Why do you not know my status, Khadim?',
      'Khadim sees only public information. Sign in to My MWA to see your own.'
    ],
    ['Is the fee a donation?', 'No. It is a membership payment and has its own receipt.'],
    [
      'When does my membership start?',
      'When your payment is verified. The year always ends on 30 June.'
    ],
    ['Who can I talk to?', `The Membership Secretary, at ${INFO} or in person at MWA.`]
  ]
)}`
  }
];
export default guide({
  name: 'My MWA and Membership',
  title: 'My MWA and Membership',
  sub: 'Your account, joining, paying, renewing and getting help',
  covers: [
    'Website/website/MyMwa.jsx',
    'Website/website/MyMwaSignIn.jsx',
    'Website/website/CommunityContacts.jsx',
    'Website/website/ContactSecurity.jsx',
    'Website/website/MembershipApplication.jsx',
    'Website/website/MembershipRenewal.jsx',
    'Website/website/MembershipReinstatement.jsx',
    'Website/website/MembershipPayment.jsx',
    'Website/website/membership-fee.js',
    'Website/website/MembershipCard.jsx'
  ],
  lead: 'Everything happens in <b>My MWA</b>, your own page on the MWA website. It works on a phone, tablet or computer.',
  chart: ask(
    [
      ['Do you have a My MWA account?', 'Create one: <b>page 2</b>'],
      ['Are you an MWA member already?', 'Apply to join: <b>page 6</b>'],
      ['Is it connected to your account?', 'Connect it: <b>page 5</b>'],
      ['Is your membership still current?', 'Ask to come back: <b>page 9</b>']
    ],
    'Pay or renew: <b>page 8</b>',
    70
  ),
  left: [
    'Membership at a glance',
    [
      'The fee is <b>$140 a year</b>, with no joining fee.',
      'The year runs from 1 July to 30 June.',
      'You pay only after approval.'
    ]
  ],
  right: [
    'Good to know',
    [
      'An account is not a membership.',
      'Please connect an old membership. Do not apply twice.',
      'Never share your password or a code.'
    ]
  ],
  pages
});
