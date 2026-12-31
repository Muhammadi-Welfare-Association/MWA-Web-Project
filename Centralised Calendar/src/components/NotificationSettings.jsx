import React, { useEffect, useRef, useState } from 'react';
import { auth } from '../firebase/firebase.js';
import {
  Bell,
  CalendarDays,
  HandHeart,
  HeartHandshake,
  IdCard,
  Lock,
  MessagesSquare,
  MicVocal,
  UserRound,
  Utensils
} from 'lucide-react';
import MessageMatrix, { MatrixGuide } from './MessageMatrix.jsx';
import NotificationRecipients from './NotificationRecipients.jsx';
import './notification-settings.css';
const ICONS = {
  'events-bookings': CalendarDays,
  niaz: Utensils,
  enquiries: MessagesSquare,
  donations: HeartHandshake,
  membership: IdCard,
  'community-accounts': UserRound,
  'speakers-reciters': MicVocal,
  volunteers: HandHeart
};
async function api(body) {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in again.');
  const response = await fetch('/api/notification-settings', {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Notification settings could not be loaded.');
  return result;
}
function Rule({ rule, channels, editingEnabled, request, onSaved }) {
  const [value, setValue] = useState(rule.value),
    [expanded, setExpanded] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    retry = useRef(null),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const editorId = 'notification-editor-' + rule.id;
  const disabled = busy || !editingEnabled || !rule.canManage || rule.invalid;
  const dirty = JSON.stringify(value) !== JSON.stringify(rule.value);
  function cancel() {
    setValue(rule.value);
    setExpanded(false);
    setConfirmed(false);
    setError('');
    retry.current = null;
  }
  function change(patch) {
    setConfirmed(false);
    setValue((v) => ({ ...v, ...patch }));
  }
  function schedule(patch) {
    change({ schedule: { ...value.schedule, ...patch } });
  }
  async function save(e) {
    e.preventDefault();
    const body = { ruleId: rule.id, revision: rule.revision, value },
      key = JSON.stringify(body);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      const saved = await request({ ...body, requestId: retry.current.id });
      if (live.current) {
        setExpanded(false);
        onSaved({ ...saved, value: saved.value || value });
      }
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  if (!rule.editable)
    return (
      <article className="notification-rule">
        <div className="notification-row">
          <h4>{rule.name}</h4>
          <span className="notification-state">Automatic</span>
        </div>
      </article>
    );
  return (
    <article className="notification-rule">
      <div className="notification-row">
        <h4>{rule.name}</h4>
        <label className="notification-check">
          <input
            type="checkbox"
            role="switch"
            aria-label={rule.name + ' enabled'}
            disabled={disabled}
            checked={value.enabled}
            onChange={(e) => change({ enabled: e.target.checked })}
          />{' '}
          {value.enabled ? 'On' : 'Off'}
        </label>
        {value.enabled && editingEnabled && rule.canManage && (
          <button
            type="button"
            className="lb lb-default"
            disabled={disabled}
            aria-expanded={expanded}
            aria-controls={editorId}
            onClick={() => setExpanded(true)}
          >
            Edit
          </button>
        )}
        {!rule.canManage && <span className="notification-state">Read-only</span>}
        {!expanded && dirty && <span className="notification-pending">Unsaved change</span>}
      </div>
      {rule.invalid && (
        <p role="alert">The saved rule needs authorised recovery; delivery is held.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {(expanded || dirty) && (
        <form onSubmit={save}>
          <fieldset disabled={disabled}>
            <legend>{rule.name} controls</legend>
            {expanded && (
              <div id={editorId}>
                <p>{rule.deliveryState}</p>
                <div className="notification-channels">
                  {channels.map((c) => (
                    <label className="notification-check" key={c.id}>
                      <input
                        type="checkbox"
                        disabled={!c.available}
                        checked={value.channels.includes(c.id)}
                        onChange={(e) =>
                          change({
                            channels: e.target.checked
                              ? [...value.channels, c.id]
                              : value.channels.filter((v) => v !== c.id)
                          })
                        }
                      />
                      {c.name}
                      {!c.available ? ' · future service' : ''}
                    </label>
                  ))}
                </div>
                {value.schedule && (
                  <div className="notification-fields">
                    {rule.kind === 'recurring' ? (
                      <label>
                        Start date
                        <input
                          type="date"
                          required
                          value={value.schedule.startDate}
                          onChange={(e) => schedule({ startDate: e.target.value })}
                        />
                      </label>
                    ) : (
                      <label>
                        Calendar days before{' '}
                        {rule.anchor === 'grace-end'
                          ? 'grace period ends'
                          : rule.anchor === 'renewal-due'
                            ? 'renewal deadline'
                            : 'programme date'}
                        <input
                          type="number"
                          min={0}
                          max={365}
                          required
                          value={value.schedule.offsetDays}
                          onChange={(e) =>
                            schedule({
                              offsetDays: e.target.value === '' ? '' : Number(e.target.value)
                            })
                          }
                        />
                      </label>
                    )}
                    <label>
                      Frequency
                      <select
                        value={value.schedule.frequency}
                        onChange={(e) =>
                          schedule(
                            e.target.value === 'once'
                              ? { frequency: 'once', count: 1, durationDays: 0 }
                              : {
                                  frequency: e.target.value,
                                  count: 2,
                                  durationDays:
                                    e.target.value === 'months'
                                      ? 62
                                      : e.target.value === 'weeks'
                                        ? 14
                                        : 7
                                }
                          )
                        }
                      >
                        <option value="once">Once</option>
                        <option value="days">Every number of days</option>
                        <option value="weeks">Every number of weeks</option>
                        <option value="months">Every number of months</option>
                      </select>
                    </label>
                    {value.schedule.frequency !== 'once' && (
                      <>
                        <label>
                          Repeat every
                          <input
                            type="number"
                            min={1}
                            max={52}
                            required
                            value={value.schedule.interval}
                            onChange={(e) =>
                              schedule({
                                interval: e.target.value === '' ? '' : Number(e.target.value)
                              })
                            }
                          />
                        </label>
                        <label>
                          Maximum occurrences
                          <input
                            type="number"
                            min={1}
                            max={366}
                            required
                            value={value.schedule.count}
                            onChange={(e) =>
                              schedule({
                                count: e.target.value === '' ? '' : Number(e.target.value)
                              })
                            }
                          />
                        </label>
                        <label>
                          Repeat duration · days
                          <input
                            type="number"
                            min={0}
                            max={365}
                            required
                            value={value.schedule.durationDays}
                            onChange={(e) =>
                              schedule({
                                durationDays: e.target.value === '' ? '' : Number(e.target.value)
                              })
                            }
                          />
                        </label>
                      </>
                    )}
                    <label>
                      Send from · Sydney time
                      <input
                        type="time"
                        required
                        value={value.schedule.timeOfDay}
                        onChange={(e) => schedule({ timeOfDay: e.target.value })}
                      />
                    </label>
                  </div>
                )}
              </div>
            )}
            {rule.canManage && (
              <>
                <label className="notification-check">
                  <input
                    type="checkbox"
                    required
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{' '}
                  Confirm this notification rule and delivery method.
                </label>
                <div className="notification-actions">
                  <button className="lb lb-default" disabled={!confirmed}>
                    Save notification rule
                  </button>
                  <button type="button" className="lb lb-default" onClick={cancel}>
                    Cancel
                  </button>
                </div>
              </>
            )}
          </fieldset>
        </form>
      )}
    </article>
  );
}
export default function NotificationSettings({ request = api }) {
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    generation = useRef(0);
  useEffect(() => {
    const n = ++generation.current;
    setBusy(true);
    setData(null);
    setError('');
    request()
      .then((r) => {
        if (n === generation.current) setData(r);
      })
      .catch((e) => {
        if (n === generation.current) setError(e.message);
      })
      .finally(() => {
        if (n === generation.current) setBusy(false);
      });
    return () => {
      generation.current++;
    };
  }, [request]);
  // One card for each module: its emails, its Send to lists and, once it can send SMS, its choices.
  const sections = [],
    tables = data?.matrix || [],
    sectionFor = (id, name) => {
      let found = sections.find((section) => section.id === id);
      if (!found) sections.push((found = { id, name, rules: [], tables: [] }));
      return found;
    };
  for (const rule of data?.rules || []) sectionFor(rule.module, rule.moduleName).rules.push(rule);
  for (const table of tables) sectionFor(table.module, table.name).tables.push(table);
  const groups = data?.recipientGroups || [];
  return (
    <section className="notification-settings" aria-label="Notification Settings">
      <div className="notification-hero">
        <span className="notification-hero-icon" aria-hidden="true">
          <Bell />
        </span>
        <div>
          <h2>Notification Settings</h2>
          <p>
            Choose who gets each team’s alerts, which messages go by email or SMS, and see every
            email MWA sends. Emails to the person who booked, applied or donated always go to that
            person.
          </p>
        </div>
      </div>
      {busy && <p role="status">Loading notification settings…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && (
        <p role="status" className="notification-notice">
          {notice}
        </p>
      )}
      {data && !data.editingEnabled && (
        <p className="notification-lock">
          <Lock aria-hidden="true" />
          <span>
            <strong>The on/off switches are locked for everyone until Membership launches.</strong>{' '}
            This stops member emails starting by accident.{' '}
            {groups.some((g) => g.canManage)
              ? 'You can change the Send to lists and the email and SMS choices now.'
              : 'Only the Super Admin can change the Send to lists and the email and SMS choices.'}
          </span>
        </p>
      )}
      {data && !sections.length && <p>No notification sections are assigned to your account.</p>}
      {tables.length > 0 && <MatrixGuide />}
      {sections.map((section) => {
        const Icon = ICONS[section.id] || Bell,
          lists = groups.filter((g) => g.module === section.id),
          on = section.rules.filter((r) => r.value.enabled).length;
        return (
          <section className="notification-section" key={section.id}>
            <div className="notification-section-head">
              <span className="notification-section-icon" aria-hidden="true">
                <Icon />
              </span>
              <div>
                <h3>{section.name}</h3>
                <p>
                  {section.rules.length > 0 && (
                    <>
                      {section.rules.length} {section.rules.length === 1 ? 'email' : 'emails'} ·{' '}
                      {lists.find((g) => g.held)?.held || on + ' on'}
                    </>
                  )}
                  {section.tables.map(
                    (table) =>
                      `${section.rules.length ? ' · ' : ''}Email and SMS choices · SMS ${table.smsOn ? 'on' : 'off'}`
                  )}
                </p>
              </div>
              {section.id === 'niaz' && (
                <a
                  className="lb lb-outline"
                  href="/admin-login?module=niaz&tools=notifications"
                  target="_top"
                >
                  Niaz Notification Tools
                </a>
              )}
            </div>
            {lists.length > 0 && (
              <div className="send-to-grid">
                {lists.map((group) => (
                  <NotificationRecipients
                    key={group.id + ':' + group.revision}
                    group={group}
                    limit={data.recipientLimit}
                    request={request}
                    onSaved={(fresh, saved) => {
                      setData(fresh);
                      setNotice(`Saved. ${saved.name} alerts now use the updated list.`);
                    }}
                  />
                ))}
              </div>
            )}
            {section.tables.map((table) => (
              <MessageMatrix
                key={table.id + ':' + table.revision}
                table={table}
                request={request}
                onSaved={(fresh) => {
                  setData(fresh);
                  setNotice(`Saved. ${table.name} messages now follow the new choices.`);
                }}
              />
            ))}
            <div className="notification-rules" hidden={!section.rules.length}>
              {section.rules.map((rule) => (
                <Rule
                  key={rule.id + ':' + rule.revision}
                  rule={rule}
                  channels={data.channels}
                  editingEnabled={data.editingEnabled}
                  request={request}
                  onSaved={(saved) => {
                    setNotice(
                      'Notification rule saved. Existing provider and delivery prerequisites still apply.'
                    );
                    setData((old) => ({
                      ...old,
                      rules: old.rules.map((r) =>
                        r.id === rule.id
                          ? { ...r, value: saved.value, revision: saved.revision ?? r.revision + 1 }
                          : r
                      )
                    }));
                  }}
                />
              ))}
            </div>
          </section>
        );
      })}
    </section>
  );
}
