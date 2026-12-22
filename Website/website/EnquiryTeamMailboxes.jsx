import React, { useState } from 'react';
import { Mail } from 'lucide-react';

// Team mailboxes that receive enquiry alerts by topic (#378). Until a mailbox is connected
// directly, a team member's emailed reply is recorded through the service mailbox copy.
// Setup steps for one team mailbox: same Secret Manager design as the service mailbox.
export function TeamMailboxSteps({ mailbox }) {
  return (
    <ol className="eq-team-steps" id={'eq-team-steps-' + mailbox.key}>
      <li>
        Sign in to Google as <strong>{mailbox.address}</strong> and create an offline key for the
        MWA mail app with read-only Gmail access only (this mailbox never sends from the website).
        Follow the runbook in <code>Website/ENQUIRIES.md</code>.
      </li>
      <li>
        Save the key in Secret Manager as <code>{mailbox.secretName}</code> with{' '}
        <code>firebase functions:secrets:set {mailbox.secretName}</code>. Never paste it into chat
        or email.
      </li>
      <li>
        Ask for reading to be switched on for this mailbox. That small change and its deployment
        need your approval; until then replies are saved through the copy.
      </li>
    </ol>
  );
}

export default function EnquiryTeamMailboxes({ mailboxes = [], owner = false, sender = '' }) {
  const [open, setOpen] = useState('');
  if (!mailboxes.length) return null;
  return (
    <section className="eq-team-mailboxes" aria-labelledby="eq-team-mailboxes-title">
      <h3 id="eq-team-mailboxes-title">Team mailboxes</h3>
      <p>
        Each enquiry alert goes to the team that handles its topic. Pressing Reply on the alert
        answers the visitor and copies <strong>{sender}</strong>, so the reply is saved here. Keep
        that copy in the reply. The Super Admin can change who gets each alert in Tools &amp;
        Automation, Notification Settings.
      </p>
      <div className="eq-team-grid">
        {mailboxes.map((m) => (
          <article className="eq-team-card" key={m.key}>
            <h4>
              <Mail size={18} aria-hidden="true" />{' '}
              <span>
                {m.address.split('@')[0]}
                <wbr />@{m.address.split('@')[1]}
              </span>
            </h4>
            <p>
              <span>Topics:</span> {m.topics.join(', ')}
            </p>
            {m.alertsChanged && (
              <p>
                <span>Alerts now go to:</span>{' '}
                {m.alertsTo ? m.alertsTo.join(', ') : 'a list managed by the Super Admin'}
              </p>
            )}
            <p>
              <span>Direct connection:</span>{' '}
              <strong>{m.connected ? 'Connected' : 'Not set up'}</strong>
            </p>
            {!m.connected && (
              <p className="eq-team-capture">Email replies are saved when {sender} stays copied.</p>
            )}
            {owner && !m.connected && (
              <button
                type="button"
                className="btn alt"
                aria-expanded={open === m.key}
                aria-controls={'eq-team-steps-' + m.key}
                onClick={() => setOpen(open === m.key ? '' : m.key)}
              >
                Connect
              </button>
            )}
            {owner && open === m.key && <TeamMailboxSteps mailbox={m} />}
          </article>
        ))}
      </div>
    </section>
  );
}
