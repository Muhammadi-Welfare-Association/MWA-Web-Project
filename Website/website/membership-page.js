import { JOIN_RULES } from './membership-join-rules.js';
import './service-pages.css';
import './learning-pages.css';
import './membership-page.css';

// Public Membership page (#270). The wording below is fixed in code and approved through review.
// Benefit titles and descriptions come from the officers' benefits manager through the public
// /api/membership-info read and are only ever placed with textContent, never as HTML.
export const APPLY_HREF = '/my-mwa?view=application';
export const FEE_FALLBACK = 'Fees are confirmed when your application is approved.';
export const YEAR_LINE = 'The membership year runs from 1 July to 30 June.';
export const STEPS = [
  'Create a My MWA account, or sign in if you already have one.',
  'Complete the membership application and name two referees.',
  'The Executive Committee considers your application and lets you know its decision.',
  'Once you are approved, pay your membership fee in My MWA.'
];

const money = (cents) =>
  new Intl.NumberFormat('en-AU', {
    style: 'currency',
    currency: 'AUD',
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2
  }).format(cents / 100);
const validCents = (v) => Number.isSafeInteger(v) && v >= 0;

// The fee lines shown on the page. The joining fee appears only when it is above $0.
export function feeLines(fees) {
  if (!fees || !validCents(fees.annualFeeCents) || !validCents(fees.joiningFeeCents))
    return [FEE_FALLBACK, YEAR_LINE];
  const lines = ['Annual membership fee: ' + money(fees.annualFeeCents) + '.'];
  if (fees.joiningFeeCents > 0)
    lines.push('Joining fee, paid once when you first join: ' + money(fees.joiningFeeCents) + '.');
  lines.push(YEAR_LINE, 'Fees are paid after your application is approved.');
  return lines;
}

// Only well-formed text benefits are shown; anything else is left out.
export function benefitItems(data) {
  return (Array.isArray(data?.benefits) ? data.benefits : [])
    .filter(
      (b) =>
        b &&
        typeof b.title === 'string' &&
        b.title.trim() &&
        typeof b.description === 'string' &&
        b.title.length <= 120 &&
        b.description.length <= 1500
    )
    .slice(0, 50);
}

// The static skeleton, built only from the constants above.
export function pageMarkup() {
  const rules = JOIN_RULES.map((rule) => `<li>${rule.summary}</li>`).join('');
  const steps = STEPS.map((step) => `<li>${step}</li>`).join('');
  return `<a class="service-back" href="/" aria-label="Back to Home" title="Back to Home">←</a>
 <nav class="service-breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><span aria-current="page">Membership</span></nav>
 <section class="service-hero without-photo"><div><div class="eyebrow">MEMBERSHIP</div><h1>Become a member of MWA</h1><p class="service-lead">Members are the heart of the Muhammadi Welfare Association. As a member you support the religious, educational and welfare work of our community, and you have a say in how MWA is run.</p><a class="btn" href="${APPLY_HREF}">Apply for membership</a></div></section>
 <section class="membership-page-benefits" aria-labelledby="membership-benefits-title" hidden><h2 id="membership-benefits-title">What members receive</h2><ul class="membership-page-benefit-list"></ul></section>
 <div class="service-body-grid"><article class="service-prose">
 <h2 id="membership-join-title">Who can join</h2><p>Ordinary membership is open to anyone who is:</p><ul class="membership-page-rules">${rules}</ul><p>Honorary membership is awarded by the Executive Committee and is not applied for.</p>
 <h2 id="membership-fees-title">Fees</h2><div class="membership-page-fees" aria-live="polite"><p>Checking the current fees…</p></div>
 <h2 id="membership-steps-title">How to join</h2><ol class="tutoring-steps">${steps}</ol>
 </article><aside class="service-contact"><div class="eyebrow">READY TO JOIN?</div><h2>Apply online</h2><p>You can save your application and finish it later from My MWA, on any device.</p><a class="btn" href="${APPLY_HREF}">Apply for membership</a></aside></div>`;
}

export function fill(main, data) {
  const fees = main.querySelector('.membership-page-fees');
  fees.replaceChildren(
    ...feeLines(data?.fees).map((line) => {
      const p = document.createElement('p');
      p.textContent = line;
      return p;
    })
  );
  const items = benefitItems(data),
    section = main.querySelector('.membership-page-benefits');
  section.querySelector('ul').replaceChildren(
    ...items.map((b) => {
      const li = document.createElement('li'),
        h3 = document.createElement('h3'),
        p = document.createElement('p');
      h3.textContent = b.title;
      p.textContent = b.description;
      li.append(h3, p);
      return li;
    })
  );
  section.hidden = !items.length;
}

async function load() {
  try {
    const response = await fetch('/api/membership-info', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(6000)
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

if (typeof document !== 'undefined' && location.pathname.replace(/\/+$/, '') === '/membership') {
  const main = document.createElement('main');
  main.id = 'membership-main';
  main.className = 'service-page membership-page wrap';
  main.tabIndex = -1;
  main.innerHTML = pageMarkup();
  const home = document.querySelector('#main');
  home.hidden = true;
  home.after(main);
  document.querySelector('.skip')?.setAttribute('href', '#membership-main');
  document.title = 'Membership | Muhammadi Welfare Association';
  load().then((data) => {
    fill(main, data);
    window.mwaPageReady?.();
  });
}
