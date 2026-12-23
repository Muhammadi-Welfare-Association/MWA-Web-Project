// What officers ask, in their own words: [question, words the answer must contain].
// SECRET questions must never get the steps: those are kept in the officers-only page.
const SECRET = /Super Admin|Secretary/;
export default {
  'events-bookings': [
    ['How do I approve a booking?', /Approve/],
    ['Two bookings overlap, can I approve both?', /cannot|can't|not be/i],
    ['How do I waive the buffer?', /reason/i],
    ['How do I approve many bookings together?', /Approve selected/],
    ['What is the difference between cancel and delete a booking?', /record/i],
    ['How do I make a weekly booking as an officer?', /Repeat this booking|Weekly/],
    ['How do I set a booking to Maghrib time?', /Prayer time/],
    ['Can I undo a merge of two programmes?', /cannot|can't|not be undone|no/i],
    ['How do I import bookings from excel?', /template/i],
    ['How do I print the Muharram calendar?', /PDF/],
    ['Booking approve kaise karte hain?', /Approve/]
  ],
  'calendar-management': [
    ['Moon was sighted a day later, how do I fix the calendar?', /override/i],
    ['Will bookings move when I change the Hijri date?', /Hijri/],
    ['How do I add an Islamic event?', /Add event/],
    ['What does notification require review mean?', /Sent|email/i]
  ],
  'niaz-admin': [
    ['How do I approve a niaz offer?', /Approve/],
    ['How do I assign two sponsors to one majlis?', /joint/i],
    ['How do I mark niaz as arranged by MWA?', /MWA Arranged/i],
    ['A sponsor cannot do it any more', /cancel/i],
    ['How do I import sponsors?', /template/i],
    ['How do I see which programmes have no sponsor?', /dashboard/i]
  ],
  'donations-admin': [
    ['How do I find a donation in the admin?', /Search|reference/i],
    ['A donor wants to stop a monthly donation, what do I do as an officer?', /Cancel recurring/],
    ['How do I export donations to excel?', /Export Excel/],
    ['How do I refund a donor?', /Treasurer/]
  ],
  enquiries: [
    ['How do I reply to an enquiry?', /Queue email reply/],
    ['My reply to an enquiry failed', /retry/i],
    ['How do I write a private note on an enquiry?', /Internal note/i],
    ['How do I mark an enquiry as spam?', /Spam/i],
    ['Can I answer an enquiry from my own email?', /copy|admin@/i]
  ],
  'form-builder': [
    ['How do I create a registration form?', /Create form/],
    ['How do I close my form early?', /untick|uncheck/i],
    ['How do I export the form responses?', /Export/],
    ['How do I correct a response someone sent?', /Edit response/],
    ['How do I share my form on WhatsApp?', /Share/]
  ],
  'form-insights': [
    ['How do I see how many people registered this year?', /Run report/],
    ['How can I compare two events?', /Compare/],
    ['How do I give a volunteer access to one event responses?', /Super Admin|viewer/i],
    ['Does insights show attendance?', /not|no/i]
  ],
  media: [
    ['How do I upload photos to the gallery?', /Choose photographs|Upload/],
    ['How do I hide a photo?', /Hid/],
    ['How do I change the photos on the top slideshow?', /Featured/i],
    ['Why is my youtube video not on the website?', /YouTube/]
  ],
  'website-cms': [
    ['How do I replace the constitution with a new file?', /Replace file/],
    ['How do I add a new document to the website?', /Add a document/],
    ['How do I change words on the website?', /Publish/],
    ['How do I change the logo?', /logo/i],
    ['How do I go back to the old website text?', /backup/i]
  ],
  competitions: [
    ['How do I create a competition?', /Create competition/],
    ['How do I open a competition for entries?', /Advance stage/],
    ['How do I invite a judge?', /Invite judge/],
    ['Who can approve the winner?', /Super Admin/],
    ['How do I copy last year competition?', /Duplicate/]
  ],
  'social-media': [['How do I hide a facebook post from our website?', /Hide from website/]],
  tools: [
    ['How do I approve what Khadim reads from a document?', /Approve for Khadim/],
    ['How do I stop Khadim using a document?', /Stop answering/],
    ['How do I turn off Khadim voice?', /voice/i],
    ['How do I see who approved something?', /audit/i],
    ['How do I stop a reminder email?', /Notification Settings/],
    ['How do I change who gets the Niaz alerts?', /Send to/],
    ['How do I add a new admin?', SECRET],
    ['An admin forgot their login, how do I recover their admin access?', SECRET]
  ],
  membership: [
    ['How do I record the EC decision?', /Record EC decision/],
    ['Someone paid membership by bank transfer, what do I do?', /Verify payment/],
    ['An applicant has no referees', /meet|phone/i],
    ['How does a suspended member become active?', /pay/i],
    ['How do I bring back a member whose membership ended?', /Reinstatement|Start a return/i],
    ['One person has two member records', /Check both records/],
    ['How do I send invitations to existing members?', /small group|reminder/],
    ['How do I get the numbers for an EC meeting?', /EC summary/],
    ['Can I waive the membership fee?', /cannot|can't|no/i],
    ['What makes a payment go on hold?', SECRET],
    ['How do officers check identity when someone lost their phone and email?', SECRET],
    ['Membership ki payment bank se aayi hai, record kaise karoon?', /Verify payment|Method/]
  ],
  expenses: [
    ['How do I claim an expense?', /New Expense/],
    ['I lost my receipt for an expense', /Certificate|copy/i],
    ['Can I approve my own expense claim?', /no|cannot/i],
    ['My claim was returned, what now?', /Resubmit|Edit/],
    ['How do I record that a claim was paid?', /Record EFT|Payments/],
    ['How do I upload a bank statement?', /Upload Statement/],
    ['How do I verify payee bank details?', SECRET]
  ]
};
