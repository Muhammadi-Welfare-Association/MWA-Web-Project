import React from 'react';
export const METHODS = { cash: 'Cash', eftpos: 'EFTPOS', 'bank-transfer': 'Bank transfer' };
export const PaymentMethodOptions = () =>
  Object.entries(METHODS).map(([id, label]) => (
    <option key={id} value={id}>
      {label}
    </option>
  ));
export const BankTransferHelp = () => (
  <p>
    For a bank transfer, check that the money is on the MWA bank statement, then enter the reference
    shown there. If that reference was already used for another transfer, add the transfer date to
    it. Do not enter account numbers.
  </p>
);
