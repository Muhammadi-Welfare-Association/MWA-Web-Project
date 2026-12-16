import React, { useEffect, useRef, useState } from 'react';
const feeText = (c) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`,
  money = (c) =>
    new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(c / 100);
function planned(data, year) {
  return [data.baseline, ...data.schedules]
    .filter((v) => v.effectiveFromYear <= year)
    .sort((a, b) => b.effectiveFromYear - a.effectiveFromYear)[0];
}
export default function MembershipFees({ request }) {
  const [data, setData] = useState(null),
    [year, setYear] = useState(''),
    [annual, setAnnual] = useState('140.00'),
    [dailyLateFee, setDailyLateFee] = useState('0.00'),
    [noticeOn, setNoticeOn] = useState(''),
    [noticeReference, setNoticeReference] = useState(''),
    [noticeVerified, setNoticeVerified] = useState(false),
    [joiningEnabled, setJoiningEnabled] = useState(false),
    [joining, setJoining] = useState('0.00'),
    [openingDays, setOpeningDays] = useState(''),
    [reference, setReference] = useState(''),
    [notes, setNotes] = useState(''),
    [attested, setAttested] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [reload, setReload] = useState(0);
  const live = useRef(true),
    epoch = useRef(0),
    retry = useRef(null);
  useEffect(() => {
    live.current = true;
    const stamp = ++epoch.current;
    setBusy(true);
    setData(null);
    request('/fee-settings')
      .then((value) => {
        if (live.current && stamp === epoch.current) {
          setData(value);
          const target = value.currentYear + 1,
            plan = planned(value, target);
          setYear(String(target));
          setAnnual(feeText(plan.annualFeeCents));
          setDailyLateFee(feeText(plan.dailyLateFeeCents ?? 0));
          setJoiningEnabled(plan.joiningFeeEnabled);
          setJoining(feeText(plan.joiningFeeCents));
          setOpeningDays(
            String(
              plan.openingDaysBeforeYearEnd ??
                value.renewalPolicy?.openingDaysBeforeYearEnd ??
                value.baseline.openingDaysBeforeYearEnd ??
                ''
            )
          );
        }
      })
      .catch((e) => {
        if (live.current && stamp === epoch.current) setError(e.message);
      })
      .finally(() => {
        if (live.current && stamp === epoch.current) setBusy(false);
      });
    return () => {
      live.current = false;
      epoch.current++;
      retry.current = null;
    };
  }, [request, reload]);
  function chooseYear(value) {
    setNoticeOn('');
    setNoticeReference('');
    setNoticeVerified(false);
    setYear(value);
    setAttested(false);
    retry.current = null;
    if (!data) return;
    const plan = planned(data, Number(value));
    if (plan) {
      setAnnual(feeText(plan.annualFeeCents));
      setDailyLateFee(feeText(plan.dailyLateFeeCents ?? 0));
      setJoiningEnabled(plan.joiningFeeEnabled);
      setJoining(feeText(plan.joiningFeeCents));
      setOpeningDays(
        String(
          plan.openingDaysBeforeYearEnd ??
            data.renewalPolicy?.openingDaysBeforeYearEnd ??
            data.baseline.openingDaysBeforeYearEnd ??
            ''
        )
      );
    }
  }
  async function save(e) {
    e.preventDefault();
    if (!data) return;
    const stamp = epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    const body = {
        effectiveFromYear: Number(year),
        annualFee: annual,
        dailyLateFee,
        ...(Number(dailyLateFee) > 0 && (noticeOn || noticeReference || noticeVerified)
          ? {
              lateFeeNoticeOn: noticeOn,
              lateFeeNoticeReference: noticeReference,
              lateFeeNoticeVerified: noticeVerified
            }
          : {}),
        openingDaysBeforeYearEnd: Number(openingDays),
        joiningFeeEnabled: joiningEnabled,
        joiningFee: joining,
        approvalReference: reference,
        notes,
        authorityAttested: attested,
        revision: data.revision
      },
      fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    try {
      await request('/fee-settings', { ...body, requestId: retry.current.id });
      if (live.current && stamp === epoch.current) {
        retry.current = null;
        setReference('');
        setNotes('');
        setNoticeOn('');
        setNoticeReference('');
        setNoticeVerified(false);
        setAttested(false);
        setNotice(
          'Future fee version recorded. Previous versions and fee snapshots remain unchanged.'
        );
        setReload((n) => n + 1);
      }
    } catch (e) {
      if (live.current && stamp === epoch.current) setError(e.message);
    } finally {
      if (live.current && stamp === epoch.current) setBusy(false);
    }
  }
  const selected = data ? planned(data, Number(year)) : null,
    reusable = selected?.lateFeeNotice && Number(dailyLateFee) * 100 === selected.dailyLateFeeCents;
  return (
    <section>
      <h2>Membership fees</h2>
      <p>
        The financial year runs from 1 July to 30 June. Fee changes recorded here apply from a
        future financial year. They do not create invoices, take payments or alter membership
        status.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Loading fee settings…</p>}
      {data && (
        <>
          <div className="membership-table">
            <table>
              <caption>Current fee policy · AUD · {data.current.period.label}</caption>
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Annual fee</th>
                  <th>Joining fee</th>
                  <th>How membership is obtained</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Ordinary Member</td>
                  <td>{money(data.current.annualFeeCents)}</td>
                  <td>{money(data.current.joiningFeeCents)}</td>
                  <td>
                    Application, personal Secretary meeting, two verified referees and approval
                  </td>
                </tr>
                <tr>
                  <td>Honorary Member</td>
                  <td>Fee-exempt</td>
                  <td>Fee-exempt</td>
                  <td>Award only: EC nomination and ordinary resolution at a general meeting</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>
            Honorary membership cannot be applied for. Honorary members cannot vote at general
            meetings or hold an Association office. These fee settings do not award membership or
            grant benefits.
          </p>
          {data.nextRenewal && (
            <p>
              Next annual renewal window opens {data.nextRenewal.opensOn}:{' '}
              {data.nextRenewal.openingDaysBeforeYearEnd} calendar days before 30 June for the year
              starting {data.nextRenewal.period.startDate}.
            </p>
          )}
          <p>
            Current configured daily late fee: {money(data.lateFeePolicy?.dailyRateCents ?? 0)}.
            Daily late-fee assessment is not enabled; it starts on 1 August after the July grace
            period. Approved assessment and payment verification are required before collecting any
            nonzero surcharge. Recorded fees and payment snapshots are preserved.
          </p>
          <h3>Record approved future fees and renewal opening</h3>
          {!data.editingEnabled && (
            <p>Fee schedule editing is not enabled yet. The approved policy is shown for review.</p>
          )}
          <form onSubmit={save}>
            <fieldset disabled={busy || !data.editingEnabled || !data.renewalPolicy}>
              <legend>Future Ordinary membership fees · AUD</legend>
              <div className="membership-fields">
                <label>
                  Financial year starting 1 July
                  <input
                    type="number"
                    min={data.currentYear + 1}
                    max={9998}
                    step="1"
                    required
                    value={year}
                    onChange={(e) => chooseYear(e.target.value)}
                  />
                </label>
                <label>
                  Renewal opening · calendar days before 30 June
                  <input
                    type="number"
                    required
                    min={0}
                    max={365}
                    step="1"
                    value={openingDays}
                    onChange={(e) => {
                      setOpeningDays(e.target.value);
                      setAttested(false);
                    }}
                  />
                </label>
                <label>
                  Annual membership fee
                  <input
                    inputMode="decimal"
                    required
                    value={annual}
                    onChange={(e) => {
                      setAnnual(e.target.value);
                      setAttested(false);
                    }}
                    maxLength={12}
                  />
                </label>
                <label>
                  Daily late fee · AUD per day
                  <input
                    inputMode="decimal"
                    required
                    value={dailyLateFee}
                    onChange={(e) => {
                      setDailyLateFee(e.target.value);
                      setNoticeOn('');
                      setNoticeReference('');
                      setNoticeVerified(false);
                      setAttested(false);
                    }}
                    maxLength={12}
                  />
                </label>
              </div>
              {Number(dailyLateFee) > 0 && (
                <fieldset>
                  <legend>Six calendar months’ member notice</legend>
                  <p>
                    For late fees starting 1 August {year}, members must have been informed by 1
                    February {year}. Record evidence of notice already given. Saving this form sends
                    no message.
                  </p>
                  {reusable && (
                    <p>
                      Unchanged rate has recorded notice dated {selected.lateFeeNotice.notifiedOn}.
                      Leave the notice fields blank to retain that evidence.
                    </p>
                  )}
                  <label>
                    Date members were notified
                    <input
                      type="date"
                      required={!reusable || !!noticeReference || noticeVerified}
                      max={
                        data.asOfDate && data.asOfDate < year + '-02-01'
                          ? data.asOfDate
                          : year + '-02-01'
                      }
                      value={noticeOn}
                      onChange={(e) => {
                        setNoticeOn(e.target.value);
                        setNoticeVerified(false);
                        setAttested(false);
                      }}
                    />
                  </label>
                  <label>
                    Member notice evidence reference
                    <input
                      maxLength={500}
                      required={!reusable || !!noticeOn || noticeVerified}
                      value={noticeReference}
                      onChange={(e) => {
                        setNoticeReference(e.target.value);
                        setNoticeVerified(false);
                        setAttested(false);
                      }}
                    />
                  </label>
                  <label>
                    <span>
                      <input
                        type="checkbox"
                        required={!reusable || !!noticeOn || !!noticeReference}
                        checked={noticeVerified}
                        onChange={(e) => {
                          setNoticeVerified(e.target.checked);
                          setAttested(false);
                        }}
                      />{' '}
                      I checked evidence that members were informed of this daily rate on the
                      recorded date.
                    </span>
                  </label>
                </fieldset>
              )}
              <label>
                <span>
                  <input
                    type="checkbox"
                    checked={joiningEnabled}
                    onChange={(e) => {
                      setJoiningEnabled(e.target.checked);
                      setAttested(false);
                    }}
                  />{' '}
                  Enable a separate EC-approved joining fee for new Ordinary members
                </span>
              </label>
              {joiningEnabled && (
                <label>
                  Joining fee · AUD
                  <input
                    inputMode="decimal"
                    required
                    value={joining}
                    onChange={(e) => {
                      setJoining(e.target.value);
                      setAttested(false);
                    }}
                    maxLength={12}
                  />
                </label>
              )}
              <p>
                A joining fee applies only when joining, not on annual renewal. Honorary membership
                remains fee-exempt.
              </p>
              <label>
                MWA approval reference
                <input
                  required
                  maxLength={500}
                  value={reference}
                  onChange={(e) => {
                    setReference(e.target.value);
                    setAttested(false);
                  }}
                />
              </label>
              <label>
                Change notes
                <textarea
                  maxLength={1200}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </label>
              <label>
                <span>
                  <input
                    type="checkbox"
                    required
                    checked={attested}
                    onChange={(e) => setAttested(e.target.checked)}
                  />{' '}
                  I confirm these amounts, renewal opening rule and effective year reflect approved
                  MWA decisions, including AGM approval for annual-fee changes, EC approval for any
                  joining fee and recorded authority for any future late fee.
                </span>
              </label>
              <button disabled={!attested}>Record future fee version</button>
            </fieldset>
          </form>
          <h3>Approved fee versions</h3>
          <div className="membership-table">
            <table>
              <caption>Standing baseline and future annual schedules</caption>
              <thead>
                <tr>
                  <th>Applies from</th>
                  <th>Annual fee</th>
                  <th>Joining fee</th>
                  <th>Daily late fee</th>
                  <th>Version</th>
                  <th>Approval reference</th>
                </tr>
              </thead>
              <tbody>
                {[data.baseline, ...data.schedules].map((v) => (
                  <tr key={v.versionId}>
                    <td>1 July {v.effectiveFromYear}</td>
                    <td>{money(v.annualFeeCents)}</td>
                    <td>{v.joiningFeeEnabled ? money(v.joiningFeeCents) : 'Not charged'}</td>
                    <td>{money(v.dailyLateFeeCents ?? 0)}</td>
                    <td>{v.versionId}</td>
                    <td>{v.approvalReference}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            Historical category and fee evidence must be reviewed during migration. Unclassified
            historical records are not automatically charged as Ordinary members.
          </p>
        </>
      )}
    </section>
  );
}
