import React, { useEffect, useState } from 'react';
// Membership reports (#265). The server decides what each officer may see; this screen shows the
// columns it sends. Downloads need Export access and a reason, and are logged.
const money = (v) =>
  v == null
    ? ''
    : new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(v / 100);
const REPORTS = [
  ['arrears', 'Renewal arrears'],
  ['applications', 'Application progress'],
  ['new-members', 'New members'],
  ['receipts', 'Receipt register', 'finance'],
  ['ec-summary', 'EC summary']
];
const FORMATS = { xlsx: 'Excel', csv: 'CSV', pdf: 'PDF' };
export function saveFile(data) {
  const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0)),
    url = URL.createObjectURL(new Blob([bytes], { type: data.mimeType })),
    a = document.createElement('a');
  a.href = url;
  a.download = data.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Download({ request, query, formats }) {
  const [format, setFormat] = useState(formats[0]),
    [purpose, setPurpose] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  useEffect(() => {
    if (!formats.includes(format)) setFormat(formats[0]);
  }, [formats, format]);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const data = await request('/reports/download', { ...query, format, purpose, confirmed });
      saveFile(data);
      setMessage('Downloaded. Keep the file secure: it contains personal information.');
      setConfirmed(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} aria-label="Download this report">
      <fieldset disabled={busy}>
        <legend>Download this report</legend>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <label>
          Format
          <select value={format} onChange={(e) => setFormat(e.target.value)}>
            {formats.map((f) => (
              <option key={f} value={f}>
                {FORMATS[f]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Reason for downloading
          <input
            required
            maxLength={300}
            value={purpose}
            onChange={(e) => {
              setPurpose(e.target.value);
              setConfirmed(false);
            }}
          />
        </label>
        <label>
          <span>
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            I need this file for the reason above. The download is logged.
          </span>
        </label>
        <button disabled={!confirmed || !purpose.trim()}>
          {busy ? 'Preparing file…' : 'Download ' + FORMATS[format]}
        </button>
      </fieldset>
    </form>
  );
}
/** One report as the server sent it: summary, table, and the download form for exporters. */
export function ReportResult({ data, request, exporter }) {
  return (
    <>
      <h3>{data.title}</h3>
      <p>
        {data.year
          ? `1 July ${data.year.startYear} to 30 June ${data.year.startYear + 1}${data.year.finished ? '' : ' (year not finished)'}`
          : data.from
            ? `From ${data.from} to ${data.to}`
            : `As of ${data.today}`}
      </p>
      <dl>
        {data.summary.map((s) => (
          <React.Fragment key={s.label}>
            <dt>{s.label}</dt>
            <dd>{s.kind === 'money' ? money(s.value) : String(s.value)}</dd>
          </React.Fragment>
        ))}
      </dl>
      {data.rows.length ? (
        <div className="membership-table membership-report">
          <table>
            <thead>
              <tr>
                {data.columns.map((c) => (
                  <th key={c.key} scope="col">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={i}>
                  {data.columns.map((c) => (
                    <td key={c.key}>{c.kind === 'money' ? money(r[c.key]) : (r[c.key] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>Nothing to show.</p>
      )}
      {exporter && (
        <Download
          key={data.report}
          request={request}
          query={
            data.report === 'arrears'
              ? { report: data.report, standing: data.standing }
              : data.year
                ? { report: data.report, year: String(data.year.startYear) }
                : { report: data.report, from: data.from, to: data.to }
          }
          formats={data.formats}
        />
      )}
    </>
  );
}
export default function MembershipReportLists({ request, finance, exporter }) {
  const reports = REPORTS.filter(([, , need]) => need !== 'finance' || finance),
    [report, setReport] = useState('arrears'),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [year, setYear] = useState(''),
    [standing, setStanding] = useState(''),
    [query, setQuery] = useState({ report: 'arrears' }),
    [data, setData] = useState(null),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setData(null);
    setError('');
    request('/reports/view', query, controller.signal)
      .then((v) => {
        if (!live) return;
        setData(v);
        // The answer fills in the dates the server used, including its defaults.
        if (v.from) {
          setFrom(v.from);
          setTo(v.to);
        }
        if (v.year) setYear(String(v.year.startYear));
      })
      .catch((e) => {
        if (live && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [query, request]);
  function choose(next) {
    setReport(next);
    setFrom('');
    setTo('');
    setYear('');
    setStanding('');
    setQuery({ report: next });
  }
  function show(e) {
    e.preventDefault();
    setQuery(
      report === 'arrears'
        ? { report, standing }
        : report === 'ec-summary'
          ? { report, year }
          : { report, from, to }
    );
  }
  const thisYear = (() => {
    const d = new Date(),
      y = d.getFullYear();
    return d.getMonth() >= 6 ? y : y - 1;
  })();
  return (
    <section aria-labelledby="report-lists-title">
      <h2 id="report-lists-title">Reports</h2>
      <form onSubmit={show}>
        <label>
          Report
          <select value={report} onChange={(e) => choose(e.target.value)}>
            {reports.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {report === 'arrears' && (
          <label>
            Standing
            <select value={standing} onChange={(e) => setStanding(e.target.value)}>
              <option value="">Active and Suspended</option>
              <option value="active">Active only</option>
              <option value="suspended">Suspended only</option>
            </select>
          </label>
        )}
        {report === 'ec-summary' && (
          <label>
            Membership year
            <select value={year} onChange={(e) => setYear(e.target.value)}>
              {Array.from({ length: 10 }, (_, i) => thisYear - i).map((y) => (
                <option key={y} value={y}>
                  1 July {y} to 30 June {y + 1}
                  {y === thisYear ? ' (not finished)' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {!['arrears', 'ec-summary'].includes(report) && (
          <>
            <label>
              From
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </>
        )}
        <button>Show report</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading report…</p>}
      {data && <ReportResult data={data} request={request} exporter={exporter} />}
    </section>
  );
}
