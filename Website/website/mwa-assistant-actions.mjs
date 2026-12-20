const donationFunds = {
  'donate-niaz': 'Niaz Contribution',
  'donate-general': 'General Donation',
  'donate-313': '313 Contribution',
  'donate-youth': 'Youth Fund',
  'donate-khums': 'Khums Contribution',
  'donate-school': 'Donation for MWA School',
  'donate-fitra': 'Fitra'
};
const enquiries = {
  contact: 'General enquiry',
  membership: 'Membership',
  school: 'Saturday School',
  tutoring: 'Tutoring',
  volunteer: 'Volunteering',
  counselling: 'Counselling',
  support: 'Community support',
  cemetery: 'Cemetery services',
  aalim: 'Resident Aalim'
};
const AUDIENCES = ['family', 'ladies', 'gents', 'kids'];
// Event details the visitor gave in the chat, used only to fill in the booking panel.
export function bookingDetails(value) {
  const rules = {
    title: (v) => v.length <= 80,
    audience: (v) => AUDIENCES.includes(v),
    venueId: (v) => /^[\w-]{1,128}$/.test(v),
    date: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v),
    start: (v) => /^\d{2}:\d{2}$/.test(v),
    end: (v) => /^\d{2}:\d{2}$/.test(v)
  };
  const details = Object.entries(rules)
    .filter(([key, valid]) => typeof value?.[key] === 'string' && value[key] && valid(value[key]))
    .map(([key]) => [key, value[key]]);
  return details.length ? Object.fromEntries(details) : undefined;
}
export function publicAction(id, booking) {
  if (id === 'book')
    return {
      kind: 'booking',
      label: 'Book a venue',
      booking: bookingDetails(booking)
    };
  if (id === 'niaz') return { kind: 'niaz', label: 'Offer Niaz' };
  if (id === 'forms') return { kind: 'registration', label: 'Register' };
  if (id === 'appearance') return { kind: 'appearance', label: 'Change colours or text size' };
  if (id === 'donate' || id === 'recurring-donation' || donationFunds[id])
    return {
      kind: 'donation',
      fund: donationFunds[id] || '',
      mode: id === 'recurring-donation' ? 'recurring_only' : 'one_off',
      label: 'Donate'
    };
  if (enquiries[id]) return { kind: 'contact', topic: enquiries[id], label: 'Send an enquiry' };
  return null;
}
