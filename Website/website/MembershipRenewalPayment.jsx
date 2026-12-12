import React from 'react';
import MembershipPayment from './MembershipPayment.jsx';
const money=c=>new Intl.NumberFormat('en-AU',{style:'currency',currency:'AUD'}).format(c/100);
export default function MembershipRenewalPayment({data,onUpdated}){
 if(!data)return null;if(data.status==='review-required')return <section aria-label="Annual renewal payment"><h3>Annual renewal needs review</h3><p>Please contact the Membership Secretary or Treasurer to reconcile your renewal record before paying again.</p></section>;
 return <section aria-label="Annual renewal payment"><h3>Annual renewal · {data.period.label}</h3><p>Period: {data.period.startDate} to {data.period.endDate}. Annual fee: {money(data.annualFeeCents)}. No joining fee applies.</p>{data.status==='paid-ahead'?<><p>Your renewal payment is verified. The renewed period begins on {data.startsOn}.</p><p>Your current membership year, original joining date and tenure are unchanged.</p></>:<><p>Your issued annual renewal is awaiting verified payment. Payment before the new period begins will take effect from {data.startsOn}.</p><MembershipPayment methods={data.methods} onUpdated={onUpdated} namespace="/renewal/payment" renewal/></>}</section>;
}
