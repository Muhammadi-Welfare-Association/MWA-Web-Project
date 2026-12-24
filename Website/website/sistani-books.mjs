// Agha Sistani's books on the Resources page (#432). They open on Sistani.org: MWA keeps no copies,
// because the translations belong to their publishers.
const BOOKS = [
  [
    48,
    'Islamic Laws',
    'The main book of rulings, from purification and prayer to everyday dealings.'
  ],
  [26890, 'Summary of the Rules of Worship', 'The rules of worship in a shorter form.'],
  [26927, 'Women’s Religious Rules', 'Rulings that concern women.'],
  [49, 'Jurisprudence Made Easy', 'Religious rules explained in simple conversations.'],
  [
    46,
    'A Code of Practice for Muslims in the West',
    'Guidance for Muslims living in Western countries.'
  ],
  [47, 'Hajj Rituals', 'How to perform hajj and umrah.']
];
export const SISTANI_BOOKS = BOOKS.map(([id, title, description]) => ({
  id: 'sistani-' + id,
  title,
  description,
  category: 'Religious',
  href: `https://www.sistani.org/english/book/${id}/`,
  source: 'Sistani.org'
}));
