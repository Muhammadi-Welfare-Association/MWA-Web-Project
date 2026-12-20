import { calendar, card, flow, go, list, pic, steps, table, two } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const Y = 'Yes',
  V = 'Can view',
  N = 'No';
const pages = [
  {
    title: 'Who can do what',
    flows: ['dashboard'],
    body: `
${table(
  ['Task', 'Secretary', 'President', 'Treasurer', 'Super Admin'],
  [
    ['Check referees, record a meeting or the EC decision', Y, Y, Y, Y],
    ['Verify a cash, EFTPOS or bank payment', Y, Y, Y, Y],
    ['Record fee calls, and start a return', Y, V, V, V],
    ['Propose what to do with a payment on hold', V, V, Y, V],
    ['Approve or refuse that proposal', Y, Y, V, V],
    ['Give final approval for a return', Y, Y, Y, Y],
    ['Send invitations to existing members', Y, Y, V, V],
    ['Prepare a merge', Y, V, V, V],
    ['Decide the fees in a merge', N, N, Y, N],
    ['Approve the merge', N, N, N, Y],
    ['Prepare a Membership Drive', Y, V, V, V],
    ['Confirm and send it', Y, Y, V, V],
    ['Publish a new privacy notice', Y, Y, Y, V]
  ],
  'matrix'
)}
<p>If a page is missing from your screen, ask the Super Admin.</p>
<h2>Read the dashboard</h2>
${two(
  pic('o-dashboard', 'The Dashboard. Everything in these pictures is made up.'),
  `${steps([
    'Open <b>Membership Management</b>. The Dashboard opens first.',
    'Look at <b>Needs action</b>. Each line shows how many are waiting.',
    'Press a line. The right page opens.',
    'Press <b>Count again</b> when you finish.'
  ])}
${card('The numbers', '<p><b>Total members</b> is paid, not paid, suspended and honorary added together. Ended memberships are shown apart. “Could not be counted” means try again later.</p>', 'info')}`,
  '0.8fr 1fr'
)}`
  },
  {
    title: 'Review an application',
    flows: ['applications', 'referees', 'decision'],
    body: `
${go('Admissions', 'Applications &amp; referrals')}
${ask(
  [
    ['Did they name two existing members?', 'Meet them in person, and help find referees'],
    ['Did both referees agree?', 'Meet them in person, then a new referee'],
    ['Did the Executive Committee approve?', 'Not approved. They may apply again after 12 months']
  ],
  'The person is emailed, and can pay'
)}
<p>To apply, someone must be 18 or over, live in NSW permanently for at least 6 months, follow Ithna Ashari Islam, and agree to the Constitution and code of conduct.</p>
${two(
  `<h2>Check each referee</h2>${steps([
    'Open the application and read the answers. Anything to check is marked.',
    'If a referee is missing, search by name and press <b>Save nominee</b>.',
    'Contact the referee.',
    'Choose <b>Verify existing nominee</b> or <b>Not verified</b>, add a note, tick the box and press <b>Save referee review</b>.'
  ])}`,
  pic('o-referee', 'Checking a referee'),
  '1.25fr 1fr'
)}
<p>Two different people are always needed, and at least one must be an Ordinary Member. If one is refused, removed or replaced, the applicant must be met in person. Choose <b>Record completed in-person meeting</b>, with the date and a short summary. This resets earlier referee checks.</p>
<h2>Record the EC decision</h2>
${steps([
  'The EC decides at its meeting. This form only records it.',
  'Choose the decision, and enter the resolution date and reference, such as “EC minutes item 4”.',
  'Press <b>Record EC decision</b>. The applicant is emailed, but never sees your internal note.'
])}
<p><b>No referees yet?</b> Sort by <b>Needs referees, longest waiting first</b> and phone them. If there is no answer, press <b>No answer? Send an email</b>. It allows one email a day.</p>`
  },
  {
    title: 'Payments and activation',
    flows: ['payment', 'excess'],
    body: `
${go('Finance', 'Payments &amp; activation')}
<p>A card payment in My MWA is checked by itself, and the membership becomes active. You record only cash, EFTPOS and bank transfers.</p>
${two(
  pic('o-payments', 'Recording a payment that did not come by card'),
  steps([
    'For a bank transfer, find the money on the MWA bank statement first.',
    'Open the person’s line and choose the <b>Method</b>.',
    'Enter the receipt or bank reference, the date and the amount.',
    'Tick the box, and press <b>Verify payment and activate membership</b>.'
  ]),
  '1.15fr 1fr'
)}
${card('Never enter', '<p>Card numbers, bank account numbers, or a payment you have not checked.</p>', 'stop')}
<h2>Receipts</h2>
<p>They are numbered like MWA-M-2027-000214. The member and the person who paid each get a copy by email, and members can download theirs in My MWA. Receipts that could not be emailed wait in <b>Fee follow-up</b>.</p>
<h2>Someone paid twice, or too much</h2>
${steps([
  'In <b>Payments &amp; activation</b>, open <b>Duplicate payments and excess returns</b>.',
  'Check both payments, and how much is extra.',
  'Ask the person if they want it back. Agree it with the Treasurer.',
  'The Treasurer returns the money outside this system, to the person who paid it. This page never sends money.',
  'Record it here: the reason, the return reference, the accounts evidence and who authorised it.'
])}

<h2>Change the fee for a future year</h2>
<p>Open <b>Finance</b>, then <b>Fees</b>. Record the amount the EC approved, with the approval reference. Past years never change. Today the fee is $140 a year, with no joining fee and no late fee. It cannot be waived.</p>`
  },
  {
    title: 'Payments on hold',
    flows: ['holds'],
    body: `
${go('Finance', 'Payments on hold')}
<p>Some card payments wait here for a second look. Nothing happens to them until two people agree.</p>
${line([
  { t: 'A payment is on hold', k: 'start' },
  { t: 'Treasurer checks and proposes', who: 'Treasurer' },
  { t: 'Agree?', k: 'dec', who: 'President or Secretary' },
  { t: 'It is settled', k: 'good' }
])}
${steps([
  'The Treasurer opens the payment, reads <b>Why</b>, and checks it in Stripe.',
  'If it is not clear yet, the Treasurer presses <b>Keep on hold with a note</b>.',
  'If it is clear, the Treasurer presses <b>Propose what to do</b> and gives a true reason.',
  'The President or Secretary reads it, and approves or refuses.'
])}
${table(
  ['Proposal', 'What happens if it is approved'],
  [
    ['<b>Accept the payment</b>', 'Everything is checked again, and the payment counts.'],
    [
      '<b>The money went back</b>',
      'Only if Stripe confirms it. The fee becomes unpaid again. The member goes to the list <b>Money returned: please phone</b>.'
    ],
    ['Refused', 'It stays on hold, with the reason.']
  ]
)}
${card('Two people, always', '<p>Nobody can approve their own proposal. Do not write card or bank details in a note.</p>', 'warn')}
${card('Why is a payment on hold?', '<p>That is explained only in the officers-only page. Please ask the Super Admin or Secretary.</p>', 'info')}
<h2>If money went back and the member still does not pay</h2>
<p>The membership does not end by itself. The Secretary phones the member first. From 1 October, the Secretary or President can choose <b>Let the membership end</b>.</p>
<h2>What to tell the member</h2>
<p>Say that MWA is checking the payment, and that they do not need to pay again. Do not guess the reason.</p>`
  },
  {
    title: 'The year, and fee follow-up',
    flows: ['followup', 'suspension'],
    body: `
<p>The membership year is from 1 July to 30 June.</p>
${calendar(true)}
${table(
  ['When', 'What happens by itself'],
  [
    ['1 April', 'Next year’s fee can be paid. Reminder emails begin, with a link to pay.'],
    ['1 July', 'The new year starts. July is a grace month, so unpaid members are still members.'],
    [
      '1 August',
      'Unpaid members are suspended and emailed. Paying the full fee makes them active again.'
    ],
    [
      '1 October',
      'Memberships still unpaid end, and the person is emailed. They must ask to return.'
    ]
  ]
)}
<h2>Call members who cannot be emailed</h2>
${two(
  pic('o-followup', 'The phone list. Only the Secretary can record calls.'),
  steps([
    'Open <b>Finance</b>, <b>Fee follow-up</b>, then the <b>Phone list</b>.',
    'Call, and first confirm who you are speaking to.',
    'Explain how to pay: My MWA, the Donate form, cash, EFTPOS or bank transfer.',
    'Press <b>Record a call</b>, and choose the date and result.',
    'They leave the list once they pay.'
  ]),
  '1.2fr 1fr'
)}
<p>Call once before 30 June, once in July, and a last time in September. If someone asks not to be called, record it and stop. <b>Never take card details, a password or a code by phone.</b></p>
${table(
  ['Also on this page', 'What to do'],
  [
    ['<b>Tell them about a suspension or ending</b>', 'Phone them, then mark them as told'],
    ['<b>Receipts not emailed</b>', 'Print it for them, then mark it as done'],
    ['<b>All unpaid fees</b>', 'Check what one person owes, and the last reminder or call']
  ]
)}`
  },
  {
    title: 'Help a former member return',
    flows: ['returning'],
    body: `
${line([
  { t: 'Asks to return', k: 'start' },
  'An officer confirms the amount',
  'The person pays',
  { t: 'An officer approves', k: 'dec' },
  { t: 'Active again', k: 'good' }
])}
<h2>The steps</h2>
${steps([
  'With a My MWA account, the person sends their explanation there. Without one, the Secretary opens <b>Fee follow-up</b>, presses <b>Start a return</b>, and writes it down.',
  'The Treasurer opens <b>Standing</b>, then <b>Reinstatements</b>, checks the amount and issues it.',
  'The person pays in My MWA, by the private link in their email, or by cash, EFTPOS or bank transfer.',
  'An office-bearer reads the explanation, checks the payment, and presses <b>Approve reinstatement</b>.',
  'The membership is active again, with the same number and join date.'
])}
${table(
  ['Question', 'Answer'],
  [
    [
      'What do they pay?',
      'The fees recorded as unpaid, plus this year’s fee. Nothing for the years in between, when they were not a member.'
    ],
    ['Do they need referees or a new application?', 'No.'],
    [
      'They paid. Why are they not active?',
      'Paying does not finish it. An office-bearer must approve.'
    ],
    ['Can MWA let them off the fee?', 'No. The membership fee cannot be waived.'],
    [
      'They were suspended for another reason',
      'A payment never lifts that. The Executive Committee decides.'
    ]
  ]
)}
<h2>Active, suspended or ended?</h2>
${table(
  ['Standing', 'When', 'What it means'],
  [
    ['<b>Active</b>', 'The fee is paid, or it is July', 'A current member'],
    [
      '<b>Suspended</b>',
      'From 1 August, if unpaid',
      'No benefits. Paying makes it active again, with no approval'
    ],
    ['<b>Ended</b>', 'From 1 October, if still unpaid', 'Must ask to return, as above']
  ]
)}`
  },
  {
    title: 'Invite and connect members',
    flows: ['invitations', 'claims'],
    body: `
${go('People', 'Invitations')}
<p>Ask current members who have no account to join My MWA. Nothing changes in their membership, and it costs nothing.</p>
${two(
  pic('o-invites', 'Nothing is sent until you tick the box and press Send'),
  steps([
    'The Secretary checks the list, and corrects missing or shared contacts.',
    'Send to a small group first, 15 people at most.',
    'If it went well, send to the others, 300 at most each time.',
    'After two weeks, send a reminder. Two reminders at most, two weeks apart.',
    'Phone the people who are still not connected, and press <b>Record a call</b>.'
  ]),
  '1.2fr 1fr'
)}
${card('Before you press Send', '<p>Open <b>See who will be emailed</b>, read the names, and check the number on the button. “Does not want to use My MWA” ends all contact about it. Members can still pay without an account.</p>', 'warn')}
<h2>Someone says “I am already a member”</h2>
<p>If their email, mobile and name all match one record, they connect by themselves. If not, a request comes to <b>People</b>, then <b>Identity help</b>:</p>
${steps([
  'Press <b>Review identity request</b>, and find the member record.',
  'Check who the person is, as the officers-only page says.',
  'If you are not sure, choose <b>Reject</b>. They can ask again.',
  'Check that the email and mobile in My MWA are right. If not, ask the person to correct them first.',
  'Press <b>Link this membership</b>.'
])}
<p>The number, join date and standing stay the same. A record that already has an account is refused. See “Merge duplicate records”.</p>
${card('Someone lost their phone and email', '<p>Ask them to see the Membership Secretary in person. For the steps officers follow, please ask the Super Admin or Secretary.</p>', 'stop')}`
  },
  {
    title: 'Merge duplicate records',
    flows: ['duplicates'],
    body: `
${go('People', 'Duplicates')}
<p>Use this when one person has two records. Three officers share the work, so that nobody can do it alone.</p>
${flow({
  cols: 3,
  rows: 2,
  rowH: 92,
  nodes: [
    {
      id: 'a',
      c: 0,
      r: 0,
      t: 'Checks both records and prepares the merge',
      k: 'start',
      who: 'Secretary',
      w: 200
    },
    { id: 'q', c: 1, r: 0, t: 'Fees paid on both?', k: 'dec', w: 180 },
    { id: 't', c: 2, r: 0, t: 'Decides the extra payment', who: 'Treasurer', w: 190 },
    { id: 's', c: 1, r: 1, t: 'Approves or rejects', k: 'dec', who: 'Super Admin', w: 180 },
    { id: 'g', c: 2, r: 1, t: '<b>One record</b>', k: 'good', w: 190 }
  ],
  edges: [
    ['a', 'q'],
    ['q', 't', 'Yes'],
    ['q', 's', 'No'],
    ['t', 's', '', { path: 'diag' }],
    ['s', 'g', 'Yes']
  ]
})}
${steps([
  'The Secretary enters both person IDs, and presses <b>Check both records</b>.',
  'If both have a My MWA account, ask the person which one to keep. They must have used it in the last 30 days.',
  'Read <b>What will change</b>, and press <b>Send for approval</b>.',
  'If fees were paid on both, the Treasurer opens <b>Finance</b>, then <b>Fees in merges</b>, and chooses “MWA keeps it” or “Return it to the payer”.',
  'The Super Admin approves or rejects it.'
])}
${table(
  ['Question', 'Answer'],
  [
    [
      'Which membership stays?',
      'The one with the earlier joining date. If that one has ended and the other is current, the current one stays.'
    ],
    ['What happens to payments and receipts?', 'All are kept. Nothing is deleted.'],
    [
      'Can it be undone?',
      'Yes, for 30 days. Open the merge, press <b>Ask to undo</b>, say why, and press <b>Send undo for approval</b>. The Super Admin approves it.'
    ],
    ['How long does a request last?', '14 days. Then start again.'],
    [
      'Why was it refused?',
      'There is an open application or return, a payment on hold, an open identity request, or a contact shared with someone else. Finish that first.'
    ]
  ]
)}
${card('A husband and wife are not duplicates', '<p>Families often share a phone or an email. Check the full names and dates before you start.</p>', 'warn')}`
  },
  {
    title: 'The Membership Register',
    flows: ['register', 'corrections'],
    body: `
${go('People', 'Membership Register')}
${two(
  pic('o-register', 'Searching the register, with one member open'),
  steps([
    'Type a name, a membership number or an old member ID.',
    'Narrow the list by <b>Standing</b>, <b>Category</b>, <b>My MWA</b> or <b>Year joined</b>.',
    'Press <b>Open</b> beside the name.',
    'Read the parts you need: joining, fees and receipts, contact history, changes and notes.'
  ]),
  '1.35fr 1fr'
)}
<p>Numbers look like <b>MWA-0041</b>. They are given after EC approval, never change, and are never given to anyone else. If you search for a merged number, the membership that was kept opens.</p>
<h2>Correct a member’s details</h2>
${table(
  ['What is wrong', 'Who corrects it'],
  [
    ['Email or mobile, and they have My MWA', 'The member, in My MWA. A code proves it is theirs.'],
    [
      'Name, address or another detail',
      'An officer. Load the profile, choose the field, enter the correct value, the reason and where you found it. Press <b>Preview correction</b>, then confirm.'
    ],
    [
      'The same mistake for many members',
      'An officer. Download the corrections template, upload it, and review every change. If one person has a problem, nothing in that batch is saved.'
    ],
    [
      'Their original joining details',
      '<b>Admissions</b>, then <b>Historical admissions</b>. An approver confirms them.'
    ]
  ]
)}
${card('Check who is asking', '<p>Before you change anything, make sure that you are speaking to the member. If you are not sure, stop and ask the Secretary.</p>', 'stop')}
<h2>Write a note</h2>
<p>Keep it short and factual, up to 1,000 characters. Notes cannot be changed or deleted. Members do not see them, but they could ask to under privacy law.</p>
${card('A member lost a receipt', '<p>Open the member, then <b>Fees and Receipts</b>. You need Finance access. They can also download it in My MWA.</p>', 'info')}`
  },
  {
    title: 'Community Database and old records',
    flows: ['community', 'sources'],
    body: `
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
      'Find a person, see how they take part, and add someone',
      'Check standing, fees, joining details and receipts'
    ]
  ]
)}
<h2>Community review</h2>
<p>Forms that could not be matched to a person wait here.</p>
${ask(
  [
    ['Is this person already in the database?', 'Add them as a new person'],
    ['Do the name and a contact match?', 'Leave it, and ask someone who knows them']
  ],
  'Link the form to that person'
)}
${steps([
  'Open <b>People</b>, then <b>Community review</b>.',
  'Read the form, and search for the person.',
  'Press <b>Link</b>, or <b>Add as new person</b>. If it is a test or junk, choose a reason and press <b>Dismiss</b>. You can reopen it later.'
])}
<p>Being in the database does not make someone a member. It is also not permission to send them membership emails.</p>
<h2>Bring in an old register</h2>
${steps([
  'Open <b>Admissions</b>, then <b>Import &amp; review</b>, and download the template.',
  'Copy the old records into it. Do not guess what is missing. Leave it empty.',
  'Choose the file. Nothing is saved yet.',
  'Decide each conflict the page shows, such as two people with one phone.',
  'Save when everything is right.',
  'In <b>Historical admissions</b>, an approver confirms the original joining details.'
])}
<h2>Sources</h2>
<p>Open <b>People</b>, then <b>Sources</b>, to see where records came from, for example an old register, a form or a sponsor list. Use it when two records disagree, and you must decide which one to trust.</p>`
  },
  {
    title: 'Voting, benefits and the Membership Drive',
    flows: ['eligibility', 'benefits', 'drive'],
    body: `
<h2>Who can vote or hold office</h2>
${table(
  ['To', 'A person must'],
  [
    [
      'Vote at an AGM, EGM or EC election',
      'Be an Ordinary Member, owe nothing, and have been a member for 12 months'
    ],
    ['Hold office', 'Be able to vote, and have two years in a row in good standing'],
    ['Honorary members', 'Pay no fee, cannot vote and cannot hold office']
  ]
)}
<p>Before an election, open <b>Engagement</b>, then <b>Election eligibility &amp; history</b>. “Review required” means that an officer must look at the history in <b>Standing</b>, then <b>Eligibility reviews</b>.</p>
<h2>Benefits</h2>
<p>Open <b>Finance</b>, then <b>Benefits</b>. Record each benefit the EC approved, who gets it, and from when until when. Members see only those they qualify for.</p>
<h2>Run a Membership Drive</h2>
${go('Engagement', 'Membership Drive')}
${steps([
  'The Secretary names the campaign, and chooses who to invite. One campaign can email up to 400 people.',
  'The Secretary presses <b>Check the numbers</b>, then prepares the list.',
  'The Secretary or President reads the names, ticks the box and sends it, within 7 days. If it is wrong, press <b>Cancel this list</b>.',
  'One reminder can go out, at least 14 days later.',
  'See who applied and joined in <b>Reports</b>, under <b>Recruitment results</b>.'
])}
${two(
  card(
    'Who is never emailed',
    list([
      'Anyone who has not agreed to membership emails',
      'Members, and people with an open application',
      'Anyone who unsubscribed or declined',
      'Anyone invited in the last 90 days'
    ]),
    'stop'
  ),
  card(
    'Consent comes first',
    '<p>Coming to an event, giving money or having an account is <b>not</b> consent. It comes from the tick box on an MWA form, or an officer records it with the evidence.</p>',
    'warn'
  )
)}`
  },
  {
    title: 'Reports, exports and the privacy notice',
    flows: ['reports', 'privacy'],
    body: `
${go('Reports', 'Reports')}
${steps([
  'Choose the <b>Report</b>, and the dates, year or standing.',
  'Press <b>Show report</b>.',
  'To download it, choose the <b>Format</b>, give your reason, tick the box and press <b>Download</b>.'
])}
${table(
  ['Report', 'What it answers', 'Formats'],
  [
    ['<b>Renewal arrears</b>', 'Who owes a fee, how much and for how long', 'Excel, CSV'],
    [
      '<b>Application progress</b>',
      'Where each application is, and how long it has waited',
      'Excel, CSV'
    ],
    ['<b>New members</b>', 'Who joined between two dates', 'Excel, CSV'],
    [
      '<b>Receipt register</b>',
      'Every receipt between two dates. Needs Finance access',
      'Excel, CSV, PDF'
    ],
    ['<b>EC summary</b>', 'The year in numbers, for a meeting', 'Excel, CSV, PDF'],
    ['<b>Recruitment results</b>', 'How the Membership Drive is going', 'On screen']
  ]
)}
<p>For the whole register, the directory or all records, open <b>Reports</b>, then <b>Exports</b>. You need Export access and an office. Each download is recorded with your reason. Delete the file when you have finished.</p>
<h2>Publish a new privacy notice</h2>
${steps([
  'Agree the new words with the Executive Committee.',
  'Open <b>Admissions</b>, then <b>Privacy notice</b>.',
  'Press <b>Change the notice</b>. Enter the words, the sentence beside the tick box, and the EC meeting date. Read <b>What applicants will see</b>.',
  'Press <b>Publish new version</b>. It shows on the application form straight away. Applications already sent keep the words they accepted.'
])}
<h2>A good routine</h2>
${table(
  ['When', 'What to do'],
  [
    [
      'Each week',
      'Secretary: dashboard, applications, identity requests and community review. Treasurer: payments on hold, fees in merges and returns'
    ],
    [
      'Each EC meeting',
      'Bring the applications that are ready and the EC summary. Record the decisions soon after'
    ],
    ['April to June', 'Renewals and first calls'],
    ['July, then September', 'Grace month calls, then final calls'],
    ['From October', 'Help people who want to return']
  ]
)}`
  }
];
export default guide({
  name: 'Membership Management',
  title: 'Membership Management',
  sub: 'A guide for the President, Secretary, Treasurer and Super Admin',
  audience: 'officers',
  covers: [
    'Website/website/MembershipAccountMerge.jsx',
    'Website/website/MembershipAdmin.jsx',
    'Website/website/MembershipApplications.jsx',
    'Website/website/MembershipBenefits.jsx',
    'Website/website/MembershipBulkProfileCorrections.jsx',
    'Website/website/MembershipCampaigns.jsx',
    'Website/website/MembershipClaims.jsx',
    'Website/website/MembershipCommunityReview.jsx',
    'Website/website/MembershipConsentBox.jsx',
    'Website/website/MembershipDailyDues.jsx',
    'Website/website/MembershipDashboard.jsx',
    'Website/website/MembershipDrive.jsx',
    'Website/website/MembershipDriveReport.jsx',
    'Website/website/MembershipDuplicateReceipt.jsx',
    'Website/website/MembershipDuplicates.jsx',
    'Website/website/MembershipElection.jsx',
    'Website/website/MembershipEligibility.jsx',
    'Website/website/MembershipEligibilityReview.jsx',
    'Website/website/MembershipExcessReturns.jsx',
    'Website/website/MembershipExport.jsx',
    'Website/website/MembershipFeeFollowUp.jsx',
    'Website/website/MembershipFeeReview.jsx',
    'Website/website/MembershipFees.jsx',
    'Website/website/MembershipHistoricalAdmissions.jsx',
    'Website/website/MembershipHistoricalBatch.jsx',
    'Website/website/MembershipHistoricalLateSettlement.jsx',
    'Website/website/MembershipHistoricalRows.jsx',
    'Website/website/MembershipHistory.jsx',
    'Website/website/MembershipImportPeople.jsx',
    'Website/website/MembershipImportReviewDownload.jsx',
    'Website/website/MembershipImportStaging.jsx',
    'Website/website/MembershipInvitations.jsx',
    'Website/website/MembershipMemberProfile.jsx',
    'Website/website/MembershipMergeFees.jsx',
    'Website/website/MembershipPayment.jsx',
    'Website/website/MembershipPaymentHolds.jsx',
    'Website/website/MembershipPaymentMethods.jsx',
    'Website/website/MembershipPayments.jsx',
    'Website/website/MembershipPrivacyNotice.jsx',
    'Website/website/MembershipPrivacyText.jsx',
    'Website/website/MembershipProfileCorrection.jsx',
    'Website/website/MembershipRegister.jsx',
    'Website/website/MembershipReinstatement.jsx',
    'Website/website/MembershipReinstatements.jsx',
    'Website/website/MembershipRenewal.jsx',
    'Website/website/MembershipRenewalPayment.jsx',
    'Website/website/MembershipRenewalReceipts.jsx',
    'Website/website/MembershipRenewalReviews.jsx',
    'Website/website/MembershipRenewals.jsx',
    'Website/website/MembershipReportLists.jsx',
    'Website/website/MembershipReports.jsx',
    'Website/website/MembershipRespondentBridge.jsx',
    'Website/website/MembershipSourceInventory.jsx',
    'Website/website/MembershipSourceReview.jsx',
    'Website/website/MembershipStripeExcessReview.jsx'
  ],
  lead: 'Use this module for every part of membership: new applications, yearly fees, returning members and records.',
  chart: line([
    { t: 'Applies in My MWA', k: 'start' },
    'Two referees are checked',
    { t: 'EC approves?', k: 'dec' },
    'Pays $140',
    { t: 'Active member', k: 'good' }
  ]),
  left: [
    'Start here each week',
    [
      'Open the Dashboard',
      'Work through <b>Needs action</b>',
      'Phone the people who cannot be emailed'
    ]
  ],
  right: [
    'Never',
    [
      'Take card details by phone or email',
      'Ask for a password or a code',
      'Approve your own proposal',
      'Share a download'
    ]
  ],
  pages
});
