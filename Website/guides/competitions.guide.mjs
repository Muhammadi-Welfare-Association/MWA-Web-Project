import { card, steps, table } from './layout.mjs';
import { guide, line } from './kit.mjs';
const NOT_YET = card(
  'You can only prepare drafts for now',
  '<p>Entering, judging, voting, payment and public pages are not ready. Nothing you save here is shown to the public.</p>',
  'stop'
);
const pages = [
  {
    title: 'Create a competition draft',
    flows: ['create', 'schedule', 'rules'],
    body: `
${NOT_YET}
${steps([
  'Open <b>Competition Management</b> in the Admin Console, and press <b>Create competition</b>.',
  'Go through the steps from <b>General</b> to <b>Review</b>. You can open them in any order.',
  'Press <b>Create draft</b>. After that, press <b>Save draft</b> each time you change something.'
])}
${table(
  ['Step', 'What to fill in'],
  [
    [
      '<b>General</b>',
      'Name, type, theme, department, coordinator, contact email, description and instructions'
    ],
    [
      '<b>Schedule</b>',
      'Announcement, registration, submissions, judging, voting and the day the winner is named'
    ],
    [
      '<b>Eligibility</b>',
      'Who may enter: the public or MWA members only, where they live, and the youngest and oldest age'
    ],
    [
      '<b>Categories</b>',
      'Groups such as age 5 to 8. Each can have its own ages and limit. Leave it empty for one group'
    ],
    [
      '<b>Participation</b>',
      'Alone or in a team, how many entries each, the rules on using AI, fees and terms'
    ],
    ['<b>Assessment</b>', 'How it is judged, how many judges, and whether they see names'],
    [
      '<b>Criteria &amp; voting</b>',
      'What judges score, how much each part counts, and any voting'
    ],
    ['<b>Workflow</b>', 'The stages an entry goes through'],
    ['<b>Awards</b>', 'Prizes, their value and what a winner must provide']
  ]
)}
<h2>Dates</h2>
<p>Put them in order: registration opens and closes, submissions open and close, judging, voting, then the winner. Check that none falls on an important Islamic date.</p>
<h2>Who can enter</h2>
${table(
  ['Setting', 'Remember'],
  [
    ['<b>Require guardian consent for minors</b>', 'Tick it if anyone under 18 can enter.'],
    ['<b>Verify membership</b>', 'Use it when only members may enter.'],
    [
      '<b>Registration fee</b>, <b>Entry fee</b>',
      'These are only notes for now. No payment is taken.'
    ]
  ]
)}`
  },
  {
    title: 'Judging, voting and prizes',
    flows: ['judging', 'awards'],
    body: `
<h2>Share out the marks</h2>
${steps([
  'In <b>Assessment</b>, choose the <b>Assessment method</b> and the <b>Minimum judges</b>.',
  'Tick <b>Anonymous judging</b> if judges should not see names.',
  'Enter the <b>Judging weight</b>, <b>Voting weight</b> and <b>Automatic scoring weight</b>. Together they must make 100%.',
  'In <b>Criteria &amp; voting</b>, add what judges look at, and how much each counts. These must also make 100%.',
  'If the community votes, choose the <b>Voting method</b> and how many votes each person has.'
])}
<h2>An example</h2>
${table(
  ['Criterion', 'Weight'],
  [
    ['Message and meaning', '40%'],
    ['Skill', '35%'],
    ['Originality', '25%'],
    ['<b>Total</b>', '<b>100%</b>']
  ]
)}
<h2>Stages</h2>
<p>In <b>Workflow</b>, put the stages in order with <b>Move up</b> and <b>Move down</b>. For example: check the entry, judge it, approve the winner, announce.</p>
<h2>Prizes</h2>
${steps([
  'In <b>Awards</b>, enter the <b>Number of winners</b>.',
  'Add each prize: its name, type, value in dollars and any conditions.',
  'Under <b>Winner deliverables</b>, add anything a winner must send, for example the original file, and tick <b>Mandatory</b> if it is required.'
])}
${card('Agree prizes first', '<p>Ask the Treasurer before you write a prize with a value.</p>', 'warn')}`
  },
  {
    title: 'Forms, checking and copying',
    flows: ['forms', 'review', 'copy'],
    body: `
<h2>Link a registration form</h2>
${steps([
  'Save the competition draft first.',
  'Under <b>Competition forms</b>, press <b>Create form in Form Builder</b>. You need the Form Builder module.',
  'Write the questions and save.',
  'To change it later, press <b>Edit in Form Builder</b>.'
])}
<p>A form linked to a competition stays unpublished for now. If you need entries soon, make an ordinary form in Form Builder without linking it.</p>
<h2>Check the draft</h2>
${steps([
  'Open <b>Review</b>. The <b>Draft preview</b> shows the whole competition.',
  'Check the dates, ages, weights and prizes.',
  'Ask the coordinator to read it too.',
  'Press <b>Save draft</b>.'
])}
<h2>Use it again next year</h2>
${table(
  ['Button', 'What it does'],
  [
    ['<b>Duplicate</b>', 'Makes a new draft with the same settings. Change the name and dates.'],
    ['<b>Save template</b>', 'Keeps the settings to start other competitions from.'],
    [
      '<b>Import draft configuration</b>',
      'Loads a settings file, JSON, under 200 KB. Check it, then create the draft.'
    ]
  ]
)}
${card('If it will not save', '<p>Check that each set of weights makes 100%, that the dates are in order, and that the required boxes are filled. If someone else changed the draft, reload it first.</p>', 'info')}`
  }
];
export default guide({
  name: 'Competition Management',
  title: 'Competition Management',
  sub: 'A guide for officers who plan competitions',
  audience: 'officers',
  covers: [
    'Website/website/CompetitionAdmin.jsx',
    'Website/website/CompetitionConfigurationDetails.jsx'
  ],
  lead: 'Use this module to write down all the rules of a competition before it starts. Public entry is not ready yet, so these are drafts.',
  chart: line([
    { t: 'Create a draft', k: 'start' },
    'Set dates and rules',
    'Set judging and prizes',
    'Review it together',
    { t: 'Draft is ready', k: 'good' }
  ]),
  left: ['Ready now', ['Write and save drafts', 'Duplicate a draft', 'Link a form draft']],
  right: [
    'Not ready yet',
    ['Public entry pages', 'Judging and voting', 'Fees and payments', 'Announcing winners']
  ],
  pages
});
