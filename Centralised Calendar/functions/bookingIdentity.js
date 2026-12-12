// Only server-verified, non-anonymous identities skip a second contact challenge,
// and their verified email or fresh phone number is strictly bound server-side.
const MAX_PHONE_AUTH_AGE_SEC = 30 * 60;
const MAX_CLOCK_SKEW_SEC = 5 * 60;

function resolveAuthenticatedBookingIdentity(
  auth,
  { nowMs = Date.now(), maxPhoneAuthAgeSec = MAX_PHONE_AUTH_AGE_SEC } = {}
) {
  const unauthenticated = { authenticated: false, method: null, uid: null, email: '', phone: '' };
  const token = auth?.token;
  if (!auth?.uid || !token || token.firebase?.sign_in_provider === 'anonymous') {
    return unauthenticated;
  }

  if (token.email_verified === true && typeof token.email === 'string') {
    const email = token.email.trim().toLowerCase();
    if (/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email)) {
      return { authenticated: true, method: 'email', uid: auth.uid, email, phone: '' };
    }
  }

  if (token.firebase?.sign_in_provider === 'phone' && typeof token.phone_number === 'string') {
    const phone = token.phone_number.trim();
    const authTime = Number(token.auth_time);
    const nowSec = nowMs / 1000;
    const fresh =
      Number.isFinite(authTime) &&
      authTime > 0 &&
      nowSec - authTime <= maxPhoneAuthAgeSec &&
      authTime <= nowSec + MAX_CLOCK_SKEW_SEC;
    if (phone && fresh) {
      return { authenticated: true, method: 'phone', uid: auth.uid, email: '', phone };
    }
  }

  return unauthenticated;
}

function authenticatedBookingIdentity(auth, options) {
  return resolveAuthenticatedBookingIdentity(auth, options).authenticated;
}

module.exports = {
  MAX_PHONE_AUTH_AGE_SEC,
  resolveAuthenticatedBookingIdentity,
  authenticatedBookingIdentity
};
