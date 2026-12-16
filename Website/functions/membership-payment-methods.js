'use strict';
// Payments an officer verifies against existing evidence. Card payments online are verified with
// Stripe instead and are never entered by hand.
const LABELS = { cash: 'Cash', eftpos: 'EFTPOS', 'bank-transfer': 'Bank transfer' };
const manual = (method) => typeof method === 'string' && Object.hasOwn(LABELS, method);
module.exports = { manual, label: (method) => (manual(method) ? LABELS[method] : 'Other') };
