const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  Methods = require('./membership-payment-methods');
test('only cash, EFTPOS and bank transfer can be entered by an officer', () => {
  for (const m of ['cash', 'eftpos', 'bank-transfer']) assert.equal(Methods.manual(m), true);
  for (const m of ['stripe', 'cheque', 'constructor', ['cash'], null, undefined])
    assert.equal(Methods.manual(m), false);
  assert.equal(Methods.label('bank-transfer'), 'Bank transfer');
  assert.equal(Methods.label('constructor'), 'Other');
});
test('the screens offer exactly the methods the server accepts', () => {
  const source = fs.readFileSync(
      path.join(__dirname, '../website/MembershipPaymentMethods.jsx'),
      'utf8'
    ),
    list = /METHODS = \{([^}]*)\}/.exec(source)[1],
    found = [...list.matchAll(/'?([\w-]+)'?: '([^']+)'/g)].map((m) => [m[1], m[2]]);
  assert.equal(found.length, 3);
  for (const [id, label] of found) {
    assert.equal(Methods.manual(id), true);
    assert.equal(Methods.label(id), label);
  }
});
