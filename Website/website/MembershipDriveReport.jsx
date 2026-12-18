import React from 'react';
import { stageLabel } from './MembershipDrive.jsx';

// Recruitment results (#284): counts only, as at the time shown.
const SOURCES = {
  officer: 'Recorded by an officer',
  'education-enquiry': 'Tutoring or Saturday School enquiry',
  enquiry: 'Contact form enquiry',
  'niaz-eoi': 'Niaz application',
  'niaz-sponsor': 'Niaz sponsor',
  'registration-response': 'Registration form',
  'event-contact': 'Booking form',
  donation: 'Donate form',
  'my-mwa-sign-up': 'My MWA sign-up'
};
const of = (n, rate) => (rate === null ? String(n) : `${n} (${(rate * 100).toFixed(1)}%)`);
export default function MembershipDriveReport({ data }) {
  const sources = Object.entries(data.consentSources);
  return (
    <>
      <p>
        As of{' '}
        {new Date(data.asOf).toLocaleString('en-AU', {
          timeZone: 'Australia/Sydney',
          dateStyle: 'medium',
          timeStyle: 'short'
        })}
      </p>
      <h3>Campaigns</h3>
      {data.campaigns.length ? (
        <div className="membership-table membership-report" tabIndex={0}>
          <table>
            <caption>
              Percentages are of invitations sent. An application is credited to the latest email
              the person received in the 180 days before applying.
            </caption>
            <thead>
              <tr>
                {[
                  'Campaign',
                  'Sent',
                  'Failed',
                  'Unconfirmed',
                  'Left out at sending',
                  'Waiting',
                  'Reminders',
                  'Unsubscribed',
                  'Applied',
                  'Admitted'
                ].map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.campaigns.map((c) => (
                <tr key={c.id}>
                  <th scope="row">{c.name}</th>
                  <td>{c.sent}</td>
                  <td>{c.failed}</td>
                  <td>{c.uncertain}</td>
                  <td>{c.skipped}</td>
                  <td>{c.waiting}</td>
                  <td>{c.reminders}</td>
                  <td>{of(c.unsubscribed, c.unsubscribeRate)}</td>
                  <td>{of(c.applied, c.appliedRate)}</td>
                  <td>{of(c.admitted, c.admittedRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No campaign has been sent.</p>
      )}
      <p>
        Not from a campaign: {data.notFromCampaign.applied} applied, {data.notFromCampaign.admitted}{' '}
        admitted.
      </p>
      <h3>People at each stage</h3>
      <dl>
        {Object.entries(data.stages).map(([id, n]) => (
          <React.Fragment key={id}>
            <dt>{stageLabel(id)}</dt>
            <dd>{n}</dd>
          </React.Fragment>
        ))}
        <dt>Needs review (not counted in a stage)</dt>
        <dd>{data.reviewRequired}</dd>
      </dl>
      <h3>Consent</h3>
      <p>
        {data.consentedProspects} non-members have agreed to be contacted.{' '}
        {of(data.converted, data.conversionRate)} later joined. {data.contactAllowedCount} can be
        contacted now.
      </p>
      {sources.length > 0 && (
        <div className="membership-table membership-report" tabIndex={0}>
          <table>
            <caption>Where consent came from</caption>
            <thead>
              <tr>
                <th scope="col">Form</th>
                <th scope="col">Agreed</th>
                <th scope="col">Later joined</th>
              </tr>
            </thead>
            <tbody>
              {sources.map(([id, v]) => (
                <tr key={id}>
                  <th scope="row">{SOURCES[id] || id}</th>
                  <td>{v.consented}</td>
                  <td>{v.joined}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
