// Pure integer-cents AUD monetary primitives for Expenses Management (#68).
// Never uses floating-point multiplication/division for currency parsing or formatting.

const CURRENCY = 'AUD';
// $1,000,000,000.00 in AUD cents — safe ceiling far below Number.MAX_SAFE_INTEGER.
const MAX_AUD_CENTS = 100_000_000_000;

function moneyError(message, code = 'invalid-money') {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
}

function assertCurrency(currency, field = 'currency') {
  if (currency !== CURRENCY) {
    throw moneyError(`${field} must be "${CURRENCY}".`, 'invalid-currency');
  }
  return CURRENCY;
}

function assertAudCents(
  value,
  { field = 'amountCents', allowZero = true, allowNegative = false } = {}
) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw moneyError(`${field} must be a safe integer in AUD cents.`, 'invalid-cents-integer');
  }
  if (!allowNegative && value < 0) {
    throw moneyError(`${field} cannot be negative.`, 'negative-cents-disallowed');
  }
  if (!allowZero && value === 0) {
    throw moneyError(`${field} must be non-zero.`, 'zero-cents-disallowed');
  }
  if (Math.abs(value) > MAX_AUD_CENTS) {
    throw moneyError(`${field} exceeds the maximum supported AUD amount.`, 'cents-out-of-bounds');
  }
  // Normalize -0 to 0.
  return value === 0 ? 0 : value;
}

function parseAudToCents(
  input,
  { field = 'amount', allowZero = true, allowNegative = false } = {}
) {
  if (typeof input !== 'string') {
    throw moneyError(
      `${field} must be formatted as an AUD decimal string (e.g. "12.50") to avoid float rounding.`,
      'non-string-aud-input'
    );
  }
  const trimmed = input.trim();
  if (!trimmed) {
    throw moneyError(`${field} is required.`, 'empty-aud-input');
  }

  const match = /^([+-])?\s*\$?\s*([0-9][0-9,]*)(?:\.([0-9]{1,2}))?$/.exec(trimmed);
  if (!match) {
    throw moneyError(
      `${field} must be a valid AUD amount with at most 2 decimal places.`,
      'malformed-aud-input'
    );
  }

  const signChar = match[1] || '+';
  const rawDollars = match[2];
  const rawCents = (match[3] || '').padEnd(2, '0');

  // If commas are used, enforce standard 3-digit grouping so malformed inputs like "1,2.00" fail.
  if (rawDollars.includes(',') && !/^[0-9]{1,3}(?:,[0-9]{3})+$/.test(rawDollars)) {
    throw moneyError(`${field} has invalid thousands-separator grouping.`, 'malformed-aud-input');
  }

  const cleanDollars = rawDollars.replace(/,/g, '');
  if (cleanDollars.length > 10) {
    throw moneyError(`${field} exceeds the maximum supported AUD amount.`, 'cents-out-of-bounds');
  }

  const magnitude = Number(cleanDollars) * 100 + Number(rawCents);
  const signed = signChar === '-' ? -magnitude : magnitude;
  return assertAudCents(signed, { field, allowZero, allowNegative });
}

function formatAudCents(cents, { symbol = true } = {}) {
  const valid = assertAudCents(cents, {
    field: 'amountCents',
    allowZero: true,
    allowNegative: true
  });
  const negative = valid < 0;
  const abs = Math.abs(valid);
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(abs % 100).padStart(2, '0');
  const prefix = `${negative ? '-' : ''}${symbol ? '$' : ''}`;
  return `${prefix}${whole}.${frac}`;
}

function sumAudCents(items, selector = (item) => item, field = 'amountCents') {
  if (!Array.isArray(items)) {
    throw moneyError(`${field} collection must be an array.`, 'invalid-cents-array');
  }
  let total = 0;
  for (let i = 0; i < items.length; i += 1) {
    const val = assertAudCents(selector(items[i]), {
      field: `${field}[${i}]`,
      allowZero: true,
      allowNegative: true
    });
    const next = total + val;
    if (!Number.isSafeInteger(next) || Math.abs(next) > MAX_AUD_CENTS) {
      throw moneyError(`${field} sum exceeds safe AUD bounds.`, 'cents-out-of-bounds');
    }
    total = next;
  }
  return total === 0 ? 0 : total;
}

function assertBalancedCents(expectedTotalCents, parts, { label = 'line items', selector } = {}) {
  const expected = assertAudCents(expectedTotalCents, {
    field: 'expectedTotalCents',
    allowZero: true,
    allowNegative: true
  });
  const actual = sumAudCents(parts, selector || ((x) => x), label);
  if (actual !== expected) {
    throw moneyError(
      `Unbalanced ${label}: expected ${formatAudCents(expected)} (${expected}c), got ${formatAudCents(actual)} (${actual}c).`,
      'unbalanced-cents'
    );
  }
  return expected;
}

module.exports = {
  CURRENCY,
  MAX_AUD_CENTS,
  assertCurrency,
  assertAudCents,
  parseAudToCents,
  formatAudCents,
  sumAudCents,
  assertBalancedCents
};
