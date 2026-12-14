import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Landmark, Shield, Users, Vote } from 'lucide-react';
const titles = {
  voting: 'Eligible to vote',
  ecElectionVoting: 'Eligible to vote in EC elections',
  officeHolding: 'Eligible to hold office'
};
// Compact badge titles shown under each shield.
const badges = {
  voting: ['AGM / EGM Vote', Users],
  ecElectionVoting: ['EC Election Vote', Vote],
  officeHolding: ['Hold Office', Landmark]
};
const stateText = {
  eligible: 'Eligible',
  not_eligible: 'Not eligible',
  not_yet_eligible: 'Not yet eligible',
  review_required: 'Review required'
};
const reasons = {
  'standing-history-review-required': 'Recorded suspensions or membership gaps need review.',
  'twelve-month-wait': 'Requires 12 months of Ordinary membership.',
  'two-consecutive-years-required':
    'Requires two consecutive years of Ordinary membership in good standing.',
  'money-due-unpaid': 'Money due to MWA remains unpaid.',
  'current-payment-evidence-required': 'Current financial eligibility needs verification.',
  'verified-tenure-and-dues-review-required':
    'Membership tenure and all money due need a verified review.',
  'continuous-good-standing-review-required':
    'Continuous membership in good standing needs a verified review.',
  'identity-review-required': 'An identity review is pending.',
  'continuous-tenure-evidence-conflict': 'Membership history needs review.',
  'reinstatement-voting-tenure-unresolved':
    'Voting tenure after reinstatement needs an MWA ruling.',
  'honorary-membership': 'Honorary members cannot vote or hold office.',
  'not-an-admitted-member': 'Approved current membership is required.',
  'review-required': 'Eligibility needs a verified review.'
};
// Popup text: eligibility plus time remaining; a short reason only when no countdown applies.
export function badgeDetail(value) {
  const state = ['eligible', 'not_eligible', 'not_yet_eligible', 'review_required'].includes(
    value?.status
  )
    ? value.status
    : 'review_required';
  if (state === 'eligible') return { state, text: 'Eligible.' };
  const r = value?.tenureRemaining,
    remaining =
      state === 'not_yet_eligible' &&
      r &&
      Number.isInteger(r.months) &&
      Number.isInteger(r.days) &&
      r.months >= 0 &&
      r.days >= 0 &&
      r.months + r.days > 0
        ? [
            r.months ? `${r.months} month${r.months === 1 ? '' : 's'}` : '',
            r.days ? `${r.days} day${r.days === 1 ? '' : 's'}` : ''
          ]
            .filter(Boolean)
            .join(' ') + ' remaining.'
        : '';
  return {
    state,
    text:
      stateText[state] + '. ' + (remaining || reasons[value?.reason] || 'Eligibility needs review.')
  };
}
export default function MembershipEligibility({ data, onRefresh, viewer = 'member' }) {
  const [expired, setExpired] = useState(false),
    [open, setOpen] = useState(null),
    pointer = useRef(''),
    listRef = useRef(null),
    baseId = useId();
  useEffect(() => {
    setExpired(false);
    let timer;
    function check() {
      if (data?.validUntil && Date.parse(data.validUntil) <= Date.now()) setExpired(true);
      onRefresh?.();
    }
    const refresh = data?.refreshAfter || data?.validUntil;
    if (refresh) timer = setTimeout(check, Math.max(0, Date.parse(refresh) - Date.now() + 20));
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [data?.validUntil, data?.refreshAfter, onRefresh]);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => {
        if (!listRef.current?.contains(e.target)) setOpen(null);
      },
      escape = (e) => {
        if (e.key === 'Escape') setOpen(null);
      };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const entries = Object.keys(titles);
  return (
    <section
      className="membership-eligibility"
      aria-label={viewer === 'officer' ? 'Member eligibility' : 'Your membership eligibility'}
    >
      <h3>{viewer === 'officer' ? 'Member eligibility' : 'Your eligibility'}</h3>
      <ul className="membership-eligibility-badges" ref={listRef}>
        {entries.map((key, index) => {
          const value =
              expired || !data
                ? { status: 'review_required', reason: 'review-required' }
                : data[key] || { status: 'review_required', reason: 'review-required' },
            { state, text } = badgeDetail(value),
            [label, Icon] = badges[key],
            popupId = `${baseId}-${key}`,
            isOpen = open === key;
          return (
            <li
              key={key}
              className="membership-badge-item"
              data-state={state}
              data-align={index === 0 ? 'start' : index === entries.length - 1 ? 'end' : 'center'}
              onPointerEnter={(e) => {
                if (e.pointerType === 'mouse') setOpen(key);
              }}
              onPointerLeave={(e) => {
                if (e.pointerType === 'mouse') setOpen((v) => (v === key ? null : v));
              }}
            >
              <button
                type="button"
                className="membership-badge-trigger"
                aria-expanded={isOpen}
                aria-describedby={popupId}
                onPointerDown={(e) => {
                  pointer.current = e.pointerType;
                }}
                onFocus={() => {
                  // Keyboard focus opens; pointer-initiated focus is handled by click.
                  if (!pointer.current) setOpen(key);
                }}
                onBlur={(e) => {
                  if (!e.currentTarget.parentElement?.contains(e.relatedTarget))
                    setOpen((v) => (v === key ? null : v));
                }}
                onClick={() => {
                  const kind = pointer.current;
                  pointer.current = '';
                  // Touch/pen taps toggle; a mouse click keeps the hover popup open.
                  setOpen((v) => (kind && kind !== 'mouse' && v === key ? null : key));
                }}
              >
                <span className="membership-shield" aria-hidden="true">
                  <Shield className="membership-shield-shape" size={64} strokeWidth={1.5} />
                  <Icon className="membership-shield-icon" size={24} strokeWidth={2} />
                  {state === 'eligible' && (
                    <span className="membership-shield-tick">
                      <Check size={12} strokeWidth={3} />
                    </span>
                  )}
                </span>
                <span className="membership-badge-title">{label}</span>
              </button>
              <div id={popupId} role="tooltip" className="membership-badge-popup" hidden={!isOpen}>
                <strong>{label}</strong>
                <span>{text}</span>
              </div>
            </li>
          );
        })}
      </ul>
      {expired && (
        <p role="status">The eligibility review has expired. Refresh your membership status.</p>
      )}
    </section>
  );
}
