import { card, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Run a report',
    flows: ['report', 'filters', 'export'],
    body: `
<p>Form Insights counts the registrations people sent on MWA forms. A registration is not the same as coming to the event.</p>
${steps([
  'Open <b>Form Insights</b> in the Admin Console. You can also press <b>Insights</b> in Form Builder.',
  'Choose the <b>Reporting period</b>: your own dates, a month or a year. All are Sydney time.',
  'Under <b>Date basis</b>, choose when the form was sent, or the date of the event.',
  'Choose one form or event if you need only that. Or choose programme categories.',
  'Press <b>Run report</b>.'
])}
${table(
  ['What you see', 'What it means'],
  [
    ['<b>submissions</b>', 'How many forms were sent.'],
    ['<b>events receiving entries</b>', 'How many events got at least one.'],
    ['<b>identified people</b>', 'Different people, where an officer has confirmed who they are.'],
    ['Yearly and monthly charts', 'Press a bar to look at that year or month only.'],
    ['Events list', 'Which events got the most. Press one to look at it only.'],
    [
      '<b>Coverage incomplete</b>',
      'Some older forms have not been counted yet. The real number is higher.'
    ]
  ]
)}
${card('Changed a filter?', '<p>The report does not change until you press <b>Run report</b> again. The line <b>Applied</b> shows the filters in use.</p>', 'warn')}
<h2>Export it</h2>
<p>Press <b>Export Excel</b> or <b>Export PDF</b>. You get the totals for the whole report, not people’s answers. If it says that the data changed, run the report again and then export.</p>
<h2>Too large?</h2>
<p>The page refuses a very large report instead of showing half of it. Choose fewer dates or one event.</p>`
  },
  {
    title: 'What people answered',
    flows: ['answers', 'mapping'],
    body: `
<p>Forms often ask the same thing in different words, such as “Meal” and “Food choice”. First an officer says that they mean the same. This is called mapping. Then you can count them together.</p>
${line([
  { t: 'Choose a form', k: 'start' },
  'Inspect its questions',
  'Map each question',
  'Mark it reviewed',
  { t: 'Analyse the answers', k: 'good' }
])}
<h2>Map the questions</h2>
${steps([
  'Open <b>Historical question mapping review</b>, and enter the <b>Form reference</b>.',
  'Press <b>Find available revisions</b> and choose one. A revision is one version of the form.',
  'Press <b>Inspect revision</b>. Press <b>Continue</b> until it is complete.',
  'For each question, choose the <b>Semantic role</b>, for example name, email or mobile.',
  'For a question you want to count, give a short key, for example <b>meal_choice</b>. Use the same key on every form.',
  'Press <b>Save mapping draft</b>. Check it, then press <b>Mark this revision reviewed</b>.'
])}
<p>If an earlier version is already mapped, press <b>Copy earlier mapping as draft</b>, and check it. Mapping never changes anyone’s answers.</p>
<h2>Count the answers</h2>
${steps([
  'Under <b>Reviewed mapped-answer analysis</b>, enter the <b>Reviewed concept key</b>.',
  'Enter a second key if you want to compare two, for example meal and age group.',
  'Press <b>Analyse mapped answers</b>.',
  'Download it as Excel or PDF if you need it.'
])}
${card('Think about privacy before you map', '<p>Everyone who can see Insights will see the totals for each choice. Do not map a question about health or money unless MWA needs the totals. Written answers, contacts and consent are never shown here.</p>', 'stop')}`
  },
  {
    title: 'Find a person and their history',
    flows: ['people', 'link'],
    body: `
<p>You need the person-search permission for this page. Contacts are partly hidden.</p>
<h2>Find someone</h2>
${steps([
  'Open <b>Find a respondent</b>.',
  'Choose the dates, and search by <b>Name</b>, <b>Email</b> or <b>Mobile</b>.',
  'Press <b>Search respondent records</b>.',
  'Press <b>Choose for timeline</b>, then <b>Show respondent timeline</b>.'
])}
${table(
  ['Result', 'What it means'],
  [
    [
      '<b>Confirmed respondent</b>',
      'An officer has checked that these forms belong to one person.'
    ],
    ['<b>Unresolved response candidate</b>', 'It looks like the person, but nobody has checked.']
  ]
)}
<h2>Link a form to a person</h2>
${ask(
  [
    ['Do the name and a contact both match?', 'Do not link it'],
    ['Could it be a relative with the same phone?', 'Link it']
  ],
  'Check the form, or leave it'
)}
${steps([
  'Map the questions of that form version first (page 3).',
  'Open <b>Respondent identity review</b>. Enter the form, the response reference and the inspection job ID.',
  'Press <b>Inspect respondent candidates</b>, and compare them.',
  'Press <b>Confirm this response link</b>. If the person is new, press <b>Create a distinct respondent and link</b>.'
])}
${table(
  ['You want to', 'Press'],
  [
    ['Remove a wrong link', '<b>Remove this response link</b>'],
    [
      'Join two records of the same person',
      '<b>Review whole-record merge</b>, read it, then <b>Confirm reviewed merge</b>'
    ],
    [
      'Undo a merge',
      '<b>Undo reviewed merge</b>, with its reference. It works only if nothing has changed since'
    ]
  ]
)}
<p>Linking never changes the answers or the consent on a form.</p>`
  },
  {
    title: 'Compare events and new people',
    flows: ['compare', 'cohorts', 'programmes'],
    body: `
<h2>Compare events</h2>
${table(
  ['You want to know', 'Use', 'What you get'],
  [
    [
      'Who registered for both of two events',
      '<b>Compare two events</b>',
      'People in both, only in the first, and only in the second'
    ],
    [
      'Who comes back, over several events',
      '<b>Compare several events</b>, from 2 to 20',
      'People at every event, and how many each pair shares'
    ]
  ]
)}
${steps([
  'Press <b>Find accessible events</b> and choose them. For several, enter the event references with commas between them.',
  'Press <b>Compare events</b>, or <b>Compare selected events</b>.',
  'Press <b>Respondent list</b> to see the names, if you have permission.'
])}
${card('Only confirmed people are counted', '<p>“Only the first event” does not prove that someone missed the second. Their second form may not be linked yet.</p>', 'warn')}
<h2>First-time and returning people</h2>
${steps([
  'Choose the period, and the date when history starts.',
  'Press <b>Run first-known report</b>. <b>First-known</b> means the first form MWA has for them. <b>Returning</b> means there was an earlier one.',
  'Press <b>Run cohort heatmap</b> to see, for each year, how many people came back later.',
  'Download it as Excel or PDF. It holds totals, not names.'
])}
<h2>Programme categories</h2>
<p>Categories such as Majlis, Milad or Youth let you filter reports. The Super Admin looks after them.</p>
${steps([
  'Open <b>Programme category review</b>, and press <b>Load category catalogue</b>.',
  'Add a name with <b>Create category</b> if it is missing.',
  'Enter the event reference, and press <b>Inspect event</b>.',
  'Tick the categories, and press <b>Save reviewed categories</b>.'
])}
<p>An event with none is counted as <b>Unknown</b>. If the event changes, it asks you to review it again.</p>`
  },
  {
    title: 'Access, and keeping totals right',
    flows: ['viewers', 'index'],
    body: `
<h2>Give a volunteer access to one event</h2>
<p>Only the Super Admin can do this. The volunteer sees one event, and only the answers you choose.</p>
${steps([
  'In Form Builder, open <b>Event Response Viewers</b>.',
  'Enter the <b>Volunteer email</b>, and choose the <b>Assigned event</b>.',
  'Choose the answers they need. Leave out contacts unless they must call people.',
  'Choose when the access ends, and press <b>Save viewer access</b>.',
  'To stop it early, press <b>Revoke</b>.'
])}
<h2>Give an officer one part of the responses</h2>
<p>In <b>Scoped response details</b>, the Super Admin can give an officer some forms or events, until a date, either to view or to view and export. When both forms and events are chosen, a response must match both. The officer sees full answers, so choose as little as possible.</p>
<h2>Count older forms</h2>
<p>New forms are counted by themselves. Older ones must be prepared once. Only the Super Admin sees these buttons.</p>
${table(
  ['Button', 'What it does'],
  [
    ['<b>Preview next batch</b>', 'Shows what would be counted. It changes nothing.'],
    [
      '<b>Index next batch</b>',
      'Counts up to 50 responses. Press it until it says the end is reached.'
    ],
    [
      '<b>Start a new reconciliation scan</b>',
      'Compares the totals with the real forms. It repairs nothing.'
    ],
    ['<b>Run next reconciliation batch</b>', 'Continues that scan. Press it until it has finished.']
  ]
)}
${table(
  ['Result', 'What to do'],
  [
    ['<b>Reconciled</b>', 'The totals agree.'],
    ['<b>Coverage incomplete</b>', 'Continue indexing that form, and scan again.'],
    ['<b>Not checked</b>', 'Run a scan for it.']
  ]
)}
${card('Agree first', '<p>Do not count old forms until MWA has agreed how long to keep them and what they may be used for.</p>', 'warn')}`
  }
];
export default guide({
  name: 'Form Insights',
  title: 'Form Insights',
  sub: 'A guide for officers who study registrations',
  audience: 'officers',
  covers: [
    'Website/website/FormInsights.jsx',
    'Website/website/InsightsAnswers.jsx',
    'Website/website/InsightsCharts.jsx',
    'Website/website/InsightsDetail.jsx',
    'Website/website/InsightsMapping.jsx',
    'Website/website/InsightsMultiEvent.jsx',
    'Website/website/InsightsPeople.jsx',
    'Website/website/InsightsProgrammeFilters.jsx',
    'Website/website/InsightsProgrammes.jsx',
    'Website/website/InsightsRespondentLookup.jsx',
    'Website/website/InsightsRespondentReports.jsx',
    'Website/website/InsightsRespondents.jsx'
  ],
  lead: 'Use this module to see how many people register, what they choose, and who comes back.',
  chart: line([
    { t: 'Choose the period', k: 'start' },
    'Choose forms or events',
    'Run the report',
    'Read the charts',
    { t: 'Export the totals', k: 'good' }
  ]),
  left: [
    'Good questions to ask',
    [
      'Are more people registering than last year?',
      'Which programmes bring new people?',
      'How much food do we need?'
    ]
  ],
  right: [
    'Remember',
    [
      'Registering is not attending',
      'Older forms may not be counted yet',
      'Names need a separate permission'
    ]
  ],
  pages
});
