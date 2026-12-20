import { card, steps, table } from './layout.mjs';
import { guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Show or hide posts, and connect an account',
    flows: ['moderate', 'connect'],
    body: `
<h2>Show or hide a post</h2>
<p>The <b>From our community</b> part of the website shows selected social media posts.</p>
${steps([
  'Open <b>Social Media Administration</b>, and find <b>Social post visibility</b>.',
  'Press <b>Refresh</b> to see the latest posts.',
  'Press <b>View original post</b> if you want to check it.',
  'Press <b>Hide from website</b>, or <b>Show on website</b>.',
  'Open the public page to check.'
])}
${table(
  ['What you do', 'What happens'],
  [
    ['Hide a post', 'It leaves the MWA website only. It is still on Facebook or Instagram.'],
    ['Show it again', 'It comes back to the website.'],
    ['Change its words', 'You cannot do it here. Change it on the social media account.']
  ]
)}
<p>Each change is kept in the audit log with your name.</p>
${card('Hide a post if', '<p>It shows someone who objects, it is out of date, or it could hurt or mislead people. Then tell the person who runs the account.</p>', 'warn')}
<h2>Connect an account</h2>
${steps([
  'Find the channel. <b>Connected</b> means it is working.',
  'If it is not, press <b>Connect</b> and read what is needed.',
  'The person who manages MWA’s account on that channel must give permission.',
  'Press <b>View public page</b> after it is connected.'
])}
${card('Some channels are not ready', '<p>If it says that account authorization is not configured, nobody can connect it from this page yet. Visitors see <b>Coming soon</b>. Tell the Super Admin. Never put a social media password in a message or a note.</p>', 'info')}
<h2>Problems and answers</h2>
${table(
  ['Problem', 'What to do'],
  [
    ['<b>No posts are available yet</b>', 'The channel is not connected, or has no posts.'],
    [
      'A new post is missing',
      'Press <b>Refresh</b>. If it is still missing, tell the Super Admin.'
    ],
    ['YouTube recordings', 'They are in the Media Hub, not here.']
  ]
)}`
  }
];
export default guide({
  name: 'Social Media Administration',
  title: 'Social Media Administration',
  sub: 'A guide for officers who look after social media on the website',
  audience: 'officers',
  covers: [
    'Website/website/SocialMediaAdmin.jsx',
    'Centralised Calendar/src/components/SocialModeration.jsx'
  ],
  lead: 'Use this module to choose which social media posts appear on the MWA website.',
  chart: line([
    { t: 'A post is made', k: 'start' },
    'It appears in the list',
    { t: 'Right for the website?', k: 'dec' },
    { t: 'Show it or hide it', k: 'good' }
  ]),
  left: [
    'You can',
    [
      'Show a post on the website',
      'Hide a post from the website',
      'See which channels are connected'
    ]
  ],
  right: ['You cannot', ['Write a post', 'Delete a post from social media', 'Reply to comments']],
  pages
});
