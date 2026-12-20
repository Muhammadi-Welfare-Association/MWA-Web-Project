import { card, steps, table } from './layout.mjs';
import { ask, guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Upload photographs',
    flows: ['upload'],
    body: `
${ask(
  [
    ['Are the people in it happy to be shown?', 'Do not publish it'],
    ['Is it clear, and right for the website?', 'Choose another photograph'],
    ['Is it JPEG, PNG or WebP, under 5 MB?', 'Make it smaller first']
  ],
  'Upload it'
)}
${steps([
  'Open <b>Media Hub</b> in the Admin Console, then <b>Upload</b>.',
  'Press <b>Choose photographs</b>, or drop several on the page.',
  'Fill in the details they share: event, category, date and tags. Press <b>Apply details to all</b>.',
  'Check each photograph. Give it a title and a caption, and change anything that is different.',
  'Choose <b>Public</b> to show it, or <b>Hidden</b> to keep it for officers.',
  'Press <b>Publish</b>.'
])}
${table(
  ['Detail', 'Why it helps'],
  [
    ['<b>Title</b>', 'Visitors see it, and search finds it.'],
    ['<b>Event</b> and <b>Event date</b>', 'Photographs are grouped by them.'],
    ['<b>Category</b>', 'Visitors can choose the kind they want.'],
    ['<b>Tags</b>', 'Extra words for searching. Put a comma between them.'],
    ['<b>Caption</b>', 'A sentence about the photograph.']
  ]
)}
${card('Children and private moments', '<p>Get permission from a parent before you show a child. If anyone asks MWA to remove a photograph, hide it straight away and decide afterwards.</p>', 'stop')}
${card('Some files were skipped?', '<p>The page says how many. They were too large or the wrong type. The others are fine.</p>', 'info')}`
  },
  {
    title: 'Find, change, hide or delete',
    flows: ['details', 'visibility', 'bulk', 'download', 'delete'],
    body: `
<h2>Find photographs</h2>
<p>Open <b>Library</b>. Search by photograph, event or tag, or choose an event, category, year or month. You can sort by newest, oldest or title, and group them.</p>
<h2>Change one</h2>
${steps([
  'Open the photograph and press <b>Edit</b>.',
  'Change the title, event, category, date, tags or caption.',
  'Choose <b>Public</b> or <b>Hidden</b>.',
  'Press <b>Save</b>.'
])}
<h2>Change several at once</h2>
${steps([
  'Tick the photographs, or press <b>Select all shown</b>.',
  'Choose what to do (see the table).',
  'Read the message. It says how many were changed.'
])}
${table(
  ['Button', 'What it does'],
  [
    [
      '<b>Edit selected details</b>',
      'Changes the details you fill in. An empty box leaves that detail as it is.'
    ],
    ['<b>Publish selected</b>', 'Shows them on the website.'],
    ['<b>Hide selected</b>', 'Takes them off the website. Officers still have them.'],
    ['<b>Download ZIP</b>', 'Saves copies on your computer in one file.'],
    ['<b>Delete selected</b>', 'Removes them for good.']
  ]
)}
${card('Hide, or delete?', '<p>Hiding can be undone. Deleting removes the photograph and its original for ever. If you are not sure, hide it. Download a copy before you delete.</p>', 'stop')}`
  },
  {
    title: 'Featured photos and YouTube',
    flows: ['order', 'feature', 'youtube'],
    body: `
<h2>Choose the photographs people see first</h2>
<p>Open <b>Featured photos</b>. There are two sets: the <b>Hero slideshow</b>, which is the large one at the top, and the thumbnail slideshow below it.</p>
${steps([
  'Under <b>Add a featured photograph</b>, choose a public photograph.',
  'Use the arrows to put them in order. The first is shown first.',
  'Press <b>Remove photograph</b> to take one out. It stays in the library.',
  'Press <b>Save featured photos</b>.',
  'Open the Media Hub as a visitor to check.'
])}
${table(
  ['It shows', 'What it means'],
  [
    ['<b>No photographs selected</b>', 'The website uses your public photographs by itself.'],
    [
      '<b>Photograph no longer public</b>',
      'It was hidden or deleted. Remove it from the set and choose another.'
    ]
  ]
)}
<p>Wide, bright photographs work best in the large slideshow. The other photographs are in order of date or title, so only featured ones have an order you choose.</p>
<h2>YouTube recordings</h2>
<p>The <b>YouTube</b> page shows recent programmes from MWA’s YouTube channel by itself. There is nothing to do here.</p>
${table(
  ['You want to', 'Do this'],
  [
    [
      'Add a recording',
      'Upload it to MWA’s YouTube channel as public. It appears on the website later.'
    ],
    ['Change its title or picture', 'Change it on YouTube.'],
    ['Take it off the website', 'Make it private, or remove it, on YouTube.'],
    ['It is not showing yet', 'Wait an hour. If it is still missing, tell the Super Admin.']
  ]
)}`
  }
];
export default guide({
  name: 'Media Hub',
  title: 'Media Hub Administration',
  sub: 'A guide for officers who look after photographs',
  audience: 'officers',
  covers: ['Website/website/GalleryPage.jsx'],
  lead: 'Use this module to share photographs of MWA events, and to choose the ones people see first.',
  chart: line([
    { t: 'Choose good photographs', k: 'start' },
    { t: 'Permission to show them?', k: 'dec' },
    'Upload and add details',
    'Publish',
    { t: 'Choose featured photos', k: 'good' }
  ]),
  left: [
    'The three sections',
    [
      '<b>Library</b>: find and change photographs',
      '<b>Upload</b>: add new ones',
      '<b>Featured photos</b>: choose the slideshows'
    ]
  ],
  right: [
    'Take care',
    [
      'Ask before showing children',
      'Deleting cannot be undone',
      'Hide a photograph if anyone objects'
    ]
  ],
  pages
});
