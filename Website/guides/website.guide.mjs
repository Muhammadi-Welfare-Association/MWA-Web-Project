import { card, list, steps, table, two } from './layout.mjs';
import { guide, line, MAIL } from './kit.mjs';
const INFO = MAIL('info');
const pages = [
  {
    title: 'Find your way around',
    flows: ['menu'],
    body: `
${table(
  ['You want to', 'Press'],
  [
    ['See today’s prayer times and programmes', '<b>Today</b>'],
    ['See what is coming up', '<b>Upcoming Programs</b>'],
    ['Open the calendar or ask for a hall', '<b>Events &amp; Booking</b>'],
    ['See important Islamic dates', '<b>Islamic Events</b>'],
    [
      'Get help: counselling, community support, funeral services, Resident Aalim',
      '<b>Services</b>'
    ],
    ['See Saturday School and Tutoring', '<b>Learn together</b>'],
    ['Read the Constitution, Will Form and other documents', '<b>Resources</b>'],
    ['See photos and recorded programmes', '<b>Media Hub</b>'],
    ['Write to MWA', '<b>Contact</b>'],
    ['Donate or sponsor Niaz', '<b>Support MWA | Donate</b>'],
    ['Open your own account, membership and receipts', '<b>My MWA</b>'],
    ['Register for something', '<b>Registrations</b> on the home page'],
    ['Ask a question', '<b>MWA Khadim</b>, the round picture at the edge of the screen']
  ]
)}
${two(
  card(
    'On a phone',
    list([
      'Press the menu button with three lines at the top.',
      'On the home page, swipe the cards sideways to see more.',
      'Press <b>Appearance &amp; text size</b> in the menu for larger text.'
    ])
  ),
  card(
    'On a computer',
    list([
      'The menu is across the top of the page.',
      '<b>Admin Login</b> is for MWA officers only. Everyone else uses <b>My MWA</b>.'
    ]),
    'info'
  )
)}
<h2>Where is MWA?</h2>
${list([
  'The Muhammadi Welfare Association centre is at <b>81-89 Clifton Avenue, Kemps Creek NSW</b>, in Greater Sydney.',
  '<b>There is ample parking at the venue.</b>',
  'MWA was founded in 1989. It serves the community through faith, education and care.'
])}
<h2>If a page does not work</h2>
${steps([
  'Check your internet connection.',
  'Press <b>Reload page</b>, or close the page and open it again.',
  'Try another browser, such as Chrome or Safari.',
  `If it still does not work, write to ${INFO}. Say which page and what you saw.`
])}`
  },
  {
    title: 'Prayer times and Islamic dates',
    flows: ['prayer', 'islamic'],
    body: `
<h2>Today’s prayer times</h2>
${steps([
  'Open the home page and press <b>Today</b>.',
  'See the <b>Prayer timetable</b> for Fajr, sunrise, Zuhr, sunset and Maghrib.',
  'For another day, ask Khadim, for example “What time is Maghrib on 25 March?”'
])}
${two(
  card(
    'Which place are they for?',
    '<p>The times are for <b>Kemps Creek NSW</b>, using the Jafari method. They are not for other cities. Other parts of Sydney may differ by a minute or more.</p>',
    'info'
  ),
  card(
    'Prayer time is not the programme time',
    '<p>These are the times when prayer begins, not congregation times. For a congregation or programme, look at the calendar.</p>',
    'warn'
  )
)}
<h2>Key Islamic dates</h2>
${steps([
  'Press <b>Islamic Events</b>.',
  'Press <b>This month</b>, <b>Next month</b> or <b>Full year</b>, or choose a Hijri month.',
  'Each event shows its Islamic date and the matching ordinary date.',
  'To save the list, press <b>Download Excel (.xlsx)</b>. It always includes the whole Islamic year.'
])}
${table(
  ['Colour group', 'What it includes'],
  [
    ['Wiladat / Eid', 'Births and Eids'],
    ['Shahadat / Wafat / Ayyam-e-Aza', 'Martyrdoms, deaths and days of mourning'],
    ['Amaal / Season / Event', 'Special prayers, seasons and other events']
  ]
)}
<h2>Questions</h2>
${table(
  ['Question', 'Answer'],
  [
    [
      'Why did a date move?',
      'Islamic dates depend on sighting the moon. MWA adjusts its calendar after a sighting, and the dates that follow move with it.'
    ],
    [
      'Which day is it today in the Islamic calendar?',
      'The home page shows it, or ask Khadim. Khadim uses the MWA calendar.'
    ],
    [
      'Can Khadim change a date from one calendar to the other?',
      'Yes. Give the day, month and year. For an Islamic date, say the Hijri year too.'
    ],
    ['Does the download make bookings?', 'No. It is only a list.'],
    ['Can I see prayer times for my own city?', 'Not on this website. It shows only Kemps Creek.']
  ]
)}`
  },
  {
    title: 'The calendar and programmes',
    flows: ['calendar', 'calendar-pdf', 'events'],
    body: `
<h2>Use the calendar</h2>
${steps([
  'Press <b>Events &amp; Booking</b>.',
  'Choose month, week or day at the top. Press the arrows to move, or <b>Today</b> to come back.',
  'Press <b>Hijri</b> or <b>Gregorian</b> to choose which calendar leads. Both dates are always shown.',
  'Use <b>Filter venues</b> and the coloured types to show only some programmes.',
  'Press a day to see its programmes and which halls are free.',
  'Press a programme to open its details.'
])}
${table(
  ['You see', 'It means'],
  [
    [
      'A title and time',
      'A confirmed public programme. Open it for the hall, audience, speaker, programme details and Niaz sponsors, when they have been added.'
    ],
    ['Unconfirmed booking', 'Someone has asked for a hall. MWA has not approved it yet.'],
    ['Private', 'A hall is booked for a private event. No details are shared.'],
    ['A time linked to a prayer', 'The time follows the prayer time of that day.'],
    ['No events scheduled', 'Nothing public is listed for that day.']
  ]
)}
<h2>Download the calendar as a PDF</h2>
${steps([
  'On the calendar press <b>PDF</b>.',
  'Choose a <b>Month</b> or the <b>Full year</b>, and Hijri or Gregorian.',
  'Choose the types and the hall. Keep <b>Public events only</b> ticked for printing.',
  'Untick any event you do not want. Add notes if you like.',
  'Choose the <b>Classic</b> or <b>Decorative</b> design and <b>A4</b> or <b>A3</b>.',
  'Press <b>Download PDF</b>.'
])}
<h2>Questions</h2>
${table(
  ['Question', 'Answer'],
  [
    ['What is on this week?', 'Ask Khadim, or open the calendar and choose week.'],
    [
      'Do I need to register for a programme?',
      'Most programmes are open. If one needs registration, its form is under <b>Registrations</b>.'
    ],
    ['Is it for ladies, gents or families?', 'Open the programme and look at <b>Audience</b>.'],
    ['How do I ask for a hall or offer Niaz?', 'See the Venue Booking and Offering Niaz guides.'],
    ['A programme looks wrong or is missing', `Write to ${MAIL('Events')}.`]
  ]
)}`
  },
  {
    title: 'Services and contacting MWA',
    flows: ['services', 'contact'],
    body: `
<h2>Services</h2>
${table(
  ['Service', 'What it offers', 'How to ask'],
  [
    [
      '<b>Counselling</b>',
      'A counselling service for community members',
      'Press <b>Services</b>, then <b>Explore service</b> on the Counselling card, then <b>Request Counselling</b>.'
    ],
    [
      '<b>Community support</b>',
      'Private help for people who cannot afford basic needs',
      `Speak to the Resident Aalim, or write to ${MAIL('treasurer')} with your full name and contact number.`
    ],
    [
      '<b>Funeral Services</b>',
      'Graves in the Muslim section of Kemps Creek Cemetery, about five minutes from the centre',
      'Open <b>Funeral Services</b> for the contacts and forms.'
    ],
    [
      '<b>Resident Aalim</b>',
      'Religious guidance from Moulana Syed Shoaib Naqvi',
      `Open <b>Resident Aalim</b> and press <b>Contact the Resident Aalim</b>, or write to ${MAIL('aalim')}.`
    ]
  ]
)}
<h2>Cemetery costs</h2>
${table(
  ['What', 'Cost, including GST'],
  [
    [
      'Single depth grave, with headstone and inscription',
      '$4,500. It is paid at once. No instalments.'
    ],
    [
      'Double depth grave, with headstone and inscription',
      '$6,500. Or 20% deposit ($1,300), then $144 a month for 36 months, taken on the 20th.'
    ],
    ['Interment fee, single or double depth', '$2,200']
  ]
)}
<p>You need identification and a completed lawn grave application, and an instalment form if you pay monthly. You pay <b>Kemps Creek Cemetery</b>, not MWA. Please check the price and what is available with the contacts on the Funeral Services page.</p>
<h2>Send an enquiry</h2>
${steps([
  'Press <b>Contact</b>, or ask Khadim to help you contact MWA.',
  'Enter your name and email address.',
  'Choose the subject: General enquiry, Community feedback, Volunteering, Membership, Tutoring or Saturday School.',
  'Write your message and press <b>Send enquiry</b>.',
  'Wait for the message that it was received, and keep the reference.'
])}
${table(
  ['Question', 'Answer'],
  [
    [
      'When will I get an answer?',
      'MWA answers by email. There is no fixed time. Check your junk folder.'
    ],
    ['Who reads it?', 'Only the approved MWA Admin Team.'],
    ['How do I add something?', 'Reply to the email from MWA. It stays in the same conversation.'],
    ['It could not be sent', `Check your connection and try again, or write to ${INFO}.`],
    [
      'It is urgent, or someone is in danger',
      'Call <b>000</b>. This website is not for emergencies.'
    ]
  ]
)}`
  },
  {
    title: 'Ask the Resident Aalim',
    flows: ['ask-aalim'],
    body: `
${steps([
  'Open <b>Services</b>, then <b>Resident Aalim</b>, and press <b>Ask Resident Aalim</b>. Khadim can also send your question, if you say yes.',
  'Write your question and choose whose rulings you follow.',
  'Tick the box to agree that the question and answer may be public, then press <b>Send question</b>.',
  'Write down your question number.'
])}
<p>To look for your answer, press <b>Open the Q&amp;A board</b> and search for your number. You can also search by words or choose a topic. Not every question is published.</p>
<p>For a private matter, such as marriage, family, money or health, please contact the Resident Aalim directly.</p>
${card('Your privacy', '<p>We do not ask for your name, email or phone number. Please do not write them in your question. The Resident Aalim and the MWA Super Admin can read it. If it is published, everyone can read the question and answer, and Khadim may use them. Questions that are not published are deleted after 90 days.</p>', 'info')}`
  },
  {
    title: 'Documents, photos and videos',
    flows: ['documents', 'media'],
    body: `
<h2>Documents</h2>
${steps([
  'Press <b>Resources</b>, then <b>View all resources</b> to see every document.',
  'Choose a category, or type a word in the search box.',
  'Press the document to open it.',
  'To keep it, use the download button of your browser or PDF reader.'
])}
${table(
  ['Document', 'What it is for'],
  [
    ['<b>MWA Constitution</b>', 'The rules of the association'],
    ['<b>Will Form</b>', 'A form to help you prepare a will. Please get your own legal advice.'],
    ['<b>Code of Conduct for Members</b>', 'How members agree to behave'],
    ['<b>MWAYG Governance Framework</b>', 'How the youth group is run']
  ]
)}
${card('Ask Khadim about a document', '<p>Try “Who can vote at the AGM?” Khadim answers from the documents MWA has approved for him, names the clause or section, and gives you the link. For the others he gives only the link. He does not give legal advice.</p>', 'info')}
<h2>Photos</h2>
${steps([
  'Press <b>Media Hub</b>, then <b>Photo Gallery</b>.',
  'Choose a collection, or press <b>Browse all photographs</b>.',
  'Use <b>Search photographs</b>, the groups, and the sort list: newest, oldest or title.',
  'Press a photo to make it larger. Use the arrows for the next one.',
  'Press the play button to see them as a slideshow, and pause to stop it.'
])}
<h2>Videos</h2>
${steps([
  'Press <b>Media Hub</b>, then <b>YouTube</b>. You see recent recorded programmes.',
  'Press <b>Watch recording</b> to see it here, or <b>Watch on YouTube</b>.'
])}
<p>Facebook, Instagram and TikTok pages in the Media Hub are <b>coming soon</b>. The links at the bottom of the website open MWA’s own pages there.</p>
${table(
  ['Question', 'Answer'],
  [
    [
      'A photo of me should not be there',
      `Write to ${INFO} with the title of the photo. MWA can hide it.`
    ],
    ['Can I send my photos?', `Write to ${INFO}. Only MWA officers can add photos.`],
    [
      'An older programme is not listed',
      'Only recent recordings are shown. Look on the MWA YouTube channel.'
    ],
    ['The video does not play', 'Press <b>Watch on YouTube</b>.']
  ]
)}`
  },
  {
    title: 'Colours, text size and Khadim',
    flows: ['appearance', 'khadim-type', 'khadim-voice', 'khadim-privacy'],
    body: `
<h2>Make the website comfortable</h2>
${steps([
  'Press <b>Appearance</b> in the menu, or ask Khadim for larger text or dark mode.',
  'Choose light, dark, or <b>System</b>, which follows your phone or computer.',
  'Choose a colour palette: Garden Green, Heritage Navy, Copper &amp; Stone, Coastal Teal, Plum &amp; Pearl or Slate &amp; White.',
  'Move <b>Text size</b> up to 10% larger. For much larger text, use the zoom of your browser.',
  'Your choice is kept on this device. Press <b>Use the website’s default settings</b> to go back.'
])}
<h2>Ask MWA Khadim by typing</h2>
${steps([
  'Press the round Khadim picture. You can drag it if it is in the way.',
  'Type your question in English, Urdu or Roman Urdu and press <b>Send question</b>.',
  'Press the button under the answer to open the page or form.',
  'To start again, press <b>Clear conversation</b>.'
])}
<h2>Talk to Khadim</h2>
${steps([
  'Hold the microphone button. The first time, allow the microphone if your browser asks, then hold the button again.',
  'Speak in English or Urdu for up to 20 seconds. Khadim recognises the language himself.',
  'Let go to send your question.',
  'Your words appear, and Khadim answers in words and voice. If he misheard, press <b>Stop</b> and ask again.',
  'Press <b>Mute voice</b> to read only.'
])}
${table(
  ['Problem', 'What to do'],
  [
    [
      'No microphone button',
      'Voice may be switched off by MWA, or your browser does not support it. Type your question.'
    ],
    [
      'The microphone is blocked',
      'Allow the microphone for this website in your browser settings.'
    ],
    [
      'Khadim did not hear any words',
      'Hold the button the whole time you speak, stay close to the phone and away from noise.'
    ],
    [
      'Khadim says it does not have access to the information',
      'It is not in MWA’s public information. Contact the MWA team directly.'
    ]
  ]
)}
${card('What Khadim knows and keeps', list(['Khadim sees only what any visitor can see. It cannot see accounts, payments, bookings or enquiries, even if you are signed in.', 'Questions go to OpenAI or Google to prepare the answer. Please do not type personal details, passwords or card numbers.', 'Khadim can make mistakes. Check important dates on the page itself.', 'Khadim does not give religious rulings. Please ask the Resident Aalim.']), 'warn')}`
  }
];
export default guide({
  name: 'Using the MWA Website',
  title: 'Using the Website',
  sub: 'Prayer times, calendar, services, media and MWA Khadim',
  covers: [
    'Website/website/mobile-menu.js',
    'Website/website/service-pages.js',
    'Website/website/contact-form.js',
    'Website/website/AalimAsk.jsx',
    'Website/website/AalimBoard.jsx',
    'Website/website/MediaHubPage.jsx',
    'Website/website/MwaAssistant.jsx',
    'Website/website/ResourcesPage.jsx',
    'Centralised Calendar/src/pages/CalendarPage.jsx',
    'Centralised Calendar/src/components/PdfExportModal.jsx'
  ],
  lead: 'The MWA website is open to everyone. You need an account only for your own membership and receipts.',
  chart: line(
    [
      { t: 'Open the MWA website', k: 'start' },
      'Choose a page from the menu, or ask Khadim',
      'Read, register, book or contact MWA',
      { t: 'Sign in to <b>My MWA</b> only for your own details', k: 'good' }
    ],
    110
  ),
  left: [
    'Good places to start',
    [
      '<b>Today</b> for prayer times',
      '<b>Events &amp; Booking</b> for the calendar',
      '<b>MWA Khadim</b> for any question'
    ]
  ],
  right: [
    'Good to know',
    [
      'Times are for Kemps Creek and Sydney.',
      'Islamic dates can move after a moon sighting.',
      'Khadim sees only public information.'
    ]
  ],
  pages
});
