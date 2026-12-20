import { card, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Find a donation and read it',
    flows: ['find', 'detail'],
    body: `
${card('Donations are in test mode', '<p>The page says <b>SANDBOX</b>. No real money moves. Do not count these amounts as income, and do not give out these receipts as proof of a real donation.</p>', 'stop')}
<h2>Find a donation</h2>
${steps([
  'Open <b>Donation Administration</b> in the Admin Console.',
  'In <b>Find donor or reference</b>, type the full email, the mobile, the first letters of the name, or the MWA reference.',
  'Add dates, a <b>Donation type</b>, an <b>Arrangement</b> or a <b>Payment / setup status</b> if you want fewer results.',
  'Press <b>Search</b>. Each page shows up to 50 records. Use <b>Next</b> for more.',
  'Press <b>Clear</b> to start again.'
])}
<h2>Read the record</h2>
${table(
  ['Column', 'What it shows'],
  [
    ['<b>Received / reference</b>', 'The date, Sydney time, and the MWA reference.'],
    [
      '<b>Donor</b>',
      'The name, email and mobile. “Name not recorded” means the donor did not give one.'
    ],
    ['<b>Notes</b>', 'The donor’s message. Press <b>Read full note</b> for a long one.'],
    [
      '<b>Fund / allocation</b>',
      'What it is for, for example General Niaz, a programme, or Fitra with Syed or Non-Syed.'
    ],
    ['<b>One-off</b>', 'The amount given once, and its status.'],
    ['<b>Recurring</b>', 'The regular amount, how often, the start date and its status.']
  ]
)}
<h2>What each status means</h2>
${table(
  ['Status', 'What it means'],
  [
    ['<b>Paid</b>', 'The payment is complete.'],
    ['<b>Awaiting payment</b>', 'The donor started but has not finished paying.'],
    ['<b>Expired</b>', 'The donor did not finish in time. Nothing was taken.'],
    ['<b>Awaiting authorisation</b>', 'The donor has not yet agreed to the recurring payments.'],
    ['<b>Authorised / processing</b>', 'The donor agreed. The setup is being finished.'],
    ['<b>Recurring setup complete</b>', 'The regular payments are ready.'],
    ['<b>Setup needs attention</b>', 'The setup failed. Ask the donor to set it up again.']
  ]
)}`
  },
  {
    title: 'Recurring donations',
    flows: ['recurring'],
    body: `
<p>A donor cancels by using the link in their own confirmation email. Cancel it for them only when they ask MWA to.</p>
${ask(
  [
    ['Did the donor ask, using their own email or phone?', 'Contact them on the details we hold'],
    ['Is this the right donor and arrangement?', 'Search again by reference'],
    ['Is there a <b>Cancel recurring</b> button?', 'It has already ended or never started']
  ],
  'Cancel it'
)}
${steps([
  'Find the donation, best of all by its reference.',
  'Check the name, fund, amount and how often it is paid.',
  'Press <b>Cancel recurring</b>.',
  'Read the question again, and press <b>Confirm cancellation</b>. To change your mind, press <b>Keep recurring donation</b>.',
  'A confirmation email goes to the donor.'
])}
${card('What cancelling does', '<p>It stops future payments. It does not give back money already paid, and it does not stop a payment that is already being processed.</p>', 'warn')}
<h2>Questions donors ask</h2>
${table(
  ['Question', 'What to do'],
  [
    [
      'Can you change the amount or the fund?',
      'There is no edit button. Cancel the arrangement, and ask the donor to set up a new one.'
    ],
    ['I paid twice', 'Find both references. Tell the Treasurer, who decides what to do.'],
    [
      'I want a refund',
      'There is no refund button here. Pass it to the Treasurer with the reference.'
    ],
    [
      'I did not get a receipt',
      'Check that the status is <b>Paid</b> and the email is right. Then tell the Treasurer.'
    ]
  ]
)}`
  },
  {
    title: 'Exports and the Treasurer’s Dashboard',
    flows: ['export', 'treasurer'],
    body: `
<h2>Export the records</h2>
${steps([
  'Set your filters and press <b>Search</b>. The export follows the filters.',
  'Press <b>Export Excel</b> for a list you can work with, or <b>Export PDF</b> to print.',
  'Wait while the pages are prepared. Press <b>Cancel export</b> to stop it.'
])}
${card('Donor details are private', '<p>The file holds names, contact details and amounts. Share it only with officers who need it, and delete it when you have finished.</p>', 'warn')}
<h2>The Treasurer’s Dashboard</h2>
<p>This is one page with the finance tools you are allowed to use:</p>
${table(
  ['Card', 'What it opens'],
  [
    [
      '<b>Donations</b>',
      'Donation Administration, for receipts, recurring gifts and exports to check against the bank.'
    ],
    ['<b>Expenses</b>', 'The Expenses module. It is marked <b>UAT Preview</b> while it is tested.']
  ]
)}
<p>If a card is missing, your account does not have that module. Ask the Super Admin.</p>
<h2>Check a month</h2>
${steps([
  'Choose <b>Received from</b> and <b>Received to</b> for the month.',
  'Choose <b>Paid</b> as the status, and press <b>Search</b>.',
  'Press <b>Export Excel</b>.',
  'Add up the amounts for each fund, and compare them with the payment provider’s report.',
  'Look at <b>Setup needs attention</b> too, so you can help those donors.'
])}`
  }
];
export default guide({
  name: 'Donation Administration',
  title: 'Donation Administration',
  sub: 'A guide for the Treasurer and officers who look after donations',
  audience: 'officers',
  covers: ['Website/website/DonationsAdmin.jsx', 'Website/website/TreasurerDashboard.jsx'],
  lead: 'Use this module to find a donation, help a donor with a regular gift, and prepare records for the Treasurer.',
  chart: line([
    { t: 'A donor asks', k: 'start' },
    'Find it by reference',
    'Read the status',
    { t: 'Help, or ask the Treasurer', k: 'good' }
  ]),
  left: [
    'You can',
    ['Search and read donations', 'Cancel a recurring donation', 'Export to Excel or PDF']
  ],
  right: [
    'You cannot',
    ['Change an amount or a fund', 'Give a refund here', 'See anyone’s card number']
  ],
  pages
});
