// Every workflow in every module (#310). A guide must describe each of its module's workflows before
// it can be approved. Found from the buttons and steps in the code; add a line when a module gains
// a workflow. Khadim also uses these words to pick the right page.
//
// `ready: false` means the module is not in use yet, so its guide waits.
// `restricted` workflows are never written here, on GitHub or in Khadim, because this repository is
// public: people are told to ask the Super Admin or Secretary.
export const WORKFLOWS = {
  'venue-booking': {
    name: 'Venue Booking',
    audience: 'public',
    flows: {
      'ask-khadim': 'Check if a hall is free with Khadim',
      'see-calendar': 'Check free times on the calendar',
      halls: 'The halls, who may use each one, capacity and the gap kept between bookings',
      'shared-use': 'How a ladies programme or a whole-precinct booking affects other halls',
      'verify-email': 'Verify an email address before booking',
      'verify-mobile': 'Verify a mobile number before booking',
      'code-problems': 'A verification code does not arrive, expires or is refused',
      'signed-in': 'Booking while signed in to My MWA',
      form: 'What to enter in each field of the booking form',
      times: 'All day, all night, after midnight, set-up time and the 6-hour notice rule',
      'hijri-date': 'Book by Islamic date, and what a moon sighting changes',
      visibility: 'What the public can see about a booking, and privacy',
      conflict: 'The conflict warning and what to do about it',
      submit: 'Send the booking request',
      'khadim-form': 'Book through the Khadim booking panel',
      review: 'What happens after a request is sent, pending, confirmed or declined',
      emails: 'Booking emails, calendar file and reminder',
      change: 'Change the date, time, hall or details of a booking',
      cancel: 'Cancel a booking or a request',
      several: 'Book several dates or a regular weekly or monthly event',
      messages: 'What each booking message or error means',
      costs: 'Cost, payment and questions the form does not answer'
    }
  },
  'my-mwa': {
    name: 'My MWA and Membership',
    audience: 'public',
    flows: {
      create: 'Create a My MWA account with email, Google or mobile',
      'sign-in': 'Sign in and sign out',
      password: 'Set or reset a password',
      'add-contact': 'Add and verify a second contact',
      'change-contact': 'Change an email or mobile',
      'lost-one': 'Lost access to one contact',
      connect: 'Connect an existing membership',
      apply: 'Apply for membership, save and finish later',
      referees: 'Find and choose referees, or apply without two',
      privacy: 'Privacy notice and declarations',
      withdraw: 'Withdraw an application',
      status: 'Follow an application',
      pay: 'Pay a membership fee: card, cash, EFTPOS or bank transfer',
      'pay-other': 'Pay for someone else',
      renew: 'Renew, the membership year, reminders and the grace month',
      suspended: 'Suspended membership and how to make it active',
      return: 'Come back after a membership ended',
      card: 'Use the digital membership card',
      receipts: 'Find and download receipts',
      history: 'See membership history and own activity',
      eligibility: 'Voting and office eligibility badges',
      benefits: 'Member benefits',
      corrections: 'Correct personal details',
      'mailing-choices': 'Stop or allow recruitment emails and reminders'
    }
  },
  donations: {
    name: 'Donations',
    audience: 'public',
    flows: {
      choose: 'Choose a donation fund: General, Niaz, 313, Youth, Khums, School or Fitra',
      'one-off': 'How to donate: give once by card, smallest and largest amount, card safety',
      recurring: 'Set up a recurring donation',
      anonymous: 'Give with or without a name',
      receipt: 'Get a donation receipt, and whether donations are tax deductible',
      problems:
        'A payment failed or was made twice, wrong fund, or giving by cash or bank transfer',
      'stop-recurring': 'Change or stop a recurring donation'
    }
  },
  'niaz-offer': {
    name: 'Offering Niaz',
    audience: 'public',
    flows: {
      difference: 'Offer Niaz for a programme or donate money for Niaz',
      find: 'Find a programme to sponsor',
      verify: 'Verify a contact or sign in',
      offer: 'Make an offer (EOI, Expression of Interest): sole or joint, one-time or permanent',
      kind: 'Offer food, cook it yourself at MWA, or give goods instead of money',
      name: 'Whether people see the sponsor name for a Niaz',
      review: 'What happens after an offer is sent',
      edit: 'Edit or withdraw a pending offer',
      history: 'See past offers and sponsorships',
      pay: 'Pay for an approved Niaz'
    }
  },
  registrations: {
    name: 'Registrations and Forms',
    audience: 'public',
    flows: {
      find: 'Find open registrations and their closing dates',
      fill: 'Fill in and send a registration form',
      required: 'Required answers and mistakes',
      share: 'Open a shared form link or poster',
      closed: 'A form is closed or missing',
      change: 'Change a response after sending it',
      membership: 'The membership box on a form'
    }
  },
  learning: {
    name: 'Saturday School and Tutoring',
    audience: 'public',
    flows: {
      school: 'Saturday School times, ages, subjects and fees',
      'school-register': 'Register a child for Saturday School, and the parent portal',
      tutoring: 'Tutoring times, years and subjects',
      'tutoring-enrol': 'Enrol in tutoring',
      ask: 'Ask the school or tutoring team'
    }
  },
  website: {
    name: 'Using the MWA Website',
    audience: 'public',
    flows: {
      menu: 'Find your way around, MWA address, location and parking',
      prayer: 'Prayer times and the prayer calendar',
      calendar: 'Use the calendar: month, week, day, Hijri view and filters',
      'calendar-pdf': 'Download the calendar as a PDF',
      events: 'See programme details and Niaz sponsors',
      islamic: 'Key Islamic dates and the Excel download',
      services:
        'Costs of graves, help with basic needs, counselling, community support, funeral services and Resident Aalim',
      contact: 'Send an enquiry',
      'ask-aalim': 'Ask the Resident Aalim a religious question, and find the answer by its number',
      media: 'Photos, slideshows, YouTube recordings, and asking to remove a photo',
      documents: 'Where to find the Constitution, Will Form, Code of Conduct and other documents',
      appearance: 'Colours, dark mode and text size',
      'khadim-type': 'Ask Khadim by typing',
      'khadim-voice': 'Talk to Khadim in English or Urdu',
      'khadim-privacy': 'What Khadim keeps and where questions go'
    }
  },
  'events-bookings': {
    name: 'Events and Bookings',
    audience: 'officers',
    flows: {
      open: 'Open the module and find your way around',
      find: 'Search, filter and sort bookings',
      approve: 'Approve or reject a request',
      'email-decision': 'Approve or reject from an email',
      bulk: 'Approve, reject or delete several at once',
      conflicts: 'Conflicts, the gap after bookings and waiving it',
      create: 'Create a confirmed booking',
      'prayer-times': 'Set times by prayer time',
      series: 'Create a recurring series and decide clashes',
      edit: 'Edit one booking or a whole series',
      cancel: 'Cancel or delete a booking or series',
      extras: 'Speakers, programme details and Niaz on an event',
      merge: 'Merge two programmes',
      venues: 'Add, edit or remove venues',
      types: 'Add, edit or remove booking types',
      import: 'Import bookings from Excel',
      export: 'Export to Excel, CSV or a calendar file',
      pdf: 'Make a calendar PDF',
      recalculate: 'Recalculate conflicts'
    }
  },
  'calendar-management': {
    name: 'Calendar Management',
    audience: 'officers',
    flows: {
      moon: 'Record a moon sighting and adjust a Hijri month',
      remove: 'Remove an adjustment',
      effect: 'What an adjustment moves, and who is emailed',
      recovery: 'A Hijri update was interrupted, or a notification requires review',
      'islamic-events': 'Add or edit a key Islamic event'
    }
  },
  'niaz-admin': {
    name: 'Niaz Administration',
    audience: 'officers',
    flows: {
      open: 'Find your way around and who can do what',
      offers: 'Review, approve or decline an offer',
      assign: 'Assign a sponsor to programmes',
      joint: 'Joint sponsors and permanent sponsorship',
      event: 'Edit the arrangements for one event',
      'mwa-arranged': 'Mark Niaz as arranged by MWA',
      sponsors: 'Add, edit or deactivate sponsors',
      pause: 'Pause, cancel or complete an assignment',
      payments: 'Record a Niaz payment',
      dashboard: 'Use the monthly dashboard',
      import: 'Import sponsors from Excel',
      export: 'Export registers and sponsorship history',
      notices: 'Notification settings and failed notices'
    }
  },
  'donations-admin': {
    name: 'Donation Administration',
    audience: 'officers',
    flows: {
      find: 'Search and filter donations',
      detail: 'Read one donation and its status',
      export: 'Export to Excel or PDF',
      recurring: 'See and cancel a recurring donation',
      treasurer: 'Read the Treasurer dashboard'
    }
  },
  enquiries: {
    name: 'Contact and Enquiries',
    audience: 'officers',
    flows: {
      read: 'Find and read enquiries',
      assign: 'Assign an enquiry',
      status: 'Change the status: mark as spam or resolved',
      note: 'Add a private note',
      reply: 'Reply by email',
      failed: 'A reply failed or is uncertain',
      older: 'Load older enquiries and messages',
      mailbox: 'Mailbox connection status',
      teams: 'Which team gets an enquiry, and replying from a team mailbox'
    }
  },
  'form-builder': {
    name: 'Form Builder',
    audience: 'officers',
    flows: {
      create: 'Create a form from a template or from nothing',
      questions: 'Add, order and remove questions',
      rules: 'Required answers, choices and limits',
      poster: 'Add a poster, introduction or event link',
      dates: 'Open and close a form',
      preview: 'Preview and publish',
      share: 'Share a form',
      responses: 'Read, add, edit or delete responses',
      filter: 'Filter responses',
      export: 'Export responses to Excel or PDF'
    }
  },
  'form-insights': {
    name: 'Form Insights',
    audience: 'officers',
    flows: {
      report: 'Run a report and read the charts',
      filters: 'Filter by date, event or category',
      index: 'Index responses and reconcile totals',
      mapping: 'Map questions and review a revision',
      answers: 'Analyse mapped answers',
      people: 'Find a respondent and see their timeline',
      link: 'Link or separate respondent records',
      compare: 'Compare events',
      cohorts: 'First-time and returning people',
      programmes: 'Programme categories',
      viewers: 'Give event viewers access to one report',
      export: 'Export a report'
    }
  },
  media: {
    name: 'Media Hub',
    audience: 'officers',
    flows: {
      upload: 'Upload photographs',
      details: 'Edit titles, dates and categories',
      order: 'Put photographs in order',
      feature: 'Choose featured photos',
      visibility: 'Publish or hide',
      bulk: 'Change several at once',
      download: 'Download a ZIP',
      delete: 'Delete photographs',
      youtube: 'YouTube recordings'
    }
  },
  'website-cms': {
    name: 'Website CMS',
    audience: 'officers',
    flows: {
      edit: 'Change words on the website',
      image: 'Change a picture',
      services: 'Edit service pages',
      documents: 'Replace a document',
      resources: 'Add, replace, hide or remove a public document in the Resources Library',
      publish: 'Save a draft, preview and publish',
      undo: 'Go back to an earlier version'
    }
  },
  competitions: {
    name: 'Competition Management',
    audience: 'officers',
    flows: {
      create: 'Create a competition',
      rules: 'Eligibility, categories and participation',
      schedule: 'Set the schedule',
      forms: 'Link the entry form',
      review: 'Review and save',
      publish: 'Publish a competition and move it through its stages',
      entries: 'Check entries: eligible, ineligible or needs information',
      emails: 'Emails to the people who entered',
      judging: 'Assessment, criteria and voting',
      judges: 'Invite judges and prepare entries for them',
      results: 'Calculate, approve and publish the results',
      awards: 'Prizes and certificates',
      copy: 'Duplicate or save as a template'
    }
  },
  'social-media': {
    name: 'Social Media Administration',
    audience: 'officers',
    flows: {
      connect: 'Connect an account',
      moderate: 'Show or hide posts on the website'
    }
  },
  tools: {
    name: 'Tools and Automation',
    audience: 'officers',
    flows: {
      'send-to': 'Choose who receives staff alerts: the Send to lists',
      notices: 'Turn automatic emails and reminders on or off',
      khadim: 'Turn Khadim or its voice on or off',
      'aalim-board': 'Open or close the Aalim Q&A Board, and who may answer there',
      documents: 'Check and approve the text Khadim answers from in a document',
      'test-data': 'Delete test records before the website goes live: Super Admin only',
      audit: 'Search the audit log: who approved, changed or deleted something',
      team: 'See who has admin access, and who to ask for a new admin'
    },
    restricted: ['Give, change, remove or recover admin access']
  },
  membership: {
    name: 'Membership Management',
    audience: 'officers',
    flows: {
      dashboard: 'Read the dashboard',
      applications: 'Review an application',
      referees: 'Check referees and record a meeting',
      decision: 'Record the EC decision',
      payment: 'Verify a payment and activate',
      holds: 'Decide what to do with a payment on hold',
      excess: 'Duplicate payments and returning extra money',
      followup: 'Fee follow-up and phone calls',
      suspension: 'Suspension and ending',
      returning: 'Help a former member return',
      invitations: 'Invite existing members to My MWA',
      claims: 'Connect someone to their old membership',
      duplicates: 'Merge duplicate people or memberships',
      register: 'Use the Membership Register',
      corrections: 'Correct member details',
      community: 'Community Database and community review',
      sources: 'Sources and historical records',
      eligibility: 'Voting and office eligibility',
      benefits: 'Member benefits',
      drive: 'Run a Membership Drive',
      reports: 'Reports and exports, such as numbers for an EC meeting',
      privacy: 'Publish a new privacy notice'
    },
    restricted: [
      'Check the identity of someone who lost their phone and email',
      'What puts a payment on hold'
    ]
  },
  expenses: {
    name: 'Expenses',
    audience: 'officers',
    flows: {
      claim: 'Make an expense claim with receipts',
      certificate: 'Make a lost-receipt certificate',
      edit: 'Edit, resubmit or withdraw a claim',
      'bank-details': 'Add payee bank details',
      approve: 'Endorse, approve, return or reject claims',
      bulk: 'Review several claims',
      policies: 'Approval rules',
      pay: 'Pay claims and record a transfer',
      acquittal: 'Record an acquittal',
      reverse: 'Reverse a payment',
      statement: 'Make a bank transfer statement',
      upload: 'Upload a bank statement',
      match: 'Match bank transactions',
      overview: 'Read the overview'
    },
    restricted: ['Verify payee bank details', 'Give or remove Expenses roles']
  },
  maintenance: { name: 'Maintenance', audience: 'officers', ready: false, flows: {} },
  volunteers: { name: 'Volunteers', audience: 'officers', ready: false, flows: {} },
  reciting: {
    name: 'Offering to Recite',
    audience: 'public',
    flows: {
      offer: 'Offer to recite at MWA programmes from an invitation link',
      mobile: 'Find or verify a mobile number, or offer while signed in to My MWA',
      closing: 'When offers close, and urgent invitations',
      selected: 'How a reciter is asked to confirm, and what no message means',
      reply: 'Answer Going or Not going, and change the answer',
      changes: 'What happens when a programme is moved or cancelled',
      'my-mwa': 'See programmes to confirm and past recitations in My MWA'
    }
  },
  'speakers-reciters': {
    name: 'Speakers and Reciters',
    audience: 'officers',
    flows: {
      invite: 'Create, share, close and reopen a reciter invitation link',
      needed: 'Set how many reciters an event needs and when offers close',
      decide: 'Approve, approve some, reject or mark an offer withdrawn',
      fair: 'Share opportunities fairly, and avoid approving someone twice for the same time',
      messages: 'Which messages reciters get, and who to call',
      replies: 'Record a phone reply, or add a reciter by hand',
      standby: 'Find someone else when a reciter drops out',
      finalise: 'Put the final list in order and finalise it on the event',
      reminders: 'Reminders to the coordinator, and late invitations',
      changes: 'An event is moved, cancelled or merged',
      export: 'Export a PDF list or an Excel sheet'
    }
  }
};
