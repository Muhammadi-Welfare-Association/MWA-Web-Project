const ExcelJS = require('exceljs'),
  Schema = require('./membership-correction-schema.json');
const row = (overrides = {}) => ({
  correctionReference: '0007',
  personId: 'person',
  expectedRevision: '1',
  field: 'preferredName',
  action: 'set',
  value: 'Known',
  reason: 'Independent source review',
  sourceReference: 'source-register',
  worksheetRow: 2,
  ...overrides
});
async function workbook(rows, mutate) {
  const book = new ExcelJS.Workbook(),
    instructions = book.addWorksheet('Instructions'),
    sheet = book.addWorksheet(Schema.sheetName);
  instructions.addRow(['Schema', Schema.version]);
  sheet.addRow(Schema.headers);
  for (const r of rows) sheet.getRow(r.worksheetRow).values = Schema.headers.map((h) => r[h]);
  if (mutate) mutate(book, sheet);
  return Buffer.from(await book.xlsx.writeBuffer());
}
module.exports = { row, workbook };
