'use strict';
const M=require('./community-identity');
const RECENT_AUTH_SECONDS=15*60;
function identity(token,user,{recent=false,now=Date.now()}={}){
 const provider=token?.firebase?.sign_in_provider;
 if(!M.validId(token?.uid)||!user||user.uid!==token.uid||user.disabled||!(['password','google.com','phone'].includes(provider)||provider==='custom'&&token.mwaPasswordLogin===true))M.fail(401,'Sign in with a verified account to continue.');
 const email=token.email_verified===true&&user.emailVerified===true&&M.email(token.email)===M.email(user.email)?M.email(user.email):'';
 const mobile=M.mobile(token.phone_number)&&M.mobile(token.phone_number)===M.mobile(user.phoneNumber)?M.mobile(user.phoneNumber):'';
 if(!email&&!mobile)M.fail(403,'Verify your email or mobile before continuing.');
 const age=now/1000-token.auth_time;
 if(recent&&(!Number.isFinite(age)||age< -60||age>RECENT_AUTH_SECONDS))M.fail(401,'Sign in again before activating your profile.');
 const passwordAuthenticated=provider==='custom'&&token.mwaPasswordLogin===true&&Number.isSafeInteger(token.mwaPasswordVerifiedAt);
 const proofAge=now/1000-token.mwaPasswordVerifiedAt;
 if(recent&&provider==='custom'&&(!passwordAuthenticated||proofAge< -60||proofAge>RECENT_AUTH_SECONDS))M.fail(401,'Confirm your password again before changing account identity.');
 return {uid:token.uid,email,mobile,passwordAuthenticated};
}
function registration(input,who){
 if(input?.privacyAccepted!==true)M.fail(400,'Acknowledge the privacy notice before continuing.');
 const profile=M.cleanProfile({...input.profile,email:who.email,mobile:who.mobile});
 return profile;
}
function membershipProjection(record,decision,personId){
 const approved=!!record&&record.personId===personId&&['approved','active'].includes(record.status)&&!!decision&&decision.state==='approved'&&decision.personId===personId&&decision.membershipId===record.id;
 // Financial eligibility and benefit enforcement need approved financial policy/evidence.
 // Membership approval alone must never fabricate paid/financial entitlements.
 return approved?{kind:'member',canReadMemberDetails:true,membership:{membershipId:record.id,membershipNumber:record.membershipNumber,status:record.status},financialStatus:'not-confirmed',benefits:[]}:{kind:'non-member',canReadMemberDetails:false,action:record?'contact-secretary':'apply',benefits:[]};
}
module.exports={identity,registration,membershipProjection,RECENT_AUTH_SECONDS};
