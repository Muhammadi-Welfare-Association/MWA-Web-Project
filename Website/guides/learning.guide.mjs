import { card, steps, table, two } from './layout.mjs';
import { guide, line, MAIL } from './kit.mjs';
const TUTORING = MAIL('tutoring'),
  SCHOOL = MAIL('school');
const pages = [
  {
    title: 'MWA Saturday School',
    flows: ['school', 'school-register'],
    body: `
${table(
  ['About', 'Saturday School'],
  [
    ['When', 'Every Saturday during NSW school terms'],
    ['Where', 'The MWA centre, Kemps Creek'],
    ['Who', 'Children and young people from Pre-Kindy (ages 3 to 4) to ages 16 to 17'],
    ['Fee', '<b>$50 for each child</b>, paid at the beginning of Term 1'],
    ['Classes', 'Grouped by age and level'],
    ['Contact', SCHOOL]
  ]
)}
<h2>What students learn</h2>
${table(
  ['Subject', 'Topics'],
  [
    [
      '<b>Quran</b>',
      'Reading with Tajweed and Makharij, recitation, memorising selected surahs, and understanding the meaning'
    ],
    [
      '<b>Islamic Studies</b>',
      'Beliefs (Aqaid) and practice (Fiqh), Akhlaq and good character, and the lives of the Prophet (saw) and the Ahlul Bayt (as)'
    ],
    ['<b>Urdu</b>', 'Reading, writing, speaking and listening']
  ]
)}
<h2>Register a child</h2>
${steps([
  'On the website open <b>Learn together</b>, then <b>Explore Saturday School</b>.',
  'Press <b>Register for Saturday School</b>.',
  'Use <b>one form for the whole family</b>. Fill in your details once, then press <b>Add another child</b> for each brother or sister. The form adds up the fee.',
  'Press <b>Submit response</b>.',
  'The school team confirms your child’s class before the term begins.',
  'Pay the fee at the beginning of Term 1.'
])}
<h2>Questions</h2>
${table(
  ['Question', 'Answer'],
  [
    [
      'What time are the classes?',
      `The website does not show the class times. Ask the school at ${SCHOOL}.`
    ],
    ['Can my child start in the middle of the year?', `Ask the school at ${SCHOOL}.`],
    ['Is there school in the holidays?', 'No. It runs during NSW school terms.'],
    [
      'Where do existing families sign in?',
      'On the Saturday School page press <b>Existing families: parent portal</b>. The school helps with that sign-in. It is separate from My MWA.'
    ],
    ['My child will be away', `Tell the school at ${SCHOOL}.`],
    [
      'Do we have to be MWA members?',
      `The website does not ask for membership. If you are not sure, ask ${SCHOOL}.`
    ]
  ]
)}`
  },
  {
    title: 'MWA Tutoring',
    flows: ['tutoring', 'tutoring-enrol', 'ask'],
    body: `
${table(
  ['About', 'Tutoring'],
  [
    ['When', 'Every Sunday during school terms'],
    ['Where', 'The MWA centre, Kemps Creek'],
    ['Who', 'Primary and High School students, Kindergarten to Year 12'],
    ['What', 'The NSW curriculum, so Sunday work matches school work'],
    ['Contact', TUTORING]
  ]
)}
<h2>Subjects</h2>
${table(
  ['Years', 'Subjects'],
  [
    [
      '<b>Primary</b>, Kindergarten to Year 6',
      'English, Mathematics, Science and Technology, HSIE (History and Geography), and preparation for NAPLAN, OC and Selective School tests'
    ],
    [
      '<b>High School</b>, Years 7 to 12',
      'English, Mathematics (Standard, Advanced and Extension), Science (Biology, Chemistry and Physics), HSIE (History, Geography and Commerce), and preparation for NAPLAN, exams and the HSC'
    ]
  ]
)}
<h2>Enrol</h2>
${line(
  [
    { t: 'Send the enrolment enquiry', k: 'start' },
    'The team looks at year, subjects and needs',
    'They contact you about the class and start date',
    { t: 'Classes begin', k: 'good' }
  ],
  94
)}
${steps([
  'On the website open <b>Learn together</b>, then <b>Explore tutoring</b>.',
  'Press <b>Register for Tutoring</b>. Use <b>one form for each child</b>.',
  'Give the year level, the subjects and what your child needs help with.',
  'The tutoring team reviews it and contacts you to confirm the class, start date and other details.'
])}
${two(
  card(
    'What does tutoring cost, and what time is it?',
    `<p>The website does not show the tutoring fee or class times. Ask at ${TUTORING}.</p>`,
    'warn'
  ),
  card(
    'Can we do both?',
    '<p>Yes. Saturday School and Tutoring are separate and on different days. Register for each one.</p>',
    'info'
  )
)}
<h2>Who do I ask?</h2>
${table(
  ['About', 'Contact'],
  [
    ['Saturday School classes, fees or registration', SCHOOL],
    ['Tutoring subjects, times or places', TUTORING],
    [
      'Teaching or helping as a volunteer',
      'Send an enquiry from <b>Contact</b> on the website and choose <b>Volunteering</b>.'
    ]
  ]
)}`
  }
];
export default guide({
  name: 'Saturday School and Tutoring',
  title: 'School and Tutoring',
  sub: 'What children learn, what it costs and how to enrol',
  covers: [
    'Website/shared/learning-pages.json',
    'Website/website/learning-pages.js',
    'Website/website/learning-links.mjs'
  ],
  lead: 'MWA has two separate programmes for children and young people: <b>Saturday School</b> for Quran, Islamic Studies and Urdu, and <b>Tutoring</b> on Sunday for school subjects.',
  chart: line(
    [
      { t: 'Choose Saturday School or Tutoring', k: 'start' },
      'Complete the form',
      'The team reviews it',
      { t: 'Your child’s class is confirmed', k: 'good' }
    ],
    96
  ),
  left: [
    'Have these ready',
    [
      'Your child’s name, age and school year',
      'Your email and mobile',
      'For tutoring, the subjects they need'
    ]
  ],
  right: [
    'Good to know',
    [
      'Saturday School uses one form for the family. Tutoring uses one form for each child.',
      'Both run only in school terms.',
      'Both are at the MWA centre in Kemps Creek.'
    ]
  ],
  pages
});
