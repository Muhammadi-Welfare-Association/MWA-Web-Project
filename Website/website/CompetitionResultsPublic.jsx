import React, { useEffect, useState } from 'react';
export default function CompetitionResultsPublic({ competitionId }) {
  const [result, setResult] = useState(null),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    fetch('/api/competitions/results/public?id=' + encodeURIComponent(competitionId), {
      cache: 'no-store'
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw Error(data.error || 'Results are unavailable.');
        return data;
      })
      .then((data) => {
        if (active) setResult(data);
      })
      .catch((problem) => {
        if (active) setError(problem.message);
      });
    return () => {
      active = false;
    };
  }, [competitionId]);
  const groups = result
    ? [...new Set(result.rows.map((row) => row.categoryName || 'Overall'))]
    : [];
  return (
    <section className="competition-public-results">
      <h2>Results</h2>
      {error && <p role="alert">{error}</p>}
      {!result && !error && <p role="status">Loading approved results…</p>}
      {result?.noAward && <p>No award was made for this competition.</p>}
      {result &&
        !result.noAward &&
        groups.map((name) => (
          <section key={name}>
            <h3>{name}</h3>
            <ol>
              {result.rows
                .filter((row) => (row.categoryName || 'Overall') === name)
                .map((row) => (
                  <li key={row.entryId}>
                    <strong>{row.title}</strong> · rank {row.rank}
                    {(result.winnerEntryIds || [result.winnerEntryId]).includes(row.entryId)
                      ? ' · Winner'
                      : ''}
                  </li>
                ))}
            </ol>
          </section>
        ))}
    </section>
  );
}
