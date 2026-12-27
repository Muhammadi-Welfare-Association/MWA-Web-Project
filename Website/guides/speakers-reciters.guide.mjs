import { card, list, steps, table, two } from './layout.mjs';
import { guide, line } from './kit.mjs';
const pages = [
  {
    title: 'Invite reciters',
    flows: ['invite', 'needed', 'reminders'],
    body: `
<p>Open <b>Speakers &amp; Reciters</b> in the Admin Console. An offer to recite is called an EOI (Expression of Interest).</p>
<h2>Create a link</h2>
${steps([
  'Set the <b>From</b> and <b>To</b> dates to cover the events you need.',
  'Open <b>Invitations</b> and type a title. A message is optional.',
  'Tick the events. <b>Choose all in this series</b> ticks a whole series.',
  'Press <b>Create link</b>, then <b>Copy link</b> or <b>WhatsApp</b>.'
])}
<p>Press <b>Close</b> to stop a link early, and <b>Reopen</b> to use it again.</p>
<h2>Say what you need</h2>
<p>In <b>By event</b>, open <b>Reciters needed and closing time</b>. Enter a total, or a number for each recitation. The screen then shows what is <b>Still needed</b>.</p>
<h2>Dates to remember</h2>
${table(
  ['When', 'What happens'],
  [
    ['12 noon, 2 days before', 'EOIs close. You are asked to finalise the reciters.'],
    ['9 am, the day before', 'Approved reciters who have not answered are reminded.'],
    ['12 noon, the day before', 'You are asked to check the final list.'],
    ['5 pm, the day before', 'Reciters who are going are reminded.']
  ]
)}
${card('Late invitation', '<p>If you invite after the normal closing time, the form stays open until 12 noon the day before and is marked urgent. After that, add reciters by hand.</p>', 'info')}`
  },
  {
    title: 'Choose reciters',
    flows: ['decide', 'fair', 'messages'],
    body: `
${table(
  ['Button', 'Use it when'],
  [
    ['<b>Approve</b>', 'You accept everything they offered for this event.'],
    ['<b>Approve some</b>', 'You accept only some of the recitations.'],
    ['<b>Reject</b>', 'They are not selected. No message is sent.'],
    ['<b>Withdrawn</b>', 'They told you they no longer wish to recite.']
  ]
)}
<p>To decide several at once, tick them and use the buttons under the list. Their message goes within about 20 minutes. When SMS is on, a decision made after 9 pm is sent after 8 am, unless the event is within a day. Until it goes you can still press <b>Reject</b>.</p>
<h2>Be fair</h2>
${list([
  'Each pending EOI shows how often that person recited in the last 12 months, and when last.',
  '<b>Same time as</b> means they are already approved for another event at that time.',
  'Use <b>By reciter</b> to see everything one person has offered.'
])}
<h2>What reciters are told</h2>
${table(
  ['Status', 'Message'],
  [
    ['EOI pending', 'Their offer was submitted'],
    ['Approved', 'Please confirm if you can recite, with a link to answer'],
    [
      'Rejected or Withdrawn',
      'Nothing. The form has already said that no message means places were not available.'
    ],
    ['Not going', 'Nothing more']
  ]
)}
<p>Reciters are never told “approved” or “rejected”. Please use the same gentle words when you call them.</p>
${card('Please call', '<p>The reciter’s row shows how the last email and SMS went. <b>Please call</b> means a message did not reach them. Without your call, they may think no place was available. <b>Accepted by the phone company</b> does not prove that the SMS was read.</p>', 'warn')}`
  },
  {
    title: 'Replies and the final list',
    flows: ['replies', 'standby', 'finalise', 'export', 'changes'],
    body: `
<h2>Replies</h2>
${list([
  'Reciters answer with their link or in My MWA. If they tell you by phone, press <b>Record Going</b> or <b>Record Not going</b>.',
  'To add someone yourself, press <b>Add a reciter</b>. Leave the box ticked if they already said yes, and no message is sent.',
  'If someone drops out, the event shows who else offered the same recitation, with their numbers.'
])}
<h2>Finalise</h2>
${steps([
  'Under <b>Final list</b>, use the arrows to set the order.',
  'Press <b>Finalise list</b>. The names appear on the event, without mobiles.',
  'If a reply changes later, check the list and press <b>Finalise again</b>.'
])}
<h2>Export</h2>
${two(
  card(
    'PDF list',
    '<p>Approved reciters only, without mobile numbers. This one can be shared.</p>',
    'good'
  ),
  card(
    'Excel',
    '<p>Everyone shown on the screen, with mobiles and statuses. Keep it private.</p>',
    'stop'
  )
)}
<h2>When an event changes in the calendar</h2>
${table(
  ['Change', 'What happens'],
  [
    ['New date or time', 'Approved and going reciters are asked to confirm again.'],
    ['New venue', 'They are told. Their answer stays.'],
    ['Cancelled', 'Everyone waiting, approved or going is told.'],
    ['Merged', 'EOIs move to the event that is kept.']
  ]
)}
<p>A change is announced only after it has stayed the same for 15 minutes, so a quick correction sends nothing. If the event is within 24 hours, it is announced in about 5 minutes.</p>`
  }
];
export default guide({
  name: 'Speakers and Reciters',
  title: 'Speakers and Reciters',
  sub: 'A guide for the reciter coordinators',
  audience: 'officers',
  covers: ['Website/website/RecitersAdmin.jsx', 'Website/functions/reciters-timeline.js'],
  lead: 'Invite people to recite, choose fairly, and have a confirmed list for every programme.',
  chart: line([
    { t: 'Share a link', k: 'start' },
    'EOIs arrive',
    { t: 'Approve or reject', k: 'dec' },
    'Reciters answer',
    { t: 'Finalise the list', k: 'good' }
  ]),
  left: [
    'Every week',
    ['Look at new EOIs', 'Check what is still needed', 'Call anyone marked <b>please call</b>']
  ],
  right: [
    'Take care',
    [
      'Mobile numbers are private',
      'A rejection is never sent, so do not mention it',
      'Finalise again after a late change'
    ]
  ],
  pages
});
