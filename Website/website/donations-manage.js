// Fragment token is never sent in URL/referrer logs. Only the management API receives it.
const match = /^#donation-manage=([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(location.hash);
if (match) {
  const [, id, token] = match;
  history.replaceState(null, '', location.pathname + location.search + '#donate');
  const dialog = document.createElement('dialog');
  dialog.className = 'donation-result-dialog';
  dialog.setAttribute('aria-labelledby', 'recurring-manage-title');
  dialog.innerHTML =
    '<p class="eyebrow">MWA · Sandbox donations</p><h2 id="recurring-manage-title">Manage Recurring Donation</h2><p class="recurring-summary" role="status">Loading your recurring donation…</p><p>Cancellation stops future instalments. It does not refund or reverse payments already completed or in progress.</p><label class="recurring-cancel-confirm"><input type="checkbox"> I want to cancel my recurring donation.</label><div class="donation-result-actions"><button class="btn" type="button" id="recurring-cancel" disabled>Confirm cancellation</button><button class="btn alt" type="button" id="recurring-close">Close</button></div>';
  document.body.append(dialog);
  dialog.showModal();
  const summary = dialog.querySelector('.recurring-summary'),
    button = dialog.querySelector('#recurring-cancel'),
    check = dialog.querySelector('input');
  let available = false;
  check.onchange = () => (button.disabled = !available || !check.checked);
  dialog.querySelector('#recurring-close').onclick = () => dialog.close();
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  fetch('/api/donations/manage?id=' + encodeURIComponent(id), { headers })
    .then(async (r) => {
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      available = d.canCancel;
      button.disabled = !available || !check.checked;
      summary.textContent = d.recurring
        ? `${d.fund}: ${(d.recurring.amount / 100).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' })} ${d.recurring.frequency}. Status: ${d.status?.replaceAll('_', ' ') || 'pending'}.`
        : 'No recurring donation was selected.';
      if (!available) {
        check.disabled = true;
        button.hidden = true;
      }
    })
    .catch((e) => {
      summary.textContent = e.message;
      check.disabled = true;
    });
  button.onclick = async () => {
    if (!available || !check.checked) return;
    button.disabled = true;
    check.disabled = true;
    try {
      const r = await fetch('/api/donations/cancel', {
        method: 'POST',
        headers,
        body: JSON.stringify({ id, confirm: true })
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      available = false;
      summary.textContent =
        'Your recurring donation has been cancelled. A confirmation email will follow.';
      button.hidden = true;
    } catch (e) {
      summary.textContent = e.message;
      check.disabled = false;
      button.disabled = false;
    }
  };
}
