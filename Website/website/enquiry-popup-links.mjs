// The topic and pop-up heading for a contact-form link such as /?topic=Tutoring#contact. A link
// to a Form Builder form, or anything else, gives null and opens as an ordinary link.
export function popupTopic(href) {
  const match = /^\/\?topic=([^&#]+)#contact$/.exec(href || '');
  if (!match) return null;
  const topic = new URLSearchParams('topic=' + match[1]).get('topic'),
    name = topic === 'Tutoring' ? 'MWA Tutoring' : topic;
  return {
    topic,
    title: name === 'Resident Aalim' ? 'Contact the Resident Aalim' : 'Enquire about ' + name
  };
}
