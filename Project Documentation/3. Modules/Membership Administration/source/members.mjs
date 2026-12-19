import { book, calendar, card, flow, list, pic, steps, table, two } from './layout.mjs';
const contact =
  'Contact the Membership Secretary at <b>info@muhammadiwelfare.org.au</b>, or speak to them at MWA.';
const pages = [
  {
    title: 'Members’ Guide',
    sub: 'Join, renew and manage your MWA membership online',
    body: () => `
<p class="lead">Everything happens in <b>My MWA</b>, your own page on the MWA website. It works on a phone, tablet or computer.</p>
<h2>Where do I start?</h2>
${flow({
  cols: 4,
  rows: 5,
  rowH: 85,
  nodes: [
    { id: 'a', c: 1.5, r: 0, t: '<b>Open My MWA on the MWA website</b>', k: 'start', w: 250 },
    { id: 'q1', c: 1.5, r: 1, t: 'Do you have a My MWA account?', k: 'dec', w: 230 },
    { id: 'c', c: 3, r: 1, t: 'Create one: <b>page 2</b>' },
    { id: 'q2', c: 1.5, r: 2, t: 'Are you an MWA member already?', k: 'dec', w: 230 },
    { id: 'ap', c: 3, r: 2, t: 'Apply to join: <b>page 3</b>' },
    { id: 'q3', c: 1.5, r: 3, t: 'Is your membership still current?', k: 'dec', w: 230 },
    { id: 're', c: 3, r: 3, t: 'Ask to return: <b>page 6</b>' },
    { id: 'ok', c: 0.6, r: 4, t: '<b>Pay or renew:</b> page 4', k: 'good', w: 200 },
    { id: 'my', c: 2.4, r: 4, t: '<b>Use My MWA:</b> page 5', k: 'good', w: 200 }
  ],
  edges: [
    ['a', 'q1'],
    ['q1', 'c', 'No'],
    ['c', 'q2', '', { path: 'diag' }],
    ['q1', 'q2', 'Yes'],
    ['q2', 'ap', 'No'],
    ['q2', 'q3', 'Yes'],
    ['q3', 're', 'No'],
    ['q3', 'ok', 'Yes'],
    ['q3', 'my', 'Yes']
  ]
})}
${two(
  card('Membership at a glance', list(['The fee is <b>$140 a year</b>. There is no joining fee.', 'The year runs from 1 July to 30 June.', 'You pay only after your application is approved.', 'Paying is never automatic. MWA does not set up a recurring charge.'])),
  card('An account is not a membership', '<p>Anyone in the community can have a My MWA account. You become a member after the Executive Committee approves your application and your fee is paid.</p>', 'warn')
)}
<h2>Contents</h2>
<nav class="toc">${pages
      .slice(1)
      .map((p, i) => `<a href="#p${i + 2}">${p.title}<span>Page ${i + 2}</span></a>`)
      .join('')}</nav>
${card('About the pictures', '<p>The screens are real. Every person, number and contact shown in them is made up.</p>', 'info')}`
  },
  {
    title: 'Create your account',
    body: `
${two(
  pic('m-create', 'Creating an account with email'),
  `${steps([
    'Open <b>My MWA</b> and choose <b>Create account</b>.',
    'Choose <b>Mobile</b> or <b>Email</b>. With email you can press <b>Continue with Google</b>, or type another address.',
    'Enter the <b>6-digit code</b> we send you. An email code lasts 10 minutes. Check your junk folder too.',
    'Enter your name and choose a password of <b>at least 12 characters</b>. With Google you do not need one.',
    'Add and verify your other contact. You need <b>both</b> an email and a mobile before you can apply.'
  ])}
${card('Keep it safe', list(['Never share your password or a code. MWA will never ask for them.', 'On a shared phone or computer, press <b>Sign out</b>.']), 'stop')}
${card('Use the details MWA already has', '<p>If you are a member, sign up with the email and mobile on your MWA record. That makes connecting your membership quick.</p>', 'info')}`,
  '192px 1fr'
)}
<h2>Already an MWA member?</h2>
${flow({
  cols: 4,
  rows: 2,
  rowH: 94,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Verify the email and mobile MWA has for you', k: 'start', h: 60 },
    { id: 'q', c: 1.1, r: 0, t: 'Does My MWA show <b>Is this your membership?</b>', k: 'dec', w: 170 },
    { id: 'y', c: 2.5, r: 0, t: 'Check the name and number, tick the box and press <b>Connect my membership</b>', w: 210 },
    { id: 'n', c: 1.1, r: 1, t: 'Press <b>Ask the Secretary to connect my existing membership</b>', w: 190, h: 60 },
    { id: 's', c: 2.5, r: 1, t: 'The Secretary contacts you, or asks to see you', w: 210 },
    { id: 'ok', c: 3.1, r: 0.5, t: '', w: 1, h: 1 }
  ].filter((n) => n.id !== 'ok'),
  edges: [
    ['a', 'q'],
    ['q', 'y', 'Yes'],
    ['q', 'n', 'No'],
    ['n', 's']
  ]
})}
${two(
  pic('m-reclaim', 'My MWA found a matching membership'),
  `${card('Nothing changes', '<p>Your membership number, join date and standing stay the same. There is nothing to pay to connect it.</p>')}
${card('Please do not apply again', '<p>If you are already a member, connect your membership. A second application only causes delays.</p>', 'warn')}
${card('Not yours?', '<p>Press <b>This is not mine</b>.</p>', 'info')}`,
  '192px 1fr'
)}`
  },
  {
    title: 'Apply for membership',
    body: `
${flow({
  cols: 4,
  rows: 4,
  rowH: 83,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Fill in the form in My MWA', k: 'start', who: 'Applicant' },
    { id: 'q', c: 1, r: 0, t: 'Know two MWA members?', k: 'dec' },
    { id: 'n2', c: 2.2, r: 0, t: 'Name them as your referees. No meeting is needed', w: 190 },
    { id: 'v', c: 2.2, r: 1, t: 'Checks your two referees', who: 'Secretary', w: 190 },
    { id: 'm', c: 1, r: 1, t: 'Come and meet the Secretary, who will help', h: 58 },
    { id: 'q2', c: 2.2, r: 2, t: 'Approved?', k: 'dec', who: 'Executive Committee', w: 190 },
    { id: 'no', c: 0.6, r: 2, t: 'We email you. You can apply again after 12 months', k: 'stop', w: 200 },
    { id: 'p', c: 2.2, r: 3, t: 'Pay the $140 fee', who: 'Applicant', w: 190 },
    { id: 'ok', c: 0.6, r: 3, t: '<b>You are a member!</b><br>You get your own membership number', k: 'good', w: 220 }
  ],
  edges: [
    ['a', 'q'],
    ['q', 'n2', 'Yes'],
    ['q', 'm', 'No'],
    ['n2', 'v'],
    ['m', 'v'],
    ['v', 'q2'],
    ['q2', 'no', 'No'],
    ['q2', 'p', 'Yes'],
    ['p', 'ok']
  ]
})}
${two(
  pic('m-apply', 'The start of the application form'),
  `${two(
    card('You can join if you', list(['are 18 or over', 'have lived in NSW as a permanent resident for 6 months or more', 'follow Ithna Ashari Islam', 'agree to the MWA Constitution and code of conduct'])),
    card('Have these ready', list(['Your address', 'The date you started living in NSW', 'The name, email, mobile or membership number of your referees', 'Any past MWA membership, and other organisations you belong to']))
  )}
<h2>Filling in the form</h2>
${steps([
    'Choose how many members you know.',
    'For each referee, type their details and press <b>Find referee</b>. Then press <b>Select as referee</b>.',
    'Answer the questions and read the privacy notice.',
    'Tick the declarations and type your full name.',
    'Press <b>Submit membership application</b>.'
  ])}
${card('Need more time?', '<p>Press <b>Save and finish later</b>. Your answers are kept for 90 days and open on any device.</p>', 'info')}`,
  '235px 1fr'
)}
${two(
  card('After you apply', '<p>We email you at each step. You can also see the status in My MWA. If we ring about referees, please call back.</p>'),
  card('Changed your mind?', '<p>Press <b>Withdraw my application</b> any time before the decision. Your account stays open.</p>', 'warn')
)}`
  },
  {
    title: 'Pay or renew',
    body: `
<h2>Your membership year</h2>
${calendar(false)}
<h2>Four ways to pay</h2>
${flow({
  cols: 4,
  rows: 2,
  rowH: 100,
  nodes: [
    { id: 'a', c: 0, r: 0, t: '<b>In My MWA</b><br>Press <b>Pay securely with Stripe</b>', w: 162, h: 70 },
    { id: 'b', c: 1, r: 0, t: '<b>Reminder email</b><br>Press the private link. No sign-in', w: 162, h: 70 },
    { id: 'c', c: 2, r: 0, t: '<b>Donate form</b><br>Choose <b>Membership Fee</b>', w: 162, h: 70 },
    { id: 'd', c: 3, r: 0, t: '<b>Directly to MWA</b><br>Cash, EFTPOS or bank transfer', w: 162, h: 70 },
    { id: 'ok', c: 0.9, r: 1, t: '<b>Card payments</b> are confirmed online', k: 'good', w: 240 },
    { id: 'of', c: 3, r: 1, t: 'An officer confirms it', who: 'Officer', w: 162 }
  ],
  edges: [
    ['a', 'ok'],
    ['b', 'ok'],
    ['c', 'ok'],
    ['d', 'of']
  ]
})}
${two(
  pic('m-renew', 'Paying your renewal in My MWA'),
  `${card('Paying for someone else', '<p>On the Donate form choose <b>Membership Fee</b>. Enter the <b>member’s</b> mobile or email, and surname, then press <b>Find member</b>. Check the name and amount before you pay. This is a membership payment, not a donation.</p>')}
${card('Your receipt', '<p>We email you a numbered receipt. You can also download it in My MWA: open <b>Payments</b>, then <b>Show my receipts</b>.</p>', 'info')}
${card('Please do not pay twice', '<p>If you are not sure a payment worked, press <b>Check Stripe payment status</b>, or ask us.</p>', 'warn')}
${card('If you miss the fee', list(['<b>July:</b> you are still a member. Please pay.', '<b>From 1 August:</b> suspended. Paying makes you active again.', '<b>From 1 October:</b> your membership ends.']), 'stop')}
${card('Finding it hard to pay?', '<p>Please talk to the Membership Secretary early. We would like to help.</p>')}`,
  '262px 1fr'
)}`
  },
  {
    title: 'Use My MWA',
    body: `
${two(
  `<div class="phones">${pic('m-member', 'Your My MWA page', 'width:180px')}${pic('m-card', 'Your digital card', 'width:165px')}</div>`,
  `${table(
    ['Button', 'What it is for'],
    [
      ['<b>My membership</b>', 'Your number, status, card, eligibility and renewal'],
      ['<b>Payments</b>', 'Your receipts and past payments'],
      ['<b>Activity</b>', 'Forms, enquiries and bookings in your name'],
      ['<b>Email</b>', 'Change your email'],
      ['<b>Mobile sign-in</b>', 'Add or change your mobile'],
      ['<b>Sign out</b>', 'Finish, above all on a shared device']
    ]
  )}
${card('Your digital card', '<p>Press <b>Show fresh membership card</b>. The code works for five minutes, then press it again. Scanning it shows only that your membership is current, not your details.</p>')}
${card('Your benefits', '<p>Any benefits you qualify for are listed on your membership page.</p>', 'info')}`,
  '372px 1fr'
)}
<h2>Can I vote?</h2>
${flow({
  cols: 4,
  rows: 1,
  rowH: 80,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Ordinary member for 12 months?', k: 'dec' },
    { id: 'b', c: 1, r: 0, t: 'All money due is paid?', k: 'dec' },
    { id: 'c', c: 2, r: 0, t: '<b>You can vote</b>', k: 'good' },
    { id: 'd', c: 3, r: 0, t: 'Holding office needs two years in a row in good standing', w: 160 }
  ],
  edges: [
    ['a', 'b', 'Yes'],
    ['b', 'c', 'Yes']
  ]
})}
${card('Your eligibility badges', '<p>My MWA shows three badges: <b>AGM / EGM Vote</b>, <b>EC Election Vote</b> and <b>Hold Office</b>. A tick means yes. Press a badge to see the reason, or how long is left. “Review required” means an officer needs to check your history.</p>', 'info')}
<h2>Find your receipts</h2>
${pic('m-receipts', 'Open Payments, then press Show my receipts. Each receipt can be saved as a PDF.', 'width:420px;margin:0 auto')}`
  },
  {
    title: 'Come back, or get help',
    body: `
<h2>Coming back after your membership ended</h2>
${flow({
  cols: 5,
  rows: 1,
  rowH: 88,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Explain briefly in My MWA', k: 'start', who: 'Member', w: 122 },
    { id: 'b', c: 1, r: 0, t: 'Confirms the amount', who: 'Treasurer', w: 122 },
    { id: 'c', c: 2, r: 0, t: 'Pay it', who: 'Member', w: 122 },
    { id: 'd', c: 3, r: 0, t: 'Approves your return', who: 'Officer', w: 122 },
    { id: 'e', c: 4, r: 0, t: '<b>Active again</b>, same number', k: 'good', w: 122 }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'd'],
    ['d', 'e']
  ]
})}
${two(
  card('What to expect', list(['You pay any fee recorded as unpaid, plus this year’s fee. You pay nothing for the years in between.', 'Paying does not bring you back by itself. An office-bearer must approve.', 'You do not need referees or a new application.'])),
  card('No My MWA account?', '<p>Contact the Membership Secretary. They can start your return and send you a private link to pay.</p>', 'info')
)}
<h2>If something goes wrong</h2>
${table(
  ['Problem', 'What to do'],
  [
    ['Forgot my password', 'Choose <b>Sign in</b> and <b>Email</b>, type your email, then press <b>Forgot password?</b>'],
    ['The code did not arrive', 'Check your junk folder, wait a minute, then press <b>Send another code</b>'],
    ['New phone number or email', 'Open <b>Mobile sign-in</b> or <b>Email</b>. Change one at a time. The other is then locked for seven days'],
    ['Lost both my phone and email', 'See the Membership Secretary in person. They can give you a recovery code that lasts 24 hours'],
    ['My details or receipts look wrong', 'Please tell the Membership Secretary'],
    ['I got a warning about a change I did not make', 'Contact the Membership Secretary <b>straight away</b>']
  ]
)}
${two(
  card('Need a person?', `<p>${contact}</p>`),
  card('No computer or smartphone?', '<p>You do not need My MWA to stay a member. Pay at MWA or with the link in your email, and ask the Secretary for help.</p>', 'info')
)}`
  }
];
pages[0].body = pages[0].body();
export default book({ title: 'MWA Membership - Members’ Guide', name: 'My MWA Membership', pages });
