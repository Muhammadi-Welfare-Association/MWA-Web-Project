import test from 'node:test';
import assert from 'node:assert/strict';
import { entriesCsv } from './competition-csv.mjs';

test('entry CSV keeps contact fields and neutralises spreadsheet formulas in answers', () => {
  const csv = entriesCsv([
    {
      reference: 'MWA-1',
      contact: 'entrant@example.org',
      answers: { name: '  =HYPERLINK("https://bad.example")', quote: 'Hello, "MWA"' }
    }
  ]);
  assert.match(csv, /Verified contact/);
  assert.match(csv, /entrant@example.org/);
  assert.match(csv, /"' {2}=HYPERLINK\(""https:\/\/bad.example""\)"/);
  assert.match(csv, /"Hello, ""MWA"""/);
});
