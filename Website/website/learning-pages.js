import defaults from '../shared/learning-pages.json';
import { LEARNING_PAGES, learningEnquiryHref, listLines } from './learning-links.mjs';
import './service-pages.css';
import './learning-pages.css';

// Public "Learning together" pages. Each page is static markup filled from CMS keys with
// textContent, so CMS text is never interpreted as HTML.
const PAGES = {
  tutoring: {
    prefix: 'tutoring_page_',
    titleKey: 'tutoring_title',
    formKey: 'tutoring_enquiry_form',
    enquire: 'Enquire about tutoring',
    subjectsId: 'tutoring-subjects-title',
    cards: [
      { eyebrow: 'PRIMARY', title: 'primary_title', list: 'primary_subjects' },
      { eyebrow: 'HIGH SCHOOL', title: 'high_title', list: 'high_subjects' }
    ],
    explore: [
      ['/saturday-school/', 'MWA Saturday School ↗'],
      ['/registrations/', 'Open registrations ↗'],
      ['/#services', 'Community services ↗']
    ]
  },
  'saturday-school': {
    prefix: 'saturday_school_page_',
    titleKey: 'copy_23',
    formKey: 'saturday_school_enquiry_form',
    enquire: 'Registration enquiry',
    subjectsId: 'saturday-school-subjects-title',
    cards: [
      { eyebrow: 'QURAN', title: 'quran_title', list: 'quran_topics' },
      { eyebrow: 'ISLAMIC STUDIES', title: 'islamic_title', list: 'islamic_topics' },
      { eyebrow: 'URDU', title: 'urdu_title', list: 'urdu_topics' }
    ],
    letter: true,
    explore: [
      ['/tutoring/', 'MWA Tutoring ↗'],
      ['https://schooladmin.techkorner.ca/', 'Existing families: parent portal ↗'],
      ['/registrations/', 'Open registrations ↗']
    ]
  }
};
const content = () => window.MWA_PUBLIC_CONTENT || {};
const value = (key) => {
  const text = content()[key];
  return typeof text === 'string' ? text : (defaults[key] ?? '');
};

// Every enquiry link (home panels and pages) follows its page's CMS form link.
function updateEnquiryLinks() {
  for (const link of document.querySelectorAll('a[data-learning-enquire]')) {
    const id = link.dataset.learningEnquire,
      config = Object.hasOwn(PAGES, id) ? PAGES[id] : null;
    if (!config) continue;
    const href = learningEnquiryHref(id, value(config.formKey));
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  }
}
window.addEventListener('mwa-content-rendered', updateEnquiryLinks);
window.addEventListener('mwa-content-load-finished', updateEnquiryLinks);
if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', updateEnquiryLinks, { once: true });
else updateEnquiryLinks();

