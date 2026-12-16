import schema from '../functions/membership-correction-schema.json';
export async function buildProfileCorrectionTemplate() {
  const { default: ExcelJS } = await import('exceljs'),
    book = new ExcelJS.Workbook(),
    instructions = book.addWorksheet('Instructions'),
    sheet = book.addWorksheet(schema.sheetName);
  instructions.addRows([
    ['Schema', schema.version],
    [
      'Purpose',
      'Reviewed changes to existing community profiles only. No person creation, renumbering, membership, finance or account credential changes.'
    ],
    [
      'Rows',
      'One field per row, up to 500 rows. Use one correctionReference for each person and repeat the same personId, expectedRevision, reason and sourceReference on all of their rows.'
    ],
    [
      'Identifiers',
      'Use the existing canonical person ID and current profile revision from Community Database. Every cell must be text; preserve leading zeros.'
    ],
    [
      'Actions',
      'set requires a value; clear requires a blank value cell. Required firstName and lastName cannot be cleared. Blank cells never imply removal.'
    ],
    ['Fields', schema.fields.join(', ')],
    [
      'Contacts',
      'Verified or account-linked email/mobile changes require secure identifier review. alternatePhone is a contact field, not a login credential.'
    ],
    [
      'Evidence',
      'Record an independent correction reason and source reference for every group. Do not upload passwords or identity document numbers.'
    ],
    [
      'Review',
      'Stage the file, select up to 20 people, inspect actual before/after differences and confirm the displayed batch. Live identity checks may add holds.'
    ],
    [
      'Retention',
      'Uploaded files and staged rows expire after seven days. Committed profile history remains as necessary audit.'
    ]
  ]);
  sheet.addRow(schema.headers);
  for (const ws of [instructions, sheet]) {
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        cell.numFmt = '@';
      })
    );
  }
  instructions.columns = [{ width: 20 }, { width: 115 }];
  sheet.columns = schema.headers.map((h) => ({
    width: ['reason', 'sourceReference', 'value'].includes(h) ? 55 : 26
  }));
  for (const col of sheet.columns) col.numFmt = '@';
  sheet.autoFilter = 'A1:H1';
  return {
    bytes: await book.xlsx.writeBuffer(),
    filename: 'MWA-membership-profile-corrections-v1.xlsx'
  };
}
export async function downloadProfileCorrectionTemplate() {
  const value = await buildProfileCorrectionTemplate(),
    url = URL.createObjectURL(
      new Blob([value.bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      })
    ),
    link = document.createElement('a');
  link.href = url;
  link.download = value.filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
