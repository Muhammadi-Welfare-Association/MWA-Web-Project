import { card, list, steps, table, two } from './layout.mjs';
import { guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Create a competition',
    flows: ['create', 'schedule', 'rules'],
    body: `
${steps([
  'Open <b>Competition Management</b> in the Admin Console, and press <b>Create competition</b>.',
  'Fill in <b>General</b>, then press <b>Create draft</b>. Nobody outside the team can see a draft.',
  'Go through the other steps, and press <b>Save draft</b> after each change.'
])}
${table(
  ['Step', 'What to fill in'],
  [
    [
      '<b>General</b>',
      'Name, type, how people take part, theme, department, coordinator, contact email, description and instructions'
    ],
    [
      '<b>Schedule</b>',
      'When registration, submissions, judging and voting open and close, and the winner announcement'
    ],
    [
      '<b>Eligibility</b>',
      'Youngest and oldest age, where people live, and how many entries each person may send'
    ],
    ['<b>Categories</b>', 'Groups such as ages 5 to 8. Leave it empty for one group'],
    ['<b>Participation</b>', 'The rules on using AI, and the terms and conditions'],
    ['<b>Workflow</b>', 'The stages, in order'],
    ['<b>Prizes (manual)</b>', 'A record of the prizes. MWA gives them out itself']
  ]
)}
<h2>What can open for entries today</h2>
${table(
  ['Setting', 'Use this for now'],
  [
    ['<b>Who may enter</b>', '<b>General public</b>. Members-only entry is not ready.'],
    ['<b>Entry format</b>', '<b>Individual</b>. Team entry is not ready.'],
    ['<b>Fees</b>', '<b>0</b>. The website cannot take a competition fee yet.']
  ]
)}
${two(
  card(
    'Under 18s',
    '<p>Tick <b>Require guardian consent for minors</b>. A parent or guardian must then give consent and confirm their email before the entry is sent.</p>',
    'info'
  ),
  card(
    'Dates',
    '<p>Keep them in order, in Sydney time. Check that none falls on an important Islamic date.</p>',
    'info'
  )
)}`
  },
  {
    title: 'Link the form and publish',
    flows: ['forms', 'review', 'publish'],
    body: `
<h2>Link the entry form</h2>
${steps([
  'Save the draft, then open <b>Forms</b> and press <b>Create form in Form Builder</b>. You need the Form Builder module.',
  'Write the questions, choose registration or submission, and set an expiry date after entries close.',
  'Publish the form. Visitors reach it only from the competition page, while entries are open.',
  'Press <b>Preview visitor form</b> to see what people will see.'
])}
<h2>Publish</h2>
${steps([
  'Open <b>Review</b> and read everything with the coordinator.',
  'Ask the Super Admin to press <b>Publish competition</b> and type its exact name.',
  'Publishing does not open entries. On the opening day, ask the Super Admin to choose the next stage and press <b>Advance stage</b>.'
])}
${card('Most settings lock when you publish', '<p>Afterwards only the description, instructions and terms can be corrected, by the Super Admin in <b>Review</b>. Check the stages, dates, judging and prizes first.</p>', 'stop')}
<h2>Move through the stages</h2>
${line(
  [
    { t: 'Coming Soon', k: 'start' },
    'Submission Open',
    'Submission Closed',
    'Eligibility Review',
    'Initial Judging',
    { t: 'Results Published', k: 'good' }
  ],
  92
)}
<p>This is a common order. <b>Awaiting Approval</b> comes between judging and results.</p>
${card('Stages do not move by themselves', '<p>On the opening day the Super Admin chooses the next stage and presses <b>Advance stage</b>. Entries open only when the stage is open <b>and</b> the date has arrived. They stop at the closing date.</p>', 'warn')}
<p>The competition page is at <b>/competitions/</b> on the website. A competition that is open also shows on the home page under <b>Today</b>. Copy its address for flyers.</p>`
  },
  {
    title: 'Check the entries',
    flows: ['entries', 'emails'],
    body: `
<h2>What a person does</h2>
${line(
  [
    { t: 'Opens the competition page', k: 'start' },
    'Confirms an email or mobile with a code',
    'Fills in the form',
    { t: 'Gets a reference number', k: 'good' }
  ],
  94
)}
<h2>Review each entry</h2>
${steps([
  'Open the competition, then <b>Entry review</b>, and choose the form.',
  'Press a reference to read the answers. Press <b>Download private file</b> for a picture or document.',
  'Choose the <b>Eligibility decision</b>, and write a reason.',
  'Press <b>Save decision</b>.'
])}
${table(
  ['Decision', 'Use it when'],
  [
    ['<b>Pending review</b>', 'Nobody has checked it yet.'],
    ['<b>Eligible</b>', 'It follows the rules and can be judged. No reason is needed.'],
    ['<b>Needs information</b>', 'You must ask the person something first.'],
    ['<b>Ineligible</b>', 'It breaks a rule. Say which one.']
  ]
)}
<p>If someone asks to withdraw, open their entry and press <b>Approve withdrawal</b> or <b>Decline request</b>. For an event in person, you can also record who came.</p>
<h2>Emails to the people who entered</h2>
${table(
  ['Email', 'When it is sent'],
  [
    ['<b>Entry confirmation</b>', 'After the entry arrives, if it is switched on.'],
    ['<b>Eligibility decision</b>', 'After you save a decision, if it is switched on.']
  ]
)}
<p>Both are off at first. The Super Admin turns them on under <b>Notifications</b>. People who entered earlier are not emailed. If they are off, contact people yourself.</p>
${card('Entries are private', '<p>Use <b>Download entries CSV</b> only when you need it. Never share the file, a child’s details or an entry before the result.</p>', 'stop')}`
  },
  {
    title: 'Judges and scoring',
    flows: ['judging', 'judges'],
    body: `
<h2>Decide how it is judged, before publishing</h2>
${list([
  'In <b>Assessment</b>, choose the method, the <b>Minimum judges</b> and the <b>Number of winners</b>.',
  'The judging, voting and automatic weights must total <b>100%</b>. For judges only, make judging 100%.',
  'In <b>Criteria &amp; voting</b>, add what judges score. These weights also total 100%.',
  'Use one judging round, <b>Initial Judging</b>. Shortlisting and Final Judging do not add a second round of scores.'
])}
<h2>Invite the judges</h2>
${steps([
  'Open <b>Judging setup</b>, enter the email and press <b>Invite judge</b>. The link lasts 14 days.',
  'The judge signs in with that email and says if they have a conflict, such as a relative who entered.',
  'Check the list of judges.'
])}
${table(
  ['It shows', 'What to do'],
  [
    ['<b>Invited</b>', 'Wait, or remind them.'],
    ['<b>Registered</b>', 'They are ready to judge.'],
    [
      '<b>Conflict review</b>',
      'Read the conflict. They cannot judge. Press <b>Revoke</b> if needed.'
    ],
    ['<b>Invitation expired</b>', 'Press <b>Reinvite</b>.'],
    ['<b>Email needs attention</b>', 'Tell the Super Admin before you try again.']
  ]
)}
<h2>Prepare each entry for the judges</h2>
${steps([
  'In <b>Judging setup</b>, choose an eligible entry.',
  'Write a title and summary without names, school or contact details. Choose a picture only after checking it.',
  'Tick both boxes, and press <b>Save packet</b>. Judges see only this packet.'
])}
${card('Finish every packet before judging starts', '<p>A final score is locked. If you change a packet afterwards, that score is not counted and the judge cannot score it again. Every approved entry needs the minimum number of final scores before you can calculate results.</p>', 'warn')}`
  },
  {
    title: 'Results, prizes and next year',
    flows: ['results', 'awards', 'copy'],
    body: `
<h2>Approve and publish the result</h2>
${steps([
  'When judging is finished, the Super Admin moves the stage to <b>Awaiting Approval</b>.',
  'Open <b>Results</b> and press <b>Calculate or refresh results</b>. Nothing is public yet.',
  'Read the ranking with the committee. If the winning place is tied, the committee decides.',
  'The Super Admin chooses the winner, writes the committee’s endorsement and presses <b>Approve results</b>.',
  'The Super Admin moves the stage to <b>Results Published</b>. The public page then shows the result.'
])}
${card('Approval cannot be undone', '<p>Check the winner and the note before approving. If no entry deserves the prize, the Super Admin can press <b>Approve no award</b>, when the competition allows it.</p>', 'stop')}
<h2>Prizes and certificates</h2>
<p>The website does not pay prizes or make certificates. Agree each prize with the Treasurer before you publish. Collect anything the winner must send, such as the original file, before the prize is given.</p>
<h2>Other kinds of competition</h2>
${table(
  ['Kind', 'What is different'],
  [
    [
      '<b>Quiz</b>',
      'Set the right answers and time limit in <b>Quiz answers</b>, and make the automatic weight 100%.'
    ],
    [
      '<b>Community voting</b>',
      'Each person confirms their contact and votes once. Check votes in <b>Vote review</b>. Cancelling a vote is permanent.'
    ],
    ['<b>In person</b>', 'People register online. Record who came in <b>Entry review</b>.']
  ]
)}
<h2>Use it again next year</h2>
${table(
  ['Button', 'What it does'],
  [
    ['<b>Duplicate</b>', 'Makes a new draft with the same settings. Change the name and dates.'],
    ['<b>Save template</b>', 'Keeps the settings for other competitions.'],
    ['<b>Import draft configuration</b>', 'Loads a settings file. Check it, then create the draft.']
  ]
)}
<p>If it will not save, check that the weights total 100% and the dates are in order. If someone else saved first, open the latest draft again.</p>`
  }
];
export default guide({
  name: 'Competition Management',
  title: 'Competition Management',
  sub: 'A guide for officers who run competitions',
  audience: 'officers',
  covers: [
    'Website/website/CompetitionAdmin.jsx',
    'Website/website/CompetitionConfigurationDetails.jsx',
    'Website/website/CompetitionEntryReview.jsx',
    'Website/website/CompetitionJudgingSetup.jsx',
    'Website/website/CompetitionResultsAdmin.jsx',
    'Website/website/CompetitionNotificationSettings.jsx',
    'Website/functions/competition-lifecycle.js'
  ],
  lead: 'Use this module to run a competition from the first draft to the winner: entries, judges, scores and results.',
  chart: line([
    { t: 'Create a draft and link a form', k: 'start' },
    'Super Admin publishes',
    'Check the entries',
    'Judges score',
    { t: 'Super Admin approves the winner', k: 'good' }
  ]),
  left: [
    'You can',
    ['Prepare drafts and forms', 'Check entries', 'Invite judges', 'Calculate the results']
  ],
  right: [
    'Only the Super Admin can',
    [
      'Publish a competition',
      'Move it to the next stage',
      'Turn its emails on',
      'Approve the result'
    ]
  ],
  pages
});
