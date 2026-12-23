import { card, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Change words and pictures',
    flows: ['edit', 'image', 'services', 'documents'],
    body: `
<h2>Change words</h2>
${steps([
  'Open <b>Website CMS</b> in the Admin Console. Wait for “Published content loaded”.',
  'In <b>Content</b>, type a word from the part you want in <b>Find a content field</b>.',
  'Change the words. The website behind the editor shows how they will look.',
  'Press <b>Publish changes</b> when you are happy.'
])}
<h2>Change a picture</h2>
${steps([
  'Find the picture in <b>Content</b>.',
  'Upload a PNG, JPEG or WebP file up to 2 MB, no more than 4,096 pixels on a side.',
  'Look at the preview, and press <b>Publish changes</b>.',
  'To go back to the first picture, press <b>Use supplied image</b>, then publish.'
])}
${card('These pictures are public', '<p>Anyone can see them as soon as you publish. Never upload a letter, a form or anything private.</p>', 'stop')}
<h2>What you can and cannot change here</h2>
${table(
  ['You want to change', 'Where'],
  [
    [
      'Words, links and pictures on the home page and service pages',
      'Here, if the search finds it'
    ],
    ['The contact email or a link', 'Here. A link must start with https, or be an email address'],
    [
      'A document, such as the Constitution',
      '<b>Resources Library</b> in the Admin Console. See page 5'
    ],
    ['Events and hall bookings', 'Events and Bookings'],
    ['Photographs in the gallery', 'Media Hub'],
    ['Registration forms', 'Form Builder'],
    [
      'Which form the Tutoring or Saturday School page opens',
      "Here: paste the form's link from Form Builder into that page's <b>Registration form</b> or <b>Enquiry form</b> box. Left empty, the button opens the contact form"
    ],
    ['Anything the search does not find', 'It is part of the website’s code. Ask the Super Admin']
  ]
)}
${card('Writing well', '<p>Use short sentences and everyday words. Check names, dates and prices twice. Khadim reads the public website too, so a wrong price here becomes a wrong answer there.</p>', 'info')}`
  },
  {
    title: 'Colours and logo',
    flows: ['publish'],
    body: `
<h2>Colours</h2>
${steps([
  'Open <b>Appearance</b>.',
  'Choose the <b>Website default palette</b>, and light or dark as the <b>Website default appearance</b>.',
  'Tick <b>Use a custom primary colour</b> only if MWA has chosen one.',
  'Check that all the words are easy to read in light and in dark.',
  'Press <b>Publish changes</b>.'
])}
<p>Visitors can choose their own look. Theirs is used before the website’s. If you do not see your change, choose <b>Website defaults</b> in Appearance on the website.</p>
<h2>Logo</h2>
${steps([
  'Open <b>Logo &amp; backup</b>.',
  'Press <b>Choose a replacement logo</b>. Use PNG, JPEG or WebP, up to 400 KB.',
  'Look at it in the preview, and press <b>Publish changes</b>.',
  'To go back, press <b>Use supplied logo</b>, then publish.'
])}
<h2>Publishing</h2>
${line([
  { t: 'Your change', k: 'start' },
  'A preview only you see',
  'Press <b>Publish changes</b>',
  { t: 'Everyone sees it', k: 'good' }
])}
${table(
  ['Message', 'What it means'],
  [
    ['<b>Previewing unpublished changes</b>', 'Only you can see them.'],
    ['<b>Published successfully</b>', 'Everyone can see them now.'],
    ['<b>No unpublished changes</b>', 'There is nothing to publish.']
  ]
)}
${card('Your changes are not kept as a draft online', '<p>If you close the page before you publish, they may be lost. Publish, or export a backup, before you stop.</p>', 'warn')}`
  },
  {
    title: 'Backups and problems',
    flows: ['undo'],
    body: `
<h2>Make a backup before a big change</h2>
<p>Open <b>Logo &amp; backup</b> and press <b>Export content backup</b>. Keep the file with the date in its name. It holds the words, links, logo and colours.</p>
<h2>Go back to an earlier version</h2>
${ask(
  [
    ['Have you already published the mistake?', 'Press <b>Clear unsaved changes</b>'],
    ['Do you have a backup from before?', 'Correct the words by hand, and publish']
  ],
  'Restore the backup'
)}
${steps([
  'Open <b>Logo &amp; backup</b>.',
  'Choose your file under <b>Restore a content backup</b>.',
  'Check the website in the preview. Nothing has changed online yet.',
  'Press <b>Publish changes</b>.'
])}
${card('There is no list of old versions', '<p>Only your own backup files can bring old words back. That is why a backup before a big change matters.</p>', 'warn')}
<h2>Problems and answers</h2>
${table(
  ['Message or problem', 'What to do'],
  [
    [
      '“Someone published changes after you opened the editor”',
      'Export your draft. Reload the page, and put your changes in again.'
    ],
    ['“Use an HTTPS or email link”', 'Start the link with https://, or enter an email address.'],
    ['“CMS access not assigned”', 'Ask the Super Admin for access to Website CMS.'],
    [
      '“The changes could not be published”',
      'Your draft is still there. Wait a minute and press publish again.'
    ],
    ['The picture is refused', 'Check the type and the size.'],
    ['You published, but a friend sees the old words', 'Ask them to reload the page.']
  ]
)}`
  },
  {
    title: 'Resources Library',
    flows: ['resources'],
    body: `
<p>MWA’s public documents, such as the Constitution, are kept in the <b>Resources Library</b>. Everyone with Website CMS access can change them.</p>
<h2>Add a document</h2>
${steps([
  'Open <b>Resources Library</b> in the Admin Console, and press <b>Add a document</b>.',
  'Enter a title, a short description and a category. The date is optional.',
  'Tick <b>Show on the home page</b> if you want it there. Up to four can be shown.',
  'Choose a PDF up to 20 MB. Save a Word document as a PDF first.',
  'Tick that MWA may publish it, and press <b>Publish document</b>.'
])}
${table(
  ['To…', 'Press', 'What happens'],
  [
    [
      'Put in a new file',
      '<b>Replace file</b>',
      'The web link stays the same. The old file is kept privately.'
    ],
    ['Change the title or category', '<b>Edit details</b>', 'The file does not change.'],
    [
      'Take it off for a while',
      '<b>Hide</b>',
      'Visitors cannot open it. Press <b>Show</b> to put it back.'
    ],
    [
      'Take it off the list',
      '<b>Remove</b>',
      'It moves to <b>Removed documents</b>. Press <b>Bring back</b> there.'
    ],
    [
      'Go back to an old file',
      '<b>Earlier versions</b>, then <b>Use this version</b>',
      'The old file is on the website again.'
    ]
  ]
)}
<p>Visitors press <b>View all resources</b> on the home page to see every document, by category, with a search box.</p>
${card('Khadim waits for approval', '<p>After you add or replace a file, Khadim only gives its link. A Tools and Automation officer must approve its text before he answers from it.</p>', 'info')}
${card('Everything here is public', '<p>Never add a document with private, member or bank details. Add a book or another person’s work only if MWA has permission to publish it.</p>', 'stop')}`
  }
];
export default guide({
  name: 'Website CMS',
  title: 'Website CMS',
  sub: 'A guide for officers who change the website’s words and pictures',
  audience: 'officers',
  covers: ['Website/website/index.html', 'Website/website/ResourcesAdmin.jsx'],
  lead: 'Use this editor to change words, pictures, colours and the logo on the MWA website. You see each change before anyone else does.',
  chart: line([
    { t: 'Find the words', k: 'start' },
    'Change them',
    { t: 'Is the preview right?', k: 'dec' },
    'Publish',
    { t: 'Check the website', k: 'good' }
  ]),
  left: [
    'The three sections',
    [
      '<b>Content</b>: words, links and pictures',
      '<b>Appearance</b>: colours',
      '<b>Logo &amp; backup</b>: the logo, and saving a copy'
    ]
  ],
  right: [
    'Take care',
    [
      'Publishing is immediate',
      'Make a backup before a big change',
      'One person should edit at a time'
    ]
  ],
  pages
});