const escapeAttr = (text) => String(text).replace(/[&"<>]/g, (c) => '&#' + c.charCodeAt(0) + ';');
// Builds the static page skeleton from the constant configuration above (no CMS values).
export function pageMarkup(id) {
  const c = PAGES[id],
    p = c.prefix,
    fallback = LEARNING_PAGES[id].fallback,
    enquire = (cls) =>
      `<a class="${cls}" data-learning-enquire="${id}" href="${escapeAttr(fallback)}">${c.enquire} <span aria-hidden="true">↗</span></a>`;
  const cards = c.cards
    .map(
      (card) =>
        `<article class="tutoring-subject-card"><div class="eyebrow">${card.eyebrow}</div><h3 data-learning="${p + card.title}"></h3><ul data-learning-list="${p + card.list}"></ul></article>`
    )
    .join('');
  const letter = c.letter
    ? `<section class="learning-letter" aria-labelledby="${id}-letter-title"><div class="eyebrow">A MESSAGE TO OUR STUDENTS</div><h2 id="${id}-letter-title" data-learning="${p}letter_title"></h2><blockquote><p data-learning="${p}letter_body"></p><p class="learning-letter-sign" data-learning="${p}letter_sign"></p></blockquote></section>`
    : '';
  const explore = c.explore
    .map(([href, text]) =>
      /^https:/.test(href)
        ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener">${text}</a>`
        : `<a href="${escapeAttr(href)}">${text}</a>`
    )
    .join('');
  return `<a class="service-back" href="/#school" aria-label="Back to Learning" title="Back to Learning">←</a>
 <nav class="service-breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><a href="/#school">Learning</a></nav>
 <section class="service-hero tutoring-hero"><div><div class="eyebrow" data-learning="${p}eyebrow"></div><h1 data-learning="${c.titleKey}"></h1><p class="service-lead" data-learning="${p}intro"></p>${enquire('btn')}</div>
 <dl class="tutoring-facts"><div><dt>When</dt><dd data-learning="${p}when"></dd></div><div><dt>Where</dt><dd data-learning="${p}where"></dd></div><div><dt>Who</dt><dd data-learning="${p}who"></dd></div></dl></section>
 <section class="tutoring-subjects" aria-labelledby="${c.subjectsId}"><div class="tutoring-subjects-head"><h2 id="${c.subjectsId}" data-learning="${p}subjects_title"></h2><p data-learning="${p}subjects_intro"></p></div>
 <div class="tutoring-subject-grid${c.cards.length === 3 ? ' is-three' : ''}">${cards}</div></section>
 <div class="service-body-grid"><article class="service-prose"><p class="service-opening" data-learning="${p}body"></p><h2 data-learning="${p}how_title"></h2><ol class="tutoring-steps" data-learning-list="${p}how_body"></ol></article><aside class="service-contact"><div class="eyebrow">GET IN TOUCH</div><h2 data-learning="${p}contact_title"></h2><p data-learning="${p}contact_body"></p><a class="service-email"></a>${enquire('btn alt')}</aside></div>
 ${letter}<section class="service-more"><h2>Explore learning at MWA</h2><div class="service-siblings">${explore}</div></section>`;
}

const route = location.pathname.replace(/\/+$/, '');
const pageId = Object.keys(PAGES).find((id) => LEARNING_PAGES[id].path === route + '/');
if (pageId) {
  const config = PAGES[pageId];
  const main = document.createElement('main');
  main.id = 'learning-main';
  main.className = 'service-page tutoring-page learning-page wrap';
  main.dataset.learningPage = pageId;
  main.tabIndex = -1;
  main.innerHTML = pageMarkup(pageId);
  const home = document.querySelector('#main');
  home.hidden = true;
  home.after(main);
  document.querySelector('.skip')?.setAttribute('href', '#learning-main');
  let ready = false;
  function render() {
    for (const el of main.querySelectorAll('[data-learning]')) {
      el.textContent = value(el.dataset.learning);
      el.dataset.cms = el.dataset.learning;
    }
    for (const list of main.querySelectorAll('[data-learning-list]')) {
      const items = listLines(value(list.dataset.learningList)).map((line) => {
        const item = document.createElement('li');
        item.textContent = line;
        return item;
      });
      list.replaceChildren(...items);
    }
    const email = main.querySelector('.service-email');
    const rawEmail = String(value(config.prefix + 'email') || '').trim();
    const validEmail = /^[^\s<>@"'\\?#]+@[^\s<>@"'\\?#]+\.[^\s<>@"'\\?#]+$/.test(rawEmail)
      ? rawEmail
      : '';
    email.hidden = !validEmail;
    email.textContent = validEmail;
    if (validEmail) email.href = 'mailto:' + validEmail;
    else email.removeAttribute('href');
    updateEnquiryLinks();
    document.title = value(config.titleKey) + ' | Muhammadi Welfare Association';
    if (!ready && window.mwaContentLoadFinished === true) {
      ready = true;
      window.mwaPageReady?.();
    }
  }
  window.addEventListener('mwa-content-rendered', render);
  window.addEventListener('mwa-content-load-finished', render);
  render();
}
