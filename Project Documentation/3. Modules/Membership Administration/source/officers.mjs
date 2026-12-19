import { book, calendar, card, flow, go, list, pic, steps, table, two, who } from './layout.mjs';
const Y = '<span class="yes">● Does</span>',
  V = '<span class="see">○ Views</span>',
  N = '–';
const key = (fill, stroke, text) =>
  `<span><i class="key" style="background:${fill};border-color:${stroke}"></i>${text}</span>`;
const PS = 'President or Secretary',
  PT = 'President or Treasurer';
const pages = [
  {
    title: 'Officers’ Guide',
    sub: 'For the President, Secretary, Treasurer and Super Admin',
    body: () => `
<p class="lead">This guide shows each Membership task as a picture or a flowchart. Open it at the task you are doing. Sign in to the Admin Console, then choose <b>Membership Management</b>.</p>
<h2>A membership from start to finish</h2>
${flow({
  cols: 5,
  rows: 3,
  rowH: 84,
  nodes: [
    { id: 'apply', c: 0, r: 0, t: 'Applies in My MWA', k: 'start', who: 'Applicant' },
    { id: 'check', c: 1, r: 0, t: 'Two referees checked', who: 'Secretary' },
    { id: 'ec', c: 2, r: 0, t: 'Approved?', k: 'dec', who: 'Executive Committee' },
    { id: 'pay', c: 3, r: 0, t: 'Pays $140', who: 'Applicant' },
    { id: 'active', c: 4, r: 0, t: '<b>Active member</b>', k: 'good' },
    { id: 'renew', c: 4, r: 1, t: 'Renews each year, from 1 April', who: 'Member' },
    { id: 'susp', c: 3, r: 1, t: 'Not paid: suspended 1 August', k: 'stop', who: 'Automatic' },
    { id: 'end', c: 2, r: 1, t: 'Still not paid: ends 1 October', k: 'stop', who: 'Automatic' },
    { id: 'ret', c: 1, r: 1, t: 'Asks to return and pays', who: 'Member' },
    { id: 'yes', c: 0, r: 1, t: 'Approves the return', who: 'Officer' },
    { id: 'back', c: 0.5, r: 2, t: '<b>Active again</b>, with the same number and join date', k: 'good', w: 210 }
  ],
  edges: [
    ['apply', 'check'],
    ['check', 'ec'],
    ['ec', 'pay', 'Yes'],
    ['pay', 'active'],
    ['active', 'renew'],
    ['renew', 'susp'],
    ['susp', 'end'],
    ['end', 'ret'],
    ['ret', 'yes'],
    ['yes', 'back']
  ]
})}
<div class="legend"><b>How to read the charts</b> ${key('#173a35', '#173a35', 'Start')} ${key('#fff', '#8fb9aa', 'Step')} ${key('#f7e7bb', '#c79a2b', 'Question')} ${key('#e5edf5', '#8eaac4', 'Email')} ${key('#0b6b5d', '#0b6b5d', 'Done')} ${key('#f6e3df', '#c07a6a', 'Stops or needs care')} <span>The label on a box says who does it.</span></div>
<h2>Contents</h2>
<nav class="toc">${pages
      .slice(1)
      .map((p, i) => `<a href="#p${i + 2}">${p.title}<span>Page ${i + 2}</span></a>`)
      .join('')}</nav>
${card('About the pictures', '<p>The screens are real. Every person, number and contact shown in them is made up.</p>', 'info')}`
  },
  {
    title: 'Who can do what',
    body: `
<p>Your access comes from two things: the <b>modules</b> ticked for you in Admin Team, and the <b>office</b> recorded for you (President, Secretary or Treasurer). If a page in this guide is missing from your screen, ask the Super Admin.</p>
${table(
  ['Task', 'Secretary', 'President', 'Treasurer', 'Super Admin'],
  [
    ['Meet applicants, check referees, record the EC decision', Y, Y, Y, Y],
    ['Verify cash, EFTPOS and bank payments, and activate', Y, Y, Y, Y],
    ['Record fee calls; start a return for someone without My MWA', Y, V, V, V],
    ['Propose what to do with a payment on hold', V, V, Y, V],
    ['Approve or refuse that proposal', Y, Y, V, V],
    ['Confirm the amount for a returning member', Y, Y, Y, Y],
    ['Give final approval for a return', Y, Y, Y, Y],
    ['Send invitations to existing members', Y, Y, V, V],
    ['Record invitation phone calls', Y, V, V, V],
    ['Early contact change: face-to-face check', Y, N, N, N],
    ['Early contact change: approval', N, Y, Y, N],
    ['Prepare a merge of two accounts or memberships', Y, V, V, V],
    ['Decide the fees in a merge', N, N, Y, N],
    ['Approve the merge', N, N, N, Y],
    ['Prepare a Membership Drive campaign', Y, V, V, V],
    ['Confirm and send the campaign', Y, Y, V, V],
    ['Publish new privacy notice wording', Y, Y, Y, V]
  ],
  'matrix'
)}
<p>Each task also needs its module. For example, approving a return needs both <b>Finance</b> and <b>Approval</b> access.</p>
<h2>Four jobs that always need more than one person</h2>
${flow({
  cols: 4,
  rows: 2,
  rowH: 92,
  nodes: [
    { id: 'a', c: 0, r: 0, t: '<b>Payment on hold</b><br>Proposes what to do', who: 'Treasurer' },
    { id: 'a2', c: 0, r: 1, t: 'Approves', k: 'good', who: PS },
    { id: 'b', c: 1, r: 0, t: '<b>Merging records</b><br>Prepares it', who: 'Secretary' },
    { id: 'b2', c: 1, r: 1, t: 'Approves', k: 'good', who: 'Super Admin' },
    { id: 'c', c: 2, r: 0, t: '<b>Early contact change</b><br>Checks identity', who: 'Secretary' },
    { id: 'c2', c: 2, r: 1, t: 'Approves', k: 'good', who: PT },
    { id: 'd', c: 3, r: 0, t: '<b>Lost phone and email</b><br>Checks identity', who: 'Secretary' },
    { id: 'd2', c: 3, r: 1, t: 'Approves', k: 'good', who: PT }
  ],
  edges: [
    ['a', 'a2'],
    ['b', 'b2'],
    ['c', 'c2'],
    ['d', 'd2']
  ]
})}
${card('Why two people?', '<p>These jobs move money or give someone access to an account. A second person protects the member, MWA and you.</p>', 'info')}`
  },
  {
    title: 'Find your way around',
    body: `
${two(
  pic('o-dashboard', 'The Dashboard opens first. Press a line to open the right page.'),
  `${card('Start every visit here', steps(['Open the <b>Admin Console</b>, then <b>Membership Management</b>.', 'Look at <b>Needs action</b>. Each line shows how many are waiting.', 'Press a line. The right page opens.', 'Press <b>Count again</b> when you finish, to refresh the numbers.']))}
${card('What the numbers mean', list(['<b>Total members</b> is paid, not paid, suspended and honorary added together.', '<b>Ended</b> memberships are shown apart.', 'You only see lines for pages you can open. Money needs Finance access.', '“Could not be counted” means try again later. A part count is never shown.']), 'info')}`,
  '1.1fr 1fr'
)}
<h2>The seven areas</h2>
${table(
  ['Area', 'Pages inside', 'Use it to'],
  [
    ['<b>Dashboard</b>', 'Dashboard', 'See what needs action today'],
    [
      '<b>People</b>',
      'Community Database, Community review, Membership Register, Sources, Duplicates, Identity help, Invitations',
      'Find someone, fix records, connect members to My MWA'
    ],
    [
      '<b>Admissions</b>',
      'Applications &amp; referrals, Privacy notice, Historical admissions, Import &amp; review',
      'Handle new applications and old registers'
    ],
    [
      '<b>Finance</b>',
      'Fees, Payments &amp; activation, Payments on hold, Fee follow-up, Fees in merges, Benefits',
      'Record payments, follow up fees, sort out problems'
    ],
    ['<b>Standing</b>', 'Reinstatements, Eligibility reviews', 'Bring members back, review voting eligibility'],
    [
      '<b>Engagement</b>',
      'Election eligibility &amp; history, Membership Drive',
      'Check who can vote, invite new people'
    ],
    ['<b>Reports</b>', 'Reports, Exports', 'View and download lists']
  ]
)}`
  },
  {
    title: 'Applications, start to finish',
    body: `
${go('Admissions', 'Applications &amp; referrals')}
${flow({
  cols: 4,
  rows: 8,
  rowH: 91,
  nodes: [
    { id: 's', c: 0.5, r: 0, t: '<b>Sends the form in My MWA</b><br>Email and mobile both verified', k: 'start', who: 'Applicant', w: 220 },
    { id: 'm1', c: 2.5, r: 0, t: 'Email: application received', k: 'mail', who: 'Automatic', w: 210 },
    { id: 'q1', c: 0.5, r: 1, t: 'Named two existing members?', k: 'dec', w: 220 },
    { id: 'meet', c: 2.5, r: 1, t: 'Meet the applicant in person and record the meeting', who: 'Secretary', w: 210 },
    { id: 'find', c: 2.5, r: 2, t: 'Help arrange the missing referees', who: 'Secretary', w: 210 },
    { id: 'ver', c: 0.5, r: 2, t: 'Check each referee', who: 'Secretary', w: 220 },
    { id: 'q2', c: 0.5, r: 3, t: 'Both referees accepted?', k: 'dec', w: 220 },
    { id: 'm2', c: 2.5, r: 3, t: 'Email: a referee could not be confirmed. A meeting is now needed', k: 'mail', who: 'Automatic', w: 210 },
    { id: 'ec', c: 0.5, r: 4, t: 'Considers the application', who: 'Executive Committee', w: 220 },
    { id: 'q3', c: 0.5, r: 5, t: 'Approved?', k: 'dec', w: 220 },
    { id: 'no', c: 2.5, r: 5, t: 'Email: not approved. Can apply again 12 months after the decision', k: 'stop', who: 'Automatic', w: 210 },
    { id: 'm3', c: 0.5, r: 6, t: 'Email: approved and ready to pay', k: 'mail', who: 'Automatic', w: 220 },
    { id: 'pay', c: 2.5, r: 6, t: 'Pays the fee', who: 'Applicant', w: 210 },
    { id: 'ok', c: 2.5, r: 7, t: '<b>Active member</b>, with a permanent number', k: 'good', w: 210 }
  ],
  edges: [
    ['s', 'm1'],
    ['s', 'q1'],
    ['q1', 'meet', 'No'],
    ['meet', 'find'],
    ['q1', 'ver', 'Yes'],
    ['find', 'ver'],
    ['ver', 'q2'],
    ['q2', 'm2', 'No'],
    ['m2', 'meet', '', { path: 'side' }],
    ['q2', 'ec', 'Yes'],
    ['ec', 'q3'],
    ['q3', 'no', 'No'],
    ['q3', 'm3', 'Yes'],
    ['m3', 'pay'],
    ['pay', 'ok']
  ]
})}
<div class="three" style="margin-top:-74px"><div style="grid-column:1/3;height:62px"></div><div></div>
${card('Who can apply', list(['Aged 18 or over', 'Permanent NSW resident for at least 6 months', 'Follower of Ithna Ashari Islam', 'Agrees to the Constitution and code of conduct']))}
${card('Withdrawing', '<p>The applicant can withdraw in My MWA until the EC decides. They can apply again straight away, but not after a third withdrawal within 12 months.</p>')}
${card('Honorary membership', '<p>It is awarded, not applied for: an EC nomination, then a general meeting resolution. No fee, no vote and no office.</p>', 'info')}
</div>`
  },
  {
    title: 'Referees and the EC decision',
    body: `
${two(
  `<h2>1. Check each referee</h2>${steps([
    'Open the application and read <b>Application form answers</b>. Anything to check is marked.',
    'If a referee is missing, search by name, choose the member, and save with <b>Save nominee</b>.',
    'Contact the referee.',
    'Choose <b>Verify existing nominee</b> or <b>Not verified</b>. Add a short note, tick the box and press <b>Save referee review</b>.'
  ])}${card('Referee rules', list(['Two different people are always needed.', 'At least one must be an Ordinary Member.', 'Refusing, removing or replacing one means an in-person meeting first.']), 'warn')}`,
  pic('o-referee', 'Checking a referee')
)}
${two(
  pic('o-decision', 'Recording the Executive Committee’s decision'),
  `<h2>2. Record the EC decision</h2>${steps([
    'The EC decides at its meeting. This form only records it.',
    'Choose the decision. Enter the <b>resolution date</b> and <b>reference</b>, such as “EC minutes item 4”.',
    'Add an internal note if needed. The applicant never sees it.',
    'Press <b>Record EC decision</b>. The applicant is emailed.'
  ])}`
)}
<h2>When an applicant is short of referees</h2>
${flow({
  cols: 4,
  rows: 1,
  rowH: 84,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Choose <b>Needs referees, longest waiting first</b>', k: 'start', who: 'Secretary' },
    { id: 'b', c: 1, r: 0, t: 'Phone them. Any answer?', k: 'dec' },
    { id: 'c', c: 2, r: 0, t: 'Press <b>No answer? Send an email</b>' },
    { id: 'd', c: 3, r: 0, t: 'Try again later. One email a day at most' }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'c', 'No'],
    ['c', 'd']
  ]
})}
${two(
  card('In-person meeting', '<p>Choose <b>Record completed in-person meeting</b>, the date and a short summary. Leave out identity numbers and private details. Recording a meeting resets earlier referee checks.</p>'),
  card('Emails to the applicant', '<p>Each application lists its emails and whether they were sent. If one could not be sent, it says why, so you can phone instead.</p>', 'info')
)}`
  },
  {
    title: 'Payment, activation and receipts',
    body: `
${go('Finance', 'Payments &amp; activation')}
${flow({
  cols: 4,
  rows: 4,
  rowH: 84,
  nodes: [
    { id: 'a', c: 0, r: 0.5, t: 'EC approval recorded', k: 'start' },
    { id: 'q', c: 1, r: 0.5, t: 'How do they pay?', k: 'dec' },
    { id: 'card', c: 2, r: 0, t: 'By card in My MWA', who: 'Applicant' },
    { id: 'man', c: 2, r: 1, t: 'Cash, EFTPOS or bank transfer', who: 'Applicant' },
    { id: 'auto', c: 3, r: 0, t: 'Card payment checked', who: 'Automatic' },
    { id: 'ver', c: 3, r: 1, t: 'Checks the money arrived, then records it', who: 'Officer' },
    { id: 'm', c: 3, r: 2, t: 'Does it all match?', k: 'dec' },
    { id: 'hold', c: 1.8, r: 2, t: 'Payment on hold: <b>see page 9</b>', k: 'stop' },
    { id: 'ok', c: 3, r: 3, t: '<b>Membership active</b>', k: 'good' },
    { id: 'rec', c: 1.8, r: 3, t: 'Numbered receipt emailed', k: 'mail', who: 'Automatic' }
  ],
  edges: [
    ['a', 'q'],
    ['q', 'card', '', { path: 'vh' }],
    ['q', 'man', '', { path: 'vh' }],
    ['card', 'auto'],
    ['man', 'ver'],
    ['auto', 'm', '', { path: 'side' }],
    ['ver', 'm'],
    ['m', 'hold', 'No'],
    ['m', 'ok', 'Yes'],
    ['ok', 'rec']
  ]
})}
${two(
  pic('o-payments', 'Recording a payment that did not come by card'),
  `<h2>Cash, EFTPOS or bank transfer</h2>${steps([
    'Open the person’s line and choose the <b>Method</b>.',
    'Enter the receipt or bank reference, the date received and the amount.',
    'For a bank transfer, first find the money on the MWA bank statement. Use the reference shown there.',
    'Tick the box and press <b>Verify payment and activate membership</b>.'
  ])}
${card('Never enter', '<p>Card numbers, bank account numbers, or a payment you have not checked.</p>', 'stop')}
${card('Receipts', list(['Numbered like <b>MWA-M-2027-000214</b>.', 'The member and the person who paid each get a copy.', 'Members can download theirs in My MWA, under Payments.', 'Receipts that could not be emailed wait in <b>Fee follow-up</b>.']), 'info')}`,
  '1.15fr 1fr'
)}`
  },
  {
    title: 'The membership year',
    body: `
<p class="lead">The year runs from <b>1 July to 30 June</b>. The annual fee is <b>$140</b>. There is no joining fee and no late fee.</p>
${calendar(true)}
${flow({
  cols: 4,
  rows: 4,
  rowH: 88,
  nodes: [
    { id: 'a', c: 0, r: 0, t: '<b>1 April</b><br>Next year’s bill is issued', k: 'start', who: 'Automatic' },
    { id: 'r', c: 1, r: 0, t: 'Reminder emails, with a link to pay', k: 'mail', who: 'Automatic' },
    { id: 'q1', c: 2, r: 0, t: 'Paid by 30 June?', k: 'dec' },
    { id: 'ok1', c: 3, r: 0, t: '<b>New year starts 1 July</b>', k: 'good' },
    { id: 'q2', c: 2, r: 1, t: 'Paid in July?', k: 'dec' },
    { id: 'ok2', c: 3, r: 1, t: '<b>Stays active</b>', k: 'good' },
    { id: 'sus', c: 2, r: 2, t: '<b>1 August</b><br>Suspended and emailed', k: 'stop', who: 'Automatic' },
    { id: 'q3', c: 1, r: 2, t: 'Paid before 1 October?', k: 'dec' },
    { id: 'ok3', c: 0, r: 2, t: '<b>Active again</b>', k: 'good' },
    { id: 'end', c: 1, r: 3, t: '<b>1 October</b><br>Ended and emailed', k: 'stop', who: 'Automatic' },
    { id: 'ret', c: 2, r: 3, t: 'Can ask to return: <b>see page 10</b>' }
  ],
  edges: [
    ['a', 'r'],
    ['r', 'q1'],
    ['q1', 'ok1', 'Yes'],
    ['q1', 'q2', 'No'],
    ['q2', 'ok2', 'Yes'],
    ['q2', 'sus', 'No'],
    ['sus', 'q3'],
    ['q3', 'ok3', 'Yes'],
    ['q3', 'end', 'No'],
    ['end', 'ret']
  ]
})}
${two(
  card('Ways a member can pay', list(['<b>My MWA:</b> sign in and pay by card.', '<b>Link in the reminder email:</b> no sign-in needed.', '<b>Donate form:</b> choose <b>Membership Fee</b>, then enter the member’s mobile or email, and surname. Family can pay this way too.', '<b>Cash, EFTPOS or bank transfer:</b> an officer records it.'])),
  card('Fee rules', list(['The annual fee cannot be waived.', 'Paying early does not change the current year.', 'A renewal that is not clear waits for an officer in <b>Payments &amp; activation</b>.', 'Honorary members pay no fee.']), 'info')
)}
${card('Changing the fee for a future year', '<p>Go to <b>Finance › Fees</b> and record the amounts the EC approved, with the approval reference. Past years never change. If the EC ever approves a daily late fee, members need six months’ notice: by 1 February for a 1 August start.</p>', 'warn')}`
  },
  {
    title: 'Fee follow-up and phone calls',
    body: `
${go('Finance', 'Fee follow-up')}
<p>Most members get reminder emails. The phone list shows those who <b>cannot be emailed</b>, so the Secretary can call them.</p>
${flow({
  cols: 4,
  rows: 2,
  rowH: 94,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Open the <b>Phone list</b>', k: 'start', who: 'Secretary' },
    { id: 'b', c: 1, r: 0, t: 'Call. First confirm who you are speaking to' },
    { id: 'q', c: 2, r: 0, t: 'Did you speak to them?', k: 'dec' },
    { id: 'n', c: 3, r: 0, t: 'Try again another day' },
    { id: 'h', c: 2, r: 1, t: 'Explain the ways to pay: <b>see page 7</b>' },
    { id: 'r', c: 1, r: 1, t: 'Press <b>Record a call</b>. Choose the date and result', h: 60 },
    { id: 'p', c: 0, r: 1, t: '<b>Leaves the list once paid</b>', k: 'good', who: 'Automatic' }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'q'],
    ['q', 'n', 'No'],
    ['q', 'h', 'Yes'],
    ['h', 'r'],
    ['r', 'p']
  ]
})}
${two(
  pic('o-followup', 'The phone list. Only the Secretary can record calls.'),
  `${card('When to call', list(['Once before 30 June', 'Once in July', 'A final call in September']))}
${card('Results you can record', list(['Spoke to them', 'No answer', 'Will pay', 'Wrong number', 'Asked not to be called: stop calling']), 'info')}
${card('On the phone', list(['<b>Never take card details.</b>', 'Never ask for a password or code.', 'Confirm who the person is before adding a new email to their record.']), 'stop')}`,
  '1.3fr 1fr'
)}
<h2>The rest of the page</h2>
${table(
  ['Section', 'What it is for', 'What to do'],
  [
    [
      '<b>Tell them about a suspension or ending</b>',
      'Members who could not be emailed when it happened',
      'Phone them, then mark them as told'
    ],
    [
      '<b>Returning members</b>',
      'People whose membership ended and who have no My MWA account',
      'Press <b>Start a return</b> (page 10)'
    ],
    [
      '<b>Receipts not emailed</b>',
      'Receipts held because there is no usable email',
      'Print it for them, then mark it as done'
    ],
    [
      '<b>All unpaid fees</b>',
      'Everyone who owes, with the last reminder and last call',
      'Use it to check one person, or everyone without an account'
    ]
  ]
)}`
  },
  {
    title: 'Payments on hold',
    body: `
${go('Finance', 'Payments on hold')}
<p>A card payment goes on hold when it does not match, or when it was refunded or disputed. Nothing more happens to it until two people agree what to do.</p>
${flow({
  cols: 4,
  rows: 5,
  rowH: 92,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Payment goes on hold', k: 'start', who: 'Automatic' },
    { id: 'b', c: 1, r: 0, t: 'Reads <b>Why</b> and checks the payment in Stripe', who: 'Treasurer' },
    { id: 'q', c: 2, r: 0, t: 'Clear what happened?', k: 'dec' },
    { id: 'n', c: 3, r: 0, t: 'Press <b>Keep on hold with a note</b>' },
    { id: 'p', c: 2, r: 1, t: 'Presses <b>Propose what to do</b> and gives a reason', who: 'Treasurer' },
    { id: 'd', c: 1, r: 1, t: 'Agrees?', k: 'dec', who: PS, w: 156 },
    { id: 'r', c: 0, r: 1, t: 'Stays on hold, with the reason', k: 'stop' },
    { id: 'acc', c: 0.5, r: 2, t: '<b>Accept the payment</b><br>Everything is checked again', w: 200 },
    { id: 'ret', c: 2.5, r: 2, t: '<b>The money went back</b><br>Only if Stripe confirms it', w: 200 },
    { id: 'ok', c: 0.5, r: 3, t: '<b>The payment counts</b>', k: 'good', w: 200 },
    { id: 'un', c: 2.5, r: 3, t: 'The fee becomes unpaid again', k: 'stop', who: 'Automatic', w: 200 },
    { id: 'ph', c: 2.5, r: 4, t: 'Phones the member, from the list <b>Money returned: please phone</b>', who: 'Secretary', w: 230 }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'q'],
    ['q', 'n', 'No'],
    ['q', 'p', 'Yes'],
    ['p', 'd'],
    ['d', 'r', 'No'],
    ['d', 'acc', 'Yes'],
    ['d', 'ret', 'Yes'],
    ['acc', 'ok'],
    ['ret', 'un'],
    ['un', 'ph']
  ]
})}
${two(
  pic('o-holds', 'A payment waiting for the Treasurer'),
  `${card('Remember', list(['Nobody can approve their own proposal.', 'A payment that does not match cannot be forced through.', 'A part refund or an open dispute stays on hold.', 'Do not write card or bank details in a note.']), 'warn')}`,
  '1.15fr 1fr'
)}
${card('If money was returned and the member still does not pay', '<p>The membership does not end by itself. From 1 October the Secretary or President can choose <b>Let the membership end</b>.</p>')}`
  },
  {
    title: 'Suspension, ending and returning',
    body: `
${table(
  ['Standing', 'When', 'What it means'],
  [
    ['<b>Active</b>', 'The fee is paid, or it is July', 'A current member. Voting and benefits have their own rules'],
    ['<b>Suspended</b>', 'From 1 August, if the fee is unpaid', 'No member benefits. Paying the full fee makes it active again'],
    ['<b>Ended</b>', 'From 1 October, if still unpaid', 'Must ask to return. Keeps the same number and join date']
  ]
)}
<h2>How someone returns after their membership ended</h2>
${flow({
  cols: 4,
  rows: 6,
  rowH: 90,
  nodes: [
    { id: 'q', c: 1.5, r: 0, t: 'Do they have a My MWA account?', k: 'dec', w: 230 },
    { id: 'm', c: 0.4, r: 1, t: 'Sends an explanation in My MWA', who: 'Member', w: 220 },
    { id: 's', c: 2.6, r: 1, t: 'Opens <b>Fee follow-up</b>, presses <b>Start a return</b> and records the explanation', who: 'Secretary', w: 240, h: 60 },
    { id: 'd', c: 1.5, r: 2, t: 'Opens <b>Standing › Reinstatements</b>, checks the amount and issues it', who: 'Treasurer', w: 280 },
    { id: 'p1', c: 0.4, r: 3, t: 'Pays in My MWA', who: 'Member', w: 220 },
    { id: 'p2', c: 2.6, r: 3, t: 'Pays by private email link, cash, EFTPOS or bank transfer', who: 'Member', w: 240 },
    { id: 'a', c: 1.5, r: 4, t: 'Reads the explanation, checks the payment and presses <b>Approve reinstatement</b>', who: 'Officer', w: 290 },
    { id: 'ok', c: 1.5, r: 5, t: '<b>Active again</b>, with the same number and join date', k: 'good', w: 290 }
  ],
  edges: [
    ['q', 'm', 'Yes', { path: 'hv' }],
    ['q', 's', 'No', { path: 'hv' }],
    ['m', 'd'],
    ['s', 'd'],
    ['d', 'p1'],
    ['d', 'p2'],
    ['p1', 'a'],
    ['p2', 'a'],
    ['a', 'ok']
  ]
})}
${two(
  card('What they pay', list(['The fees recorded as unpaid, plus this year’s annual fee.', 'Nothing for the years in between, when they were not a member.', 'The full amount. The membership fee cannot be waived.'])),
  card('Please note', list(['Paying does not bring the membership back by itself. An office-bearer must approve.', 'No new application and no referees are needed.', 'A suspension for another reason is never lifted by a payment.']), 'warn')
)}
${card('Telling the member', '<p>The system emails each member once when they are suspended and once when their membership ends. Anyone who cannot be emailed appears in <b>Fee follow-up</b>, for the Secretary to phone.</p>', 'info')}`
  },
  {
    title: 'Invite existing members to My MWA',
    body: `
${go('People', 'Invitations')}
<p>Use this to ask current members who have no account yet to join My MWA and connect their membership.</p>
${flow({
  cols: 4,
  rows: 3,
  rowH: 98,
  nodes: [
    { id: 'a', c: 0, r: 0, t: '<b>1. Check the list</b><br>Fix missing or shared contacts', k: 'start', who: 'Secretary', h: 62 },
    { id: 'b', c: 1, r: 0, t: '<b>2. Pilot group</b><br>About 10 people, 15 at most', who: PS, h: 62, w: 158 },
    { id: 'c', c: 2, r: 0, t: 'Did the pilot go well?', k: 'dec' },
    { id: 'd', c: 3, r: 0, t: '<b>Everyone else</b><br>300 at most per send', who: PS, h: 62, w: 158 },
    { id: 'fix', c: 2, r: 1, t: 'Fix the problem first', k: 'stop' },
    { id: 'e', c: 3, r: 1, t: 'Connected after two weeks?', k: 'dec' },
    { id: 'ok', c: 3, r: 2, t: '<b>Done</b>', k: 'good' },
    { id: 'r', c: 2, r: 2, t: '<b>3. Reminders</b><br>Two at most, two weeks apart', k: 'mail', who: PS, w: 158, h: 62 },
    { id: 'p', c: 1, r: 2, t: '<b>4. Phone list</b><br>Still not connected', who: 'Secretary', h: 62 },
    { id: 'z', c: 0, r: 2, t: 'Press <b>Record a call</b> and choose the result', h: 62 }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'd', 'Yes'],
    ['c', 'fix', 'No'],
    ['d', 'e'],
    ['e', 'ok', 'Yes'],
    ['e', 'r', 'No', { path: 'diag' }],
    ['r', 'p'],
    ['p', 'z']
  ]
})}
${two(
  pic('o-invites', 'Nothing is sent until you tick the box and press Send'),
  card('Before you press Send', list(['Open <b>See who will be emailed</b> and read the names.', 'Check the number on the button.', 'Members who cannot be emailed go to the phone list.', '“Does not want to use My MWA” ends all contact about it.']), 'warn'),
  '1.2fr 1fr'
)}
<h2>What the member does next</h2>
${flow({
  cols: 4,
  rows: 2,
  rowH: 90,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Creates a My MWA account', k: 'start', who: 'Member' },
    { id: 'b', c: 1, r: 0, t: 'Verifies email and mobile', who: 'Member' },
    { id: 'q', c: 2, r: 0, t: 'Do both, and the name, match one record?', k: 'dec', h: 68, w: 158 },
    { id: 'ok', c: 3, r: 0, t: '<b>Confirms and is connected</b>', k: 'good', who: 'Member' },
    { id: 'h', c: 2, r: 1, t: 'Goes to <b>Identity help</b>: next page', k: 'stop' }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'q'],
    ['q', 'ok', 'Yes'],
    ['q', 'h', 'No']
  ]
})}
${card('Nothing changes for the member', '<p>The membership number, join date and standing stay the same, and there is nothing to pay to connect. Members who do not want an account can still pay without one.</p>', 'info')}`
  },
  {
    title: 'Identity help and lost contacts',
    body: `
${go('People', 'Identity help')}
<h2>Someone says “I am already a member”</h2>
<div class="over">${flow({
      cols: 4,
      rows: 3,
      rowH: 100,
      nodes: [
        { id: 'a', c: 0, r: 0, t: 'Press <b>Review identity request</b>', k: 'start', who: 'Secretary' },
        { id: 'b', c: 1, r: 0, t: 'Find the member record' },
        { id: 'c', c: 2, r: 0, t: 'Check who they are, face to face or by a contact on the old record', h: 66, w: 152 },
        { id: 'q', c: 3, r: 0, t: 'Sure it is them?', k: 'dec' },
        { id: 'rej', c: 2, r: 1, t: '<b>Reject.</b> They can ask again or apply', k: 'stop' },
        { id: 'q2', c: 3, r: 1, t: 'Are the contacts in My MWA right?', k: 'dec' },
        { id: 'wait', c: 2, r: 2, t: '<b>Ask the person to update My MWA first</b>' },
        { id: 'ok', c: 3, r: 2, t: '<b>Link this membership</b>', k: 'good' }
      ],
      edges: [
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'q'],
        ['q', 'rej', 'No', { path: 'diag' }],
        ['q', 'q2', 'Yes'],
        ['q2', 'wait', 'No', { path: 'diag' }],
        ['q2', 'ok', 'Yes']
      ]
    })}<div class="card info" style="left:0;bottom:22px;width:325px"><h3>When you link</h3>${list(['The contacts come from My MWA. You never type them in.', 'The number, join date and standing stay the same.', 'A record that already has an account is refused. See page 13.'])}</div></div>
<h2>Someone cannot wait, or has lost everything</h2>
<p>Members change one contact at a time. The other one is then locked for seven days. Two officers can allow it sooner, under <b>Contact approvals</b>.</p>
${flow({
  cols: 4,
  rows: 3,
  rowH: 94,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Meets them face to face and checks who they are', k: 'start', who: 'Secretary', h: 60 },
    { id: 'b', c: 1, r: 0, t: 'Opens <b>New request</b> and chooses what they need', who: 'Secretary', h: 60 },
    { id: 'c', c: 2, r: 0, t: 'Approves within 24 hours', who: PT, w: 152 },
    { id: 'q', c: 3, r: 0, t: 'Lost phone <b>and</b> email?', k: 'dec' },
    { id: 'n', c: 2, r: 1, t: '<b>Makes the change in My MWA</b> within 24 hours', k: 'good', who: 'Member', h: 60, w: 160 },
    { id: 'y', c: 3, r: 1, t: 'Shows the <b>one-time recovery code</b> and hands it over', who: 'Secretary', h: 60, w: 156 },
    { id: 'z', c: 3, r: 2, t: '<b>Uses it</b> within 24 hours to open the account', k: 'good', who: 'Member', h: 60, w: 156 }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'q'],
    ['q', 'n', 'No', { path: 'diag' }],
    ['q', 'y', 'Yes'],
    ['y', 'z']
  ]
}).replace('class="flow"', 'class="flow" style="margin-bottom:-192px"')}
<div style="width:330px;position:relative">${card('Keep accounts safe', list(['Give the recovery code only to the person, face to face. Never by phone, message or email.', 'The member enters it in My MWA under <b>Having trouble signing in?</b>', 'You never need their password. They set their own.', 'Admin Console accounts cannot use this route.']), 'stop')}</div>`
  },
  {
    title: 'Duplicates and merging',
    body: `
${go('People', 'Duplicates')}
<p>Use this when one person has two records, and at least one has a My MWA account or a membership.</p>
${flow({
  cols: 4,
  rows: 6,
  rowH: 94,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Enters both person IDs', k: 'start', who: 'Secretary' },
    { id: 'b', c: 1, r: 0, t: 'Presses <b>Check both records</b>', who: 'Secretary' },
    { id: 'q', c: 2, r: 0, t: 'Two My MWA accounts?', k: 'dec' },
    { id: 'k', c: 3, r: 0, t: 'Asks the person which one to keep', who: 'Secretary' },
    { id: 'c', c: 2, r: 1, t: 'Reads <b>What will change</b>, then presses <b>Send for approval</b>', who: 'Secretary', w: 190 },
    { id: 'q2', c: 2, r: 2, t: 'Two memberships, with fees paid on both?', k: 'dec', w: 200 },
    { id: 't', c: 0.5, r: 2, t: 'Opens <b>Finance › Fees in merges</b> and decides any extra payment', who: 'Treasurer', w: 210 },
    { id: 't1', c: 0, r: 3, t: '“MWA keeps it”' },
    { id: 't2', c: 1, r: 3, t: '“Return it to the payer”' },
    { id: 's', c: 2, r: 4, t: 'Approve the merge?', k: 'dec', who: 'Super Admin', w: 190 },
    { id: 'no', c: 3.06, r: 4, t: '<b>Rejected.</b> Nothing changes', k: 'stop', w: 130 },
    { id: 'ok', c: 2, r: 5, t: '<b>One record.</b> It can be undone for 30 days', k: 'good', w: 210 }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'q'],
    ['q', 'k', 'Yes'],
    ['q', 'c', 'No'],
    ['k', 'c', '', { path: 'vh' }],
    ['c', 'q2'],
    ['q2', 't', 'Yes'],
    ['t', 't1'],
    ['t', 't2'],
    ['t1', 's', '', { path: 'vh' }],
    ['t2', 's', '', { path: 'vh' }],
    ['q2', 's', 'No'],
    ['s', 'no', 'No'],
    ['s', 'ok', 'Yes']
  ]
})}
${two(
  card('What stays', list(['The membership with the <b>earlier joining date</b>. If that one has ended and the other is current, the current one stays.', 'The sign-in account the person chose. They must have used it in the last 30 days.', 'All payments and receipts. Nothing is deleted.'])),
  card('Good to know', list(['A request runs out after 14 days.', 'The Treasurer and Super Admin must be different people from whoever did the earlier steps.', 'An extra payment is returned outside this system. The Treasurer then records the date and reference.']), 'warn')
)}
${card('It may say no', '<p>A merge is refused while there is an open application or return, a payment on hold, an open identity request, or a contact shared with someone else. Sort that out first, then try again.</p>', 'info')}`
  },
  {
    title: 'Membership Register',
    body: `
${go('People', 'Membership Register')}
${two(
  pic('o-register', 'Searching the register, with one member open'),
  `<h2>Find a member</h2>${steps(['Type a name, membership number or old member ID. With Community access you can also use an exact email or mobile.', 'Narrow the list by <b>Standing</b>, <b>Category</b>, <b>My MWA</b> or <b>Year joined</b>.', 'Press <b>Open</b> beside the name.'])}
${card('What you will see', list(['<b>Joining:</b> application date, referees and EC decision', '<b>Fees and Receipts:</b> with Finance access', '<b>Contact history:</b> emails and calls', '<b>Changes:</b> what happened and when', '<b>Notes</b> from officers']))}`,
  '1.35fr 1fr'
)}
${two(
  card('Writing a note', list(['Keep it factual and short, up to 1,000 characters.', 'Notes cannot be changed or deleted.', 'Members do not see them, but could ask to under privacy law.']), 'warn'),
  card('Membership numbers', list(['Look like <b>MWA-0041</b> and are given automatically after EC approval.', 'Are permanent and never given to anyone else.', 'Searching a merged number opens the membership that was kept.']), 'info')
)}
<h2>Community Database or Membership Register?</h2>
${table(
  ['', 'Community Database', 'Membership Register'],
  [
    [
      '<b>Who is in it</b>',
      'Everyone MWA knows: members, sponsors and people who filled in a form',
      'Only people with a membership'
    ],
    [
      '<b>Use it to</b>',
      'Find a person, see how they take part, add someone new',
      'Check standing, fees, joining details and receipts'
    ],
    [
      '<b>Waiting work</b>',
      '<b>Community review</b> lists forms that could not be matched. Add the person, link them or dismiss it',
      'The Dashboard shows unpaid fees and applications'
    ]
  ]
)}
${card('Old registers', '<p>Past records come in through <b>Admissions › Import &amp; review</b>, using the template there. The page shows conflicts for you to decide before anything is saved. In <b>Historical admissions</b>, an approver confirms someone’s original joining details.</p>')}`
  },
  {
    title: 'Reports and exports',
    body: `
${go('Reports', 'Reports')}
${two(
  pic('o-report', 'The EC summary for a finished year, with made-up numbers'),
  `<h2>View a report</h2>${steps(['Choose the <b>Report</b>.', 'Set the dates, year or standing.', 'Press <b>Show report</b>.'])}
<h2>Download it</h2>${steps(['Choose the <b>Format</b>.', 'Give your reason.', 'Tick the box and press <b>Download</b>.'])}
${card('Downloads', list(['You need Export access and an office.', 'Each one is logged with your reason.', 'The file has personal details. Keep it safe, and delete it when you are done.']), 'warn')}`,
  '1.1fr 1fr'
)}
${table(
  ['Report', 'What it answers', 'Formats'],
  [
    ['<b>Renewal arrears</b>', 'Who owes a fee, how much and for how long', 'Excel, CSV'],
    ['<b>Application progress</b>', 'Where each application is, and how long it has waited', 'Excel, CSV'],
    ['<b>New members</b>', 'Who joined between two dates', 'Excel, CSV'],
    ['<b>Receipt register</b>', 'Every receipt issued between two dates. Needs Finance access', 'Excel, CSV, PDF'],
    ['<b>EC summary</b>', 'The year in numbers, ready for a meeting', 'Excel, CSV, PDF'],
    ['<b>Recruitment results</b>', 'How the Membership Drive is going. Needs Drive access', 'On screen']
  ]
)}
<h2>Which page do I need?</h2>
${flow({
  cols: 4,
  rows: 2,
  rowH: 70,
  nh: 44,
  nodes: [
    { id: 'q', c: 0, r: 0.5, t: 'What do you need?', k: 'dec' },
    { id: 'a', c: 1.5, r: 0, t: 'One list, or a yearly summary', w: 220 },
    { id: 'b', c: 1.5, r: 1, t: 'The whole register, directory or all records', w: 220 },
    { id: 'a2', c: 3, r: 0, t: '<b>Reports › Reports</b>', k: 'good' },
    { id: 'b2', c: 3, r: 1, t: '<b>Reports › Exports</b>', k: 'good' }
  ],
  edges: [
    ['q', 'a', '', { path: 'vh' }],
    ['q', 'b', '', { path: 'vh' }],
    ['a', 'a2'],
    ['b', 'b2']
  ]
})}`
  },
  {
    title: 'Voting, benefits and the Drive',
    body: `
<h2>Who can vote or hold office</h2>
${flow({
  cols: 4,
  rows: 2,
  rowH: 92,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Ordinary member?', k: 'dec' },
    { id: 'b', c: 1, r: 0, t: 'All money due is paid?', k: 'dec' },
    { id: 'c', c: 2, r: 0, t: 'Member for 12 months?', k: 'dec' },
    { id: 'v', c: 3, r: 0, t: '<b>Can vote</b> at AGM, EGM and EC elections', k: 'good' },
    { id: 'n', c: 1, r: 1, t: 'Not yet', k: 'stop' },
    { id: 'o', c: 2, r: 1, t: 'Two years in a row in good standing?', k: 'dec', w: 156 },
    { id: 'h', c: 3, r: 1, t: '<b>Can hold office</b>', k: 'good' }
  ],
  edges: [
    ['a', 'b', 'Yes'],
    ['b', 'c', 'Yes'],
    ['c', 'v', 'Yes'],
    ['a', 'n', 'No', { path: 'vh' }],
    ['b', 'n', 'No'],
    ['v', 'o', '', { path: 'diag' }],
    ['o', 'h', 'Yes']
  ]
})}
${two(
  card('Before an election', '<p>Open <b>Engagement › Election eligibility &amp; history</b>. It is read only. “Review required” means an officer must look at the history in <b>Standing › Eligibility reviews</b>.</p>'),
  card('Benefits', '<p>Open <b>Finance › Benefits</b> to record benefits the EC has approved: who gets each one, and for which dates. Members see only the benefits they qualify for.</p>')
)}
<h2>Membership Drive: invite new people</h2>
${go('Engagement', 'Membership Drive')}
${flow({
  cols: 4,
  rows: 3,
  rowH: 94,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Names the campaign and chooses who to invite', k: 'start', who: 'Secretary', h: 60 },
    { id: 'b', c: 1, r: 0, t: 'Presses <b>Check the numbers</b>, then prepares the list', who: 'Secretary', h: 60 },
    { id: 'c', c: 2, r: 0, t: 'Are the names right?', k: 'dec', who: PS, w: 158 },
    { id: 'd', c: 3, r: 0, t: 'Ticks the box and sends, within 7 days', who: PS, w: 156 },
    { id: 'x', c: 2, r: 1, t: 'Press <b>Cancel this list</b>', k: 'stop' },
    { id: 'e', c: 3, r: 1, t: 'Invitation email, with an unsubscribe link', k: 'mail', who: 'Automatic' },
    { id: 'f', c: 3, r: 2, t: 'One reminder, at least 14 days later', k: 'mail', who: PS, w: 156 },
    { id: 'g', c: 1.5, r: 2, t: 'See who applied and joined in <b>Reports, Recruitment results</b>', k: 'good', w: 230 }
  ],
  edges: [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'd', 'Yes'],
    ['c', 'x', 'No'],
    ['d', 'e'],
    ['e', 'f'],
    ['f', 'g']
  ]
})}
${two(
  card('Who is never emailed', list(['Anyone who has not agreed to membership emails', 'Members, and people with an open application', 'Anyone who unsubscribed or declined', 'Anyone invited in the last 90 days']), 'stop'),
  card('Consent comes first', list(['Attending an event, donating or having an account is <b>not</b> consent.', 'Consent comes from the tick box on MWA forms, or an officer records it with the evidence.', 'One campaign can email up to 400 people.']), 'warn')
)}`
  },
  {
    title: 'Quick help',
    body: `
${table(
  ['If this happens', 'Go to', 'Page'],
  [
    ['An applicant has no referees', 'Admissions › Applications &amp; referrals', '<a href="#p5">5</a>'],
    ['Someone paid in cash or by bank transfer', 'Finance › Payments &amp; activation', '<a href="#p6">6</a>'],
    ['Someone paid twice, or too much', 'Finance › Payments &amp; activation, “Duplicate payments and excess returns”', '<a href="#p6">6</a>'],
    ['A suspended member pays by card', 'Nothing to do. It becomes active by itself', '<a href="#p7">7</a>'],
    ['A member has no email', 'Finance › Fee follow-up, “Phone list”', '<a href="#p8">8</a>'],
    ['Stripe shows a refund or dispute', 'Finance › Payments on hold', '<a href="#p9">9</a>'],
    ['A former member wants to come back', 'My MWA, or Finance › Fee follow-up, “Start a return”', '<a href="#p10">10</a>'],
    ['A member cannot connect their membership', 'People › Identity help', '<a href="#p12">12</a>'],
    ['A member lost their phone and email', 'People › Identity help, “Contact approvals”', '<a href="#p12">12</a>'],
    ['One person is listed twice', 'People › Duplicates', '<a href="#p13">13</a>'],
    ['A member lost a receipt', 'People › Membership Register, open the member', '<a href="#p14">14</a>'],
    ['You need numbers for an EC meeting', 'Reports › Reports, “EC summary”', '<a href="#p15">15</a>'],
    ['A page is missing from your menu', 'Ask the Super Admin to check your access', '<a href="#p2">2</a>']
  ]
)}
<h2>A suggested routine</h2>
<div class="three">
${card('Each week', `<p>${who('Secretary')}<br>Dashboard, applications, identity requests and community review</p><p>${who('Treasurer')}<br>Payments on hold, fees in merges and returns</p>`)}
${card('Around each EC meeting', list(['Bring the applications that are ready for a decision.', 'Bring the EC summary report.', 'Record the decisions soon after.']))}
${card('Through the year', list(['<b>April to June:</b> renewals, first calls', '<b>July:</b> grace month calls', '<b>September:</b> final calls', '<b>From October:</b> returns']))}
</div>
<h2>Privacy and safety</h2>
${two(
  card('Always', list(['Check who you are speaking to before you share or change anything.', 'Give a true reason when the page asks for one. It is kept.', 'Sign out on a shared computer.'])),
  card('Never', list(['Take card details by phone, email or message.', 'Ask for a password or a verification code.', 'Share a download with someone who does not need it.', 'Share your own Admin sign-in.']), 'stop')
)}
${card('Emails the system sends for you', '<p>Application steps, renewal reminders, receipts, suspension and ending notices, and warnings when a contact changes. They come from info@muhammadiwelfare.org.au. When a fee, receipt or standing email cannot be sent, the member appears in <b>Fee follow-up</b> instead.</p>', 'info')}`
  }
];
pages[0].body = pages[0].body();
export default book({ title: 'MWA Membership - Officers’ Guide', name: 'Membership Management', pages });
