import test from 'node:test';
import assert from 'node:assert/strict';
import { collectExport, totals, allocation } from './donation-export-model.mjs';
import { excelReport } from './donation-exports.mjs';
const row = {
  id: 'a',
  reference: 'MWA-A',
  createdAt: 1793581200000,
  name: '=HYPERLINK("x")',
  email: 'donor@example.invalid',
  mobile: '+61412345678',
  fund: 'Fitra',
  fitra: { category: 'Non-Syed' },
  amount: 10000,
  status: 'paid',
  notes: 'Donation note',
  recurring: { amount: 2000, frequency: 'monthly', firstDate: '2026-12-01' },
  recurringStatus: 'scheduled'
};
test('exports all matching pages with the same filters and cutoff', async () => {
  const urls = [];
  const rows = await collectExport(
    async (url) => {
      urls.push(new URL(url, 'https://example.com'));
      return urls.length === 1
        ? { items: [row], next: 'cursor' }
        : { items: [{ ...row, id: 'b' }], next: null };
    },
    { search: 'donor@example.invalid', fund: 'Fitra' },
    { asOf: 123 }
  );
  assert.equal(rows.length, 2);
  assert.equal(urls[0].searchParams.get('after'), '');
  assert.equal(urls[1].searchParams.get('after'), 'cursor');
  for (const u of urls) {
    assert.equal(u.searchParams.get('search'), 'donor@example.invalid');
    assert.equal(u.searchParams.get('fund'), 'Fitra');
    assert.equal(u.searchParams.get('asOf'), '123');
  }
});
test('cancelled/failed or looping pagination cannot yield a partial export', async () => {
  await assert.rejects(
    () =>
      collectExport(() => {
        throw Error('network');
      }, {}),
    /network/
  );
  await assert.rejects(
    () => collectExport(() => ({ items: [], next: 'repeat' }), {}),
    /Pagination/
  );
  await assert.rejects(
    () => collectExport(() => ({ items: [], next: null }), {}, { cancelled: () => true }),
    /cancelled/
  );
});
test('totals exclude recurring amounts and unpaid one-offs', () => {
  const t = totals([row, { ...row, id: 'b', amount: 5000, status: 'awaiting_payment' }]);
  assert.equal(t.paid, 10000);
  assert.equal(t.unpaid, 5000);
  assert.equal(t.recurringCount, 2);
  assert.equal(allocation(row), 'Fitra: Non-Syed');
});
test('Excel preserves literal text, numeric amounts, filters and summary totals', async () => {
  const blob = await excelReport(
    [row, { ...row, id: 'b', amount: 5000, status: 'awaiting_payment' }],
    { fund: 'Fitra' },
    1793581200000
  );
  const ExcelJS = (await import('exceljs')).default,
    wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await blob.arrayBuffer());
  const s = wb.getWorksheet('Donation records');
  assert.equal(s.getCell('D2').value, row.name);
  assert.equal(s.getCell('D2').type, 3);
  assert.equal(s.getCell('F2').value, row.mobile);
  assert.equal(s.getCell('I2').value, 100);
  assert.equal(s.getCell('K2').value, 20);
  assert.equal(s.getCell('O2').value, 'Donation note');
  assert.equal(s.views[0].state, 'frozen');
  assert.equal(wb.getWorksheet('Report summary').getCell('B6').value.result, 100);
  assert.equal(wb.getWorksheet('Report summary').getCell('B7').value.result, 50);
});
