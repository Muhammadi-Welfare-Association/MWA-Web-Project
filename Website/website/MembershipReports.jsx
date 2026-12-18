import React, { useEffect, useState } from 'react';
import MembershipDriveReport from './MembershipDriveReport.jsx';
// Membership and money totals are on the Dashboard (#294); recruitment results stay here.
export default function MembershipReports({ request }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError('');
    request('/reports?scope=drive', null, controller.signal)
      .then((v) => {
        if (!controller.signal.aborted) setData(v);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [request, revision]);
  return (
    <section>
      <h2>Recruitment results</h2>
      <button type="button" onClick={() => setRevision((v) => v + 1)}>
        Refresh report
      </button>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading report…</p>}
      {data && <MembershipDriveReport data={data} />}
    </section>
  );
}
