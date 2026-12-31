import React, { useState } from 'react';
const WORDS = { yes: 'Yes', no: 'No', late: 'Late only', 'day-before': 'Day before only' },
  COLUMNS = [
    ['email', 'Email', 'Email'],
    ['text', 'SMS, if they have an email', 'SMS to someone with an email'],
    ['noEmail', 'SMS, if they have no email', 'SMS to someone with no email']
  ];
/** What the choices mean, said once above the tables. */
export function MatrixGuide() {
  return (
    <details className="matrix-guide">
      <summary>What the email and SMS choices mean</summary>
      <ul>
        <li>
          <strong>Late only:</strong> sent only when the event starts within 24 hours, because an
          email may not be seen in time.
        </li>
        <li>
          <strong>Day before only:</strong> sent on the day before, not two days before.
        </li>
        <li>Every SMS is one credit: 160 plain characters. A longer one is never sent.</li>
        <li>
          No SMS is sent from 9 pm to 8 am, unless the event starts within 24 hours. An SMS and its
          email then wait for the morning together.
        </li>
        <li>
          If nothing could be sent, the coordinator or Lead sees “please call” beside that person.
        </li>
      </ul>
    </details>
  );
}
/** Who gets an email and who gets an SMS, for one module's messages (#490). */
export default function MessageMatrix({ table, request, onSaved }) {
  const saved = Object.fromEntries(table.messages.map((row) => [row.id, row.value])),
    [values, setValues] = useState(saved),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    dirty = JSON.stringify(values) !== JSON.stringify(saved),
    agreed = Object.fromEntries(table.messages.map((row) => [row.id, row.defaults])),
    isAgreed = JSON.stringify(values) === JSON.stringify(agreed),
    // With no SMS there is then no message at all, so it is worth saying.
    silent = table.messages.filter((row) => values[row.id].email === 'no').map((row) => row.name);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSaved(await request({ matrix: table.id, revision: table.revision, values }));
    } catch (problem) {
      setError(problem.message || 'Please try again.');
      setBusy(false);
    }
  }
  return (
    <form className="message-matrix" onSubmit={save}>
      <p className={table.smsOn ? 'matrix-sms is-on' : 'matrix-sms'}>
        {table.smsOn
          ? `SMS is on for ${table.name}.`
          : `SMS is off for ${table.name}, so only the Email column is in use. The Super Admin can turn it on in the SMS section below.`}
      </p>
      <table>
        <caption className="sr-only">{table.name}: who gets an email and who gets an SMS</caption>
        <thead>
          <tr>
            <th scope="col">Message</th>
            {COLUMNS.map(([key, label]) => (
              <th scope="col" key={key}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.messages.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                {row.name}
                {row.note && <small>{row.note}</small>}
              </th>
              {COLUMNS.map(([key, label, spoken]) => (
                <td key={key} data-label={label}>
                  {!row.choices[key].length ? (
                    <span className="notification-state">Not needed</span>
                  ) : table.canManage ? (
                    <select
                      aria-label={`${row.name}: ${spoken}`}
                      className={values[row.id][key] === 'no' ? 'is-no' : ''}
                      value={values[row.id][key]}
                      disabled={busy}
                      onChange={(e) =>
                        setValues({
                          ...values,
                          [row.id]: { ...values[row.id], [key]: e.target.value }
                        })
                      }
                    >
                      {row.choices[key].map((choice) => (
                        <option key={choice} value={choice}>
                          {WORDS[choice]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    WORDS[values[row.id][key]]
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!table.canManage && (
        <p className="notification-state">Only the Super Admin can change these.</p>
      )}
      {silent.length > 0 && !table.smsOn && (
        <p role="alert">While SMS is off, nobody is told about: {silent.join('; ')}.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {table.canManage && (dirty || !isAgreed) && (
        <div className="notification-actions">
          {dirty && (
            <>
              <button className="lb lb-default" disabled={busy}>
                {busy ? 'Saving…' : 'Save changes'}
              </button>
              <button
                type="button"
                className="lb lb-outline"
                disabled={busy}
                onClick={() => setValues(saved)}
              >
                Cancel
              </button>
            </>
          )}
          {!isAgreed && (
            <button
              type="button"
              className="lb lb-outline"
              disabled={busy}
              onClick={() => setValues(agreed)}
            >
              Use the original choices
            </button>
          )}
        </div>
      )}
    </form>
  );
}
