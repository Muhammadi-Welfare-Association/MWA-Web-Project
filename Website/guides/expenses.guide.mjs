import { card, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Find your way around',
    flows: ['overview'],
    body: `
${card('This module is still being tested', '<p>It is marked <b>UAT</b>. Do not use it for a real claim or a real payment until MWA says it is live.</p>', 'stop')}
<h2>Who does what</h2>
${table(
  ['Role', 'What they can do'],
  [
    ['<b>Volunteer Claimant</b>', 'Make, correct and withdraw their own claims.'],
    ['<b>Portfolio Manager</b>', 'Check claims for their own portfolio, and make claims.'],
    [
      '<b>Treasurer</b>',
      'Approve claims, record payments, upload bank statements and change the settings.'
    ],
    ['<b>President</b>, <b>Secretary</b>', 'Approve claims and make bank transfer statements.'],
    ['<b>Auditor</b>', 'See everything, but change nothing.'],
    ['<b>Super Admin</b>', 'Look after the settings and backups, but not approve or pay.']
  ]
)}
<p>Nobody can approve their own claim. If it says that no Expenses role is assigned, ask the Super Admin.</p>
<h2>Read the Overview</h2>
${table(
  ['Number', 'What it means'],
  [
    ['<b>Submitted / in review</b>', 'Waiting for someone to check it.'],
    ['<b>Returned for correction</b>', 'The person must change something.'],
    [
      '<b>Approved — awaiting gate</b>',
      'Approved, but something is still missing before it can be paid.'
    ],
    ['<b>Payable / gate ready</b>', 'Ready to pay.'],
    ['<b>Payment initiated</b>', 'Entered at the bank, and waiting.'],
    ['<b>Paid / disbursed</b>', 'Finished.'],
    ['<b>Unmatched bank debits</b>', 'Money left the bank, and no claim explains it yet.']
  ]
)}
<p>You see only the claims your role allows. Press a button on the page to open that work.</p>`
  },
  {
    title: 'Make a claim',
    flows: ['claim', 'bank-details'],
    body: `
${steps([
  'Open <b>New Expense</b>.',
  'Choose the <b>Settlement Mode</b> (see the table).',
  'Choose the <b>MWA Portfolio</b>. Link the calendar event if there is one.',
  'Enter the date, a short <b>Claim Summary</b> and the supplier.',
  'Add each thing you bought under <b>Line Items</b>: category, description and amount. Tick GST only if the receipt shows it.',
  'Add a receipt or tax invoice. Press <b>Choose PDF or Image</b>, or <b>Take Receipt Photo</b>.',
  'Check the total, and press <b>Submit claim</b>. Press <b>Save draft</b> to finish later.'
])}
${table(
  ['Settlement mode', 'Use it when'],
  [
    ['<b>Personal Reimbursement</b>', 'You paid with your own money, and MWA should pay you back.'],
    ['<b>Direct Supplier Invoice</b>', 'The supplier has not been paid. MWA pays them.'],
    [
      '<b>Already Paid / Petty Cash Acquittal</b>',
      'It was paid with the MWA card or petty cash. You only give the proof.'
    ]
  ]
)}
${card('Receipts', '<p>Use PDF, JPEG, PNG, WebP or iPhone photos. Each file can be up to 10 MB. A claim can have 10 files, up to 25 MB together. The shop, date and total must be easy to read.</p>', 'info')}
<h2>Your own bank details</h2>
<p>You need these only to be paid back. Open <b>My Reimbursement Bank Details</b>:</p>
${steps([
  'Enter the account holder’s name exactly as the bank has it, the BSB and the account number.',
  'Press <b>Save bank details</b>.',
  'An office-bearer must check them before you can be paid. The page shows <b>Pending verification</b> until then.'
])}
<p>The details are locked away, and the page shows only the last numbers. If you change them, they must be checked again. Type them only on this page. Never send them by email or message, or to Khadim.</p>`
  },
  {
    title: 'No receipt, and correcting a claim',
    flows: ['certificate', 'edit'],
    body: `
<h2>You have no receipt</h2>
<p>First ask the shop for a copy. If you cannot get one, make a No-Receipt Certificate:</p>
${steps([
  'In the claim, tick <b>No receipt available — complete Statutory/Expense Declaration</b>.',
  'Choose the reason, and enter who you paid and how.',
  'Explain what you bought, for which MWA activity, and why there is no receipt. Write at least 15 characters.',
  'Type your full legal name. This is your signature.',
  'Read the declaration, and tick the box only if it is true.',
  'Press <b>Generate &amp; Preview Certificate PDF</b>, then submit the claim.'
])}
${card('If you change the amount', '<p>The certificate no longer matches the claim. Open the declaration and make it again before you submit.</p>', 'warn')}
<h2>Your claim was returned</h2>
${steps([
  'Open <b>My Expenses</b>, then the claim. Read <b>Returned for correction</b>.',
  'Press <b>Edit this claim</b>.',
  'Correct it, or add what is missing.',
  'Press <b>Resubmit claim</b>.'
])}
<h2>Withdraw a claim</h2>
<p>Open the claim, give a reason if you wish, and press <b>Withdraw claim</b>. You can do this while it is still open, not after it is paid.</p>
<h2>What each status means</h2>
${table(
  ['Status', 'What happens next'],
  [
    ['<b>Draft</b>', 'Only you have it. Submit it when it is ready.'],
    [
      '<b>Submitted</b>, <b>Portfolio Review</b>, <b>Pending Approval</b>',
      'Officers are checking it.'
    ],
    ['<b>Returned for Correction</b>', 'You must change something.'],
    ['<b>Approved — Awaiting Payability Gate</b>', 'MWA is finishing its checks.'],
    ['<b>Payable</b>', 'It will be paid soon.'],
    ['<b>Paid</b>', 'The money was sent, or the card purchase was recorded.'],
    ['<b>Rejected</b>', 'It is closed. Read the reason. Make a new claim only if you are asked to.']
  ]
)}
<p>Claims and receipts are kept for 7 years, as the law requires.</p>`
  },
  {
    title: 'Check and approve claims',
    flows: ['approve', 'bulk', 'policies'],
    body: `
${ask(
  [
    ['Was it for MWA, and is the amount fair?', 'Reject it, with the reason'],
    ['Do the receipt and the claim match?', 'Return it for correction'],
    ['Is it someone else’s claim?', 'Another officer must decide']
  ],
  'Endorse or approve it'
)}
${steps([
  'Open <b>Pending Approvals</b> and press <b>Inspect</b>.',
  'Open every receipt. Compare the shop, date, amount and GST with the claim.',
  'Add a note if it helps the next person.',
  'Portfolio Managers press <b>Endorse Portfolio</b>. Office-bearers press <b>Approve Claim</b>.',
  'Or press <b>Return for Correction</b> or <b>Reject</b>, and write the reason. The person receives it.'
])}
<h2>What a claim needs before it can be paid</h2>
${table(
  ['Amount', 'Approval', 'To pay it'],
  [
    ['Up to $100', 'Two different office-bearers', 'The normal payment steps'],
    ['$100.01 to $500', 'Two different office-bearers', 'Two people authorise payments above $200'],
    ['Above $500', 'An Executive Committee resolution', 'Two people authorise the payment']
  ]
)}
<p>Office-bearers are the Treasurer, President and Secretary. These are the first settings. The Treasurer can change them under <b>Approval policies</b>, and the claim always shows what it still needs.</p>
${steps([
  'For the second approval, a different office-bearer signs in, opens the claim and adds theirs.',
  'For an EC resolution, enter the minutes reference and date. You can add the signed minutes.',
  'Press <b>Save Constitutional Evidence</b>.'
])}
<h2>Several at once</h2>
<p>Tick the claims, then press <b>Endorse Selected</b>, <b>Approve Selected</b>, <b>Return Selected</b> or <b>Reject Selected</b>. Each one is checked by itself, so some may fail while others succeed. Read the result. Open every receipt first, even for small claims.</p>
${card('Payee bank checks', '<p>How an officer checks someone’s bank details is in the officers-only page. Please ask the Super Admin or Secretary.</p>', 'info')}`
  },
  {
    title: 'Pay claims',
    flows: ['pay', 'acquittal', 'reverse', 'statement'],
    body: `
${card('This module does not move money', '<p>The Treasurer pays in MWA’s online banking. Then the payment is recorded here.</p>', 'warn')}
${line([
  { t: 'The claim is Payable', k: 'start' },
  'Make the statement',
  'Pay at the bank',
  'Record the payment',
  { t: 'Paid', k: 'good' }
])}
<h2>Make a Bank Transfer Statement</h2>
<p>This PDF lists who to pay, with full bank details. Only the Treasurer, President and Secretary can make it.</p>
${steps([
  'Open <b>Payments</b> and tick the claims, or leave them for the whole list.',
  'Press <b>Preview Statement PDF</b> and check it. Then download it.',
  'Use it to pay, then delete the file. Never email it.'
])}
<h2>Record a bank transfer</h2>
${steps([
  'Press <b>Record EFT</b> on the claim, or tick several for the same payee.',
  'Choose if the transfer is done, or still waiting for the second person at the bank.',
  'Enter the bank reference, the date and the amount.',
  'Check that the amounts for the claims add up to the total. A part payment is allowed.',
  'Save. If it was waiting, press <b>Mark Paid</b> when the bank has sent it.'
])}
<h2>Record a card or petty cash purchase</h2>
<p>Tick claims marked <b>Acquittal</b>, press <b>Record Acquittal</b>, and enter the card or voucher reference. No money is sent. Do bank transfers and acquittals separately.</p>
<h2>Correct a payment you recorded by mistake</h2>
${steps([
  'Find it in the payment history, and press <b>Reverse</b>.',
  'Write the reason, and press <b>Confirm Payment Reversal</b>.',
  'The claim goes back to <b>Payable</b>. The old record stays, marked as reversed.'
])}
${card('A reversal does not bring money back', '<p>It corrects the record only. If the money really went to the wrong person, call the bank straight away.</p>', 'stop')}
<p>A claim that is missing from the list is under <b>Excluded / Gate-Blocked Claims</b>, with the reason.</p>`
  },
  {
    title: 'Bank statements',
    flows: ['upload', 'match'],
    body: `
<p>Only the Treasurer can upload. Other finance roles can look.</p>
<h2>Upload a statement</h2>
${steps([
  'Download the statement from online banking as CSV or Excel (.xlsx). It can be up to 2 MB and 2,000 rows.',
  'Open <b>Bank Reconciliation</b>, then <b>Upload Statement</b>.',
  'Choose the MWA account and the statement format, for example <b>Commonwealth Bank — NetBank</b>.',
  'Choose the file and press <b>Parse &amp; Preview Statement</b>.',
  'Check the dates, the money in and out, and the totals.',
  'Press the button to import the new rows.'
])}
${table(
  ['It says', 'What to do'],
  [
    [
      '<b>Duplicates skipped</b>',
      'Nothing. Those rows are already here, so statements may overlap.'
    ],
    ['<b>100% Duplicate Statement File</b>', 'You have already uploaded this file. Stop.'],
    [
      '<b>Invalid Row(s) Must Be Resolved</b>',
      'Read which rows are wrong. Download the file from the bank again.'
    ],
    [
      'The columns are in the wrong place',
      'Choose <b>Flexible Mapping</b>, and show which column is the date, the words and the amount. You can save this for next time.'
    ]
  ]
)}
<h2>You uploaded the wrong file</h2>
<p>Find it under <b>Statement Import History</b> and press <b>Void</b>. Write the reason. Its rows are marked as reversed, and you can upload the right file. An upload that stopped half way shows <b>Clean Up / Void</b> instead; press it the same way.</p>
<h2>Match the bank with the claims</h2>
${steps([
  'In the bank register, choose <b>Debits Only</b> and <b>Unmatched</b>.',
  'Search for the bank reference or the date of a payment.',
  'Compare the amount and reference with the payment history in <b>Payments</b>. Press <b>Load more payments</b> for older ones.',
  'Write down any money out that has no claim, and ask the Treasurer about it.'
])}
${card('Matching is not finished yet', '<p>The page shows if a row is matched, but the buttons to link a row with a claim are still being built. Compare them by eye for now. Money coming in is shown too, but it is not an expense.</p>', 'info')}
${card('Keep bank numbers out', '<p>When you add a bank account, give it a name and at most the last 4 digits. Never type the full BSB and account number there.</p>', 'stop')}`
  }
];
export default guide({
  name: 'Expenses',
  title: 'Expenses',
  sub: 'A guide for volunteers who claim, and officers who approve and pay',
  audience: 'officers',
  covers: [
    'Website/website/ExpensesAdmin.jsx',
    'Website/website/ExpensesApprovalPolicies.jsx',
    'Website/website/ExpensesBankReconciliation.jsx',
    'Website/website/ExpensesClaimsList.jsx',
    'Website/website/ExpensesEntry.jsx',
    'Website/website/ExpensesEvidenceViewer.jsx',
    'Website/website/ExpensesNewClaimForm.jsx',
    'Website/website/ExpensesOverview.jsx',
    'Website/website/ExpensesPayeeBankForm.jsx',
    'Website/website/ExpensesPayeeVerification.jsx',
    'Website/website/ExpensesPayments.jsx',
    'Website/website/ExpensesPendingApprovals.jsx',
    'Website/website/ExpensesRolesSettings.jsx',
    'Website/website/ExpensesTransferStatementModal.jsx',
    'Website/functions/expensesApprovalPolicies.js'
  ],
  lead: 'Use this module to claim money spent for MWA, check it, pay it, and keep the proof. It is being tested now.',
  chart: line([
    { t: 'Claim with a receipt', k: 'start' },
    { t: 'Approved?', k: 'dec' },
    'Final checks',
    'Paid at the bank',
    { t: 'Recorded as paid', k: 'good' }
  ]),
  left: [
    'Good claims',
    ['Have a clear receipt', 'Say what it was for', 'Are sent soon after the purchase']
  ],
  right: [
    'Safety rules',
    [
      'Nobody approves their own claim',
      'Two people are needed to spend money',
      'Never email bank details'
    ]
  ],
  pages
});
