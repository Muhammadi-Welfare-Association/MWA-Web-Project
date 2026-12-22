const cell = (value) => {
  const text = Array.isArray(value) ? value.join('; ') : String(value ?? '');
  // eslint-disable-next-line no-control-regex -- Neutralise spreadsheet formulas even after leading control bytes.
  const safe = /^[\s\u0000-\u001f]*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
};

export function entriesCsv(rows) {
  const fields = [...new Set(rows.flatMap((row) => Object.keys(row.answers || {})))].sort();
  const columns = [
    'Reference',
    'Submitted at',
    'Phase',
    'Category',
    'Review',
    'Attendance',
    'Withdrawal',
    'Contact method',
    'Verified contact',
    ...fields
  ];
  const values = rows.map((row) => [
    row.reference,
    row.createdAt,
    row.phase,
    row.categoryId,
    row.reviewStatus,
    row.attendanceStatus,
    row.withdrawalStatus,
    row.contactMethod,
    row.contact,
    ...fields.map((field) => row.answers?.[field])
  ]);
  return (
    '\uFEFF' + [columns, ...values].map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n'
  );
}
