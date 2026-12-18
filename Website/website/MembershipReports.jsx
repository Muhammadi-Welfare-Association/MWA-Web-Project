import React, { useEffect, useState } from 'react';
import MembershipDriveReport from './MembershipDriveReport.jsx';
const money = (v) =>
  new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(v / 100);
export default function MembershipReports({ request, scopes }) {
  const [scope, setScope] = useState(scopes[0]),
    [data, setData] = useState(null),
    [error, setError] = useState(''),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setData(null);
    setError('');
    request('/reports?scope=' + encodeURIComponent(scope), null, controller.signal)
      .then((v) => {
        if (live) setData(v);
      })
      .catch((e) => {
        if (live && e.name !== 'AbortError') setError(e.message);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [scope, request, revision]);
  return (
    <section>
      <h2>Summary counts</h2>
      <label>
        Report scope
        <select value={scope} onChange={(e) => setScope(e.target.value)}>
          {scopes.map((s) => (
            <option key={s} value={s}>
              {s === 'drive'
                ? 'Recruitment'
                : s === 'finance'
                  ? 'Financial reconciliation'
                  : 'Membership and applications'}
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={() => setRevision((v) => v + 1)}>
        Refresh report
      </button>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading report…</p>}
      {data?.scope === 'drive' && <MembershipDriveReport data={data} />}
      {data && data.scope !== 'drive' && (
        <>
          <p>As of {data.asOf}</p>
          <p>{data.denominator}</p>
          <dl>
            {Object.entries(data)
              .filter(
                ([key, value]) =>
                  !['scope', 'asOf', 'denominator'].includes(key) && typeof value !== 'object'
              )
              .map(([key, value]) => (
                <React.Fragment key={key}>
                  <dt>{key.replace(/([A-Z])/g, ' $1')}</dt>
                  <dd>
                    {key.endsWith('Cents')
                      ? money(value)
                      : key === 'conversionRate'
                        ? (value * 100).toFixed(1) + '%'
                        : typeof value === 'boolean'
                          ? value
                            ? 'Yes'
                            : 'No'
                          : String(value)}
                  </dd>
                </React.Fragment>
              ))}
          </dl>
          {Object.entries(data)
            .filter(([, value]) => value && typeof value === 'object')
            .map(([key, counts]) => (
              <section key={key}>
                <h3>{key}</h3>
                <dl>
                  {Object.entries(counts).map(([name, count]) => (
                    <React.Fragment key={name}>
                      <dt>{name}</dt>
                      <dd>{count}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              </section>
            ))}
        </>
      )}
    </section>
  );
}
