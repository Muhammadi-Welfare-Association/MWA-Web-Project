// Membership Fee option on the Donate form (#220). The fee is paid against the member's own bill by
// the membership payment service. It never becomes a donation and the amount is never typed here.
import { appCheckHeaders } from './app-check-headers.js';
const FUND = 'Membership Fee';
const $ = (id) => document.getElementById(id);
const money = (cents) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100);
async function api(action, body) {
  const response = await fetch('/api/membership-fee/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await appCheckHeaders()) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000)
    }),
    result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.error || 'Payment is temporarily unavailable. Try again.');
  return result;
}
function cleanAddress(...names) {
  const url = new URL(location.href);
  for (const name of names) url.searchParams.delete(name);
  history.replaceState(null, '', url.pathname + url.search + '#donate');
}
function setup() {
  const form = $('donation-form'),
    fund = $('fund'),
    contact = $('membership-contact'),
    surname = $('membership-surname'),
    confirm = $('membership-confirm'),
    findButton = $('membership-find-button'),
    status = $('membership-status'),
    submit = form.querySelector('button[type="submit"]'),
    email = $('donation-email'),
    emailHint = email.placeholder;
  let selected = null,
    run = 0;
  fund.add(new Option(FUND), null);
  const chosen = () => fund.value === FUND;
  function show(result) {
    selected = result;
    const found = !!result;
    $('membership-result').hidden = !found;
    $('membership-find').hidden = found;
    contact.disabled = surname.disabled = found;
    confirm.disabled = !found;
    confirm.checked = false;
    if (found) {
      $('membership-name').textContent = result.member;
      $('membership-period').textContent = 'Membership year ' + result.period;
      $('membership-amount').textContent = money(result.totalCents);
    }
    refresh();
  }
  function refresh() {
    submit.disabled = chosen() && !selected;
    email.placeholder = chosen() ? 'For your payment confirmation' : emailHint;
  }
  async function find() {
    for (const input of [contact, surname]) if (!input.reportValidity()) return;
    const version = ++run;
    findButton.disabled = true;
    status.textContent = 'Looking for the member…';
    try {
      const result = await api('find', { contact: contact.value, surname: surname.value });
      if (version !== run) return;
      status.textContent = result.found ? '' : result.message;
      if (result.found) {
        show(result);
        confirm.focus();
      }
    } catch (error) {
      if (version === run) status.textContent = error.message;
    } finally {
      findButton.disabled = false;
    }
  }
  findButton.addEventListener('click', find);
  for (const input of [contact, surname])
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      find();
    });
  const restart = () => {
    run++;
    status.textContent = '';
    show(null);
  };
  $('membership-change').addEventListener('click', () => {
    restart();
    contact.value = surname.value = '';
    contact.focus();
  });
  fund.addEventListener('change', refresh);
  form.addEventListener('reset', () => setTimeout(restart, 0));
  form.addEventListener('submit', async (event) => {
    if (!chosen()) return;
    event.preventDefault();
    if (!selected || !form.reportValidity()) return;
    submit.disabled = true;
    status.textContent = 'Opening secure Stripe checkout…';
    try {
      const result = await api('checkout', {
        token: selected.token,
        totalCents: selected.totalCents,
        name: $('donation-name').value.trim(),
        email: email.value.trim()
      });
      if (result.status === 'amount-changed') {
        show({ ...selected, ...result });
        status.textContent =
          'The amount due has changed. Please check the new amount and confirm again.';
        return;
      }
      const url = new URL(result.url);
      if (url.origin !== 'https://checkout.stripe.com') throw Error('Unexpected checkout address.');
      location.assign(url.href);
    } catch (error) {
      status.textContent = error.message;
      submit.disabled = false;
    }
  });
  show(null);
  return {
    choose() {
      fund.value = FUND;
      fund.dispatchEvent(new Event('change'));
    },
    async openLink(token) {
      this.choose();
      $('membership-find').hidden = true;
      contact.disabled = surname.disabled = true;
      status.textContent = 'Opening your membership fee…';
      // Panels above the form load late and push it down, so line it up again once it is ready.
      const align = () => form.scrollIntoView({ block: 'start', behavior: 'instant' });
      align();
      try {
        const result = await api('open', { token });
        if (result.found) {
          show({ ...result, token });
          status.textContent = '';
        } else {
          show(null);
          status.textContent = result.message;
        }
      } catch (error) {
        show(null);
        status.textContent = error.message;
      }
      align();
    }
  };
}
const OUTCOMES = {
  paid: ['✓', 'Thank you — membership fee paid', 'The payment has been recorded for this member.'],
  processing: [
    '◷',
    'Confirming your payment',
    'This usually takes a few seconds. Please do not pay again.'
  ],
  expired: ['!', 'Payment not completed', 'No payment was taken. You can start again any time.'],
  review: [
    '!',
    'Please contact MWA',
    'MWA needs to check this payment. Please do not pay again; contact the Membership Secretary.'
  ],
  cancelled: ['◷', 'Payment cancelled', 'You returned without paying. No payment was taken.'],
  unknown: [
    '!',
    'Unable to check the payment yet',
    'Your payment may still have completed. Use Check again; do not pay again.'
  ]
};
function showResult(token) {
  const dialog = document.createElement('dialog');
  dialog.className = 'donation-result-dialog';
  dialog.setAttribute('aria-labelledby', 'membership-fee-result-title');
  dialog.innerHTML =
    '<div class="donation-result-mark" aria-hidden="true"></div><p class="eyebrow">MWA · Membership fee</p><h2 id="membership-fee-result-title"></h2><p role="status" aria-live="polite"></p><div class="donation-result-actions"><button type="button" class="btn alt">Check again</button><button type="button" class="btn">Continue browsing</button></div>';
  const [retry, close] = dialog.querySelectorAll('button');
  let timer,
    receipt = false,
    attempts = 0;
  const show = (state) => {
    const [mark, title, text] = OUTCOMES[state] || OUTCOMES.unknown;
    dialog.querySelector('.donation-result-mark').textContent = mark;
    dialog.querySelector('h2').textContent = title;
    dialog.querySelector('[role="status"]').textContent =
      text + (state === 'paid' && receipt ? ' We will email your receipt shortly.' : '');
    dialog.dataset.state = state === 'paid' ? 'success' : mark === '!' ? 'error' : 'pending';
    retry.hidden = !['processing', 'unknown'].includes(state);
  };
  async function check() {
    clearTimeout(timer);
    retry.disabled = true;
    let state = 'unknown';
    try {
      const result = await api('status', { token });
      state = result.status;
      receipt = result.receipt === true;
    } catch {
      /* The outcome stays unknown; the payer is told not to pay again. */
    }
    retry.disabled = false;
    show(state);
    if (state === 'processing' && dialog.open && attempts++ < 15) timer = setTimeout(check, 4000);
  }
  retry.onclick = () => {
    attempts = 0;
    check();
  };
  close.onclick = () => dialog.close();
  dialog.addEventListener('close', () => clearTimeout(timer));
  document.body.append(dialog);
  show(token === 'cancelled' ? 'cancelled' : 'processing');
  dialog.showModal();
  if (token !== 'cancelled') check();
}
if (import.meta.env.VITE_MWA_MEMBERSHIP_FEE_ENABLED === 'true' && $('donation-form')) {
  const query = new URLSearchParams(location.search),
    privateLink = () => /^#membership-fee=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1],
    returned = query.get('membershipFee'),
    fee = setup();
  // The private link sits after "#", so it is never sent to a server log or another website, and
  // it leaves the address bar at once.
  const openPrivateLink = () => {
    const token = privateLink();
    if (!token) return false;
    cleanAddress();
    fee.openLink(token);
    return true;
  };
  window.addEventListener('hashchange', openPrivateLink);
  if (openPrivateLink()) {
    // The link decides what is shown.
  } else if (returned) {
    cleanAddress('membershipFee');
    showResult(returned);
  } else if (query.get('donationFund') === 'membership') fee.choose();
}
