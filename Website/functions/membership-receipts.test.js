const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('./membership-receipts'),
  C = require('./enquiries-core');
const receipt = {
    number: 'MWA-M-2027-000123',
    paidOn: '2027-05-14',
    period: { startDate: '2027-07-01', endDate: '2028-06-30' },
    amountCents: 14500,
    kind: 'renewal',
    items: [
      { label: 'Annual membership fee', cents: 14000 },
      { label: 'Late fee', cents: 500 }
    ],
    fullyPaid: true,
    payer: { name: 'Zahra Khan', email: 'zahra@example.invalid' },
    cardLast4: '4242',
    test: false
  },
  person = {
    profile: {
      firstName: 'Ali',
      lastName: 'Hussain',
      email: 'ali@example.invalid',
      mobile: '0491570006'
    }
  },
  member = { membershipNumber: 'MWA-0042', status: 'suspended' },
  text = (copy, r = receipt) => R.renderText(R.details(r, person, member, ['stripe'], copy));
test('each copy identifies the payment without revealing the other person', () => {
  const mine = text('member'),
    payer = text('payer');
  assert.match(mine, /Member: Ali Hussain/);
  assert.match(mine, /Paid by: Zahra K\./);
  assert.match(mine, /Late fee: \$5\.00/);
  assert.match(mine, /Payment method: Card\n/);
  assert.doesNotMatch(mine, /Khan|4242|zahra@/);
  assert.match(payer, /Paid for: Ali H\./);
  assert.match(payer, /Paid by: Zahra Khan/);
  assert.match(payer, /Card ending 4242/);
  assert.match(payer, /Amount paid: \$145\.00 \(Membership fee\)/);
  assert.doesNotMatch(payer, /Hussain|[Ll]ate fee|ali@|0491570006|suspended/);
  for (const copy of [mine, payer]) {
    assert.match(copy, /MWA-M-2027-000123/);
    assert.match(copy, /Membership number: ending 042/);
    assert.match(copy, /1 July 2027 to 30 June 2028/);
    assert.doesNotMatch(copy, /MWA-0042|tax|deductible/i);
  }
  const own = text('own');
  assert.match(own, /Member: Ali Hussain/);
  assert.match(own, /Paid by: Zahra Khan/);
});
test('short membership numbers are never shown whole, and typed names cannot carry links or markup', () => {
  assert.equal(R.numberEnding('042'), 'ending 42');
  assert.equal(R.numberEnding('7'), '');
  assert.equal(R.maskedPayer('Zahra'), 'Zahra');
  assert.equal(
    /[/.:<>]{2}|http:|<b>/.test(R.maskedPayer('http://evil.example <b>Click</b>')),
    false
  );
  const html = R.renderHtml(
    R.details(
      { ...receipt, payer: { name: '<script>x</script>', email: 'a@b.co' }, test: true },
      person,
      member,
      ['stripe'],
      'payer'
    )
  );
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /TEST RECEIPT/);
});
test('a branded email carries text, HTML and the logo; a plain one is unchanged', () => {
  const build = (extra) =>
    Buffer.from(
      C.rawEmail({
        to: 'a@example.com',
        subject: 'Receipt',
        body: 'Plain words',
        messageId: C.rfcId('x'),
        ...extra
      }),
      'base64url'
    ).toString();
  const rich = build({ html: '<p>Rich</p>' });
  for (const part of ['multipart/related', 'multipart/alternative', 'Content-ID: <mwa-logo>'])
    assert.ok(rich.includes(part), part);
  assert.ok(rich.includes(Buffer.from('Plain words').toString('base64')));
  assert.ok(rich.includes(Buffer.from('<p>Rich</p>').toString('base64')));
  assert.doesNotMatch(build({}), /multipart/);
});

test('joining and return receipts say what was paid, and a return is not shown as approved', () => {
  const joining = text('own', {
    ...receipt,
    kind: 'joining',
    payer: null,
    items: [{ label: 'Annual membership fee', cents: 14500 }]
  });
  assert.match(joining, /Amount paid: \$145\.00 \(Annual membership fee\)/);
  const back = text('own', {
    ...receipt,
    kind: 'return',
    payer: null,
    items: [
      { label: 'Earlier membership fees', cents: 500 },
      { label: 'Annual membership fee', cents: 14000 }
    ]
  });
  assert.match(back, /Earlier membership fees: \$5\.00/);
  assert.match(back, /will now review your return/);
});
test('calls fall in the agreed times and are asked for again only when needed', () => {
  const F = require('./membership-fee-follow-up'),
    at = (date) => Date.parse(date + 'T02:00:00Z'),
    state = (date, ...calls) => F.callState(2027, calls, at(date)),
    c = (calledOn, result) => ({ calledOn, result });
  assert.equal(state('2027-06-30'), 'before-due');
  assert.equal(state('2027-07-31'), 'grace');
  assert.equal(state('2027-08-15'), 'none');
  assert.equal(state('2027-09-30'), 'final');
  assert.equal(state('2027-10-01'), 'none');
  assert.equal(state('2027-07-10', c('2027-07-09', 'no-answer')), 'grace');
  assert.equal(state('2027-07-10', c('2027-07-09', 'spoke')), 'done');
  assert.equal(state('2027-09-02', c('2027-07-09', 'will-pay')), 'final');
  assert.equal(state('2027-09-02', c('2027-07-09', 'do-not-call')), 'do-not-call');
  assert.equal(state('2027-09-02', c('2027-07-09', 'wrong-number')), 'wrong-number');
});
