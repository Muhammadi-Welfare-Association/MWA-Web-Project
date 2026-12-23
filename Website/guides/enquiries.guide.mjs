import { card, steps, table, two } from './layout.mjs';
import { ask, guide, line, MAIL } from './kit.mjs';
const pages = [
  {
    title: 'Read and share out enquiries',
    flows: ['read', 'assign', 'status', 'older'],
    body: `
<p>Every message sent from the website’s contact form comes here. All officers with this module share one inbox.</p>
<h2>Find and read an enquiry</h2>
${steps([
  'Open <b>Contact &amp; Enquiries</b> in the Admin Console.',
  'Choose a filter: <b>Active enquiries</b>, <b>All enquiries</b>, <b>Assigned to me</b>, or one status.',
  'Or type in <b>Search loaded enquiries</b>.',
  'Press an enquiry to read the conversation. A mark shows the ones you have not read.'
])}
${card('Cannot find an old one?', '<p>The search looks only at the enquiries already on the page. Press <b>Load older enquiries</b>, then search again. In a long conversation, press <b>Load earlier messages</b>.</p>', 'info')}
<h2>Take an enquiry</h2>
<p>Press <b>Assign to me</b>, so nobody else answers the same person. If you cannot finish it, press <b>Unassign me</b> and leave an internal note. You can assign an enquiry only to yourself.</p>
<h2>Keep the status right</h2>
${table(
  ['Status', 'Use it when'],
  [
    ['<b>New</b>', 'Nobody has started yet.'],
    ['<b>In progress</b>', 'Someone is working on it.'],
    ['<b>Awaiting visitor</b>', 'You answered, and need something from the person.'],
    ['<b>Resolved</b>', 'It is finished. It leaves the active list.'],
    ['<b>Spam</b>', 'It is junk. It leaves the active list, and nobody is notified of replies.']
  ]
)}
<p>If you marked something as spam by mistake, show <b>All enquiries</b>, open it and choose another status. You cannot email the person until you do.</p>`
  },
  {
    title: 'Reply, or leave a private note',
    flows: ['reply', 'note'],
    body: `
${ask(
  [
    ['Do you know the answer?', 'Leave an internal note for the team'],
    ['Has nobody replied already?', 'Wait for that email to be sent']
  ],
  'Write an email reply'
)}
<h2>Reply by email</h2>
${steps([
  'Open the enquiry and read the whole conversation.',
  'Under <b>Message type</b>, choose <b>Email reply to</b> the person.',
  'Write in <b>Your response</b>. Use plain, kind words.',
  'Read it again, and press <b>Queue email reply</b>.',
  'The reply is sent in the next few minutes. Its status is shown under the message.',
  'Change the enquiry to <b>Awaiting visitor</b> or <b>Resolved</b>.'
])}
<p>The person gets an email from MWA. When they answer it, their message comes back into the same conversation.</p>
<h2>Leave a private note</h2>
${steps([
  'Under <b>Message type</b>, choose <b>Internal note — admins only</b>.',
  'Write in <b>Private team note</b>, and press <b>Save note</b>.'
])}
${card('Look at the message type before you press', '<p>A note is never emailed. A reply always is, and you cannot take it back. Never put a password, card number or someone else’s details in a reply.</p>', 'stop')}
<h2>Messages marked Sender review</h2>
<p>This message came from a different address, or the sender could not be checked. It may be a relative, or it may be a trick. Do not open its links. Contact the person on the details from their first message.</p>
<h2>Attachments</h2>
<p>The page shows only the file names. The files stay in MWA’s mailbox. Open one only if you were expecting it.</p>`
  },
  {
    title: 'Team mailboxes and email alerts',
    flows: ['teams'],
    body: `
<p>When someone writes to MWA, the team for that topic gets an email alert. The conversation is always kept in this module too.</p>
${table(
  ['The visitor chose', 'The alert goes to'],
  [
    ['General enquiry, Community feedback or Volunteering', MAIL('info')],
    ['Tutoring', MAIL('tutoring')],
    ['Saturday School', MAIL('school')],
    ['Membership', MAIL('secretary')],
    ['Counselling, Community support, Cemetery services or Resident Aalim', MAIL('aalim')]
  ]
)}
<p>The Super Admin can change who gets each alert in <b>Tools &amp; Automation</b>, <b>Notification Settings</b>.</p>
<h2>Two ways to answer</h2>
${two(
  card(
    'In this module',
    '<p>Open the enquiry and write an email reply. This is the surest way, because everything stays together.</p>',
    ''
  ),
  card(
    'From your team mailbox',
    '<p>Press <b>Reply</b> on the alert. Your answer goes to the visitor, with a copy to MWA’s service mailbox.</p>',
    'info'
  )
)}
${card('Keep the copy when you reply from your mailbox', `<p>Leave ${MAIL('admin')} in the reply. That copy is how your answer is saved here, marked <b>Team reply by email</b>. If you remove it, the other officers cannot see that you answered.</p>`, 'warn')}
<h2>If your reply does not appear</h2>
${steps([
  'Wait a few minutes. MWA looks for new email about every 2 minutes.',
  'Check in your sent folder that the copy was there, and that you used the team address.',
  'If it shows <b>Sender review</b>, or does not appear, tell the Super Admin.',
  'Leave an internal note that you answered, so nobody answers twice.'
])}
<h2>The Team mailboxes cards</h2>
<p>Press <b>Mailbox connection</b> to see one card for each team.</p>
${table(
  ['Direct connection', 'What it means'],
  [
    ['<b>Not set up</b>', 'Normal for now. Replies are saved through the copy.'],
    ['<b>Connected</b>', 'MWA reads replies straight from that mailbox.']
  ]
)}
<p>Only the Super Admin can connect a mailbox.</p>`
  },
  {
    title: 'When an email is not sent',
    flows: ['failed', 'mailbox'],
    body: `
${table(
  ['Status', 'What it means', 'What to do'],
  [
    ['<b>queued</b>', 'It is waiting to be sent.', 'Wait a few minutes.'],
    ['<b>sent</b>', 'The email has left MWA.', 'Nothing.'],
    ['<b>failed</b>', 'It was not sent.', 'Read the reason. Press <b>Check and retry</b>.'],
    [
      '<b>uncertain</b>',
      'Nobody can be sure it was sent.',
      'Press <b>Check and retry</b>. It checks before it tries again.'
    ]
  ]
)}
${card('Do not write the same reply again', '<p>While one reply is waiting, the page stops you from sending another. If it fails twice, phone the person if you have their number, and leave a note.</p>', 'warn')}
<h2>The mailbox connection</h2>
<p>Open <b>Mailbox connection</b> to see if email is working:</p>
${table(
  ['It shows', 'What it means'],
  [
    ['<b>Connected</b>', 'Email works in both directions.'],
    [
      '<b>Not connected</b>',
      'Enquiries and replies are saved, but no email goes out. Tell the Super Admin.'
    ],
    [
      '<b>Last incoming sync</b>',
      'When MWA last looked for new email. It normally looks every 2 minutes.'
    ],
    ['<b>Queued emails</b>', 'How many are waiting.'],
    ['<b>Failed / uncertain emails</b>', 'How many need attention.']
  ]
)}
<p><b>Retry failed team notifications</b> sends again the alerts that tell officers about new enquiries. It does not send replies to visitors.</p>
<p>Only the Super Admin can connect the mailbox or change its sign-in.</p>
<h2>Who should answer what</h2>
${table(
  ['The enquiry is about', 'Ask'],
  [
    ['A hall or an event', 'The officers for Events and Bookings'],
    ['Niaz', 'The Niaz coordinator'],
    ['A donation, a payment or help with money', 'The Treasurer'],
    ['Membership', 'The Secretary'],
    ['Signing in to the Admin Console', 'The Super Admin']
  ]
)}`
  }
];
export default guide({
  name: 'Contact and Enquiries',
  title: 'Contact and Enquiries',
  sub: 'A guide for officers who answer the public',
  audience: 'officers',
  covers: ['Website/website/EnquiriesPage.jsx', 'Website/website/EnquiryTeamMailboxes.jsx'],
  lead: 'Use this shared inbox to answer people who write to MWA, so that nobody is missed and nobody is answered twice.',
  chart: line([
    { t: 'A message arrives', k: 'start' },
    'Press <b>Assign to me</b>',
    'Reply, or leave a note',
    'Wait for the person',
    { t: 'Mark it Resolved', k: 'good' }
  ]),
  left: [
    'Every day',
    [
      'Open the new enquiries',
      'Look at those waiting for you',
      'Check that your last replies were sent'
    ]
  ],
  right: [
    'Take care',
    [
      'A reply goes to the person at once',
      'Use an internal note for private things',
      'Never ask for a password or card number'
    ]
  ],
  pages
});
