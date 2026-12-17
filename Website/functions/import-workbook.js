'use strict';
const { createHash } = require('node:crypto'),
  yauzl = require('yauzl');
const M = require('./community-identity'),
  Schema = require('./membership-import-schema.json'),
  Corrections = require('./membership-correction-schema.json'),
  People = require('./import-people-model');
const MAX_FILE = 2 * 1024 * 1024,
  MAX_EXPANDED = 16 * 1024 * 1024;
const HEADERS = [
  'personId',
  'membershipNumber',
  'firstName',
  'lastName',
  'preferredName',
  'email',
  'mobile',
  'suburb',
  'migrationReference'
];
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function decode(input) {
  if (
    typeof input !== 'string' ||
    input.length > Math.ceil(MAX_FILE / 3) * 4 ||
    !input.length ||
    input.length % 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(input)
  )
    M.fail(400, 'Choose a valid XLSX workbook smaller than 2 MB.');
  const bytes = Buffer.from(input, 'base64');
  if (bytes.length > MAX_FILE || bytes.toString('base64') !== input)
    M.fail(400, 'Choose a valid XLSX workbook smaller than 2 MB.');
  return bytes;
}
function inspectZip(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => {
        if (error)
          return reject(
            Object.assign(Error('Choose an unencrypted XLSX workbook.'), { status: 400 })
          );
        let count = 0,
          total = 0,
          actual = 0,
          sheets = 0,
          done = false;
        const names = new Set();
        const fail = () => {
          if (done) return;
          done = true;
          zip.close();
          reject(
            Object.assign(
              Error('Workbook archive is invalid or exceeds the safe expansion limit.'),
              { status: 400 }
            )
          );
        };
        zip.on('error', fail);
        zip.on('end', () => {
          if (done) return;
          done = true;
          zip.close();
          if (!names.has('[Content_Types].xml') || !names.has('xl/workbook.xml'))
            return reject(
              Object.assign(Error('Choose a standard XLSX workbook.'), { status: 400 })
            );
          resolve();
        });
        zip.on('entry', (entry) => {
          count++;
          total += entry.uncompressedSize;
          if (
            count > 1000 ||
            total > MAX_EXPANDED ||
            entry.uncompressedSize > 8 * 1024 * 1024 ||
            entry.generalPurposeBitFlag & 1 ||
            ![0, 8].includes(entry.compressionMethod) ||
            names.has(entry.fileName) ||
            /vbaProject|externalLinks/i.test(entry.fileName)
          )
            return fail();
          names.add(entry.fileName);
          const worksheet = /^xl\/worksheets\/sheet[0-9]+\.xml$/.test(entry.fileName);
          if (worksheet && ++sheets > 2) return fail();
          zip.openReadStream(entry, (err, stream) => {
            if (err) return fail();
            const chunks = [],
              inspect = worksheet || /^xl\/(sharedStrings|styles)\.xml$/.test(entry.fileName);
            stream.on('error', fail);
            stream.on('data', (chunk) => {
              actual += chunk.length;
              if (inspect) chunks.push(chunk);
              if (actual > MAX_EXPANDED) {
                stream.destroy();
                fail();
              }
            });
            stream.on('end', () => {
              if (inspect) {
                const xml = Buffer.concat(chunks).toString('utf8');
                if (
                  (worksheet &&
                    ((xml.match(/<(?:[\w.-]+:)?row(?:\s|\/?>)/g) || []).length > 501 ||
                      (xml.match(/<(?:[\w.-]+:)?c(?:\s|\/?>)/g) || []).length > Schema.maxCells)) ||
                  (xml.match(/<(?:[\w.-]+:)?si(?:\s|\/?>)/g) || []).length > 10000 ||
                  (xml.match(/<(?:[\w.-]+:)?xf(?:\s|\/?>)/g) || []).length > 5000
                )
                  return fail();
              }
              if (!done) zip.readEntry();
            });
          });
        });
        zip.readEntry();
      }
    );
  });
}
async function parse(bytes, { purpose = 'membership' } = {}) {
  if (!['membership', 'profile-corrections'].includes(purpose))
    M.fail(400, 'Choose a supported workbook purpose.');
  const correcting = purpose === 'profile-corrections';
  await inspectZip(bytes);
  const ExcelJS = require('exceljs'),
    book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(bytes);
  } catch {
    M.fail(400, 'The XLSX workbook could not be read. Use the preview template.');
  }
  const instructions = book.getWorksheet('Instructions'),
    templateVersion = instructions?.getCell('B1').value;
  if (!correcting && templateVersion === People.VERSION) return people(book, bytes);
  const sheetName = correcting ? Corrections.sheetName : 'Membership Import';
  if (book.worksheets.some((sheet) => !['Instructions', sheetName].includes(sheet.name)))
    M.fail(400, 'Use only the Instructions and selected template worksheets.');
  const sheet = book.getWorksheet(sheetName);
  const headers = correcting
    ? templateVersion === Corrections.version
      ? Corrections.headers
      : null
    : templateVersion === Schema.version
      ? Schema.headers
      : templateVersion === 'membership-preview-v1'
        ? HEADERS
        : null;
  if (!sheet || !headers)
    M.fail(400, 'Use the versioned template matching the selected import/correction mode.');
  if (
    sheet.rowCount > 501 ||
    sheet.columnCount > headers.length ||
    headers.some((name, i) => sheet.getRow(1).getCell(i + 1).value !== name)
  )
    M.fail(400, 'Use the template columns and at most 500 data rows.');
  const rows = [];
  for (let i = 2; i <= sheet.rowCount; i++) {
    const row = {};
    for (let j = 0; j < headers.length; j++) {
      const value = sheet.getRow(i).getCell(j + 1).value;
      if (value != null && typeof value !== 'string')
        M.fail(
          400,
          `Worksheet row ${i}: every value must be text. Formulas, links, dates and numeric cells are not accepted; preserve identifiers as text.`
        );
      if (
        typeof value === 'string' &&
        value.length >
          (correcting ? Corrections.limits[headers[j]] || 254 : headers[j] === 'notes' ? 1200 : 254)
      )
        M.fail(400, `Worksheet row ${i}: a value exceeds the template field limit.`);
      row[headers[j]] = value || '';
    }
    if (Object.values(row).some(Boolean)) rows.push({ ...row, worksheetRow: i });
  }
  if (!rows.length) M.fail(400, 'Add at least one data row to the template.');
  return { rows, templateVersion, fileHash: digest(bytes) };
}
/** A cell from the old-records template (#260): text, a whole number, or a date in a date column. */
function cell(value, column, row) {
  if (value == null || value === '') return '';
  if (typeof value === 'object' && !(value instanceof Date)) {
    if (Array.isArray(value.richText)) value = value.richText.map((t) => t.text).join('');
    else if ('result' in value || 'formula' in value)
      M.fail(400, `Worksheet row ${row}: ${column} has a formula. Paste values only.`);
    else if (typeof value.text === 'string') value = value.text;
  }
  const dated = column === 'Joining date' || column === 'Last fee paid date';
  if (value instanceof Date) {
    if (!dated) M.fail(400, `Worksheet row ${row}: ${column} should not be a date.`);
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'number') {
    if (dated || !Number.isSafeInteger(value) || value < 0)
      M.fail(400, `Worksheet row ${row}: ${column} must be text or a date as DD/MM/YYYY.`);
    return String(value);
  }
  if (typeof value !== 'string') M.fail(400, `Worksheet row ${row}: ${column} could not be read.`);
  const text = value.trim(),
    au = dated && /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  return au ? `${au[3]}-${au[2].padStart(2, '0')}-${au[1].padStart(2, '0')}` : text;
}
function people(book, bytes) {
  if (book.worksheets.some((sheet) => !['Instructions', People.SHEET].includes(sheet.name)))
    M.fail(400, 'Use only the Instructions and Members worksheets of the template.');
  const sheet = book.getWorksheet(People.SHEET),
    columns = People.COLUMNS;
  if (
    !sheet ||
    sheet.rowCount > 501 ||
    columns.some(([, label], i) => sheet.getRow(1).getCell(i + 1).value !== label) ||
    sheet.getRow(1).getCell(columns.length + 1).value != null
  )
    M.fail(400, 'Use the template columns unchanged, with at most 500 rows.');
  const rows = [];
  for (let i = 2; i <= sheet.rowCount; i++) {
    const row = {};
    columns.forEach(([key, label], j) => {
      row[key] = cell(sheet.getRow(i).getCell(j + 1).value, label, i);
    });
    if (Object.values(row).some(Boolean)) rows.push({ ...row, worksheetRow: i });
  }
  if (!rows.length) M.fail(400, 'Add at least one data row to the template.');
  return { rows, templateVersion: People.VERSION, fileHash: digest(bytes) };
}
module.exports = { decode, parse, inspectZip, digest, HEADERS, MAX_FILE, MAX_EXPANDED };
