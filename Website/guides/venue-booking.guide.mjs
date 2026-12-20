import { card, flow, list, pic, steps, table, two } from './layout.mjs';
const EVENTS = '<b>Events@muhammadiwelfare.org.au</b>';
const pages = [
  {
    title: 'Check if a hall is free',
    flows: ['ask-khadim', 'see-calendar'],
    body: `
<p class="lead">Check first. It saves time, because MWA cannot approve a booking that clashes with another one.</p>
<h2>Ask MWA Khadim</h2>
${two(
  pic('venue-khadim', 'A sample answer from Khadim'),
  `${steps([
    'Open <b>MWA Khadim</b> on any page of the MWA website.',
    'Type or say what you need, for example “Is a hall free for a family birthday on 16 January, 5 pm to 10 pm?”',
    'Khadim asks for anything missing: the date, the start and end times, who it is for and the type of event.',
    'Khadim says whether a hall is available. If you did not name a hall, it lists every free one. If nothing is free, it suggests other times or dates.',
    'Press <b>Book a venue</b> to send a request with those details already filled in.'
  ])}
${card('Who it is for matters', '<p>Some halls are for ladies only. They are never offered for a family, gents or kids event.</p>', 'info')}`,
  '250px 1fr'
)}
<h2>Or look at the calendar</h2>
${two(
  `${steps([
    'Open the <b>Calendar</b> on the MWA website and press the date you want.',
    'Find <b>Venue availability</b>. On a phone it is below the calendar.',
    'Under <b>Availability for</b>, choose who your event is for.',
    'Read the free times beside each hall. <b>Available</b> means the whole day is free.'
  ])}
${card('Free is not booked', '<p>Someone else may ask for the same time. Nothing is held until MWA approves your request.</p>', 'warn')}`,
  pic('venue-free', 'Free times for each hall on the chosen day'),
  '1fr 270px'
)}`
  },
  {
    title: 'Choose the right hall',
    flows: ['halls', 'shared-use'],
    body: `
<h2>The halls you can ask for</h2>
${table(
  ['Hall', 'Who can use it', 'Gap kept after each booking'],
  [
    ['<b>Main Hall</b>', 'Family, gents, ladies or kids', '5 hours'],
    ['<b>Hall 2</b>', 'Family, gents, ladies or kids', '5 hours'],
    ['<b>Hall 3</b>', 'Family, gents, ladies or kids', '5 hours'],
    ['<b>Hall 4</b>', 'Ladies only', '5 hours'],
    ['<b>Hall 6</b>', 'Ladies only', '5 hours'],
    ['<b>Shed</b>', 'Family, gents, ladies or kids', '6 hours'],
    ['<b>Entire MWA Precinct</b>, up to 2,000 people', 'Family, gents, ladies or kids', '8 hours']
  ]
)}
<p><b>Anyone can book.</b> You do not need to be an MWA member or have an account. This was the list on 20 December 2026. The <b>Venue</b> list on the booking form is always the current one. The number of people for each separate hall is not shown on the website yet, so ask ${EVENTS} if you expect a large group. There is ample parking. Ask them too about the kitchen, tables, sound or decorations, because the form does not cover these.</p>
${card('What the gap means', '<p>MWA keeps time free after every booking to clean and prepare. For example, if the Main Hall is booked until 2:00 pm, the next event there can start from 7:00 pm. Your own event needs the same gap before the next booking. The free times shown by Khadim and the calendar already take it into account.</p>', 'warn')}
<h2>When one booking affects other halls</h2>
${flow({
  cols: 3,
  rows: 3,
  rowH: 84,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'Someone books the <b>Entire MWA Precinct</b>', k: 'start' },
    { id: 'a2', c: 1.6, r: 0, t: 'No hall is free at that time', k: 'stop', w: 330 },
    { id: 'b', c: 0, r: 1, t: 'A <b>ladies only</b> event is in the <b>Main Hall</b>', k: 'start' },
    { id: 'b2', c: 1.6, r: 1, t: 'Every other hall is reserved at that time', k: 'stop', w: 330 },
    {
      id: 'c',
      c: 0,
      r: 2,
      t: 'A <b>ladies only</b> event is in <b>Hall 2 or Hall 3</b>',
      k: 'start'
    },
    {
      id: 'c2',
      c: 1.6,
      r: 2,
      t: 'The other of these two halls can only take a ladies only event',
      k: 'dec',
      w: 330
    }
  ],
  edges: [
    ['a', 'a2'],
    ['b', 'b2'],
    ['c', 'c2']
  ]
})}
${list([
  'If the <b>Entire MWA Precinct</b> is booked, no hall is free at that time. You can book the precinct only when every hall is free.',
  'If a <b>ladies only</b> event is in the <b>Main Hall</b>, all the other halls are reserved at that time.',
  'If a <b>ladies only</b> event is in <b>Hall 2</b> or <b>Hall 3</b>, the other of these two can only be used for another ladies only event at that time.'
])}
${card('A hall looks empty but shows as taken?', '<p>It may be one of the rules above, the gap after another booking, or a request that is still waiting for approval. A waiting request also counts.</p>', 'info')}`
  },
  {
    title: 'Verify your email or mobile',
    flows: ['verify-email', 'verify-mobile', 'code-problems', 'signed-in'],
    body: `
<p class="lead">MWA needs to know it can reach you, so you verify one contact before the booking form opens. Nothing is sent to MWA at this step.</p>
${two(
  pic('venue-verify', 'Entering the code'),
  `${steps([
    'On the Calendar, press <b>New booking</b> or <b>Add booking</b>.',
    'Under <b>Verification method</b>, choose <b>Email OTP</b> or <b>Mobile OTP</b>. OTP means a one-time code.',
    'Enter your email address or mobile number and press <b>Send verification code</b>.',
    'Enter the <b>6-digit code</b> and press <b>Verify contact</b>. The booking form opens.'
  ])}
${card('Choose email if you can', '<p>MWA sends every update about a booking by email. If you verify a mobile, also fill in <b>Contact email</b> on the form. Without an email address you will not receive any updates.</p>', 'warn')}
${card('You have 10 minutes', '<p>Send your request within 10 minutes of asking for the code. If the time runs out, the form asks you to verify again. Your details stay while the form is open.</p>', 'stop')}
${card('Signed in to My MWA?', '<p>You skip this step. The booking uses the email or mobile on your account.</p>', 'info')}`,
  '265px 1fr'
)}
<h2>If the code does not work</h2>
${table(
  ['What happens', 'What to do'],
  [
    [
      'No email arrives',
      'Check the junk folder and that the address is right. You can ask for a new code after 60 seconds.'
    ],
    [
      'No text message arrives',
      'Use an Australian 04 number, or start with the country code, for example 61412345678. Or choose <b>Email OTP</b>.'
    ],
    ['The code is refused', 'Use the newest code. After 5 wrong tries, ask for a new one.'],
    [
      '“Too many verification attempts”',
      'Wait 15 minutes and try again. Each contact can ask for 3 codes in 15 minutes.'
    ],
    [
      'You already sent the request with a wrong email address',
      `Updates cannot reach you. Email ${EVENTS} from the right address with the event title, date and hall.`
    ]
  ]
)}`
  },
  {
    title: 'Fill in the booking form',
    flows: ['form', 'submit'],
    body: `
${two(
  pic('venue-form', 'The booking form with sample details'),
  table(
    ['Field', 'What to enter'],
    [
      [
        '<b>Programme audience</b>',
        'Family Event, Gents only, Ladies only or Kids only. Choose this first, because it decides which halls you can pick.'
      ],
      ['<b>Title</b>', 'A short name for the event, such as “Family birthday lunch”.'],
      ['<b>Booking type</b>', 'Events Booking.'],
      [
        '<b>Venue</b>',
        'The hall you want. A hall marked “Ladies only” cannot be chosen for other events.'
      ],
      [
        '<b>Date based on</b>',
        'Gregorian, or Hijri (Islamic). A Hijri booking moves if MWA changes the date after a moon sighting. A Gregorian booking stays on its date.'
      ],
      ['<b>Date</b>', 'The day of the event. The matching Islamic date is shown below it.'],
      [
        '<b>Set times, All day or All night</b>',
        'All day is the whole date. All night is 6:00 pm to 6:00 am the next day.'
      ],
      ['<b>Start</b> and <b>End</b>', 'Include the time you need to set up and clean up.'],
      [
        '<b>Contact name, email and phone</b>',
        'The person MWA should speak to about the event. Check the email carefully, because every update goes there.'
      ],
      ['<b>Notes</b>', 'Optional. Anything the booking team should know.'],
      [
        '<b>Visibility</b>',
        'Public shows the title and details on the calendar once approved. Private shows only the word “Private”.'
      ]
    ]
  ),
  '255px 1fr'
)}
<h2>Send it</h2>
${two(
  `${steps([
    'Check the hall, date and times once more.',
    'Read any yellow message (see the next box).',
    'Press <b>Submit request</b>.',
    'Wait for <b>Request submitted as Pending</b>. Your request is now with MWA.'
  ])}
${card('Start at least 6 hours from now', '<p>A booking cannot start sooner. If you choose an earlier time, the form moves it to the first time allowed and tells you.</p>', 'stop')}`,
  `${card('“This conflicts with another booking”', '<p>The hall is already taken, or is being prepared after another event. You can still send the request, but it is best to choose another time or hall.</p>', 'warn')}
${pic('venue-sent', 'A request that has been sent')}`,
  '1fr 290px'
)}`
  },
  {
    title: 'Dates and times',
    flows: ['times', 'hijri-date'],
    body: `
${two(
  `<h2>Choose the time</h2>${table(
    ['Choice', 'What it books'],
    [
      [
        '<b>Set times</b>',
        'Your own start and end, on the same day. The end must be after the start.'
      ],
      ['<b>All day</b>', '12:00 am to 11:59 pm on that date.'],
      ['<b>All night</b>', '6:00 pm to 6:00 am the next day.']
    ]
  )}`,
  `<h2>Rules to remember</h2>${list([
    'A booking must start at least <b>6 hours</b> from now.',
    'Include the time to set up before, and to clean and leave after.',
    'All times are Sydney time.',
    'The longer you book, the harder it is to find a free hall.'
  ])}`
)}
<h2>If your event finishes after midnight</h2>
${steps([
  '<b>With Khadim:</b> say the real times, for example “7 pm to 1 am”. The panel treats an earlier end time as the next day.',
  '<b>With the calendar form:</b> Set times must finish by 11:59 pm. Choose <b>All night</b> instead, and write the real times in <b>Notes</b>.'
])}
<h2>Book by the Islamic date</h2>
${two(
  `${steps([
    'Under <b>Date based on</b>, choose <b>Hijri (Islamic)</b>.',
    'Enter the day, month and year (AH).',
    'Check the ordinary date shown below it.'
  ])}
${card('Which one should I choose?', '<p>Choose <b>Hijri</b> when the event must be on an Islamic date, such as 13 Rajab. Choose <b>Gregorian</b> when the day itself matters, such as a Saturday wedding.</p>', 'info')}`,
  `${card('If the moon is sighted on another day', list(['A <b>Hijri</b> booking moves with the Islamic date. You get a <b>Date changed after moon sighting</b> email.', 'A <b>Gregorian</b> booking stays on its date.', 'After a move, check that the new day suits you. If it does not, email the Events team.']), 'warn')}`
)}
<h2>Examples</h2>
${table(
  ['Event', 'Programme audience', 'Date based on', 'Time'],
  [
    [
      'Birthday lunch, 12 pm to 4 pm, half an hour to set up',
      'Family Event',
      'Gregorian',
      'Set times, 11:30 am to 4:30 pm'
    ],
    ['Ladies majlis in the morning', 'Ladies only', 'Gregorian', 'Set times, 9:30 am to 1:00 pm'],
    ['Jashan on 13 Rajab', 'Family Event', 'Hijri (Islamic)', 'Set times, 6:00 pm to 10:30 pm'],
    [
      'Nikah dinner that ends at 1 am',
      'Family Event',
      'Gregorian',
      'All night, with the real times in Notes'
    ],
    ['Quran class for children', 'Kids only', 'Gregorian', 'Set times, 4:00 pm to 6:00 pm']
  ]
)}`
  },
  {
    title: 'Messages and what they mean',
    flows: ['messages', 'conflict'],
    body: `
<h2>While you verify</h2>
${table(
  ['Message', 'What it means and what to do'],
  [
    [
      'Enter a valid email address',
      'Something is missing, such as the @ or the ending. Type it again.'
    ],
    [
      'Enter an Australian 04 mobile number or an international number…',
      'Use numbers only: 0412345678, or 61412345678 with the country code.'
    ],
    [
      'We could not send the verification code',
      'Wait a few minutes and try again, or choose <b>Mobile OTP</b>.'
    ],
    ['That code is not correct', 'Check the newest message and type the 6 digits again.'],
    ['Too many incorrect codes', 'After 5 wrong tries the code stops working. Ask for a new one.'],
    ['This verification code expired', 'Codes last 10 minutes. Start again with a new one.'],
    ['Too many verification attempts', 'Wait 15 minutes.'],
    ['Verification is temporarily busy', 'Many people are using it. Wait a few minutes.'],
    ['The mobile verification could not be confirmed', 'Try again, or choose <b>Email OTP</b>.']
  ]
)}
<h2>On the booking form</h2>
${table(
  ['Message', 'What it means and what to do'],
  [
    ['Please fill in title, booking type, venue, date and times', 'One of these is empty.'],
    [
      'End time must be after start time',
      'Change the end time. If the event finishes after midnight, see page 6.'
    ],
    [
      'Public bookings must start at least 6 hours from now',
      'The form moves your start to the first time allowed. Check it, or choose another date.'
    ],
    [
      'This conflicts with another booking at this venue',
      'The hall is taken, is inside the gap after another booking, or is closed by a ladies or whole-precinct booking. Choose another time or hall. You can still send it, but it may be declined.'
    ],
    [
      'Halls 4, 5 and 6 are available for Ladies only programmes',
      'Choose another hall, or <b>Ladies only</b> if that is right for your event.'
    ],
    [
      'Verify your selected email or mobile number before submitting',
      'Your 10 minutes ended. Verify again. Your details stay in the form.'
    ],
    [
      'Availability could not be checked',
      'The connection failed for a moment. Try again. You can still send a request.'
    ]
  ]
)}
<h2>After you press Submit request</h2>
${table(
  ['Message', 'What it means and what to do'],
  [
    ['Request submitted as Pending', 'MWA has it. Wait for the decision email.'],
    [
      'Request submitted as Pending. Note: it overlaps another booking',
      'MWA has it, but the time clashes. Think about another time now.'
    ],
    [
      'Could not submit the booking',
      'Nothing was sent. Check your connection and press <b>Submit request</b> again.'
    ]
  ]
)}`
  },
  {
    title: 'After you send your request',
    flows: ['review', 'emails', 'visibility'],
    body: `
${flow({
  cols: 3,
  rows: 4,
  rowH: 88,
  nodes: [
    { id: 'a', c: 0, r: 0, t: 'You send the request', k: 'start' },
    { id: 'p', c: 1, r: 0, t: 'The calendar shows “Unconfirmed booking”' },
    { id: 'm', c: 2, r: 0, t: 'Email: <b>Booking request received</b>', k: 'mail' },
    { id: 'r', c: 1, r: 1, t: 'MWA checks the hall, date and times' },
    { id: 'q', c: 1, r: 2, t: 'Approved?', k: 'dec' },
    {
      id: 'n',
      c: 0,
      r: 2,
      t: 'Email: <b>Booking declined</b>. Choose another time or hall',
      k: 'stop',
      h: 60
    },
    {
      id: 'y',
      c: 2,
      r: 2,
      t: 'Email: <b>Booking confirmed</b>, with a calendar file',
      k: 'good',
      h: 60
    },
    { id: 'd', c: 2, r: 3, t: 'Reminder email 2 days before', k: 'mail' }
  ],
  edges: [
    ['a', 'p'],
    ['p', 'm'],
    ['p', 'r'],
    ['r', 'q'],
    ['q', 'n', 'No'],
    ['q', 'y', 'Yes'],
    ['y', 'd']
  ]
})}
${card('A request is not a booking', '<p>The hall is yours only when you receive <b>Booking confirmed</b>. Please do not send invitations or pay suppliers before then.</p>', 'stop')}
<h2>The emails you may receive</h2>
${table(
  ['Email', 'What it means'],
  [
    ['<b>Booking request received</b>', 'MWA has your request and will review it.'],
    [
      '<b>Booking confirmed</b>',
      'The hall is booked for you. Open the attached file to add it to your own calendar.'
    ],
    [
      '<b>Booking declined</b>',
      'MWA could not accept it. The email may include a note from the team. You can send a new request for another time or hall.'
    ],
    [
      '<b>Booking updated</b>',
      'MWA has changed the date, time or hall. The email shows the new and the previous details.'
    ],
    [
      '<b>Date changed after moon sighting</b>',
      'Your booking was based on the Islamic date, and that date has moved.'
    ],
    ['<b>Booking cancelled</b>', 'The booking will not go ahead.'],
    ['<b>Reminder</b>', 'Sent 2 days before a confirmed booking.']
  ]
)}
${two(
  card(
    'Nothing heard yet?',
    `<p>There is no fixed time for approval. Check your junk folder. If you gave only a mobile number, no emails are sent. If you are still waiting or your date is close, email ${EVENTS}.</p>`,
    'warn'
  ),
  card(
    'What other people can see',
    '<p><b>“Unconfirmed booking”</b> on the calendar means someone has asked for that hall and MWA has not approved it yet. After approval, the event name shows only if you chose <b>Public</b> under <b>Visibility</b> on the form. Choose <b>Private</b> to hide it. Your name, email, phone and notes are never shown.</p>',
    'info'
  )
)}`
  },
  {
    title: 'Change, cancel or book more dates',
    flows: ['change', 'cancel', 'several', 'khadim-form'],
    body: `
<h2>Change or cancel a booking</h2>
${two(
  steps([
    `Email ${EVENTS}, or reply to any email about your booking.`,
    'Give the event title, date and hall.',
    'Say what you want: a new date, time or hall, or to cancel.',
    'Wait for the email that confirms the change.'
  ]),
  card(
    'You cannot change it yourself',
    '<p>Once a request is sent, only MWA can change or cancel it. Please do not send a second request to correct the first. Tell MWA as early as you can if you no longer need the hall.</p>',
    'warn'
  )
)}
<h2>Book through MWA Khadim</h2>
${steps([
  'In Khadim, press <b>Book a venue</b>. What you already told Khadim is filled in.',
  'Verify your email or mobile, unless you are signed in.',
  'Complete the details and press <b>Review request</b>.',
  'Check everything. Press <b>Edit</b> to correct it, or <b>Submit booking request</b> to send it.',
  'Keep the <b>reference</b> Khadim shows. MWA reviews the request in the same way.'
])}
<h2>More than one date</h2>
${two(
  card(
    'A few separate dates',
    '<p>Send one request for each date. Each one is reviewed and answered separately, so one date can be approved and another declined.</p>'
  ),
  card(
    'Every week or month',
    `<p>The public form cannot repeat a booking. Email ${EVENTS} with the day, times, hall, first date and last date. MWA can set up the whole series for you.</p>`,
    'info'
  )
)}
<h2>Common changes</h2>
${table(
  ['You want to', 'What to do'],
  [
    [
      'Move to another date, time or hall',
      'Check that it is free first, then email the Events team. You get a <b>Booking updated</b> email showing the new and the previous details.'
    ],
    [
      'Correct a spelling, the title or a phone number',
      'Email the Events team with the right details.'
    ],
    [
      'Change an email address you typed wrongly',
      'No email will reach you, so email the Events team from the right address. Give the event title, date and hall.'
    ],
    [
      'Cancel a request that is still waiting',
      'Email the Events team. It keeps showing on the calendar, and blocks the time for others, until MWA removes it.'
    ],
    [
      'Cancel a confirmed booking',
      'Email the Events team as early as you can. You get a <b>Booking cancelled</b> email.'
    ],
    [
      'Ask again after <b>Booking declined</b>',
      'Read any note in the email, choose another time, date or hall, and send a new request.'
    ]
  ]
)}`
  },
  {
    title: 'Questions and answers',
    flows: ['costs'],
    body: `
<h2>Before you book</h2>
${table(
  ['Question', 'Answer'],
  [
    [
      'Who can book?',
      'Anyone. You do not need to be a member or have an account. You verify an email or mobile first.'
    ],
    [
      'What does a hall cost? Is there a bond?',
      `The website does not show a price or a bond, and the form takes no payment. Ask ${EVENTS} before you send your request.`
    ],
    ['Can I see the hall first?', `Email ${EVENTS} to ask for a time.`],
    [
      'Is there parking? What about the kitchen, tables, sound or decorations?',
      `There is ample parking at the venue. For the rest, write what you need in <b>Notes</b> and ask ${EVENTS} first.`
    ],
    [
      'How many people fit?',
      `Only the Entire MWA Precinct shows a number: up to 2,000. For one hall, ask ${EVENTS}.`
    ],
    [
      'How early can I book?',
      'As soon as you know the date. The latest is 6 hours before the start.'
    ],
    [
      'Can someone book for me?',
      'Yes. They verify their own email or mobile. Updates go to the <b>Contact email</b> on the form.'
    ]
  ]
)}
<h2>While you wait</h2>
${table(
  ['Question', 'Answer'],
  [
    [
      'How long does approval take?',
      `There is no fixed time. If your date is close, email ${EVENTS}.`
    ],
    [
      'Is the hall held for me while I wait?',
      'Your waiting request shows on the calendar and counts as taken for others, but it is not a promise. MWA can still decline it.'
    ],
    [
      'Can I see my request online?',
      'The calendar shows “Unconfirmed booking” at your time. The details come by email.'
    ],
    [
      'I have heard nothing. What now?',
      `Check your junk folder. If you gave only a mobile number, no emails are sent. Then email ${EVENTS}.`
    ],
    ['I sent it twice by mistake', `Email ${EVENTS} and say which one to remove.`],
    [
      'Can Khadim approve or change my booking?',
      'No. Khadim checks times, explains the steps and helps you send a request. MWA makes the decision.'
    ]
  ]
)}
<h2>Your privacy</h2>
${table(
  ['Question', 'Answer'],
  [
    [
      'Who sees my name, email and phone?',
      'Only the MWA officers who manage bookings. They are never on the public calendar.'
    ],
    [
      'What is public?',
      'Before approval: “Unconfirmed booking”, the hall and the time. After approval: the title and details if you chose <b>Public</b>, or only “Private” if you chose <b>Private</b>.'
    ],
    ['Can I change Public to Private later?', `Yes. Email ${EVENTS}.`],
    ['Will you tell me who booked a hall?', 'No. MWA and Khadim do not share that.']
  ]
)}
${card('Contact the Events team', `<p>${EVENTS}. Always give the event title, date and hall.</p>`)}`
  }
];
const cover = {
  title: 'Book a Venue',
  sub: 'How to check a hall, send a request and get it approved',
  khadim: false,
  body: `
<p class="lead">Anyone can ask to use an MWA hall for an event. You do not need an account. MWA reviews every request before it is confirmed.</p>
<h2>The whole journey</h2>
${flow({
  cols: 3,
  rows: 4,
  rowH: 94,
  nodes: [
    { id: 'a', c: 0, r: 0, t: '<b>Ask Khadim or open the Calendar</b>', k: 'start' },
    { id: 'q', c: 1, r: 0, t: 'Is the hall free?', k: 'dec' },
    { id: 'n', c: 2, r: 0, t: 'Try another time, date or hall' },
    { id: 's', c: 1, r: 1, t: 'Signed in to My MWA?', k: 'dec' },
    { id: 'v', c: 2, r: 1, t: 'Verify your email or mobile with a 6-digit code' },
    { id: 'f', c: 1, r: 2, t: 'Fill in the form and press <b>Submit request</b>', w: 220 },
    { id: 'm', c: 0, r: 2, k: 'dec', t: 'MWA reviews it. Approved?' },
    { id: 'ok', c: 0, r: 3, t: '<b>Booking confirmed</b><br>The hall is yours', k: 'good' },
    { id: 'no', c: 1, r: 3, t: '<b>Booking declined</b><br>Try another time', k: 'stop' }
  ],
  edges: [
    ['a', 'q'],
    ['q', 'n', 'No'],
    ['q', 's', 'Yes'],
    ['s', 'v', 'No'],
    ['s', 'f', 'Yes'],
    ['v', 'f', '', { path: 'vh' }],
    ['f', 'm'],
    ['m', 'ok', 'Yes'],
    ['m', 'no', 'No', { path: 'diag' }]
  ]
})}
${two(
  card(
    'Have these ready',
    list([
      'The date, and the start and end times',
      'Who it is for: family, ladies, gents or kids',
      'The type of event',
      'Your name, email and phone'
    ])
  ),
  card(
    'Good to know',
    list([
      'Book at least <b>6 hours</b> ahead.',
      'Nothing is held until MWA approves it.',
      'All updates come by <b>email</b>.',
      'Only MWA can change a request after it is sent.'
    ]),
    'warn'
  )
)}
<h2>Contents</h2>
<nav class="toc">${pages.map((p, i) => `<a href="#p${i + 2}">${p.title}<span>Page ${i + 2}</span></a>`).join('')}</nav>
<p>The screens are real. Every person, booking and contact shown in them is made up.</p>`
};
export default {
  name: 'Venue Booking',
  audience: 'public',
  // When any of these change, the guide is due for another look.
  covers: [
    'Centralised Calendar/src/components/BookingModal.jsx',
    'Centralised Calendar/src/components/ContactVerification.jsx',
    'Centralised Calendar/src/utils/availabilityLabel.js',
    'Centralised Calendar/functions/calendarPolicy.json',
    'Centralised Calendar/functions/notifications.js',
    'Website/website/KhadimPublicWorkflow.jsx',
    'Website/functions/mwa-ai-venues.js'
  ],
  pages: [cover, ...pages]
};
